/**
 * 密钥不落日志/诊断：仅以精确匹配替换，避免正则误伤正常文本。
 *
 * 作者：Sam（@sam）
 */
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
