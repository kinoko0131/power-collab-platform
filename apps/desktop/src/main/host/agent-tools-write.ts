/**
 * 桌面主进程工具运行时的内部写执行器（从 agent-tools.ts 拆出，AGENTS §4.4 单文件 ≤400 行）。
 *
 * 职责边界不变：fs.write_file 是「内部执行器」——不登记 schema、不进 listTools，
 * 模型侧调用在 agent-tools.ts 的 call() 入口即被拒绝；只有用户 applyDiff 之后的
 * 内部路径会走到这里，且必须携带有效 checkpoint 与基线哈希。
 * 作者：Sam（@sam）
 */
import {
  AgentRuntimeError,
  assertDescriptor,
  readOptionalBoolean,
  readOptionalString,
  readString,
  sha256Text,
  assertRealPathInside,
  toWorkspaceRelative,
  MAX_WRITE_BYTES,
  DEFAULT_MAX_READ_BYTES,
  type ToolContext,
  type ToolDescriptor,
  type ToolExecutor,
  type ToolExecution,
} from '@aster/agent-runtime';
import { saveTextFile, type WorkspaceFsErrorCode, type WorkspaceRoot } from '@aster/workspace-fs';

/** 单回合累计写入上限：超限拒绝后续写入（单文件上限见 DEFAULT_MAX_READ_BYTES） */
const MAX_TURN_WRITE_BYTES = MAX_WRITE_BYTES;

/**
 * workspace-fs 的错误码收敛到运行时错误码：
 * 只读是权限语义；DISK-FULL/INVALID-ARGS/INTERNAL 未登记进运行时集合，统一降为 INTERNAL 并保留原码。
 */
function toWriteRuntimeError(code: WorkspaceFsErrorCode, path: string): AgentRuntimeError {
  switch (code) {
    case 'ASTER-FS-READ-ONLY':
      return new AgentRuntimeError('ASTER-FS-PERMISSION', { path, reason: 'workspace_read_only' });
    case 'ASTER-FS-DISK-FULL':
    case 'ASTER-FS-INVALID-ARGS':
    case 'ASTER-FS-INTERNAL':
      return new AgentRuntimeError('ASTER-INTERNAL', {
        path,
        fsCode: code,
        reason: 'write_failed',
      });
    default:
      return new AgentRuntimeError(code, { path });
  }
}

export const WRITE_FILE_DESCRIPTOR: ToolDescriptor = {
  name: 'fs.write_file',
  domain: 'fs',
  version: '1.0.0',
  description: '在有效 checkpoint 保护下整文件原子写入或新建',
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

/** fs.write_file：补 apply_patch 不能新建文件的缺口，落盘仍是同目录临时文件 + rename */
export function createWriteFileTool(workspace: WorkspaceRoot): ToolExecutor<ToolContext> {
  let usedBytes = 0;
  const tool: ToolExecutor<ToolContext> = {
    descriptor: WRITE_FILE_DESCRIPTOR,
    async execute(context, args, invocation): Promise<ToolExecution> {
      const { absPath, relPath } = toWorkspaceRelative(
        context.workspaceRoot,
        readString(args, 'path'),
      );
      // 写路径必须做 realpath 校验，符号链接不能成为逃逸通道
      await assertRealPathInside(context.workspaceRoot, absPath);
      const rawContent = args['content'];
      if (typeof rawContent !== 'string') {
        throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'write_content_invalid' });
      }
      const bytes = Buffer.byteLength(rawContent, 'utf8');
      if (bytes > DEFAULT_MAX_READ_BYTES) {
        throw new AgentRuntimeError('ASTER-FS-TOO-LARGE', { path: relPath, bytes });
      }
      if (usedBytes + bytes > MAX_TURN_WRITE_BYTES) {
        throw new AgentRuntimeError('ASTER-FS-TOO-LARGE', {
          path: relPath,
          reason: 'turn_write_limit',
        });
      }
      const checkpointId = readOptionalString(args, 'checkpointId');
      if (checkpointId === undefined) {
        throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', { reason: 'checkpoint_required' });
      }
      const baselineSha256 = readOptionalString(args, 'expectedSha256') ?? null;
      // 工具自身再验一次 checkpoint 覆盖与基线，不依赖总线闸门
      const covered = await context.checkpoints.verify(checkpointId, context.taskId, [
        { path: relPath, baselineSha256 },
      ]);
      if (!covered) {
        throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', {
          reason: 'checkpoint_not_covering',
          checkpointId,
        });
      }
      // 默认 dry-run：只有显式 dryRun=false 才落盘（apply 路径显式传 false）
      if (readOptionalBoolean(args, 'dryRun') !== false && invocation.dryRun !== false) {
        return {
          result: {
            path: relPath,
            applied: false,
            preview: true,
            bytes,
            sha256: sha256Text(rawContent),
          },
        };
      }
      const saved = await saveTextFile({
        root: workspace,
        relativePath: relPath,
        content: rawContent,
        ...(baselineSha256 === null ? {} : { expectedSha256: baselineSha256 }),
      });
      if (!saved.ok) {
        throw toWriteRuntimeError(saved.error.code, relPath);
      }
      usedBytes += bytes;
      return {
        result: {
          path: relPath,
          applied: true,
          sha256: saved.value.sha256,
          bytes: saved.value.sizeBytes,
          created: saved.value.created,
        },
      };
    },
  };
  assertDescriptor(tool.descriptor);
  return tool;
}
