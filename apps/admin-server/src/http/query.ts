/**
 * 查询串与请求体的校验工具。
 * 所有外部输入（query、body）必须过 Zod 才能进入业务层；失败统一映射为 INVALID_REQUEST，
 * 不允许把 ZodError 直接抛到 HTTP 层（否则响应体形状会偏离契约）。
 * 作者：Sam（@sam）
 */
import type { ZodType } from 'zod';
import { HttpProblem } from './errors.js';

const NUMERIC_KEYS = new Set(['limit']);

/** 把 URLSearchParams 转成普通对象；数值型字段显式转换，避免 schema 里出现字符串数字 */
export function queryToObject(url: URL): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === '') continue;
    if (NUMERIC_KEYS.has(key)) {
      const parsed = Number.parseInt(raw, 10);
      result[key] = Number.isInteger(parsed) ? parsed : raw;
      continue;
    }
    result[key] = raw;
  }
  return result;
}

export function parseWith<T>(schema: ZodType<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join('.') || label}: ${issue.message}`)
      .join('; ');
    throw new HttpProblem('INVALID_REQUEST', `${label} 校验失败：${detail}`);
  }
  return result.data;
}
