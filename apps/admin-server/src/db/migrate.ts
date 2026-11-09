/**
 * 迁移执行器：`apps/admin-server/migrations/*.sql` 按文件名升序执行。
 *
 * 纪律：
 * - 版本表 schema_migration 记录已应用版本；已应用永不重跑，历史 SQL 不得修改；
 * - 每个迁移单独事务，失败即整体回滚并抛出（不留「改了一半」的库）；
 * - 新迁移只能追加（0002_xxx.sql），文件名前缀数字即版本号。
 * 作者：Sam（@sam）
 */
import { readdirSync, readFileSync } from 'node:fs';
import type { Pool } from 'pg';

export interface MigrationFile {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const MIGRATION_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS schema_migration (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`;

const MIGRATIONS_DIR = new URL('../../migrations/', import.meta.url);

export function loadMigrations(dir: URL = MIGRATIONS_DIR): MigrationFile[] {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
  return files.map((name) => {
    const version = Number.parseInt(name.split('_')[0] ?? '', 10);
    if (!Number.isInteger(version) || version <= 0) {
      throw new Error(`迁移文件名必须以正整数版本号开头：${name}`);
    }
    return {
      version,
      name,
      sql: readFileSync(new URL(name, dir), 'utf8'),
    };
  });
}

/** 返回本次实际应用的迁移条数，便于启动日志与测试断言 */
export async function runMigrations(
  pool: Pool,
  migrations: readonly MigrationFile[] = loadMigrations(),
): Promise<number> {
  await pool.query(MIGRATION_TABLE_SQL);
  const appliedRows = await pool.query<{ version: number }>('SELECT version FROM schema_migration');
  const applied = new Set(appliedRows.rows.map((row) => row.version));

  let count = 0;
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migration (version, name, applied_at) VALUES ($1, $2, $3)',
        [migration.version, migration.name, new Date().toISOString()],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    count += 1;
  }
  return count;
}
