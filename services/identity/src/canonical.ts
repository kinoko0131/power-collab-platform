/**
 * 请求规范化与哈希：cassette 按 requestHash 索引（spec/30 §3.4 规则 3）。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashRequest(request: { method: string; path: string; body: unknown }): string {
  const normalized = canonicalJson({
    method: request.method,
    path: request.path,
    body: request.body ?? null,
  });
  return `sha256:${createHash('sha256').update(normalized).digest('hex')}`;
}
