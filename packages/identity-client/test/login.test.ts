/**
 * 登录客户端单测：PKCE 全流程、state/单次回调、审计不含令牌（spec/27 §3.1、SEC-03/04）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { DingTalkLoginClient } from '../src/login-client.js';
import { AUTH_CODES, IdentityError } from '../src/errors.js';
import { REFRESH_SECRET_REF } from '../src/types.js';
import { FakeClock, MemoryAudit, MemorySecrets, createMockIdp } from './support.js';
import type { MockIdp } from './support.js';

const LOOPBACK = 'http://127.0.0.1:4318/callback';

interface Harness {
  clock: FakeClock;
  secrets: MemorySecrets;
  audit: MemoryAudit;
  idp: MockIdp;
  client: DingTalkLoginClient;
}

function createHarness(input?: { redirectUri?: string; orgAllowed?: boolean }): Harness {
  const clock = new FakeClock();
  const secrets = new MemorySecrets();
  const audit = new MemoryAudit();
  const idp = createMockIdp({
    clock,
    ...(input?.orgAllowed !== undefined ? { orgAllowed: input.orgAllowed } : {}),
  });
  const client = new DingTalkLoginClient({
    gateway: idp,
    secrets,
    clock,
    audit,
    authorizeBase: 'https://idp.example.test/authorize',
    redirectUri: input?.redirectUri ?? LOOPBACK,
    deviceId: 'device-1',
  });
  return { clock, secrets, audit, idp, client };
}

async function confirmedCallback(harness: Harness, qrId: string, state: string): Promise<string> {
  harness.idp.confirm(qrId);
  const polled = await harness.idp.pollQr(qrId);
  if (polled.authCode === undefined) throw new Error('mock 未返回授权码');
  return `${LOOPBACK}?code=${polled.authCode}&state=${state}`;
}

function capture(promise: Promise<unknown>): Promise<IdentityError> {
  return promise.then(
    () => {
      throw new Error('预期抛出 IdentityError');
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(IdentityError);
      return error as IdentityError;
    },
  );
}

describe('钉钉扫码登录', () => {
  it('生成二维码并换取令牌：refresh 入密钥库，审计 0 令牌', async () => {
    const harness = createHarness();
    const begin = await harness.client.beginLogin();
    expect(begin.imageDataUri.startsWith('data:image/png;base64,')).toBe(true);
    expect(new URL(begin.authorizeUrl).searchParams.get('code_challenge_method')).toBe('S256');

    const callback = await confirmedCallback(harness, begin.qrId, begin.state);
    const result = await harness.client.completeLogin(callback);

    expect(result.state).toBe('ONLINE');
    expect(result.profile.userId).toBe('u-1001');
    expect(harness.secrets.has(REFRESH_SECRET_REF)).toBe(true);
    expect(harness.audit.list().map((event) => event.type)).toEqual([
      'auth.login.begin',
      'auth.login.success',
    ]);
    expect(harness.audit.toJson()).not.toMatch(/refresh-\d|access-\d|code-\d/u);
  });

  it('state 不匹配时拒绝并清空进行中的登录（AUTH-2003）', async () => {
    const harness = createHarness();
    await harness.client.beginLogin();
    const error = await capture(
      harness.client.completeLogin(`${LOOPBACK}?code=code-1&state=forged`),
    );
    expect(error.code).toBe(AUTH_CODES.VALIDATION_FAILED);
    expect(harness.client.pendingState).toBeNull();
    expect(harness.secrets.has(REFRESH_SECRET_REF)).toBe(false);
  });

  it('回调只能消费一次，重放被拒绝', async () => {
    const harness = createHarness();
    const begin = await harness.client.beginLogin();
    const callback = await confirmedCallback(harness, begin.qrId, begin.state);
    await harness.client.completeLogin(callback);
    const error = await capture(harness.client.completeLogin(callback));
    expect(error.code).toBe(AUTH_CODES.VALIDATION_FAILED);
  });

  it('非回环回调地址直接拒绝（AUTH-2001）', async () => {
    const harness = createHarness({ redirectUri: 'https://evil.example.test/callback' });
    const error = await capture(harness.client.beginLogin());
    expect(error.code).toBe(AUTH_CODES.PARAMS_INVALID);
  });

  it('用户取消登录按 AUTH-2005 处理且不写密钥', async () => {
    const harness = createHarness();
    const begin = await harness.client.beginLogin();
    const error = await capture(
      harness.client.completeLogin(`${LOOPBACK}?error=access_denied&state=${begin.state}`),
    );
    expect(error.code).toBe(AUTH_CODES.ACCESS_DENIED);
    expect(harness.secrets.has(REFRESH_SECRET_REF)).toBe(false);
  });

  it('组织不在白名单时拒绝登录（AUTH-2006）', async () => {
    const harness = createHarness({ orgAllowed: false });
    const begin = await harness.client.beginLogin();
    const callback = await confirmedCallback(harness, begin.qrId, begin.state);
    const error = await capture(harness.client.completeLogin(callback));
    expect(error.code).toBe(AUTH_CODES.ORG_NOT_ALLOWED);
    expect(harness.secrets.has(REFRESH_SECRET_REF)).toBe(false);
  });
});
