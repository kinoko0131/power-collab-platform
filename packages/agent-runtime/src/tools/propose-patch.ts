/**
 * fs.propose_patch（R1）：模型唯一的写盘手段——只产出 diff 与 checkpoint，绝不落盘。
 *
 * 硬约束（spec/57 §1/§4）：
 * 1) 只读文件并计算 diff，结果里 `applied` 恒为 false；
 * 2) 同时创建 propose_patch 触发的基线 checkpoint 并返回 checkpointId，
 *    后续落盘只能由用户点击「应用」走 agent.applyDiff；
 * 3) 基线漂移立即失败，避免用户确认的是过期内容；
 * 4) 参数是 edits 结构化编辑或 content 全文替换（互斥），没有 dryRun 开关。
 *
 * 作者：Sam（@sam）
 */
import { readTextFile, sha256Text } from '../fs/io.js';
import { AgentRuntimeError } from '../errors.js';
import {
  assertRealPathInside,
  readOptionalString,
  readString,
  toWorkspaceRelative,
} from '../fs/paths.js';
import type { ToolDescriptor, ToolExecution, ToolExecutor } from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';
import { applyEdits, diffRefOf, lineSummary, parseEdits } from './patch-engine.js';

export const PROPOSE_PATCH_DESCRIPTOR: ToolDescriptor = {
  name: 'fs.propose_patch',
  domain: 'fs',
  version: '1.0.0',
  description: '提出补丁并返回 diffId/checkpointId；只预览，不写文件',
  sideEffects: ['fs.read'],
  risk: 'R1',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 30_000,
  maxOutputBytes: 262_144,
  pathExposure: 'workspace',
  concurrency: 'per_file',
  idempotent: true,
  dryRunSupported: false,
};

/** 全文替换的审阅用 diff（不参与 apply 判据，apply 由 hunk 应用） */
function wholeFileDiff(baseline: string, after: string): string {
  const beforeLines = baseline.length === 0 ? [] : baseline.split('\n');
  const afterLines = after.length === 0 ? [] : after.split('\n');
  const removed = beforeLines.map((line) => `- ${line}`).join('\n');
  const added = afterLines.map((line) => `+ ${line}`).join('\n');
  const body = [removed, added].filter((part) => part.length > 0).join('\n');
  return body.length === 0 ? '@@ whole file @@' : `@@ whole file @@\n${body}`;
}

async function executePropose(
  context: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolExecution> {
    const { absPath, relPath } = toWorkspaceRelative(
      context.workspaceRoot,
      readString(args, 'path'),
    );
    await assertRealPathInside(context.workspaceRoot, absPath);
    const file = await readTextFile(absPath);
    const baselineSha256 = sha256Text(file.text);
    const expected = readOptionalString(args, 'expectedSha256');
    if (expected !== undefined && expected !== baselineSha256) {
      throw new AgentRuntimeError('ASTER-FS-CHANGED', { path: relPath });
    }

    // edits 与 content 二选一：同时给出说明参数不可信，直接拒绝而不是择一执行
    const content = args['content'];
    const hasEdits = args['edits'] !== undefined;
    const hasContent = typeof content === 'string';
    if (hasEdits && hasContent) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'content_and_edits_exclusive' });
    }
    if (!hasEdits && !hasContent) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'edits_or_content_required' });
    }
    let after: string;
    let diff: string;
    if (hasContent) {
      after = content;
      diff = wholeFileDiff(file.text, after);
    } else {
      const outcome = applyEdits(file.text, parseEdits(args['edits']));
      after = outcome.after;
      diff = outcome.diff;
    }
    if (after === file.text) {
      throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { path: relPath, reason: 'no_change' });
    }
    const afterSha256 = sha256Text(after);

    // checkpoint 只快照当前基线（写应用状态目录，不碰工作区）；端口缺失时不伪造 id
    const checkpoints = context.checkpoints;
    if (checkpoints.create === undefined) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'checkpoint_port_unavailable' });
    }
    // 必须保留接收者调用：create 依赖 this（workspaceRoot/checkpointRoot）
    const manifest = await checkpoints.create({
      taskId: context.taskId,
      trigger: 'propose_patch',
      message: `step:${context.stepId}`,
      paths: [relPath],
    });

    const diffRef = diffRefOf(relPath, baselineSha256, afterSha256);
    return {
      result: {
        path: relPath,
        diffId: diffRef.replace(/^diff:/, 'diff_'),
        checkpointId: manifest.checkpointId,
        baselineSha256,
        afterSha256,
        diff,
        ...lineSummary(file.text, after),
        applied: false,
        // 完整应用后文本：只给用户确认后的原子写用；循环回灌前会被剥离，避免占用模型上下文
        afterContent: after,
      },
      diffRef,
    };
}

export const proposePatchTool: ToolExecutor<ToolContext> = {
  descriptor: PROPOSE_PATCH_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
    return executePropose(context, args);
  },
};

export function proposePatchExecutor(): ToolExecutor<ToolContext> {
  return proposePatchTool;
}
