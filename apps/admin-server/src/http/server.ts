/**
 * HTTP 服务装配：单入口，所有请求都走「匹配路由 → 取会话 → 认证 → 授权 → 处理」同一条链路。
 * 没有 CORS 中间件、没有全局兜底放行：跨域与 TLS 属部署基线（本轮明确不做）。
 * 全链路异步：数据库访问一律 await，handler 返回 Promise。
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { assertDevLoginSafe, type ServerConfig } from '../config.js';
import { assertDatabaseReachable, createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { getOrg } from '../db/repository.js';
import { recordUnauthenticated } from './audit-writer.js';
import { HttpProblem } from './errors.js';
import { readJsonBody, sendJson } from './response.js';
import { API_PREFIX, assertContractAlignment, buildRoutes, matchRoute } from './router.js';
import { rootPageHandler } from './routes/auth-routes.js';
import { loadRequestSession, parseSessionCookie } from './session.js';
import type { RequestContext, RouteDef } from './types.js';

export interface RunningServer {
  readonly server: Server;
  readonly pool: Pool;
  readonly port: number;
  close(): Promise<void>;
}

async function orgIdOf(db: Pool): Promise<string> {
  return (await getOrg(db))?.orgId ?? 'org-unknown';
}

function notFound(traceId: string, res: Parameters<typeof sendJson>[0], message: string): void {
  sendJson(res, 404, { code: 'NOT_FOUND', message }, traceId);
}

async function dispatch(ctx: RequestContext, routes: readonly RouteDef[]): Promise<void> {
  const pathname = ctx.url.pathname;

  // /dev-login 与 / 同一张开发登录页：前端走 vite 代理时（/ 被控制台占用）用它取得会话
  if (pathname === '/' || pathname === '/login' || pathname === '/dev-login') {
    const result = await rootPageHandler(ctx);
    if (!result.written) sendJson(ctx.res, result.status, result.body, ctx.traceId);
    return;
  }

  if (!pathname.startsWith(`${API_PREFIX}/`) && pathname !== API_PREFIX) {
    notFound(ctx.traceId, ctx.res, `未知路径：${pathname}（契约端点前缀为 ${API_PREFIX}）`);
    return;
  }
  const inner = pathname.slice(API_PREFIX.length) || '/';
  const matched = matchRoute(routes, ctx.req.method ?? 'GET', inner);
  if (matched === null) {
    notFound(ctx.traceId, ctx.res, `契约中没有该端点：${ctx.req.method} ${inner}`);
    return;
  }
  if (matched === 'method-mismatch') {
    notFound(ctx.traceId, ctx.res, `方法不被允许：${ctx.req.method} ${inner}`);
    return;
  }

  const { route, params } = matched;
  if (route.auth && !ctx.session) {
    // 未认证也要留痕：拒绝事件进同一条审计链
    await recordUnauthenticated(
      ctx.db,
      ctx.traceId,
      `${API_PREFIX}${inner}`,
      await orgIdOf(ctx.db),
    );
    throw new HttpProblem('UNAUTHENTICATED', '需要先登录（Cookie 中无可用的 pc_admin_session）');
  }

  const requestCtx: RequestContext = {
    ...ctx,
    params,
    body: await readBodyIfNeeded(ctx, ctx.req.method ?? 'GET'),
  };
  const result = await route.handler(requestCtx);
  if (!result.written) {
    sendJson(ctx.res, result.status, result.body, ctx.traceId, result.headers ?? {});
  }
}

async function readBodyIfNeeded(ctx: RequestContext, method: string): Promise<unknown> {
  if (method !== 'POST') return {};
  try {
    return await readJsonBody(ctx.req, ctx.config.bodyLimitBytes);
  } catch {
    throw new HttpProblem('INVALID_REQUEST', '请求体必须是合法 JSON，且不超过大小上限');
  }
}

export function createRequestHandler(
  db: Pool,
  config: ServerConfig,
  routes: readonly RouteDef[],
): (req: RequestContext['req'], res: RequestContext['res']) => Promise<void> {
  return async (req, res) => {
    const traceId = randomUUID();
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const cookie = parseSessionCookie(req.headers.cookie);
      if (cookie.malformed) {
        // 只记「码值与端点」：畸形 Cookie 是客户端问题，不该打堆栈，也不该变成 5xx
        console.error(`[admin-server] invalid-cookie traceId=${traceId} path=${url.pathname}`);
      }
      const session =
        cookie.sid === null
          ? null
          : await loadRequestSession(db, cookie.sid, new Date().toISOString());
      const base: RequestContext = {
        req,
        res,
        db,
        config,
        traceId,
        url,
        params: {},
        session,
        body: {},
      };
      await dispatch(base, routes);
    } catch (error) {
      const problem =
        error instanceof HttpProblem
          ? error
          : new HttpProblem('SERVICE_BUSY', `服务内部错误（traceId ${traceId}）`);
      if (!(error instanceof HttpProblem)) console.error(`[admin-server] ${traceId}`, error);
      if (!res.headersSent) sendJson(res, problem.status, problem.toBody(), traceId);
      else res.end();
    }
  };
}

/**
 * 启动顺序：配置校验 → 建池 → 探活 → 迁移 → 监听。
 * 任何一步失败都向上抛，由 main 打印原因并 exit(1)；不会带着「没有数据库」继续服务。
 */
export async function startAdminServer(
  config: ServerConfig,
  existingPool?: Pool,
): Promise<RunningServer> {
  // 启动前置校验：生产态开启开发登录、或白名单为空，直接失败而不是「启动后禁用」
  assertDevLoginSafe(config);
  const routes = buildRoutes();
  assertContractAlignment(routes);
  const pool = existingPool ?? createPool(config.database);
  try {
    await assertDatabaseReachable(pool);
    await runMigrations(pool);
  } catch (error) {
    if (existingPool === undefined) await pool.end();
    throw error;
  }
  const server = createServer(createRequestHandler(pool, config, routes));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    pool,
    port,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (existingPool === undefined) await pool.end();
    },
  };
}
