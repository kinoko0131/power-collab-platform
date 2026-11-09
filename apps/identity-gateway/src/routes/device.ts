/**
 * 设备码登录相关端点（客户端 + 浏览器侧）。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import type { ServerResponse } from 'node:http';
import { LIMITS } from '../config.js';
import {
  pollDevice,
  createDeviceTransaction,
  findByUserCode,
  registerVerifyAttempt,
  markDenied,
  markAuthorized,
  consumeOAuthState,
} from '../devices.js';
import {
  AUTH_EXPIRED,
  AUTH_INVALID_REQUEST,
  AUTH_ORG_DENIED,
  AUTH_VERIFY_FAILED,
  GatewayError,
} from '../errors.js';
import type { GatewayContext, RouteHandler } from '../http.js';
import { readBody, redirect, sendHtml, sendJson } from '../http.js';
import { findMemberByUnionId, resolveIdentity, syncOrgSnapshot } from '../org.js';
import { createSession } from '../sessions.js';
import { issueAccessToken } from '../tokens.js';
import {
  renderCallbackSuccess,
  renderConfirmPage,
  renderProceedPage,
  renderStatusPage,
  renderVerifyForm,
} from '../pages.js';
import { consumeRateLimit } from '../rate-limit.js';

const codeRequestSchema = z.object({
  deviceId: z.string().min(1).max(128),
  deviceName: z.string().min(1).max(64),
  appVersion: z.string().max(32).optional(),
});

const tokenRequestSchema = z.object({ deviceCode: z.string().min(8).max(256) });

function parse<T>(schema: z.ZodType<T>, body: Record<string, unknown>): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new GatewayError(AUTH_INVALID_REQUEST, '请求参数非法', 400, false, {
      fields: parsed.error.issues.map((issue) => issue.path.join('.') || '(root)'),
    });
  }
  return parsed.data;
}

export const deviceCodeHandler: RouteHandler = async (ctx, req, res, meta) => {
  await consumeRateLimit(ctx.pool, {
    bucket: `device-code:${meta.ip}`,
    limit: LIMITS.deviceCodePerMinute,
    windowMs: 60_000,
    now: ctx.clock.now(),
  });
  const body = parse(codeRequestSchema, await readBody(req, LIMITS.bodyLimitBytes));
  const created = await createDeviceTransaction(ctx.pool, {
    deviceId: body.deviceId,
    deviceName: body.deviceName,
    ...(body.appVersion === undefined ? {} : { appVersion: body.appVersion }),
    now: ctx.clock.now(),
  });
  const verificationUri = `${ctx.config.publicBaseUrl}/auth/device/verify?user_code=${encodeURIComponent(created.userCode)}`;
  const expiresIn = Math.floor((created.expiresAt.getTime() - ctx.clock.now().getTime()) / 1000);
  sendJson(res, 200, {
    // 客户端既有实现使用 camelCase（apps/desktop gateway-client）
    deviceCode: created.deviceCode,
    userCode: created.userCode,
    verificationUri,
    expiresIn,
    interval: created.intervalSec,
    // 契约文档别名：保持一致语义，避免文档与实现两套形状
    device_code: created.deviceCode,
    user_code: created.userCode,
    verification_uri: verificationUri,
    expires_in: expiresIn,
  });
};

function sendPoll(res: ServerResponse, status: string, extra: Record<string, unknown> = {}): void {
  sendJson(res, 200, { status, ...extra });
}

export const deviceTokenHandler: RouteHandler = async (ctx, req, res, meta) => {
  const body = parse(tokenRequestSchema, await readBody(req, LIMITS.bodyLimitBytes));
  let polled;
  try {
    polled = await pollDevice(ctx.pool, body.deviceCode, ctx.clock.now());
  } catch (error) {
    if (error instanceof GatewayError && error.details?.['status'] === 'slow_down') {
      sendJson(res, 429, {
        status: 'slow_down',
        error: 'slow_down',
        interval: error.details['interval'],
        code: error.code,
        message: error.message,
        traceId: meta.traceId,
      });
      return;
    }
    throw error;
  }
  if (
    polled.status !== 'authorized' ||
    polled.identity === undefined ||
    polled.deviceId === undefined
  ) {
    sendPoll(res, polled.status, { interval: polled.intervalSec });
    return;
  }
  const identity = polled.identity;
  const session = await createSession(ctx.pool, identity, polled.deviceId, ctx.clock.now());
  const access = issueAccessToken({
    sessionId: session.sessionId,
    userId: identity.user.userId,
    orgId: identity.orgId,
    deviceId: polled.deviceId,
    now: ctx.clock.now(),
    ttlSec: LIMITS.accessTokenTtlSec,
    signingKey: ctx.config.signingKey,
  });
  sendJson(res, 200, {
    status: 'authorized',
    // 服务端会话主键随授权一并下发（/auth/refresh 与 /auth/session 同口径）：
    // 桌面端应以此为主会话标识，替代本地随机 sess-*，使「同一会话」两侧可对齐（E1-05 缺口）
    sessionId: session.sessionId,
    tokens: {
      accessToken: access.token,
      refreshToken: session.refreshToken,
      expiresInSec: LIMITS.accessTokenTtlSec,
      corpId: identity.orgId,
    },
    user: identity.user,
    orgId: identity.orgId,
    orgName: identity.orgName,
    deptId: identity.deptId,
    deptPath: identity.deptPath,
    roles: identity.roles,
    clearance: identity.clearance,
  });
};

export const verifyPageHandler: RouteHandler = async (ctx, req, res, meta) => {
  await consumeRateLimit(ctx.pool, {
    bucket: `verify:${meta.ip}`,
    limit: LIMITS.verifyPerTenMinutes,
    windowMs: 10 * 60_000,
    now: ctx.clock.now(),
  });
  const raw = meta.query.get('user_code');
  if (raw === null || raw.trim() === '') {
    sendHtml(res, 200, renderVerifyForm());
    return;
  }
  try {
    const target = await findByUserCode(ctx.pool, raw, ctx.clock.now());
    await registerVerifyAttempt(ctx.pool, target.transactionId);
    if (target.expired) {
      sendHtml(res, 410, renderStatusPage('核对码已过期', '请回到应用重新发起登录。'));
      return;
    }
    if (target.status !== 'pending') {
      sendHtml(res, 409, renderStatusPage('该核对码已处理', '请回到应用查看登录结果。'));
      return;
    }
    sendHtml(res, 200, renderConfirmPage(target.userCode));
  } catch (error) {
    if (error instanceof GatewayError) {
      sendHtml(res, error.status, renderStatusPage('核对码不可用', error.message));
      return;
    }
    throw error;
  }
};

async function readUserCode(
  ctx: GatewayContext,
  req: import('node:http').IncomingMessage,
): Promise<string> {
  const body = await readBody(req, LIMITS.bodyLimitBytes);
  const value = body['user_code'];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new GatewayError(AUTH_VERIFY_FAILED, '缺少核对码', 400);
  }
  return value;
}

export const verifyConfirmHandler: RouteHandler = async (ctx, req, res, meta) => {
  await consumeRateLimit(ctx.pool, {
    bucket: `verify:${meta.ip}`,
    limit: LIMITS.verifyPerTenMinutes,
    windowMs: 10 * 60_000,
    now: ctx.clock.now(),
  });
  try {
    const raw = await readUserCode(ctx, req);
    const target = await findByUserCode(ctx.pool, raw, ctx.clock.now());
    await registerVerifyAttempt(ctx.pool, target.transactionId);
    if (target.expired) {
      sendHtml(res, 410, renderStatusPage('核对码已过期', '请回到应用重新发起登录。'));
      return;
    }
    if (target.status !== 'pending') {
      sendHtml(res, 409, renderStatusPage('该核对码已处理', '请回到应用查看登录结果。'));
      return;
    }
    // 不做跨源 302：页面 CSP form-action 'self' 会拦停表单提交链中的跨源重定向
    // （E1 取证：浏览器腿 net::ERR_ABORTED）。改为同源 200 中间页，由文档自身导航续接授权腿。
    sendHtml(res, 200, renderProceedPage(target.userCode));
    return;
  } catch (error) {
    if (error instanceof GatewayError) {
      sendHtml(res, error.status, renderStatusPage('无法继续登录', error.message));
      return;
    }
    throw error;
  }
};

/**
 * 授权延续端点（GET，同源）：由跳转中间页的 meta refresh / 链接触发的**文档导航**，
 * 不属于表单提交链，因此可以合法 302 到钉钉授权端点；state/CSRF 保护不经过这里，
 * 仍由此前 /confirm 绑定的 oauthState 与回调侧 consumeOAuthState 一次性消费保证。
 * 每次进入都重新校验核对码的时效与状态，杜绝「过期码经跳转链继续授权」。
 */
export const verifyProceedHandler: RouteHandler = async (ctx, req, res, meta) => {
  await consumeRateLimit(ctx.pool, {
    bucket: `verify:${meta.ip}`,
    limit: LIMITS.verifyPerTenMinutes,
    windowMs: 10 * 60_000,
    now: ctx.clock.now(),
  });
  const raw = meta.query.get('user_code');
  if (raw === null || raw.trim() === '') {
    sendHtml(res, 400, renderStatusPage('核对码缺失', '请回到应用重新发起登录。'));
    return;
  }
  try {
    const target = await findByUserCode(ctx.pool, raw, ctx.clock.now());
    if (target.expired) {
      sendHtml(res, 410, renderStatusPage('核对码已过期', '请回到应用重新发起登录。'));
      return;
    }
    if (target.status !== 'pending') {
      sendHtml(res, 409, renderStatusPage('该核对码已处理', '请回到应用查看登录结果。'));
      return;
    }
    const authorizeUrl = ctx.provider.createAuthorizeUrl({
      state: target.oauthState,
      redirectUri: `${ctx.config.publicBaseUrl}/auth/dingtalk/callback`,
    });
    redirect(res, authorizeUrl);
  } catch (error) {
    if (error instanceof GatewayError) {
      sendHtml(res, error.status, renderStatusPage('无法继续登录', error.message));
      return;
    }
    throw error;
  }
};

export const verifyDenyHandler: RouteHandler = async (ctx, req, res) => {
  try {
    const raw = await readUserCode(ctx, req);
    const target = await findByUserCode(ctx.pool, raw, ctx.clock.now());
    await markDenied(ctx.pool, target.transactionId, ctx.clock.now());
    sendHtml(res, 200, renderStatusPage('已拒绝登录', '设备不会获得任何令牌。'));
  } catch (error) {
    if (error instanceof GatewayError) {
      sendHtml(res, error.status, renderStatusPage('无法处理请求', error.message));
      return;
    }
    throw error;
  }
};

export const dingtalkCallbackHandler: RouteHandler = async (ctx, req, res, meta) => {
  const code = meta.query.get('code');
  const state = meta.query.get('state');
  if (code === null || code === '' || state === null || state === '') {
    sendHtml(res, 400, renderStatusPage('回调参数缺失', '请回到应用重新发起登录。'));
    return;
  }
  try {
    const transaction = await consumeOAuthState(ctx.pool, state, ctx.clock.now());
    const exchanged = await ctx.provider.exchangeUserCode(code);
    const allowlist = ctx.config.dingtalk.orgAllowlist;
    if (allowlist.length > 0 && !allowlist.includes(exchanged.corpId)) {
      throw new GatewayError(AUTH_ORG_DENIED, '当前企业不在允许的组织列表中', 403);
    }
    const corpToken = await ctx.provider.fetchCorpToken();
    await syncOrgSnapshot(ctx.pool, {
      orgId: exchanged.corpId,
      orgName: ctx.config.orgName,
      corpToken,
      provider: ctx.provider,
      now: ctx.clock.now(),
    });
    const me = await ctx.provider.fetchMe(exchanged.userAccessToken);
    const member = await findMemberByUnionId(ctx.pool, exchanged.corpId, me.unionId);
    if (member === undefined) {
      throw new GatewayError(AUTH_ORG_DENIED, '当前账号未加入该组织通讯录', 403);
    }
    const identity = await resolveIdentity(ctx.pool, {
      orgId: exchanged.corpId,
      orgName: ctx.config.orgName,
      userId: member.userId,
      unionId: me.unionId,
      nick: me.nick,
    });
    const authorized = await markAuthorized(ctx.pool, transaction.id, identity, ctx.clock.now());
    if (!authorized) {
      throw new GatewayError(AUTH_EXPIRED, '登录事务已过期或已被处理', 410);
    }
    ctx.logger.info('device.authorized', { orgId: exchanged.corpId, traceId: meta.traceId });
    sendHtml(res, 200, renderCallbackSuccess());
  } catch (error) {
    if (error instanceof GatewayError) {
      ctx.logger.warn('device.authorize.failed', { code: error.code, traceId: meta.traceId });
      sendHtml(res, error.status, renderStatusPage('登录未完成', error.message));
      return;
    }
    throw error;
  }
};
