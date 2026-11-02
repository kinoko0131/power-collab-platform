/**
 * 密钥不落日志/诊断：三个出口（日志写入、诊断包生成、异常序列化）统一强制脱敏。
 *
 * 覆盖面：`sk-` 前缀、`Bearer` 值、`api_key=`/`authorization=` 等键值、URL 查询串、
 * 以及无法识别前缀但形态为长随机串的凭证（非 `sk-` 密钥被上游回显时的兜底）。
 *
 * 注意：只做文本脱敏，不改结构字段名；uuid 形如 requestId 不误伤。
 *
 * 作者：Sam（@sam）
 */
import type { GatewayLoggerPort, GatewayLogEvent } from './types.js';

/** 长随机串启发式：长度 ≥20、同时含字母与数字；排除 uuid 与普通路径/域名 */
function looksLikeOpaqueSecret(token: string): boolean {
  if (token.length < 20) return false;
  if (!/[0-9]/.test(token) || !/[A-Za-z]/.test(token)) return false;
  // uuid（含 requestId 常见形态）不当作密钥，避免破坏关联
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(token)) return false;
  if (token.includes('/') || token.includes('.') || token.includes(':')) return false;
  return true;
}

/** 文本级脱敏（幂等）；顺序：先剥 URL 查询串，再按凭证形态替换 */
export function redactText(input: string): string {
  let output = input;
  output = output.replace(/(https?:\/\/[^\s?#]+)\?\S*/giu, '$1');
  output = output.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [REDACTED]');
  output = output.replace(
    /((?:api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|secret|password)\s*[=:]\s*)("[^"]*"|'[^']*'|[^&"'\s,;]+)/giu,
    '$1[REDACTED]',
  );
  output = output.replace(/sk-[A-Za-z0-9_-]{8,}/gu, '[REDACTED]');
  output = output.replace(/\b[A-Za-z0-9_-]{20,}\b/gu, (token) =>
    looksLikeOpaqueSecret(token) ? '[REDACTED]' : token,
  );
  return output;
}

/** 深拷贝式脱敏：只对字符串值生效，结构与其他标量保持原样 */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item)) as T;
  if (typeof value === 'object' && value !== null) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = redactDeep(item);
    }
    return output as T;
  }
  return value;
}

/** 日志出口：事件在交给采集器前强制脱敏（message 与 fields 都处理） */
export function createRedactingLogger(logger: GatewayLoggerPort): GatewayLoggerPort {
  return {
    log(event: GatewayLogEvent): void {
      const safe: GatewayLogEvent = {
        ...event,
        message: redactText(event.message),
        ...(event.fields !== undefined
          ? {
              fields: Object.fromEntries(
                Object.entries(event.fields).map(([key, value]) => [
                  key,
                  typeof value === 'string' ? redactText(value) : value,
                ]),
              ),
            }
          : {}),
      };
      logger.log(safe);
    },
  };
}

export function redactSecrets<T>(payload: T, secrets: string[]): T {
  const serialized = JSON.stringify(payload);
  let output = serialized;
  for (const secret of secrets) {
    if (secret !== '') output = output.split(secret).join('[REDACTED]');
  }
  return JSON.parse(output) as T;
}

export function containsAnySecret(payload: unknown, secrets: string[]): boolean {
  const serialized = JSON.stringify(payload);
  return secrets.some((secret) => secret !== '' && serialized.includes(secret));
}
