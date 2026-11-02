/**
 * 网关错误类型：字段与 spec/14 §3 对齐，便于 IPC 与诊断直接序列化。
 *
 * 作者：Sam（@sam）
 */
import type { GatewayErrorPort } from './types.js';
import { redactText } from './redaction.js';

export interface GatewayErrorInput {
  code: string;
  errorClass: string;
  message: string;
  retryableHint?: boolean;
  partial?: boolean;
  receivedDeltas?: number;
  attempt?: number;
  httpStatus?: number;
  retryAfterMs?: number;
}

export class GatewayError extends Error implements GatewayErrorPort {
  readonly code: string;
  readonly errorClass: string;
  readonly retryableHint: boolean;
  readonly partial: boolean;
  readonly receivedDeltas: number;
  readonly attempt: number;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;

  constructor(input: GatewayErrorInput) {
    // 异常序列化出口：即使上游回显了凭证，也不允许原样带出
    super(redactText(input.message));
    this.name = 'GatewayError';
    this.code = input.code;
    this.errorClass = input.errorClass;
    this.retryableHint = input.retryableHint ?? false;
    this.partial = input.partial ?? false;
    this.receivedDeltas = input.receivedDeltas ?? 0;
    this.attempt = input.attempt ?? 1;
    if (input.httpStatus !== undefined) this.httpStatus = input.httpStatus;
    if (input.retryAfterMs !== undefined) this.retryAfterMs = input.retryAfterMs;
  }
}

export function isGatewayError(value: unknown): value is GatewayErrorPort {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate['code'] === 'string' && typeof candidate['errorClass'] === 'string';
}
