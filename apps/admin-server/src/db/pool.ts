/**
 * Postgres 连接池与启动期探活。
 *
 * fail-closed：连接信息只来自 env（`DATABASE_URL` 或 `PGHOST/PGDATABASE/PGUSER/...`）；
 * 缺失即启动失败，连不上也启动失败——**不回落内存库、不回落 SQLite、不静默降级**。
 * 这与 ADMIN_DEV_LOGIN 的教训同源：任何「悄悄降级」都会把安全边界变成摆设。
 * 作者：Sam（@sam）
 */
import pg from 'pg';
import type { DatabaseConfig } from '../config.js';

/** `pg` 是 CJS 包：ESM 下只能默认导入，命名导出在 Node 22 会直接报错 */
const { Pool } = pg;

/** 连接池上限：按 500–1000 人在线、单请求短事务的负载取 20，避免把 PG 的 max_connections 吃满 */
const POOL_MAX = 20;
const CONNECT_TIMEOUT_MS = 5_000;

export class DatabaseUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'DatabaseUnavailableError';
  }
}

export function createPool(config: DatabaseConfig): pg.Pool {
  const options =
    config.connectionString !== undefined && config.connectionString.length > 0
      ? { connectionString: config.connectionString }
      : {
          host: config.host,
          port: config.port,
          user: config.user,
          password: config.password,
          database: config.database,
        };
  return new Pool({
    ...options,
    max: POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
}

/** 启动期探活：失败就抛，由 main 打印原因并 exit(1)，绝不继续以「无库」状态对外服务 */
export async function assertDatabaseReachable(pool: pg.Pool): Promise<void> {
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DatabaseUnavailableError(
      `数据库连接失败：${message}（请检查 DATABASE_URL 或 PG* 配置）`,
    );
  }
}
