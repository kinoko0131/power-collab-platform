/**
 * 密钥不落日志/异常/诊断包：三个出口统一强制脱敏。
 *
 * 说明：M3 的 `model-gateway/redaction.ts` 尚未合入 origin/main，本文件按同一判定
 * 语义实现（前缀、键值、URL 查询串、Bearer、长随机串兜底），避免跨分支相对引用；
 * M3 合入后本文件改为从 `../model-gateway/redaction.js` 复用导出（PR 已登记）。
 *
 * 作者：Sam（@sam）
 */

export interface AuthLogEvent {
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly event: string;
  readonly message: string;
  readonly traceId?: string;
  readonly fields?: Readonly<Record<string, string | number | boolean>>;
}

export interface AuthLogger {
  log(event: AuthLogEvent): void;
}

/** 长随机串启发式：长度 ≥20、同时含字母与数字；排除 uuid 与含路径/域名分隔符的值 */
function looksLikeOpaqueSecret(token: string): boolean {
  if (token.length < 20) return false;
  if (!/[0-9]/.test(token) || !/[A-Za-z]/.test(token)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(token)) return false;
  if (token.includes('/') || token.includes('.') || token.includes(':')) return false;
  return true;
}

/** 文本级脱敏（幂等）；先剥 URL 查询串，再按凭证形态替换 */
export function redactText(input: string): string {
  let output = input;
  output = output.replace(/(https?:\/\/[^\s?#]+)\?\S*/giu, '$1');
  output = output.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [REDACTED]');
  output = output.replace(
    /((?:api[_-]?key|app[_-]?secret|authorization|access[_-]?token|refresh[_-]?token|secret|password|code[_-]?verifier)\s*[=:]\s*)("[^"]*"|'[^']*'|[^&"'\s,;]+)/giu,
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

/** 日志出口：交给采集器前强制脱敏（message 与 fields 都处理） */
export function createRedactingLogger(logger: AuthLogger): AuthLogger {
  return {
    log(event: AuthLogEvent): void {
      const fields =
        event.fields === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(event.fields).map(([key, value]) => [
                key,
                typeof value === 'string' ? redactText(value) : value,
              ]),
            );
      logger.log({
        ...event,
        message: redactText(event.message),
        ...(fields === undefined ? {} : { fields }),
      });
    },
  };
}

/** 已知密钥按原值精确替换（用于异常序列化与诊断包） */
export function redactSecrets<T>(payload: T, secrets: readonly string[]): T {
  const serialized = JSON.stringify(payload);
  let output = serialized;
  for (const secret of secrets) {
    if (secret !== '') output = output.split(secret).join('[REDACTED]');
  }
  return JSON.parse(output) as T;
}

export function containsAnySecret(payload: unknown, secrets: readonly string[]): boolean {
  const serialized = JSON.stringify(payload);
  return secrets.some((secret) => secret !== '' && serialized.includes(secret));
}
