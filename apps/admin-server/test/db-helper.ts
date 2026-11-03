/**
 * 测试用真实 Postgres 夹具。
 *
 * 设计取舍：测试**不回落**任何内存态数据库（pg-mem 之类），也没保留 SQLite 分支。
 * 每次调用创建一个独立 schema（`test_xxxxxxxxxxxx`），迁移与种子都在其中完成，
 * 用例结束后 DROP SCHEMA —— 既隔离又不会污染开发库的 public。
 *
 * 连接串：`ADMIN_TEST_DATABASE_URL`，缺省指向本机开发容器（本地口令，非生产凭据）。
 * 想跑测试必须有一个真实 Postgres；没有就会在这里失败，这是有意的 fail-closed。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { runMigrations } from '../src/db/migrate.js';

/** `pg` 是 CJS 包：ESM 下只能默认导入 */
const { Pool } = pg;

const LOCAL_DEV_URL = 'postgres://power:power_dev_pw@127.0.0.1:55440/powercollab';

export function testDatabaseUrl(): string {
  const fromEnv = (process.env['ADMIN_TEST_DATABASE_URL'] ?? '').trim();
  return fromEnv.length > 0 ? fromEnv : LOCAL_DEV_URL;
}

export interface TestDatabase {
  readonly schema: string;
  readonly url: string;
  readonly pool: pg.Pool;
  /** 关掉当前池并重开一个指向同一 schema 的池（用于「重启后数据仍在」） */
  reopen(): Promise<pg.Pool>;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const url = testDatabaseUrl();
  const schema = `test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);

  const makePool = (): pg.Pool =>
    new Pool({ connectionString: url, options: `-c search_path=${schema}` });

  let current = makePool();
  await runMigrations(current);

  return {
    schema,
    url,
    get pool() {
      return current;
    },
    reopen: async () => {
      await current.end();
      current = makePool();
      return current;
    },
    drop: async () => {
      await current.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}
