/**
 * SQLite 打开与迁移。
 * 选型理由：单实例、内网、数据量在校内可接受；`node:sqlite` 是 Node 内置模块，
 * 不引入第三方依赖即可获得**真正的落盘持久化**（不是内存/JSON 文件）。
 * 换 Postgres 只需替换本文件的 open/migrate 与 repository 的 SQL 方言，路由与鉴权层不动。
 * 作者：Sam（@sam）
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * 用 createRequire 载入 `node:sqlite`（值导入）而不是 `import`：
 * Vite 5 的内置模块清单不含该实验模块，会把 `node:sqlite` 误解析成 npm 包 `sqlite`，
 * 导致单测无法加载真实 SQLite。Node 运行时下行为完全一致。
 */
const nodeSqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const DatabaseSyncCtor = nodeSqlite.DatabaseSync;

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/** 迁移只能追加：已应用版本永不重跑，历史 SQL 不得修改 */
const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial',
    sql: readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'),
  },
];

const MIGRATION_TABLE_SQL =
  'CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)';

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSyncCtor(dbPath);
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

/** 返回本次实际应用的迁移条数，便于启动日志与测试断言 */
export function migrate(db: DatabaseSync): number {
  db.exec(MIGRATION_TABLE_SQL);
  const appliedRows = db.prepare('SELECT version FROM schema_migration').all() as unknown as Array<{
    version: number;
  }>;
  const applied = new Set(appliedRows.map((row) => row.version));
  const insert = db.prepare(
    'INSERT INTO schema_migration (version, name, applied_at) VALUES (?, ?, ?)',
  );

  let count = 0;
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      insert.run(migration.version, migration.name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    count += 1;
  }
  return count;
}
