/**
 * 迁移命令：`pnpm --filter @powercollab/identity-gateway migrate`
 * 与启动期自动迁移使用同一执行器，历史迁移内容变化会直接失败。
 * 作者：Sam（@sam）
 */
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { assertDatabaseReachable, createPool, runMigrations } from './db.js';

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    const pool = createPool(config.database);
    await assertDatabaseReachable(pool);
    const result = await runMigrations(pool, migrationsDir);
    process.stdout.write(`迁移完成：应用 ${result.applied.length} 个，跳过 ${result.skipped} 个\n`);
    await pool.end();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[identity-gateway] 迁移失败：${message}\n`);
    process.exit(1);
  }
}

await main();
