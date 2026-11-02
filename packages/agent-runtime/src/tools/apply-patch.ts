/**
 * fs.apply_patch（R1，spec/12 §7「propose → checkpoint → apply 不可绕过」）。
 *
 * 三条硬约束：
 * 1) 必须携带 checkpointId，且该 checkpoint 的基线哈希与当前文件一致；
 * 2) 默认 dry-run，只有显式 dryRun=false 才写盘；
 * 3) 写盘使用原子替换，写完立即回读校验。
 *
 * 作者：Sam（@sam）
 */
import { atomicWriteFile, hashFileOrNull, readTextFile, sha256Text } from '../fs/io.js';
import { AgentRuntimeError } from '../errors.js';
import {
  assertRealPathInside,
  readOptionalBoolean,
  readOptionalString,
  readString,
  toWorkspaceRelative,
} from '../fs/paths.js';
import type { ToolDescriptor, ToolExecution, ToolExecutor } from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';
import { applyEdits, diffRefOf, lineSummary, parseEdits } from './patch-engine.js';

export const APPLY_PATCH_DESCRIPTOR: ToolDescriptor = {
  name: 'fs.apply_patch',
  domain: 'fs',
  version: '1.0.0',
  description: '在有效 checkpoint 保护下原子写入补丁',
  sideEffects: ['fs.write'],
  risk: 'R1',
  requiresApproval: 'policy',
  requiresCheckpoint: true,
  timeoutMs: 15_000,
  maxOutputBytes: 131_072,
  pathExposure: 'workspace',
  concurrency: 'exclusive',
  idempotent: false,
  dryRunSupported: true,
};

export const applyPatchTool: ToolExecutor<ToolContext> = {
  descriptor: APPLY_PATCH_DESCRIPTOR,
  async execute(context, args, invocation): Promise<ToolExecution> {
    const { absPath, relPath } = toWorkspaceRelative(
      context.workspaceRoot,
      readString(args, 'path'),
    );
    await assertRealPathInside(context.workspaceRoot, absPath);
    // 写路径不可绕过：工具自身也强制校验，不依赖总线闸门
    const checkpointId = readOptionalString(args, 'checkpointId');
    if (checkpointId === undefined) {
      throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', { reason: 'checkpoint_required' });
    }
    const file = await readTextFile(absPath);
    const baselineSha256 = sha256Text(file.text);
    const expected = readOptionalString(args, 'expectedSha256');
    if (expected !== undefined && expected !== baselineSha256) {
      // 基线漂移必须先重新 propose，不允许覆盖用户/其他工具的新改动
      throw new AgentRuntimeError('ASTER-FS-CHANGED', { path: relPath });
    }
    const covered = await context.checkpoints.verify(checkpointId, context.taskId, [
      { path: relPath, baselineSha256 },
    ]);
    if (!covered) {
      throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', {
        reason: 'checkpoint_not_covering',
        checkpointId,
      });
    }
    const edits = parseEdits(args['edits']);
    const outcome = applyEdits(file.text, edits);
    const afterSha256 = sha256Text(outcome.after);
    const diffRef = diffRefOf(relPath, baselineSha256, afterSha256);

    // 默认 dry-run：未显式 dryRun=false 时只返回预览，不写盘
    if (readOptionalBoolean(args, 'dryRun') !== false && invocation.dryRun !== false) {
      return {
        result: {
          path: relPath,
          applied: false,
          preview: true,
          baselineSha256,
          afterSha256,
          diff: outcome.diff,
          ...lineSummary(file.text, outcome.after),
        },
        diffRef,
      };
    }
    await atomicWriteFile(absPath, Buffer.from(outcome.after, 'utf8'));
    const verified = await hashFileOrNull(absPath);
    if (verified !== afterSha256) {
      throw new AgentRuntimeError('ASTER-CKPT-CONFLICT', {
        reason: 'write_verify_failed',
        path: relPath,
      });
    }
    return {
      result: {
        path: relPath,
        applied: true,
        sha256: afterSha256,
        checkpointId,
        ...lineSummary(file.text, outcome.after),
      },
      diffRef,
    };
  },
};

export function applyPatchExecutor(): ToolExecutor<ToolContext> {
  return applyPatchTool;
}
