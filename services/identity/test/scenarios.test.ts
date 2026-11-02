/**
 * C-IDP-01..07 契约用例（spec/30 §4.4、spec/27 §3–§5）。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MockIdentityService } from '../src/mock-service.js';
import { loadProfile } from '../src/profile.js';
import type { MockHttpRequest, MockHttpResponse } from '../src/types.js';

const PROFILE = loadProfile();
const REDIRECT = 'http://127.0.0.1:4318/callback';
const VERIFIER = 'svc-test-verifier-0123456789abcdefghijklmnopqrstuvwxyz';

class Clock {
  private current = 1_700_000_000_000;

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

function challenge(verifier = VERIFIER): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

interface ErrorBody {
  error: { message: string; type: string; param: string | null; code: string };
}

function errorOf(response: MockHttpResponse): ErrorBody['error'] {
  return (response.body as ErrorBody).error;
}

function qrBody(response: MockHttpResponse): { qrId: string; expiresIn: number } {
  return response.body as { qrId: string; expiresIn: number };
}

interface Flow {
  qrId: string;
  state: string;
  deviceId: string;
  verifier: string;
  authCode: string;
}

function createService(clock: Clock, orgAllowList?: string[]): MockIdentityService {
  return new MockIdentityService({
    clock,
    profile: PROFILE,
    ...(orgAllowList !== undefined ? { orgAllowList } : {}),
  });
}

function beginFlow(service: MockIdentityService, deviceId = 'device-1'): Flow {
  const state = `state-${deviceId}`;
  const response = service.handle({
    method: 'POST',
    path: '/auth/dingtalk/qrcode',
    body: { deviceId, state, redirectUri: REDIRECT, codeChallenge: challenge() },
  });
  const { qrId } = qrBody(response);
  service.confirm(qrId);
  const polled = service.handle({ method: 'GET', path: `/auth/dingtalk/qrcode/${qrId}` });
  const authCode = (polled.body as { authCode: string }).authCode;
  return { qrId, state, deviceId, verifier: VERIFIER, authCode };
}

function exchangeOf(
  flow: Flow,
  overrides: Partial<Record<'authCode' | 'state' | 'codeVerifier', string>> = {},
): MockHttpRequest {
  return {
    method: 'POST',
    path: '/auth/dingtalk/exchange',
    body: {
      authCode: overrides.authCode ?? flow.authCode,
      codeVerifier: overrides.codeVerifier ?? flow.verifier,
      state: overrides.state ?? flow.state,
      deviceId: flow.deviceId,
      redirectUri: REDIRECT,
    },
  };
}

describe('C-IDP-01 正常扫码登录', () => {
  it('换取令牌且授权码只能使用一次', () => {
    const clock = new Clock();
    const service = createService(clock);
    const flow = beginFlow(service);

    const ok = service.handle(exchangeOf(flow));
    expect(ok.status).toBe(200);
    const body = ok.body as Record<string, unknown>;
    expect(body['expiresIn']).toBe(PROFILE.accessTokenTtlSec);
    expect(body['user']).toMatchObject({ userId: 'u-1001', status: 'active' });
    expect(ok.headers['cache-control']).toBe('no-store');

    const replay = service.handle(exchangeOf(flow));
    expect(replay.status).toBe(401);
    expect(errorOf(replay).code).toBe('AUTH-2004');
  });
});

describe('C-IDP-02 参数缺失', () => {
  it('未知 qrId 返回 400 AUTH-2001 且 param 指向 qrId', () => {
    const clock = new Clock();
    const service = createService(clock);
    const response = service.handle({ method: 'GET', path: '/auth/dingtalk/qrcode/qr-404' });
    expect(response.status).toBe(400);
    expect(errorOf(response)).toMatchObject({
      code: 'AUTH-2001',
      param: 'qrId',
      type: 'invalid_request',
    });
  });
});

describe('C-IDP-03 PKCE/state 校验失败', () => {
  it('伪 state 返回 AUTH-2003 并清空二维码流程', () => {
    const clock = new Clock();
    const service = createService(clock);
    const flow = beginFlow(service);
    const forged = service.handle(exchangeOf(flow, { state: 'forged' }));
    expect(forged.status).toBe(401);
    expect(errorOf(forged).code).toBe('AUTH-2003');
    // 失败即作废，后续轮询只能看到 expired
    const polled = service.handle({ method: 'GET', path: `/auth/dingtalk/qrcode/${flow.qrId}` });
    expect((polled.body as { status: string }).status).toBe('expired');
  });

  it('verifier 与 challenge 不匹配同样拒绝', () => {
    const clock = new Clock();
    const service = createService(clock);
    const flow = beginFlow(service);
    const response = service.handle(
      exchangeOf(flow, { codeVerifier: 'wrong-verifier-0123456789abcdefghijklmnop' }),
    );
    expect(errorOf(response).code).toBe('AUTH-2003');
  });
});

describe('C-IDP-04 频率限制与设备锁定', () => {
  it('连续 5 次失败后第 6 次返回 423，锁定到期后恢复', () => {
    const clock = new Clock();
    const service = createService(clock);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = service.handle({
        method: 'POST',
        path: '/auth/dingtalk/exchange',
        body: {
          authCode: 'code-bad',
          codeVerifier: VERIFIER,
          state: 'state-4',
          deviceId: 'device-4',
          redirectUri: REDIRECT,
        },
      });
      expect(response.status).toBe(401);
      expect(errorOf(response).code).toBe('AUTH-2004');
    }
    const locked = service.handle({
      method: 'POST',
      path: '/auth/dingtalk/exchange',
      body: {
        authCode: 'code-bad',
        codeVerifier: VERIFIER,
        state: 'state-4',
        deviceId: 'device-4',
        redirectUri: REDIRECT,
      },
    });
    expect(locked.status).toBe(423);
    expect(errorOf(locked).code).toBe('AUTH-2010');
    expect(locked.headers['retry-after']).toBe(String(PROFILE.rateLimit.lockMs / 1000));

    clock.advance(PROFILE.rateLimit.lockMs);
    const flow = beginFlow(service, 'device-4');
    expect(service.handle(exchangeOf(flow)).status).toBe(200);
  });
});

describe('C-IDP-05 上游超时', () => {
  it('注入 timeout 故障返回 502 AUTH-2002', () => {
    const clock = new Clock();
    const service = createService(clock);
    const flow = beginFlow(service);
    service.injectFault({ type: 'timeout', params: { phase: 'exchange' } });
    const response = service.handle(exchangeOf(flow));
    expect(response.status).toBe(502);
    expect(errorOf(response)).toMatchObject({ code: 'AUTH-2002', type: 'server', param: null });
    // 故障只生效一次，随后可正常登录
    expect(service.handle(exchangeOf(flow)).status).toBe(200);
  });
});

describe('C-IDP-06 轮询中断后恢复', () => {
  it('disconnect 不产生半成品令牌，恢复后仅签发一次', () => {
    const clock = new Clock();
    const service = createService(clock);
    const flow = beginFlow(service);
    service.injectFault({ type: 'disconnect' });
    const dropped = service.handle({ method: 'GET', path: `/auth/dingtalk/qrcode/${flow.qrId}` });
    expect(dropped.status).toBe(0);

    const recovered = service.handle({ method: 'GET', path: `/auth/dingtalk/qrcode/${flow.qrId}` });
    expect(recovered.status).toBe(200);
    expect(service.handle(exchangeOf(flow)).status).toBe(200);
    expect(service.handle(exchangeOf(flow)).status).toBe(401);
  });
});

describe('C-IDP-07 同步计量字段缺失', () => {
  it('缺 nextCursor 返回 ORG-3001 且快照标记 stale，游标不前移', () => {
    const clock = new Clock();
    const service = createService(clock);
    service.injectFault({ type: 'usage_missing', params: { field: 'nextCursor' } });
    const failed = service.handle({ method: 'GET', path: '/org/sync/incremental?cursor=c1' });
    expect(failed.status).toBe(502);
    expect(errorOf(failed)).toMatchObject({ code: 'ORG-3001', param: 'nextCursor' });
    expect(failed.headers['x-snapshot-stale']).toBe('true');

    const recovered = service.handle({ method: 'GET', path: '/org/sync/incremental?cursor=c1' });
    expect(recovered.status).toBe(200);
    expect((recovered.body as { nextCursor: string }).nextCursor).toBe('c2');
  });

  it('未知游标返回 ORG-3002', () => {
    const service = createService(new Clock());
    const response = service.handle({ method: 'GET', path: '/org/sync/incremental?cursor=zzz' });
    expect(errorOf(response).code).toBe('ORG-3002');
  });
});

describe('refresh 轮换与重放', () => {
  it('旧 refresh 重放吊销家族，当前令牌随后也失效', () => {
    const clock = new Clock();
    const service = createService(clock);
    const flow = beginFlow(service);
    const tokens = service.handle(exchangeOf(flow)).body as { refreshToken: string };
    const first = tokens.refreshToken;

    const rotated = service.handle({
      method: 'POST',
      path: '/auth/refresh',
      body: { refreshToken: first, deviceId: flow.deviceId },
    });
    expect(rotated.status).toBe(200);
    const second = (rotated.body as { refreshToken: string }).refreshToken;
    expect(second).not.toBe(first);

    const replay = service.handle({
      method: 'POST',
      path: '/auth/refresh',
      body: { refreshToken: first, deviceId: flow.deviceId },
    });
    expect(replay.status).toBe(401);
    expect(errorOf(replay).code).toBe('AUTH-2008');

    const after = service.handle({
      method: 'POST',
      path: '/auth/refresh',
      body: { refreshToken: second, deviceId: flow.deviceId },
    });
    expect(after.status).toBe(401);
    expect(errorOf(after).code).toBe('AUTH-2008');
  });
});

describe('时钟偏差与组织白名单', () => {
  it('客户端时间偏差超阈值返回 AUTH-2011', () => {
    const clock = new Clock();
    const service = createService(clock);
    const flow = beginFlow(service);
    const skewed = service.handle({
      ...exchangeOf(flow),
      headers: { 'x-client-time': String(clock.now() + 10 * 60 * 1000) },
    });
    expect(errorOf(skewed).code).toBe('AUTH-2011');
  });

  it('组织不在白名单返回 AUTH-2006', () => {
    const clock = new Clock();
    const service = createService(clock, ['org-other']);
    const flow = beginFlow(service);
    const denied = service.handle(exchangeOf(flow));
    expect(denied.status).toBe(403);
    expect(errorOf(denied).code).toBe('AUTH-2006');
  });
});
