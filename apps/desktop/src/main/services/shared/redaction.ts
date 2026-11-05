/**
 * 共享脱敏模块：日志写入、诊断包生成、异常序列化三个出口统一强制脱敏。
 *
 * 单一事实来源：model-gateway 与 auth 均从此处导入，禁止各自维护规则副本。
 * 覆盖面（凭证形态）：`sk-` 前缀、`Bearer` 值、`api_key=`/`app_secret=`/`code_verifier=` 等键值、
 * URL 查询串、以及无法识别前缀但形态为长随机串的凭证。
 * 覆盖面（代码正文）：委托 `code-body-guard.ts` 剥离语句体，保留错误类型/函数名/栈帧/文件基名，
 * 使诊断包与日志满足 spec/34 §3.2 F-HLP-02「密钥/令牌/代码正文命中 0」。
 *
 * 注意：只做文本脱敏，不改结构字段名；uuid 形如 requestId、路径与域名不误伤。
 *
 * 作者：Sam（@sam）
 */
import { stripCodeBodies } from './code-body-guard.js';

export interface RedactableLogEvent {
  readonly message: string;
  readonly fields?: Readonly<Record<string, unknown>>;
}

/** 长随机串启发式：长度 ≥16、同时含字母与数字；排除 uuid 与普通路径/域名 */
function looksLikeOpaqueSecret(token: string): boolean {
  // 门槛取 16 而非 20：真实网关密钥形态（如 `sk-` 之外的自有令牌）常见 16–24 位，
  // 20 位门槛会让 `hlp02plainvalue0123456789abcdef` 这类无前缀凭证整串漏出诊断包。
  if (token.length < 16) return false;
  if (!/[0-9]/.test(token) || !/[A-Za-z]/.test(token)) return false;
  // uuid（含 requestId 常见形态）不当作密钥，避免破坏关联
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(token)) return false;
  if (token.includes('/') || token.includes('.') || token.includes(':')) return false;
  return true;
}

/** 文本级脱敏（幂等）；顺序：先剥 URL 查询串，再按凭证形态替换，最后剥离代码正文 */
export function redactText(input: string): string {
  let output = input;
  output = output.replace(/(https?:\/\/[^\s?#]+)\?\S*/giu, '$1');
  output = output.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [REDACTED]');
  // 值段两条约束：① 已是 `[REDACTED]` 时不再匹配（幂等）；② 值里不含空白、ASCII/CJK 标点与
  // 全角符号——凭证不会有这些字符，反之中文说明（`，详见 …`）会被整段吞掉，破坏诊断包可读性。
  output = output.replace(
    /((?:api[_-]?key|app[_-]?secret|authorization|access[_-]?token|refresh[_-]?token|secret|password|code[_-]?verifier)\s*[=:]\s*)(?!\[REDACTED\])("[^"]*"|'[^']*'|[^\s,;&"'()\u3000-\u303F\uFF00-\uFFEF]+)/giu,
    '$1[REDACTED]',
  );
  output = output.replace(/sk-[A-Za-z0-9_-]{8,}/gu, '[REDACTED]');
  output = output.replace(/\b[A-Za-z0-9_-]{16,}\b/gu, (token) =>
    looksLikeOpaqueSecret(token) ? '[REDACTED]' : token,
  );
  // 代码正文剥离放在凭证替换之后：此时 `api_key=[REDACTED]` 已成形，
  // 正文判定只需处理"是不是语句"，不必再区分凭证与标识符，也不会吞掉脱敏标记。
  return stripCodeBodies(output);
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
export function redactLogEvent<T extends RedactableLogEvent>(event: T): T {
  const fields =
    event.fields === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(event.fields).map(([key, value]) => [
            key,
            typeof value === 'string' ? redactText(value) : value,
          ]),
        );
  // fields 的键值类型保持不变，仅字符串值被替换
  return {
    ...event,
    message: redactText(event.message),
    ...(fields === undefined ? {} : { fields }),
  } as T;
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
