/**
 * 进程入口。
 * 一条命令起服务：`pnpm --filter @powercollab/identity-gateway start`
 * 配置非法（缺数据库、缺签名密钥、生产 mock、缺钉钉凭证、回环回调）时拒绝启动：
 * 只打印明确原因与 exit≠0，不打印堆栈，也不回落到内存实现。
 * 作者：Sam（@sam）
 */
import { fileURLToPath } from 'node:url';
import { buildGateway } from './app.js';
import { loadConfig } from './config.js';
import { assertDatabaseReachable, createPool, runMigrations } from './db.js';
import { createLogger } from './logger.js';

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));

function describeDatabase(connection: {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
}): string {
  if (connection.connectionString !== undefined) {
    try {
      const url = new URL(connection.connectionString);
      return `postgres://${url.hostname}:${url.port === '' ? '5432' : url.port}${url.pathname}`;
    } catch {
      return 'postgres://(DATABASE_URL)';
    }
  }
  return `postgres://${connection.host ?? '?'}:${connection.port ?? '?'}/${connection.database ?? '?'}`;
}

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    const logger = config.loggerSilent ? createLogger(() => undefined) : createLogger();
    const pool = createPool(config.database);
    await assertDatabaseReachable(pool);
    const migration = await runMigrations(pool, migrationsDir);
    const app = buildGateway(config, pool, { logger });
    const port = await app.listen(config.port);

    process.stdout.write(
      [
        `identity-gateway 已启动：http://${config.host}:${port}`,
        `环境：${config.environment} / 钉钉模式：${config.dingtalk.mode}`,
        `回调地址：${config.publicBaseUrl}/auth/dingtalk/callback`,
        `Postgres：${describeDatabase(config.database)}（schema idp）`,
        `迁移：本次应用 ${migration.applied.length} 个，已存在 ${migration.skipped} 个`,
        '',
      ].join('\n'),
    );

    let closing = false;
    const shutdown = (): void => {
      if (closing) return;
      closing = true;
      app
        .close()
        .then(() => pool.end())
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[identity-gateway] 启动失败：${message}\n`);
    process.exit(1);
  }
}

await main();
