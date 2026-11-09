/**
 * 应用装配：路由表 + 依赖注入。
 *
 * 作者：Sam（@sam）
 */
import type { Server } from 'node:http';
import { systemClock, type Clock } from './clock.js';
import type { GatewayConfig } from './config.js';
import type { DbPool } from './db.js';
import { createLogger, type Logger } from './logger.js';
import { createDingtalkProvider, type DingtalkProvider } from './idp/dingtalk.js';
import { LIMITS } from './config.js';
import {
  createHttpServer,
  startHttpServer,
  stopHttpServer,
  type GatewayContext,
  type Route,
} from './http.js';
import { sendJson } from './http.js';
import {
  deviceCodeHandler,
  deviceTokenHandler,
  dingtalkCallbackHandler,
  verifyConfirmHandler,
  verifyDenyHandler,
  verifyPageHandler,
  verifyProceedHandler,
} from './routes/device.js';
import { logoutHandler, refreshHandler, sessionHandler } from './routes/session.js';
import { marketPluginsHandler, marketSkillsHandler, orgSyncHandler } from './routes/catalog.js';

export interface GatewayApp {
  readonly server: Server;
  readonly ctx: GatewayContext;
  listen(port: number): Promise<number>;
  close(): Promise<void>;
}

export interface AppOptions {
  readonly clock?: Clock;
  readonly logger?: Logger;
  readonly provider?: DingtalkProvider;
}

const ROUTES: readonly Route[] = [
  {
    method: 'GET',
    path: '/healthz',
    handler: async (ctx, _req, res) =>
      sendJson(res, 200, { ok: true, mode: ctx.config.dingtalk.mode }),
  },
  { method: 'POST', path: '/auth/device/code', handler: deviceCodeHandler },
  { method: 'POST', path: '/auth/device/token', handler: deviceTokenHandler },
  { method: 'GET', path: '/auth/device/verify', handler: verifyPageHandler },
  { method: 'POST', path: '/auth/device/verify/confirm', handler: verifyConfirmHandler },
  // 确认后的同源跳转端点：跨源 302 只能由它发起，不能挂在表单提交链上（CSP form-action 'self'）
  { method: 'GET', path: '/auth/device/verify/proceed', handler: verifyProceedHandler },
  { method: 'POST', path: '/auth/device/verify/deny', handler: verifyDenyHandler },
  { method: 'GET', path: '/auth/dingtalk/callback', handler: dingtalkCallbackHandler },
  { method: 'POST', path: '/auth/refresh', handler: refreshHandler },
  { method: 'POST', path: '/auth/logout', handler: logoutHandler },
  { method: 'GET', path: '/auth/session', handler: sessionHandler },
  { method: 'GET', path: '/org/sync/full', handler: orgSyncHandler },
  { method: 'GET', path: '/market/plugins', handler: marketPluginsHandler },
  { method: 'GET', path: '/market/skills', handler: marketSkillsHandler },
];

export function buildGateway(
  config: GatewayConfig,
  pool: DbPool,
  options: AppOptions = {},
): GatewayApp {
  const ctx: GatewayContext = {
    config,
    pool,
    clock: options.clock ?? systemClock,
    logger: options.logger ?? createLogger(),
    provider: options.provider ?? createDingtalkProvider(config.dingtalk, LIMITS.upstreamTimeoutMs),
  };
  const server = createHttpServer(ROUTES, ctx);
  return {
    server,
    ctx,
    listen: (port) => startHttpServer(server, config.host, port),
    close: () => stopHttpServer(server),
  };
}
