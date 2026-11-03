/**
 * 迁移命令入口：`pnpm --filter @powercollab/admin-server migrate`
 * 连接配置与启动完全一致（只读 env、缺失即失败），不存在「本机某个库」这一说。
 * 作者：Sam（@sam）
 */
import { loadConfig } from '../config.js';
import { runMigrations } from './migrate.js';
import { createPool } from './pool.js';

const config = loadConfig();
const pool = createPool(config.database);
try {
  const applied = await runMigrations(pool);
  process.stdout.write(`迁移完成：本次应用 ${applied} 个\n`);
} finally {
  await pool.end();
}
