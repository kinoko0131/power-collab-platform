/**
 * fs.propose_patch（R1）：只读预演，产出 diff 供用户确认；不落盘。
 * 基线变化立即失败，避免用户确认的是过期内容。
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
  description: '生成补丁预览与 diff 引用，不写文件',
  sideEffects: ['fs.read'],
  risk: 'R1',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 30_000,
  maxOutputBytes: 262_144,
  pathExposure: 'workspace',
  concurrency: 'per_file',
  idempotent: true,
  dryRunSupported: true,
};

export const proposePatchTool: ToolExecutor<ToolContext> = {
  descriptor: PROPOSE_PATCH_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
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
    const edits = parseEdits(args['edits']);
    const outcome = applyEdits(file.text, edits);
    const afterSha256 = sha256Text(outcome.after);
    return {
      result: {
        path: relPath,
        baselineSha256,
        afterSha256,
        diff: outcome.diff,
        ...lineSummary(file.text, outcome.after),
        applied: false,
      },
      diffRef: diffRefOf(relPath, baselineSha256, afterSha256),
    };
  },
};

export function proposePatchExecutor(): ToolExecutor<ToolContext> {
  return proposePatchTool;
}
