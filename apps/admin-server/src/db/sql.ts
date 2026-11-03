/**
 * 极薄的 SQL 辅助层（Postgres）。
 * 迁移要点：`db.prepare().all/get/run` 的同步调用在这里统一变成 `await db.query(...)`，
 * 占位符由调用方写成 `$1..n`——本文件不做 `?` 到 `$n` 的自动替换，
 * 那会把「参数顺序错位」藏起来；每个语句必须显式对齐。
 * 作者：Sam（@sam）
 */
import type { Pool, PoolClient } from 'pg';

export type SqlParam = string | number | boolean | null;

/** 连接池或事务内的 client；仓储函数统一接收这个类型，便于在事务中复用 */
export type Queryable = Pool | PoolClient;

export async function queryAll<T>(
  db: Queryable,
  sql: string,
  params: readonly SqlParam[] = [],
): Promise<T[]> {
  const result = await db.query(sql, [...params]);
  return result.rows as T[];
}

export async function queryOne<T>(
  db: Queryable,
  sql: string,
  params: readonly SqlParam[] = [],
): Promise<T | null> {
  const result = await db.query(sql, [...params]);
  return (result.rows[0] as T | undefined) ?? null;
}

export async function execute(
  db: Queryable,
  sql: string,
  params: readonly SqlParam[] = [],
): Promise<number> {
  const result = await db.query(sql, [...params]);
  return result.rowCount ?? 0;
}

/** 事务：回调内所有查询必须 await；回调抛错则整体回滚，不留半截写入 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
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
