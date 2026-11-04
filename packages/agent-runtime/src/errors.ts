/**
 * Agent 运行时错误码（M2）。
 *
 * 单一事实来源是 `packages/contracts` 的 `ERROR_REGISTRY`：M2 只声明自己会产出的码集合，
 * message 与 retryable 一律从契约注册表读取，不保留第二份定义，避免语义漂移。
 *
 * 作者：Sam（@sam）
 */
import { ERROR_REGISTRY, type ErrorCode } from '@aster/contracts';

export const RUNTIME_ERROR_CODES = [
  'ASTER-TASK-STATE-INVALID',
  'ASTER-TASK-QUOTA-EXCEEDED',
  'ASTER-PLAN-INVALID',
  'ASTER-PLAN-STEP-NOT-FOUND',
  'ASTER-APPROVAL-REQUIRED',
  'ASTER-APPROVAL-INVALID',
  'ASTER-APPROVAL-EXPIRED',
  'ASTER-APPROVAL-REPLAY',
  'ASTER-POLICY-DENIED',
  'ASTER-NOT-EXECUTED',
  'ASTER-CKPT-NOT-FOUND',
  'ASTER-CKPT-CORRUPT',
  'ASTER-CKPT-CONFLICT',
  'ASTER-CKPT-ROLLBACK-FAILED',
  'ASTER-FS-NOT-FOUND',
  'ASTER-FS-OUTSIDE-WORKSPACE',
  'ASTER-FS-CHANGED',
  'ASTER-FS-BINARY',
  'ASTER-FS-TOO-LARGE',
  'ASTER-FS-IS-DIRECTORY',
  'ASTER-FS-NOT-A-DIRECTORY',
  'ASTER-FS-PERMISSION',
  'ASTER-FS-ENCODING',
  'ASTER-FS-PATCH-CONFLICT',
  'ASTER-SEARCH-REGEX-INVALID',
  'ASTER-TERM-BLOCKED',
  'ASTER-TERM-ENV-NOT-ALLOWED',
  'ASTER-TERM-SPAWN-FAILED',
  'ASTER-TERM-TIMEOUT',
  'ASTER-TERM-OUTPUT-LIMIT',
  'ASTER-TODO-VERSION-CONFLICT',
  'ASTER-TODO-LIMIT',
  'ASTER-UI-NO-ACTIVE-WINDOW',
  'ASTER-ASK-EXPIRED',
  'ASTER-USER-CANCELLED',
  'ASTER-CANCELLED',
  'ASTER-TIMEOUT',
  'ASTER-MODEL-CONTEXT',
  'ASTER-MODEL-TOKEN-DRIFT',
  // P7 二期：预览端口失败必须保留原始码，不能被收敛成 ASTER-INTERNAL
  'ASTER-PREVIEW-NO-PANEL',
  'ASTER-PREVIEW-URL-REJECTED',
  'ASTER-PREVIEW-CAPTURE-FAILED',
  'ASTER-INTERNAL',
] as const satisfies readonly ErrorCode[];

export type RuntimeErrorCode = (typeof RUNTIME_ERROR_CODES)[number];

/** details 只允许标量，避免把文件内容/提示词写进错误与日志 */
export type ErrorDetails = Record<string, string | number | boolean>;

/** 运行时错误：携带规范错误码与只含标量的 details */
export class AgentRuntimeError extends Error {
  readonly code: RuntimeErrorCode;
  readonly retryable: boolean;
  readonly details: ErrorDetails;

  constructor(code: RuntimeErrorCode, details: ErrorDetails = {}) {
    const definition = ERROR_REGISTRY[code];
    super(definition.message);
    this.name = 'AgentRuntimeError';
    this.code = code;
    this.retryable = definition.retryable;
    this.details = details;
  }
}

export function isAgentRuntimeError(value: unknown): value is AgentRuntimeError {
  return value instanceof AgentRuntimeError;
}

/** 未知异常一律收敛为 ASTER-INTERNAL，禁止把原始 message 传给上层 */
export function toRuntimeError(
  error: unknown,
  fallbackDetails: ErrorDetails = {},
): AgentRuntimeError {
  if (isAgentRuntimeError(error)) {
    return error;
  }
  const name = error instanceof Error ? error.name : 'unknown';
  return new AgentRuntimeError('ASTER-INTERNAL', { ...fallbackDetails, error: name });
}

export function errorCodeOf(error: unknown): RuntimeErrorCode {
  return isAgentRuntimeError(error) ? error.code : 'ASTER-INTERNAL';
}
