/**
 * spec/30 §2.4 的依赖统一错误码（已登记在 contracts/errors.ts）。
 * 这里保留领域错误并携带码，便于上层用 createAppError 转成 IPC 信封。
 *
 * 作者：Sam（@sam）
 */
export type DependencyErrorCode =
  | 'ASTER-DEP-CREDENTIAL-MISSING'
  | 'ASTER-DEP-CONTRACT-MISMATCH'
  | 'ASTER-DEP-MODE-ILLEGAL'
  | 'ASTER-DEP-PROFILE-NOT-FOUND'
  | 'ASTER-DEP-ZEROCHANGE-VIOLATION';

export class DependencyError extends Error {
  readonly code: DependencyErrorCode;

  constructor(code: DependencyErrorCode, detail?: string) {
    super(code);
    this.name = 'DependencyError';
    this.code = code;
    if (detail !== undefined) this.cause = detail;
  }
}

export function isDependencyError(value: unknown): value is DependencyError {
  return value instanceof DependencyError;
}
