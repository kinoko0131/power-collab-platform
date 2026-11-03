/**
 * Postgres 连接与迁移执行器。
 *
 * 硬约束：迁移只落在独立 schema `idp`，与 admin-server 共用实例但互不读写彼此表。
 * 启动期先 `SELECT 1` 探活，再校验/执行迁移；任何一步失败都抛错，不回落内存库。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import type { DatabaseConfig } from './config.js';
import { ConfigError } from './errors.js';

const { Pool } = pg;

export type DbPool = pg.Pool;
export type DbClient = pg.PoolClient;

export function createPool(config: DatabaseConfig): DbPool {
  return new Pool({ ...config, application_name: 'powercollab-identity-gateway' });
}

export async function assertDatabaseReachable(pool: DbPool): Promise<void> {
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    throw new ConfigError(
      'ASTER-DEP-CREDENTIAL-MISSING',
      `Postgres 不可达：${(error as Error).message}`,
    );
  }
}

interface MigrationRow {
  version: string;
  checksum: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: number;
}

/**
 * 按文件名顺序执行 migrations/*.sql。
 * 已执行版本若内容变化，直接失败（禁止静默修改历史迁移）。
 */
export async function runMigrations(pool: DbPool, migrationsDir: string): Promise<MigrationResult> {
  await pool.query('CREATE SCHEMA IF NOT EXISTS idp');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS idp.schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
  if (files.length === 0) {
    throw new ConfigError('ASTER-DEP-CONTRACT-MISMATCH', `迁移目录为空：${migrationsDir}`);
  }
  const existing = await pool.query<MigrationRow>(
    'SELECT version, checksum FROM idp.schema_migrations',
  );
  const appliedMap = new Map(existing.rows.map((row) => [row.version, row.checksum]));
  const applied: string[] = [];
  let skipped = 0;
  for (const file of files) {
    const sql = await readFile(join(migrationsDir, file), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const previous = appliedMap.get(file);
    if (previous !== undefined) {
      if (previous !== checksum) {
        throw new ConfigError('ASTER-DEP-CONTRACT-MISMATCH', `迁移内容漂移：${file}`);
      }
      skipped += 1;
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO idp.schema_migrations (version, checksum) VALUES ($1, $2)', [
        file,
        checksum,
      ]);
      await client.query('COMMIT');
      applied.push(file);
    } catch (error) {
      await client.query('ROLLBACK');
      throw new ConfigError(
        'ASTER-DEP-CONTRACT-MISMATCH',
        `迁移失败 ${file}：${(error as Error).message}`,
      );
    } finally {
      client.release();
    }
  }
  return { applied, skipped };
}
