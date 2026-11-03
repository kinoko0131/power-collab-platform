/**
 * workspace-fs 结果 → IPC 失败的统一映射（K1）。
 *
 * 库返回的是 `FsResult` 信封，不能直接抛给 router；这里把库错误码还原成
 * 已登记的 AppError，并按通道做最小必要的码位映射（例如 workspace.open 仍保留
 * 契约里的过渡码 ASTER-FS-NOT-DIRECTORY）。任何未知错误都不吞掉原因，details
 * 只带标量与库给出的安全 details。
 *
 * 作者：Sam（@sam）
 */
import { createAppError, type AppError, type ErrorCode } from '@aster/contracts';
import type { FsResult, WorkspaceFsError, WorkspaceFsErrorCode } from '@aster/workspace-fs';

export type FsErrorOverrides = Partial<Record<WorkspaceFsErrorCode, ErrorCode>>;

function toAppError(
  error: WorkspaceFsError,
  traceId: string,
  channel: string,
  overrides: FsErrorOverrides,
): AppError {
  const code: ErrorCode = overrides[error.code] ?? error.code;
  return createAppError(code, traceId, {
    channel,
    // 保留库原始码，避免映射后丢失可诊断信息
    reason: error.code,
    ...error.details,
  });
}

/** 断言库调用成功；失败时抛出可被 router 序列化的 AppError。 */
export function assertFsOk<T>(
  result: FsResult<T>,
  traceId: string,
  channel: string,
  overrides: FsErrorOverrides = {},
): T {
  if (result.ok) {
    return result.value;
  }
  throw toAppError(result.error, traceId, channel, overrides);
}

/** 仅供需要自定义失败分支的调用方（如保存冲突）复用的错误构造。 */
export function fsResultError(
  error: WorkspaceFsError,
  traceId: string,
  channel: string,
  overrides: FsErrorOverrides = {},
): AppError {
  return toAppError(error, traceId, channel, overrides);
}
