/**
 * 错误归一化与分类表（spec/14 §3.1、§4.4、§7.5）。
 *
 * 这里是运行时重试决策的唯一依据：同一输入必须产出同一 errorClass，
 * 消息必须已脱敏（不得包含 URL 查询串、请求头、密钥、提示词片段）。
 *
 * 作者：Sam（@sam）
 */
import type { ErrorCode } from '@aster/contracts';
import type { ErrorClass, GatewayError, ParseContext } from './types.js';

/**
 * 归一化错误码 → 分类与建议重试。
 *
 * 错误码闭集与「可重试性」的规范来源是 `@aster/contracts` 的 `ERROR_REGISTRY`；
 * 本表是 M3 实现侧的分类映射（errorClass 由实现定义，重试性必须与契约一致）：
 * - 此处的键用 `satisfies Partial<Record<ErrorCode, …>>` 做编译期约束，未登记的码直接编译失败；
 * - `retryableHint` 必须与契约 `ERROR_REGISTRY[code].retryable` 逐项相等，且本表键集合与
 *   M3 实际抛出的码集合双向对账，由 `test/contract-alignment.test.ts` 运行时断言
 *   （spec/14 §7.5、spec/30 §2.4）。删码或改值都会让用例失败。
 *
 * 注：`ASTER-MODEL-STREAM-MALFORMED` 一律不可重试（partial 与否都一样），依据
 * `spec/14 §4.4` 与 `ADR-026`；`recoverActions` 中的 retry 仅由用户显式触发。
 */
export const MODEL_ERRORS = {
  'ASTER-MODEL-BAD-REQUEST': { errorClass: 'bad_request', retryableHint: false },
  'ASTER-MODEL-AUTH': { errorClass: 'auth', retryableHint: false },
  'ASTER-MODEL-QUOTA': { errorClass: 'quota', retryableHint: false },
  'ASTER-MODEL-RATE-LIMIT': { errorClass: 'rate_limit', retryableHint: true },
  'ASTER-MODEL-CONTEXT': { errorClass: 'context_overflow', retryableHint: false },
  'ASTER-MODEL-SERVER': { errorClass: 'server', retryableHint: true },
  'ASTER-MODEL-NETWORK': { errorClass: 'network', retryableHint: true },
  'ASTER-MODEL-TIMEOUT': { errorClass: 'timeout', retryableHint: true },
  // spec/14 §4.4、§7.3：流空闲超时或断流归 timeout；partial 与否决定运行时是否可重试
  'ASTER-MODEL-STREAM-STALLED': { errorClass: 'timeout', retryableHint: true },
  'ASTER-MODEL-CONTENT-FILTER': { errorClass: 'content_filter', retryableHint: false },
  'ASTER-MODEL-CANCELLED': { errorClass: 'cancelled', retryableHint: false },
  'ASTER-MODEL-TOOL-ARGS-INVALID': { errorClass: 'unknown', retryableHint: false },
  // spec/14 §4.4 + ADR-026：一律不可重试（partial 与否均不自动重试）
  'ASTER-MODEL-STREAM-MALFORMED': { errorClass: 'server', retryableHint: false },
  'ASTER-MODEL-UNKNOWN': { errorClass: 'unknown', retryableHint: false },
  'ASTER-MODEL-EGRESS-DENIED': { errorClass: 'unknown', retryableHint: false },
  'ASTER-MODEL-ENDPOINT-UNKNOWN': { errorClass: 'bad_request', retryableHint: false },
  'ASTER-MODEL-CASSETTE-MISS': { errorClass: 'unknown', retryableHint: false },
  'ASTER-DEP-CREDENTIAL-MISSING': { errorClass: 'auth', retryableHint: false },
} as const satisfies Partial<Record<ErrorCode, { errorClass: ErrorClass; retryableHint: boolean }>>;

export type ModelErrorCode = keyof typeof MODEL_ERRORS;

/** 分类表覆盖不到的码（如企业网关自定义码）一律保守判 unknown */
function lookup(code: string): { errorClass: ErrorClass; retryableHint: boolean } {
  if (code in MODEL_ERRORS) {
    return MODEL_ERRORS[code as ModelErrorCode];
  }
  return { errorClass: 'unknown', retryableHint: false };
}

export interface GatewayErrorInput {
  code: ModelErrorCode | string;
  message: string;
  httpStatus?: number;
  retryAfterMs?: number;
  partial?: boolean;
  receivedDeltas?: number;
  attempt?: number;
  errorClass?: ErrorClass;
}

export function createGatewayError(input: GatewayErrorInput): GatewayError {
  const base = lookup(input.code);
  const error: GatewayError = {
    code: input.code,
    errorClass: input.errorClass ?? base.errorClass,
    message: sanitizeErrorMessage(input.message),
    retryableHint: base.retryableHint,
    partial: input.partial ?? false,
    receivedDeltas: input.receivedDeltas ?? 0,
    attempt: input.attempt ?? 1,
  };
  if (input.httpStatus !== undefined) error.httpStatus = input.httpStatus;
  if (input.retryAfterMs !== undefined) error.retryAfterMs = input.retryAfterMs;
  return error;
}

export function isGatewayError(value: unknown): value is GatewayError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['code'] === 'string' &&
    typeof candidate['errorClass'] === 'string' &&
    typeof candidate['message'] === 'string' &&
    typeof candidate['partial'] === 'boolean'
  );
}

/** 由解析上下文推导 partial（不得由调用方猜测） */
export function contextError(
  code: ModelErrorCode | string,
  message: string,
  ctx?: ParseContext,
  httpStatus?: number,
): GatewayError {
  const receivedDeltas = ctx?.state.receivedDeltas ?? 0;
  const input: GatewayErrorInput = {
    code,
    message,
    partial: receivedDeltas > 0,
    receivedDeltas,
    attempt: ctx?.attempt ?? 1,
  };
  if (httpStatus !== undefined) input.httpStatus = httpStatus;
  return createGatewayError(input);
}

const CONTEXT_OVERFLOW_HINTS = [
  'context length',
  'context_length',
  'maximum context',
  'too many tokens',
  'prompt is too long',
];

function bodyMessage(body: unknown): string {
  if (typeof body !== 'object' || body === null) return '';
  const error = (body as Record<string, unknown>)['error'];
  if (typeof error !== 'object' || error === null) return '';
  const message = (error as Record<string, unknown>)['message'];
  return typeof message === 'string' ? message : '';
}

/** HTTP 状态 → 归一化错误（spec/14 §4.4）；422 需结合响应体判定上下文超限 */
export function classifyHttpStatus(
  status: number,
  body: unknown,
  ctx?: ParseContext,
  headers?: Readonly<Record<string, string>>,
): GatewayError {
  const message = bodyMessage(body);
  let code: keyof typeof MODEL_ERRORS = 'ASTER-MODEL-UNKNOWN';
  let explicitClass: ErrorClass | undefined;
  if (status === 400) code = 'ASTER-MODEL-BAD-REQUEST';
  else if (status === 401 || status === 403) code = 'ASTER-MODEL-AUTH';
  else if (status === 402) code = 'ASTER-MODEL-QUOTA';
  else if (status === 429) code = 'ASTER-MODEL-RATE-LIMIT';
  else if (status === 422) {
    const hit = CONTEXT_OVERFLOW_HINTS.some((hint) => message.toLowerCase().includes(hint));
    code = hit ? 'ASTER-MODEL-CONTEXT' : 'ASTER-MODEL-BAD-REQUEST';
  } else if (status >= 500 && status <= 599) code = 'ASTER-MODEL-SERVER';
  else if (status === 408) {
    code = 'ASTER-MODEL-TIMEOUT';
    explicitClass = 'timeout';
  } else if (status >= 400) code = 'ASTER-MODEL-BAD-REQUEST';

  const input: GatewayErrorInput = {
    code,
    message: message === '' ? `上游返回 HTTP ${status}` : message,
    httpStatus: status,
    partial: (ctx?.state.receivedDeltas ?? 0) > 0,
    receivedDeltas: ctx?.state.receivedDeltas ?? 0,
    attempt: ctx?.attempt ?? 1,
  };
  if (explicitClass !== undefined) input.errorClass = explicitClass;
  const retryAfter = parseRetryAfter(headers);
  if (retryAfter !== undefined) input.retryAfterMs = retryAfter;
  return createGatewayError(input);
}

/** 从 `Retry-After`（秒或 HTTP 日期）解析毫秒；缺失或非法时不填 */
export function parseRetryAfter(headers?: Readonly<Record<string, string>>): number | undefined {
  if (headers === undefined) return undefined;
  const raw = headers['retry-after'] ?? headers['Retry-After'];
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);

function readCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as Record<string, unknown>)['code'];
  return typeof code === 'string' ? code : undefined;
}

function readName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const name = (error as Record<string, unknown>)['name'];
  return typeof name === 'string' ? name : undefined;
}

/** 传输层异常 → 归一化错误；不允许把 400 泛化成 unknown（spec/14 §3.1 保真） */
export function classifyThrown(
  error: unknown,
  ctx?: ParseContext,
  httpStatus?: number,
): GatewayError {
  if (isGatewayError(error)) {
    return {
      ...error,
      partial: (ctx?.state.receivedDeltas ?? 0) > 0 || error.partial,
      receivedDeltas: ctx?.state.receivedDeltas ?? error.receivedDeltas,
      attempt: ctx?.attempt ?? error.attempt,
    };
  }
  const name = readName(error);
  if (name === 'AbortError') return contextError('ASTER-MODEL-CANCELLED', '调用方已取消请求', ctx);
  if (name === 'TimeoutError')
    return contextError('ASTER-MODEL-TIMEOUT', '请求超时', ctx, httpStatus);
  const code = readCode(error);
  if (code !== undefined && TIMEOUT_CODES.has(code)) {
    return contextError('ASTER-MODEL-TIMEOUT', '连接或首字节超时', ctx, httpStatus);
  }
  if (code !== undefined && NETWORK_CODES.has(code)) {
    return contextError('ASTER-MODEL-NETWORK', '网络连接失败', ctx, httpStatus);
  }
  const raw = error instanceof Error ? error.message : String(error);
  return contextError('ASTER-MODEL-UNKNOWN', raw === '' ? '未知错误' : raw, ctx, httpStatus);
}

/**
 * 脱敏：移除 URL 查询串、Bearer 值、api_key/Authorization 片段、常见密钥前缀，
 * 以及无前缀但形态为长随机串的凭证（上游回显非 `sk-` 密钥时的兜底）。
 * 保留域名与路径（诊断需要），但绝不保留查询串与凭证。
 */
export function sanitizeErrorMessage(message: string): string {
  let output = message;
  output = output.replace(/(https?:\/\/[^\s?#]+)\?\S*/gi, '$1');
  output = output.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  output = output.replace(
    /(api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|secret|password)(\s*[=:]\s*)([^&"'\s,;]+)/gi,
    '$1$2[REDACTED]',
  );
  output = output.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]');
  output = output.replace(/\b[A-Za-z0-9_-]{20,}\b/g, (token) =>
    looksLikeOpaqueSecret(token) ? '[REDACTED]' : token,
  );
  return output.slice(0, 512);
}

/** 长随机串启发式：≥20、字母+数字混合；uuid/路径/域名不误伤 */
function looksLikeOpaqueSecret(token: string): boolean {
  if (token.length < 20) return false;
  if (!/[0-9]/.test(token) || !/[A-Za-z]/.test(token)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(token)) return false;
  if (token.includes('/') || token.includes('.') || token.includes(':')) return false;
  return true;
}
