/**
 * fs.propose_patch（R1）：模型唯一的写盘手段——只产出 diff 与 checkpoint，绝不落盘。
 *
 * 硬约束（spec/57 §1/§4）：
 * 1) 只读文件并计算 diff，结果里 `applied` 恒为 false；
 * 2) 同时创建 propose_patch 触发的基线 checkpoint 并返回 checkpointId，
 *    后续落盘只能由用户点击「应用」走 agent.applyDiff；
 * 3) 基线漂移立即失败，避免用户确认的是过期内容；
 * 4) 参数是 edits 结构化编辑或 content 全文替换（互斥），没有 dryRun 开关。
 * 5) 多文件：顶层 `files[]` 一次提议多个路径，共享同一个 checkpoint 与 diffId；
 *    上传内容与单文件形态相同（path + edits|content），任一文件失败则整批不产生提案。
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

/** 一次批量提议的文件数上限：防止模型用超大数组撑爆上下文与审阅界面 */
const MAX_PROPOSE_FILES = 20;

/** 全文替换的审阅用 diff（不参与 apply 判据，apply 由 hunk 应用） */
function wholeFileDiff(baseline: string, after: string): string {
  const beforeLines = baseline.length === 0 ? [] : baseline.split('\n');
  const afterLines = after.length === 0 ? [] : after.split('\n');
  const removed = beforeLines.map((line) => `- ${line}`).join('\n');
  const added = afterLines.map((line) => `+ ${line}`).join('\n');
  const body = [removed, added].filter((part) => part.length > 0).join('\n');
  return body.length === 0 ? '@@ whole file @@' : `@@ whole file @@\n${body}`;
}

/** 单文件提议的合成结果：before/after 只用于本地构造 hunk，回灌模型前会被剥离 */
interface FileProposal {
  readonly path: string;
  readonly baselineSha256: string;
  readonly afterSha256: string;
  readonly diff: string;
  readonly added: number;
  readonly removed: number;
  readonly before: string;
  readonly after: string;
}

/** 解析一个文件条目的 edits|content 并合成 after 文本 */
async function proposeFile(
  context: ToolContext,
  raw: Record<string, unknown>,
): Promise<FileProposal> {
  const { absPath, relPath } = toWorkspaceRelative(context.workspaceRoot, readString(raw, 'path'));
  await assertRealPathInside(context.workspaceRoot, absPath);
  const file = await readTextFile(absPath);
  const baselineSha256 = sha256Text(file.text);
  const expected = readOptionalString(raw, 'expectedSha256');
  if (expected !== undefined && expected !== baselineSha256) {
    throw new AgentRuntimeError('ASTER-FS-CHANGED', { path: relPath });
  }

  // edits 与 content 二选一：同时给出说明参数不可信，直接拒绝而不是择一执行
  const content = raw['content'];
  const hasEdits = raw['edits'] !== undefined;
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
    const outcome = applyEdits(file.text, parseEdits(raw['edits']));
    after = outcome.after;
    diff = outcome.diff;
  }
  if (after === file.text) {
    throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { path: relPath, reason: 'no_change' });
  }
  const summary = lineSummary(file.text, after);
  return {
    path: relPath,
    baselineSha256,
    afterSha256: sha256Text(after),
    diff,
    added: summary.added,
    removed: summary.removed,
    before: file.text,
    after,
  };
}

async function executePropose(
  context: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolExecution> {
  const batch = args['files'];
  // 单文件与批量互斥：混用无法确定 checkpoint 覆盖范围，直接拒绝
  if (batch !== undefined && args['path'] !== undefined) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'single_and_batch_exclusive' });
  }
  const specs: Record<string, unknown>[] = Array.isArray(batch)
    ? batch.map((item, index) => {
        if (item === null || typeof item !== 'object') {
          throw new AgentRuntimeError('ASTER-INTERNAL', {
            reason: 'arg_invalid',
            key: `files[${index}]`,
          });
        }
        return item as Record<string, unknown>;
      })
    : [args];
  if (specs.length === 0) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'files_empty' });
  }
  if (specs.length > MAX_PROPOSE_FILES) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'files_too_many' });
  }

  // 先全部校验并合成，再建 checkpoint：任一文件冲突都整批失败，不留下半个提案
  const proposals: FileProposal[] = [];
  const seen = new Set<string>();
  for (const spec of specs) {
    const proposal = await proposeFile(context, spec);
    if (seen.has(proposal.path)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'duplicate_path' });
    }
    seen.add(proposal.path);
    proposals.push(proposal);
  }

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
    paths: proposals.map((item) => item.path),
  });

  // 单文件沿用旧算法，保持既有 diffId 稳定；多文件用全部 (path, before, after) 聚合成一个 id
  const diffRef =
    proposals.length === 1 && proposals[0] !== undefined
      ? diffRefOf(proposals[0].path, proposals[0].baselineSha256, proposals[0].afterSha256)
      : diffRefOf(
          proposals
            .map((item) => `${item.path}\u0000${item.baselineSha256}\u0000${item.afterSha256}`)
            .join('\n'),
          '',
          '',
        );
  const diffId = diffRef.replace(/^diff:/, 'diff_');
  const files = proposals.map((item) => ({
    path: item.path,
    baselineSha256: item.baselineSha256,
    afterSha256: item.afterSha256,
    diff: item.diff,
    added: item.added,
    removed: item.removed,
    before: item.before,
    after: item.after,
  }));
  const first = proposals[0];
  return {
    result: {
      diffId,
      checkpointId: manifest.checkpointId,
      files,
      applied: false,
      // 单文件保留旧字段，避免既有消费方与测试形态漂移
      ...(proposals.length === 1 && first !== undefined
        ? {
            path: first.path,
            baselineSha256: first.baselineSha256,
            afterSha256: first.afterSha256,
            diff: first.diff,
            added: first.added,
            removed: first.removed,
            afterContent: first.after,
          }
        : {}),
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
