/**
 * 极薄的 SQL 辅助层。
 * `node:sqlite` 的 `all()` 返回 `unknown[]`，这里集中做一次边界断言，
 * 避免调用点各自 `as` 造成不可追踪的类型逃逸。
 * 作者：Sam（@sam）
 */
import type { DatabaseSync } from 'node:sqlite';

export type SqlParam = string | number | null;

export function queryAll<T>(db: DatabaseSync, sql: string, params: readonly SqlParam[] = []): T[] {
  const statement = db.prepare(sql);
  return statement.all(...params) as unknown as T[];
}

export function queryOne<T>(
  db: DatabaseSync,
  sql: string,
  params: readonly SqlParam[] = [],
): T | null {
  const statement = db.prepare(sql);
  return (statement.get(...params) as unknown as T | undefined) ?? null;
}

export function execute(db: DatabaseSync, sql: string, params: readonly SqlParam[] = []): void {
  db.prepare(sql).run(...params);
}

/** 解析落库的 JSON 文本列；损坏时回退为空数组，避免单行脏数据打挂整个列表 */
export function parseJsonArray<T>(text: string): T[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}
