/**
 * HTTP 外壳：原生 node:http，无框架依赖。
 *
 * - 统一 no-store / nosniff / CSP，避免登录页与令牌响应被缓存；
 * - 请求体有大小上限；只接受 JSON 与 urlencoded 表单；
 * - 错误只返回稳定错误码，绝不回显堆栈或上游原始报文；
 * - 日志只记录 pathname，不记录 query（核对码在 query 中）。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Clock } from './clock.js';
import type { GatewayConfig } from './config.js';
import type { DbPool } from './db.js';
import type { Logger } from './logger.js';
import type { DingtalkProvider } from './idp/dingtalk.js';
import { AccessTokenError, verifyAccessToken } from './tokens.js';
import { AUTH_EXPIRED, AUTH_INVALID_REQUEST, AUTH_REVOKED, GatewayError } from './errors.js';
import { loadActiveSession, type SessionRecord } from './sessions.js';

export interface GatewayContext {
  readonly config: GatewayConfig;
  readonly pool: DbPool;
  readonly clock: Clock;
  readonly provider: DingtalkProvider;
  readonly logger: Logger;
}

export type RouteHandler = (
  ctx: GatewayContext,
  req: IncomingMessage,
  res: ServerResponse,
  params: { pathname: string; query: URLSearchParams; ip: string; traceId: string },
) => Promise<void>;

export interface Route {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handler: RouteHandler;
}

const SECURITY_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
  });
  res.end(html);
}

export function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { ...SECURITY_HEADERS, location });
  res.end();
}

export async function readBody(
  req: IncomingMessage,
  limitBytes: number,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limitBytes) {
      throw new GatewayError(AUTH_INVALID_REQUEST, '请求体过大', 413);
    }
    chunks.push(buffer);
  }
  if (size === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  const contentType = (req.headers['content-type'] ?? '').split(';')[0]?.trim();
  if (contentType === 'application/x-www-form-urlencoded') {
    return Object.fromEntries(new URLSearchParams(raw).entries());
  }
  if (contentType === 'application/json' || contentType === undefined) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new GatewayError(AUTH_INVALID_REQUEST, '请求体必须是 JSON 对象', 400);
      }
      return parsed as Record<string, unknown>;
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError(AUTH_INVALID_REQUEST, '请求体不是合法 JSON', 400);
    }
  }
  throw new GatewayError(AUTH_INVALID_REQUEST, '不支持的 Content-Type', 415);
}

export function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice('Bearer '.length).trim();
  return token === '' ? undefined : token;
}

/**
 * access token 校验 = 签名/过期校验 + 会话吊销状态校验 + 身份字段绑定校验。
 */
export async function authenticate(
  ctx: GatewayContext,
  req: IncomingMessage,
): Promise<SessionRecord> {
  const token = bearerToken(req);
  if (token === undefined) {
    throw new GatewayError(AUTH_REVOKED, '缺少 access token', 401);
  }
  let payload;
  try {
    payload = verifyAccessToken(token, ctx.config.signingKey, ctx.clock.now());
  } catch (error) {
    if (error instanceof AccessTokenError && error.reason === 'expired') {
      throw new GatewayError(AUTH_EXPIRED, 'access token 已过期', 401, false, {
        reason: 'expired',
      });
    }
    throw new GatewayError(AUTH_REVOKED, 'access token 无效', 401);
  }
  const session = await loadActiveSession(ctx.pool, payload.sid, ctx.clock.now());
  if (
    session.userId !== payload.uid ||
    session.orgId !== payload.oid ||
    session.deviceId !== payload.dev
  ) {
    throw new GatewayError(AUTH_REVOKED, 'access token 与会话不匹配', 401);
  }
  return session;
}

async function dispatch(
  routes: readonly Route[],
  ctx: GatewayContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const traceId = randomUUID();
  const url = new URL(req.url ?? '/', 'http://gateway.local');
  const ip = req.socket.remoteAddress ?? 'unknown';
  const route = routes.find((item) => item.method === req.method && item.path === url.pathname);
  const startedAt = Date.now();
  if (route === undefined) {
    sendJson(res, 404, { code: AUTH_INVALID_REQUEST, message: '端点不存在', traceId });
    return;
  }
  try {
    await route.handler(ctx, req, res, {
      pathname: url.pathname,
      query: url.searchParams,
      ip,
      traceId,
    });
    ctx.logger.info('http.request', {
      method: req.method,
      path: url.pathname,
      status: res.statusCode,
      ms: Date.now() - startedAt,
      traceId,
    });
  } catch (error) {
    if (error instanceof GatewayError) {
      ctx.logger.warn('http.error', {
        path: url.pathname,
        code: error.code,
        status: error.status,
        traceId,
      });
      sendJson(res, error.status, error.toBody(traceId));
      return;
    }
    ctx.logger.error('http.error', {
      path: url.pathname,
      code: 'INTERNAL',
      status: 500,
      traceId,
    });
    sendJson(res, 500, { code: 'INTERNAL', message: '网关内部错误', retryable: false, traceId });
  }
}

export function createHttpServer(routes: readonly Route[], ctx: GatewayContext): Server {
  return createServer((req, res) => {
    void dispatch(routes, ctx, req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { code: 'INTERNAL', message: '网关内部错误' });
      else res.end();
    });
  });
}

export async function startHttpServer(server: Server, host: string, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('HTTP 服务未获得端口');
  }
  return address.port;
}

export async function stopHttpServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}
