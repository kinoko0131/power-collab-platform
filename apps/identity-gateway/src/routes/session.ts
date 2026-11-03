/**
 * 会话相关端点：刷新轮换、登出吊销、会话恢复。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { LIMITS } from '../config.js';
import { AUTH_INVALID_REQUEST, AUTH_REVOKED, GatewayError } from '../errors.js';
import { authenticate, bearerToken, sendJson } from '../http.js';
import type { RouteHandler } from '../http.js';
import { readBody } from '../http.js';
import { loadEntitlements } from '../org.js';
import {
  loadSessionByRefreshToken,
  revokeByRefreshToken,
  revokeBySessionId,
  rotateRefresh,
} from '../sessions.js';
import { issueAccessToken, verifyAccessToken } from '../tokens.js';

const refreshSchema = z.object({
  refreshToken: z.string().min(10).max(512),
  deviceId: z.string().max(128).optional(),
});

const logoutSchema = z.object({ refreshToken: z.string().min(10).max(512).optional() });

function parse<T>(schema: z.ZodType<T>, body: Record<string, unknown>): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new GatewayError(AUTH_INVALID_REQUEST, '请求参数非法', 400);
  }
  return parsed.data;
}

export const refreshHandler: RouteHandler = async (ctx, req, res) => {
  const body = parse(refreshSchema, await readBody(req, LIMITS.bodyLimitBytes));
  const rotated = await rotateRefresh(ctx.pool, body.refreshToken, body.deviceId, ctx.clock.now());
  const access = issueAccessToken({
    sessionId: rotated.sessionId,
    userId: rotated.identity.user.userId,
    orgId: rotated.identity.orgId,
    deviceId: rotated.deviceId,
    now: ctx.clock.now(),
    ttlSec: LIMITS.accessTokenTtlSec,
    signingKey: ctx.config.signingKey,
  });
  sendJson(res, 200, {
    tokens: {
      accessToken: access.token,
      refreshToken: rotated.refreshToken,
      expiresInSec: LIMITS.accessTokenTtlSec,
      corpId: rotated.identity.orgId,
    },
    sessionId: rotated.sessionId,
  });
};

export const logoutHandler: RouteHandler = async (ctx, req, res) => {
  const body = parse(logoutSchema, await readBody(req, LIMITS.bodyLimitBytes));
  const now = ctx.clock.now();
  if (body.refreshToken !== undefined) {
    await revokeByRefreshToken(ctx.pool, body.refreshToken, now);
  }
  const bearer = bearerToken(req);
  if (bearer !== undefined) {
    try {
      const payload = verifyAccessToken(bearer, ctx.config.signingKey, now);
      await revokeBySessionId(ctx.pool, payload.sid, now);
    } catch {
      // 过期/无效 access token 不能成为拒绝登出的理由；refresh token 已覆盖吊销
    }
  }
  sendJson(res, 200, { ok: true });
};

/**
 * 会话恢复：客户端在重启后用 refreshToken（`rt_` 前缀）作为 Bearer 调用本端点，
 * 服务端只读校验后返回新的 access token；refresh token 不轮换，
 * 避免恢复动作触发家族重放判定。access token（`idp1.` 前缀）仍走常规鉴权，
 * 过期/吊销分别保留 AUTH-2004 / AUTH-2008。
 */
export const sessionHandler: RouteHandler = async (ctx, req, res) => {
  const token = bearerToken(req);
  if (token === undefined) {
    throw new GatewayError(AUTH_REVOKED, '缺少会话凭证', 401);
  }
  const now = ctx.clock.now();
  const session = token.startsWith('idp1.')
    ? await authenticate(ctx, req)
    : (await loadSessionByRefreshToken(ctx.pool, token, now)).session;
  const isRefreshRestore = !token.startsWith('idp1.');
  if (session.identity.user.userId === '') {
    throw new GatewayError(AUTH_REVOKED, '会话身份缺失', 401);
  }
  const identity = session.identity;
  const entitlements = await loadEntitlements(ctx.pool, session.orgId, session.userId);
  const tokens = isRefreshRestore
    ? {
        accessToken: issueAccessToken({
          sessionId: session.id,
          userId: session.userId,
          orgId: session.orgId,
          deviceId: session.deviceId,
          now,
          ttlSec: LIMITS.accessTokenTtlSec,
          signingKey: ctx.config.signingKey,
        }).token,
        refreshToken: token,
        expiresInSec: LIMITS.accessTokenTtlSec,
        corpId: identity.orgId,
      }
    : undefined;
  sendJson(res, 200, {
    status: 'valid',
    authenticated: true,
    ...(tokens === undefined ? {} : { tokens }),
    user: identity.user,
    orgId: identity.orgId,
    orgName: identity.orgName,
    deptId: identity.deptId,
    deptPath: identity.deptPath,
    roles: identity.roles,
    clearance: identity.clearance,
    session: {
      sessionId: session.id,
      deviceId: session.deviceId,
      createdAt: session.createdAt.toISOString(),
      lastSeenAt: session.lastSeenAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
    },
    org: { orgId: identity.orgId, name: identity.orgName },
    dept: { deptId: identity.deptId, path: identity.deptPath },
    entitlements: entitlements.map((item) => item.license_key),
    serverTime: now.toISOString(),
  });
};
