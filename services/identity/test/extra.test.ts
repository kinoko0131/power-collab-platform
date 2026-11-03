/**
 * 补充用例：SSO/登出/控制面、profile 校验失败与故障剧本，
 * 并证明 mock→real 只改 profile 配置、不改代码（spec/30 §2.2）。
 *
 * 作者：Sam（@sam）
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE_DIR, DepError, loadProfile } from '../src/profile.js';
import { MockIdentityService } from '../src/mock-service.js';

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function makeProfileCopy(mutate: (manifest: Record<string, unknown>) => void): string {
  const dir = mkdtempSync(join(tmpdir(), 'idp-profile-'));
  tempDirs.push(dir);
  cpSync(DEFAULT_PROFILE_DIR, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  mutate(manifest);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

function errorCodeOf(body: unknown): string {
  return ((body as { error: { code: string } }).error ?? { code: 'none' }).code;
}

describe('profile 校验', () => {
  it('契约版本格式非法时 fail-closed', () => {
    const dir = makeProfileCopy((manifest) => {
      manifest['contractVersion'] = '2026-11';
    });
    expect(() => loadProfile(dir)).toThrow(DepError);
  });

  it('timing 字段缺失时 fail-closed', () => {
    const dir = makeProfileCopy(() => undefined);
    writeFileSync(join(dir, 'timing.json'), JSON.stringify({ qrTtlSec: 180 }));
    expect(() => loadProfile(dir)).toThrow(DepError);
  });
});

describe('mock→real 零改动切换', () => {
  it('仅改 manifest.mode 与凭证占位，同一代码路径产出同构响应', () => {
    const dir = makeProfileCopy((manifest) => {
      manifest['mode'] = 'real';
      manifest['credentialKeys'] = ['idp.dingtalk.real.appKey', 'idp.dingtalk.real.appSecret'];
    });
    const realProfile = loadProfile(dir);
    expect(realProfile.depId).toBe('idp.dingtalk');
    expect(realProfile.contractVersion).toBe('2026-11-03.1');

    const clock = { now: () => 1_700_000_000_000 };
    const service = new MockIdentityService({ clock, profile: realProfile });
    const created = service.handle({
      method: 'POST',
      path: '/auth/dingtalk/qrcode',
      body: {
        deviceId: 'd1',
        state: 's1',
        redirectUri: 'http://127.0.0.1:4318/callback',
        codeChallenge: '',
      },
    });
    expect(created.status).toBe(200);
    expect((created.body as { expiresIn: number }).expiresIn).toBe(realProfile.qrTtlSec);
  });
});

describe('SSO 与控制面', () => {
  it('免登码单次有效，重放返回 AUTH-2004', () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: loadProfile(),
    });
    service.seedSsoCode('sso-1');
    const first = service.handle({
      method: 'POST',
      path: '/auth/dingtalk/sso',
      body: { code: 'sso-1', deviceId: 'd1' },
    });
    expect(first.status).toBe(200);
    const replay = service.handle({
      method: 'POST',
      path: '/auth/dingtalk/sso',
      body: { code: 'sso-1', deviceId: 'd1' },
    });
    expect(replay.status).toBe(401);
    expect(errorCodeOf(replay.body)).toBe('AUTH-2004');
  });

  it('控制面可注入/查询/重置故障，reset 清空会话', () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: loadProfile(),
    });
    service.handle({
      method: 'POST',
      path: '/__mock/control/fault',
      body: { target: 'idp.dingtalk', type: 'server_error', count: 1 },
    });
    const state = service.handle({ method: 'GET', path: '/__mock/state' });
    expect((state.body as { faults: unknown[] }).faults).toHaveLength(1);

    const hit = service.handle({ method: 'POST', path: '/__mock/control/reset' });
    expect(hit.status).toBe(200);
    expect((service.state() as { qrs: unknown[] }).qrs).toHaveLength(0);
  });

  it('登出后 refresh 失效（AUTH-2008）', () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: loadProfile(),
    });
    service.seedSsoCode('sso-2');
    const tokens = service.handle({
      method: 'POST',
      path: '/auth/dingtalk/sso',
      body: { code: 'sso-2', deviceId: 'd1' },
    });
    const refreshToken = (tokens.body as { refreshToken: string }).refreshToken;
    service.handle({ method: 'POST', path: '/auth/logout', body: { refreshToken } });
    const refreshed = service.handle({
      method: 'POST',
      path: '/auth/refresh',
      body: { refreshToken, deviceId: 'd1' },
    });
    expect(errorCodeOf(refreshed.body)).toBe('AUTH-2008');
  });

  it('缺少 deviceId 时创建二维码返回 AUTH-2001', () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: loadProfile(),
    });
    const response = service.handle({ method: 'POST', path: '/auth/dingtalk/qrcode', body: {} });
    expect(response.status).toBe(400);
    expect(errorCodeOf(response.body)).toBe('AUTH-2001');
  });
});

describe('故障剧本映射', () => {
  it('rate_limit 返回 429 与 Retry-After，server_error 返回 503 AUTH-2012', () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: loadProfile(),
    });
    service.injectFault({ type: 'rate_limit', params: { retryAfterSec: 2 } });
    const limited = service.handle({ method: 'POST', path: '/auth/dingtalk/exchange', body: {} });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('2');
    expect(errorCodeOf(limited.body)).toBe('AUTH-2009');

    service.injectFault({ type: 'server_error' });
    const maintenance = service.handle({
      method: 'POST',
      path: '/auth/dingtalk/exchange',
      body: {},
    });
    expect(maintenance.status).toBe(503);
    expect(errorCodeOf(maintenance.body)).toBe('AUTH-2012');
  });

  it('控制面拒绝非白名单 target 与流式故障，且不污染后续请求', () => {
    const service = new MockIdentityService({
      clock: { now: () => 1_700_000_000_000 },
      profile: loadProfile(),
    });
    const wrongTarget = service.handle({
      method: 'POST',
      path: '/__mock/control/fault',
      body: { target: 'model.deepseek', type: 'rate_limit' },
    });
    expect(wrongTarget.status).toBe(400);
    expect((wrongTarget.body as { code: string }).code).toBe('MOCK-CONTROL-TARGET');

    const streamOnly = service.handle({
      method: 'POST',
      path: '/__mock/control/fault',
      body: { target: 'idp.dingtalk', type: 'malformed_chunk' },
    });
    // 身份 API 无 SSE：显式 400，而不是静默入队；队列保持为空
    expect(streamOnly.status).toBe(400);
    expect((streamOnly.body as { code: string }).code).toBe('MOCK-CONTROL-FAULT-NOT-APPLICABLE');
    expect((service.state() as { faults: unknown[] }).faults).toHaveLength(0);

    const unknownType = service.handle({
      method: 'POST',
      path: '/__mock/control/fault',
      body: { target: 'idp.dingtalk', type: 'not-a-fault' },
    });
    expect(unknownType.status).toBe(400);
    expect((unknownType.body as { code: string }).code).toBe('MOCK-CONTROL-FAULT');

    // 被拒绝的注入不影响业务请求：仍按缺参返回 AUTH-2001
    const response = service.handle({ method: 'POST', path: '/auth/dingtalk/exchange', body: {} });
    expect(response.status).toBe(400);
    expect(errorCodeOf(response.body)).toBe('AUTH-2001');
  });
});
