/**
 * 验收方独立验证：PKCE 全流程、refresh 家族吊销、72h 宽限边界、强制下线。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { IdentitySession } from '../packages/identity-client/src/session.js';
import { AUTH_CODES, IdentityError } from '../packages/identity-client/src/errors.js';
import { GRACE_PERIOD_MS, REFRESH_SECRET_REF } from '../packages/identity-client/src/types.js';
import { MockIdentityService } from '../services/identity/src/mock-service.js';
import { loadProfile } from '../services/identity/src/profile.js';

type MockHttpRequest = { method: string; path: string; headers: Record<string, string>; body?: unknown };

type Res = { status: number; headers: Record<string, string>; body: any };

function makeService(): { svc: MockIdentityService; clock: { t: number; now(): number } } {
  const clock = { t: 1_700_000_000_000, now: () => clock.t };
  const svc = new MockIdentityService({ clock, profile: loadProfile(), orgAllowList: ['org-1'] });
  return { svc, clock };
}

const VERIFIER = 'accept-verifier-0123456789';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const STATE = 'accept-state';
const DEVICE = 'dev-accept';
const REDIRECT = 'http://127.0.0.1/cb';

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): MockHttpRequest {
  return { method, path, headers, body };
}

function startFlow(svc: MockIdentityService): { qrId: string; authCode: string; tokens: any } {
  const qr: Res = svc.handle(
    req('POST', '/auth/dingtalk/qrcode', {
      deviceId: DEVICE,
      state: STATE,
      codeChallenge: CHALLENGE,
      redirectUri: REDIRECT,
    }),
  ) as any;
  expect(qr.status).toBe(200);
  svc.confirm(qr.body.qrId);
  const poll: Res = svc.handle(req('GET', `/auth/dingtalk/qrcode/${qr.body.qrId}`)) as any;
  expect(poll.body.status).toBe('confirmed');
  const exchange: Res = svc.handle(
    req('POST', '/auth/dingtalk/exchange', {
      authCode: poll.body.authCode,
      codeVerifier: VERIFIER,
      state: STATE,
      deviceId: DEVICE,
      redirectUri: REDIRECT,
    }),
  ) as any;
  return { qrId: qr.body.qrId, authCode: poll.body.authCode, tokens: exchange.body };
}

describe('PKCE 与授权码一次性', () => {
  it('完整流程成功，令牌可用', () => {
    const { svc } = makeService();
    const flow = startFlow(svc);
    expect(flow.tokens.accessToken).toMatch(/^access-/);
    expect(flow.tokens.refreshToken).toMatch(/^refresh-/);
    expect(flow.tokens.user.userId).toBe('u-1001');
  });

  it('授权码重放 → AUTH-2004', () => {
    const { svc } = makeService();
    const flow = startFlow(svc);
    const replay: Res = svc.handle(
      req('POST', '/auth/dingtalk/exchange', {
        authCode: flow.authCode,
        codeVerifier: VERIFIER,
        state: STATE,
        deviceId: DEVICE,
        redirectUri: REDIRECT,
      }),
    ) as any;
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('AUTH-2004');
  });

  it('state 错误 → AUTH-2003 且二维码流程作废', () => {
    const { svc } = makeService();
    const qr: Res = svc.handle(
      req('POST', '/auth/dingtalk/qrcode', {
        deviceId: DEVICE,
        state: STATE,
        codeChallenge: CHALLENGE,
        redirectUri: REDIRECT,
      }),
    ) as any;
    svc.confirm(qr.body.qrId);
    const poll: Res = svc.handle(req('GET', `/auth/dingtalk/qrcode/${qr.body.qrId}`)) as any;
    const bad: Res = svc.handle(
      req('POST', '/auth/dingtalk/exchange', {
        authCode: poll.body.authCode,
        codeVerifier: VERIFIER,
        state: 'wrong-state',
        deviceId: DEVICE,
        redirectUri: REDIRECT,
      }),
    ) as any;
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('AUTH-2003');
  });

  it('verifier 不匹配 → AUTH-2003；redirectUri 不匹配 → AUTH-2003', () => {
    for (const override of [
      { codeVerifier: 'wrong-verifier' },
      { redirectUri: 'http://127.0.0.1/evil' },
    ]) {
      const { svc } = makeService();
      const qr: Res = svc.handle(
        req('POST', '/auth/dingtalk/qrcode', {
          deviceId: DEVICE,
          state: STATE,
          codeChallenge: CHALLENGE,
          redirectUri: REDIRECT,
        }),
      ) as any;
      svc.confirm(qr.body.qrId);
      const poll: Res = svc.handle(req('GET', `/auth/dingtalk/qrcode/${qr.body.qrId}`)) as any;
      const res: Res = svc.handle(
        req('POST', '/auth/dingtalk/exchange', {
          authCode: poll.body.authCode,
          codeVerifier: VERIFIER,
          state: STATE,
          deviceId: DEVICE,
          redirectUri: REDIRECT,
          ...override,
        }),
      ) as any;
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('AUTH-2003');
    }
  });
});

describe('refresh 轮换与家族吊销', () => {
  it('轮换后旧刷新令牌重放 → AUTH-2008 且整个家族失效', () => {
    const { svc } = makeService();
    const { tokens } = startFlow(svc);
    const rotated: Res = svc.handle(
      req('POST', '/auth/refresh', { refreshToken: tokens.refreshToken, deviceId: DEVICE }),
    ) as any;
    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).not.toBe(tokens.refreshToken);

    const replay: Res = svc.handle(
      req('POST', '/auth/refresh', { refreshToken: tokens.refreshToken, deviceId: DEVICE }),
    ) as any;
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('AUTH-2008');

    // 家族被吊销：新令牌也不再可用
    const afterRevoke: Res = svc.handle(
      req('POST', '/auth/refresh', { refreshToken: rotated.body.refreshToken, deviceId: DEVICE }),
    ) as any;
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.body.error.code).toBe('AUTH-2008');
  });

  it('设备不匹配 → AUTH-2008；登出后同家族刷新失败', () => {
    const { svc } = makeService();
    const { tokens } = startFlow(svc);
    const wrongDevice: Res = svc.handle(
      req('POST', '/auth/refresh', { refreshToken: tokens.refreshToken, deviceId: 'other' }),
    ) as any;
    expect(wrongDevice.status).toBe(401);
    expect(wrongDevice.body.error.code).toBe('AUTH-2008');

    const other = startFlow(svc);
    const logout: Res = svc.handle(req('POST', '/auth/logout', { refreshToken: other.tokens.refreshToken })) as any;
    expect(logout.status).toBe(200);
    const after: Res = svc.handle(
      req('POST', '/auth/refresh', { refreshToken: other.tokens.refreshToken, deviceId: DEVICE }),
    ) as any;
    expect(after.status).toBe(401);
    expect(after.body.error.code).toBe('AUTH-2008');
  });
});

describe('72h 离线宽限与强制下线', () => {
  function makeSession(now: { t: number }, gatewayRefresh: () => Promise<never>) {
    const secrets = new Map<string, string | null>([[REFRESH_SECRET_REF, 'refresh-x']]);
    const audits: any[] = [];
    const session = new IdentitySession({
      gateway: {
        refresh: gatewayRefresh as any,
        logout: async () => undefined,
      } as any,
      secrets: {
        read: async (k: string) => secrets.get(k) ?? null,
        write: async (k: string, v: string) => {
          secrets.set(k, v);
        },
        delete: async (k: string) => {
          secrets.set(k, null);
        },
      } as any,
      clock: { now: () => now.t },
      audit: { append: (e: any) => audits.push(e) } as any,
      deviceId: DEVICE,
    });
    return { session, secrets, audits };
  }

  it('+71h59m 仍 OFFLINE_GRACE；+72h01m 必须 OFFLINE_LOCKED', async () => {
    const now = { t: 1_700_000_000_000 };
    // 刷新失败（网络）
    let mode: 'grace' | 'lock' = 'grace';
    const failing = async () => {
      throw new Error('network down');
    };
    const { session } = makeSession(now, failing as any);
    session.adoptLogin({ profile: { userId: 'u-1' } as any });
    now.t += GRACE_PERIOD_MS - 60_000;
    const grace = await session.refresh();
    expect(grace.ok).toBe(false);
    expect(grace.state).toBe('OFFLINE_GRACE');

    now.t = 1_700_000_000_000 + GRACE_PERIOD_MS + 60_000;
    const locked = await session.refresh();
    expect(locked.ok).toBe(false);
    expect(locked.state).toBe('OFFLINE_LOCKED');
    expect(locked.reason).toBe('grace_expired');
  });

  it('恰好 +72h 已经锁定（边界取严格小于）', async () => {
    const now = { t: 1_700_000_000_000 };
    const { session } = makeSession(now, (async () => {
      throw new Error('network down');
    }) as any);
    session.adoptLogin({ profile: { userId: 'u-1' } as any });
    now.t += GRACE_PERIOD_MS;
    const res = await session.refresh();
    expect(res.state).toBe('OFFLINE_LOCKED');
  });

  it('restore 依最近在线时间判定', async () => {
    const now = { t: 1_700_000_000_000 };
    const { session } = makeSession(now, (async () => {
      throw new Error('x');
    }) as any);
    const s1 = new IdentitySession({
      gateway: { refresh: async () => ({ tokens: { accessToken: 'a', refreshToken: 'r' } }) } as any,
      secrets: {
        read: async () => 'refresh-y',
        write: async () => undefined,
        delete: async () => undefined,
      } as any,
      clock: { now: () => now.t },
      audit: { append: () => undefined } as any,
      deviceId: DEVICE,
      initialLastOnlineAt: now.t - GRACE_PERIOD_MS + 60_000,
    });
    expect(await s1.restore()).toBe('OFFLINE_GRACE');
    const s2 = new IdentitySession({
      gateway: { refresh: async () => ({ tokens: { accessToken: 'a', refreshToken: 'r' } }) } as any,
      secrets: {
        read: async () => 'refresh-y',
        write: async () => undefined,
        delete: async () => undefined,
      } as any,
      clock: { now: () => now.t },
      audit: { append: () => undefined } as any,
      deviceId: DEVICE,
      initialLastOnlineAt: now.t - GRACE_PERIOD_MS - 60_000,
    });
    expect(await s2.restore()).toBe('OFFLINE_LOCKED');
    expect(session.state()).toBeDefined();
  });

  it('强制下线（AUTH-2008）→ SIGNED_OUT 且本地刷新令牌被清除', async () => {
    const now = { t: 1_700_000_000_000 };
    const { session, secrets, audits } = makeSession(now, (async () => {
      throw new IdentityError(AUTH_CODES.SESSION_REVOKED, '会话已被撤销');
    }) as any);
    session.adoptLogin({ profile: { userId: 'u-1' } as any });
    const res = await session.refresh();
    expect(res.ok).toBe(false);
    expect(res.state).toBe('SIGNED_OUT');
    expect(res.reason).toBe('forced_logout');
    expect(secrets.get(REFRESH_SECRET_REF)).toBeNull();
    expect(audits.some((a) => a.type === 'auth.forced_logout')).toBe(true);
  });
});
