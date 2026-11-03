/**
 * 进程入口。
 * 一条命令起服务：`pnpm --filter @powercollab/admin-server start`
 * 配置非法（如生产态开启开发登录）时**拒绝启动**：只打印明确原因、exit≠0，不打印堆栈。
 * 作者：Sam（@sam）
 */
import { loadConfig } from './config.js';
import { startAdminServer } from './http/server.js';

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    const running = await startAdminServer(config);

    process.stdout.write(
      [
        `admin-server 已启动：http://${config.host}:${running.port}/api/v1`,
        `部署态：${config.deployment} / 开发登录：${
          config.devLogin ? `开启（白名单 ${config.devLoginUsers.join(',')}）` : '关闭'
        }`,
        `登录入口：http://${config.host}:${running.port}/dev-login`,
        `SQLite 库文件：${config.dbPath}`,
        '',
      ].join('\n'),
    );

    let closing = false;
    const shutdown = (): void => {
      if (closing) return;
      closing = true;
      running
        .close()
        .then(() => process.exit(0))
        .catch((error: unknown) => {
          console.error('[admin-server] 关闭失败', error);
          process.exit(1);
        });
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    // 启动前置校验失败：只给原因与退出码，不泄露堆栈
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[admin-server] 启动失败：${message}\n`);
    process.exit(1);
  }
}

await main();
