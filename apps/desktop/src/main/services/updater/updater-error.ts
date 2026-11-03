/**
 * 更新服务内部错误：携带已登记错误码，由 IPC 适配层转换成 AppError。
 * 服务层不接触 traceId，避免把链路 ID 写进业务逻辑。
 *
 * 作者：Sam（@sam）
 */
import type { ErrorCode } from '@aster/contracts';

export class UpdaterError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;

  constructor(code: ErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'UpdaterError';
    this.code = code;
    this.retryable = retryable;
  }
}

export function isUpdaterError(value: unknown): value is UpdaterError {
  return value instanceof UpdaterError;
}
