/**
 * 进程入口。
 * 一条命令起服务：`pnpm --filter @powercollab/admin-server start`
 * 作者：Sam（@sam）
 */
import { loadConfig } from './config.js';
import { startAdminServer } from './http/server.js';

const config = loadConfig();
const running = await startAdminServer(config);

process.stdout.write(
  [
    `admin-server 已启动：http://${config.host}:${running.port}/api/v1`,
    `本机开发登录页：http://${config.host}:${running.port}/  （ADMIN_DEV_LOGIN=${config.devLogin ? 1 : 0}）`,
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
