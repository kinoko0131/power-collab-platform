/**
 * 令牌与会话安全测试（真实 Postgres + 进程内假钉钉）。
 *
 * 覆盖：access token 15 分钟 TTL、签名校验、refresh 轮换与家族复用检测、
 * 登出吊销、会话恢复、双实例交替轮询/刷新的状态一致性。
 *
 * 作者：Sam（@sam）
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LIMITS } from '../src/config.js';
import { createManualClock, type ManualClock } from '../src/clock.js';
import { sha256Hex } from '../src/tokens.js';
import type { DbPool } from '../src/db.js';
import {
  getFreePort,
  getTestPool,
  httpCall,
  loginViaDeviceFlow,
  makeConfig,
  resetData,
  startFakeDingtalk,
  startTestGateway,
  type LoginResult,
  type TestFake,
  type TestGateway,
} from './helpers.js';

let pool: DbPool;
let fake: TestFake;
let gatewayA: TestGateway;
let gatewayB: TestGateway;
let clock: ManualClock;

function decodeAccessToken(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
}

async function refresh(
  gateway: TestGateway,
  refreshToken: string,
): Promise<Awaited<ReturnType<typeof httpCall>>> {
  return httpCall(gateway.baseUrl, 'POST', '/auth/refresh', { json: { refreshToken } });
}

async function session(
  gateway: TestGateway,
  accessToken: string,
): Promise<Awaited<ReturnType<typeof httpCall>>> {
  return httpCall(gateway.baseUrl, 'GET', '/auth/session', { bearer: accessToken });
}

beforeAll(async () => {
  pool = await getTestPool();
  fake = await startFakeDingtalk();
  clock = createManualClock();
  const portA = await getFreePort();
  const portB = await getFreePort();
  gatewayA = await startTestGateway(
    makeConfig({ port: portA, fakeBaseUrl: fake.baseUrl }),
    pool,
    clock,
  );
  gatewayB = await startTestGateway(
    makeConfig({ port: portB, fakeBaseUrl: fake.baseUrl }),
    pool,
    clock,
  );
});

afterAll(async () => {
  await gatewayA.close();
  await gatewayB.close();
  await fake.close();
  await pool.end();
});

beforeEach(async () => {
  await resetData(pool);
  clock.set('2026-11-03T10:00:00.000Z');
});

async function login(userId = 'u-1001'): Promise<LoginResult> {
  return loginViaDeviceFlow(gatewayA.baseUrl, fake.baseUrl, userId);
}

describe('access token', () => {
  it('TTL 严格为 900 秒，会话可恢复', async () => {
    const loginResult = await login();
    const payload = decodeAccessToken(loginResult.accessToken);
    expect(Number(payload['exp']) - Number(payload['iat'])).toBe(900);

    const current = await session(gatewayA, loginResult.accessToken);
    expect(current.status).toBe(200);
    expect(current.json['authenticated']).toBe(true);
    const user = current.json['user'] as Record<string, unknown>;
    expect(user['userId']).toBe('u-1001');
    expect(user['unionId']).toBe('un-1001');
    expect(current.json['org']).toMatchObject({ orgId: 'ding-demo-corp', name: '示例集团' });
  });

  it('签名被篡改的 access token 一律 401', async () => {
    const loginResult = await login();
    const parts = loginResult.accessToken.split('.');
    const forgedSignature = `${parts[2]?.slice(0, -2)}xx`;
    const tampered = `${parts[0]}.${parts[1]}.${forgedSignature}`;
    const reply = await session(gatewayA, tampered);
    expect(reply.status).toBe(401);
    expect(reply.json['code']).toBe('AUTH-2008');
  });

  it('15 分钟后 access token 过期，但 refresh 可恢复会话', async () => {
    const loginResult = await login();
    clock.advance(LIMITS.accessTokenTtlSec * 1000 + 1000);
    const expired = await session(gatewayA, loginResult.accessToken);
    expect(expired.status).toBe(401);
    expect(expired.json['code']).toBe('AUTH-2004');
    expect(expired.json['details']).toMatchObject({ reason: 'expired' });

    const rotated = await refresh(gatewayA, loginResult.refreshToken);
    expect(rotated.status).toBe(200);
    const tokens = rotated.json['tokens'] as Record<string, unknown>;
    const restored = await session(gatewayA, String(tokens['accessToken']));
    expect(restored.status).toBe(200);
    expect(restored.json['session']).toMatchObject({ deviceId: 'device-u-1001' });
  });

  it('客户端契约：GET /auth/session 接受 refreshToken，返回 tokens 与字符串 deptPath', async () => {
    const loginResult = await login();
    const restored = await httpCall(gatewayA.baseUrl, 'GET', '/auth/session', {
      bearer: loginResult.refreshToken,
    });
    expect(restored.status).toBe(200);
    expect(restored.json['status']).toBe('valid');
    const tokens = restored.json['tokens'] as Record<string, unknown>;
    expect(tokens['refreshToken']).toBe(loginResult.refreshToken);
    expect(tokens['expiresInSec']).toBe(900);
    expect(typeof tokens['accessToken']).toBe('string');
    expect(restored.json['deptPath']).toBe('示例集团/研发部');
    expect(restored.json['user']).toMatchObject({
      userId: 'u-1001',
      status: 'active',
      deptIds: [7],
    });

    // 恢复签发的新 access token 立即可用，且原 refresh token 未被轮换
    const withNewAccess = await session(gatewayA, String(tokens['accessToken']));
    expect(withNewAccess.status).toBe(200);
    const rotated = await refresh(gatewayA, loginResult.refreshToken);
    expect(rotated.status).toBe(200);
  });

  it('refresh token 会话恢复在没有凭证时区分“不可达”与“无效”：无效返回 401', async () => {
    const restored = await httpCall(gatewayA.baseUrl, 'GET', '/auth/session', {
      bearer: 'rt_not_a_real_token',
    });
    expect(restored.status).toBe(401);
    expect(restored.json['code']).toBe('AUTH-2008');
  });
});

describe('refresh 轮换与家族复用检测', () => {
  it('轮换后旧 token 标记 retired，新 token 可用', async () => {
    const loginResult = await login();
    const rotated = await refresh(gatewayA, loginResult.refreshToken);
    expect(rotated.status).toBe(200);
    const tokens = rotated.json['tokens'] as Record<string, unknown>;
    expect(tokens['accessToken']).not.toBe(loginResult.accessToken);
    expect(tokens['refreshToken']).not.toBe(loginResult.refreshToken);
    expect(tokens['expiresInSec']).toBe(900);

    const rows = await pool.query<{ generation: number; retired_at: Date | null }>(
      'SELECT generation, retired_at FROM idp.refresh_tokens ORDER BY generation',
    );
    expect(rows.rows.map((row) => row.generation)).toEqual([1, 2]);
    expect(rows.rows[0]?.retired_at).not.toBeNull();
    expect(rows.rows[1]?.retired_at).toBeNull();
  });

  it('重放旧 refresh token → 整族撤销，新 refresh 与 access 同时失效', async () => {
    const loginResult = await login();
    const rotated = await refresh(gatewayA, loginResult.refreshToken);
    const newTokens = rotated.json['tokens'] as Record<string, unknown>;

    const replay = await refresh(gatewayA, loginResult.refreshToken);
    expect(replay.status).toBe(401);
    expect(replay.json['code']).toBe('AUTH-2008');
    expect(replay.json['details']).toMatchObject({ reason: 'refresh-replay' });

    const afterReplay = await refresh(gatewayA, String(newTokens['refreshToken']));
    expect(afterReplay.status).toBe(401);
    const oldAccess = await session(gatewayA, loginResult.accessToken);
    expect(oldAccess.status).toBe(401);

    const family = await pool.query<{ revoked_at: Date | null; revoked_reason: string | null }>(
      'SELECT revoked_at, revoked_reason FROM idp.refresh_families',
    );
    expect(family.rows[0]?.revoked_reason).toBe('refresh-replay');
    const sessionRow = await pool.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM idp.sessions',
    );
    expect(sessionRow.rows[0]?.revoked_at).not.toBeNull();
  });

  it('refresh token 只以 SHA-256 入库', async () => {
    const loginResult = await login();
    const rows = await pool.query('SELECT * FROM idp.refresh_tokens');
    const row = rows.rows[0] as Record<string, unknown>;
    expect(row['token_hash']).toBe(sha256Hex(loginResult.refreshToken));
    expect(JSON.stringify(row)).not.toContain(loginResult.refreshToken);
  });
});

describe('登出吊销', () => {
  it('登出后会话与 refresh 立即失效，且重复登出幂等', async () => {
    const loginResult = await login();
    const logout = await httpCall(gatewayA.baseUrl, 'POST', '/auth/logout', {
      json: { refreshToken: loginResult.refreshToken },
    });
    expect(logout.status).toBe(200);
    expect(logout.json['ok']).toBe(true);

    expect((await session(gatewayA, loginResult.accessToken)).status).toBe(401);
    expect((await refresh(gatewayA, loginResult.refreshToken)).status).toBe(401);

    const again = await httpCall(gatewayA.baseUrl, 'POST', '/auth/logout', {
      json: { refreshToken: loginResult.refreshToken },
    });
    expect(again.json['ok']).toBe(true);

    const rows = await pool.query<{ revoked_reason: string | null }>(
      'SELECT revoked_reason FROM idp.sessions WHERE revoked_at IS NOT NULL',
    );
    expect(rows.rows[0]?.revoked_reason).toBe('logout');
  });

  it('仅携带 access token 也能吊销会话', async () => {
    const loginResult = await login();
    const logout = await httpCall(gatewayA.baseUrl, 'POST', '/auth/logout', {
      json: {},
      bearer: loginResult.accessToken,
    });
    expect(logout.status).toBe(200);
    expect((await session(gatewayA, loginResult.accessToken)).status).toBe(401);
    expect((await refresh(gatewayA, loginResult.refreshToken)).status).toBe(401);
  });
});

describe('多实例一致性（同库两实例）', () => {
  it('交替轮询看到同一事务状态，授权只能被消费一次', async () => {
    const created = await httpCall(gatewayA.baseUrl, 'POST', '/auth/device/code', {
      json: { deviceId: 'multi-device', deviceName: '多实例设备' },
    });
    const deviceCode = String(created.json['deviceCode']);
    const userCode = String(created.json['userCode']);

    const pollB = await httpCall(gatewayB.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(pollB.json['status']).toBe('pending');

    // B 写入的 last_polled_at 被 A 看到 → 立刻触发 slow_down，证明状态共享
    const pollATooFast = await httpCall(gatewayA.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(pollATooFast.status).toBe(429);

    clock.advance(LIMITS.pollIntervalSec * 1000);
    const pollA = await httpCall(gatewayA.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(pollA.json['status']).toBe('pending');

    clock.advance(LIMITS.pollIntervalSec * 1000);
    const pollBAgain = await httpCall(gatewayB.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(pollBAgain.json['status']).toBe('pending');

    const verify = await httpCall(
      gatewayA.baseUrl,
      'GET',
      `/auth/device/verify?user_code=${userCode}`,
    );
    expect(verify.status).toBe(200);
    const confirm = await httpCall(gatewayA.baseUrl, 'POST', '/auth/device/verify/confirm', {
      form: { user_code: userCode },
    });
    expect(confirm.status).toBe(200); // 确认腿为同源 200 中间页（CSP form-action 'self' 修复）
    const proceedPath = confirm.text.match(/url=([^"'>\s]+)/u)?.[1] as string;
    const proceed = await httpCall(gatewayA.baseUrl, 'GET', proceedPath);
    const authorize = await httpCall(fake.baseUrl, 'GET', proceed.location as string);
    const callback = await httpCall(gatewayA.baseUrl, 'GET', authorize.location as string);
    expect(callback.status).toBe(200);

    clock.advance(LIMITS.pollIntervalSec * 1000);
    const authorizedOnB = await httpCall(gatewayB.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(authorizedOnB.json['status']).toBe('authorized');
    const usedOnA = await httpCall(gatewayA.baseUrl, 'POST', '/auth/device/token', {
      json: { deviceCode },
    });
    expect(usedOnA.json['status']).toBe('used');
  });

  it('在 A 轮换、到 B 重放旧 refresh 同样触发家族撤销', async () => {
    const loginResult = await login();
    const rotated = await refresh(gatewayA, loginResult.refreshToken);
    expect(rotated.status).toBe(200);
    const newTokens = rotated.json['tokens'] as Record<string, unknown>;

    const replayOnB = await refresh(gatewayB, loginResult.refreshToken);
    expect(replayOnB.status).toBe(401);
    expect(replayOnB.json['code']).toBe('AUTH-2008');

    const newOnA = await refresh(gatewayA, String(newTokens['refreshToken']));
    expect(newOnA.status).toBe(401);
  });
});
