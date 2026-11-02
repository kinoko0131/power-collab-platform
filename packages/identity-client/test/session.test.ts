/**
 * 会话单测：刷新轮换、重放拒绝、72h 宽限边界与恢复在线（spec/27 §4.1、§7.1–7.3）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { IdentityError } from '../src/errors.js';
import { IdentitySession } from '../src/session.js';
import { DingTalkLoginClient } from '../src/login-client.js';
import { REFRESH_SECRET_REF } from '../src/types.js';
import { FakeClock, MemoryAudit, MemorySecrets, createMockIdp } from './support.js';
import type { MockIdp } from './support.js';

const LOOPBACK = 'http://127.0.0.1:4318/callback';
const HOUR = 3_600_000;

interface Harness {
  clock: FakeClock;
  secrets: MemorySecrets;
  audit: MemoryAudit;
  idp: MockIdp;
  session: IdentitySession;
}

function createHarness(input?: { initialLastOnlineAt?: number }): Harness {
  const clock = new FakeClock();
  const secrets = new MemorySecrets();
  const audit = new MemoryAudit();
  const idp = createMockIdp({ clock });
  const session = new IdentitySession({
    gateway: idp,
    secrets,
    clock,
    audit,
    deviceId: 'device-1',
    ...(input?.initialLastOnlineAt !== undefined
      ? { initialLastOnlineAt: input.initialLastOnlineAt }
      : {}),
  });
  return { clock, secrets, audit, idp, session };
}

/** 走完整扫码登录，使 mock 网关持有与本地一致的 refresh token */
async function login(harness: Harness): Promise<void> {
  const client = new DingTalkLoginClient({
    gateway: harness.idp,
    secrets: harness.secrets,
    clock: harness.clock,
    audit: harness.audit,
    authorizeBase: 'https://idp.example.test/authorize',
    redirectUri: LOOPBACK,
    deviceId: 'device-1',
  });
  const begin = await client.beginLogin();
  harness.idp.confirm(begin.qrId);
  const polled = await harness.idp.pollQr(begin.qrId);
  if (polled.authCode === undefined) throw new Error('mock 未返回授权码');
  const result = await client.completeLogin(
    `${LOOPBACK}?code=${polled.authCode}&state=${begin.state}`,
  );
  harness.session.adoptLogin(result);
}

describe('会话恢复', () => {
  it('无刷新令牌时恢复为 SIGNED_OUT', async () => {
    const harness = createHarness();
    expect(await harness.session.restore()).toBe('SIGNED_OUT');
    expect(harness.session.isSignedOut).toBe(true);
  });

  it('有刷新令牌时恢复为离线宽限（等待刷新确认在线）', async () => {
    const harness = createHarness({ initialLastOnlineAt: 1_700_000_000_000 });
    await harness.secrets.write(REFRESH_SECRET_REF, 'refresh-seed');
    expect(await harness.session.restore()).toBe('OFFLINE_GRACE');
  });
});

describe('刷新轮换', () => {
  it('刷新成功进入 ONLINE 并轮换 refresh（审计不含令牌）', async () => {
    const harness = createHarness();
    await login(harness);
    expect(harness.session.state()).toBe('ONLINE');

    const before = await harness.secrets.read(REFRESH_SECRET_REF);
    const outcome = await harness.session.refresh();
    expect(outcome).toEqual({ ok: true, state: 'ONLINE' });
    const after = await harness.secrets.read(REFRESH_SECRET_REF);
    expect(after).not.toBe(before);
    expect(after).toBe(harness.idp.currentRefreshToken());
    expect(harness.audit.list().some((event) => event.type === 'auth.refresh.rotated')).toBe(true);
    expect(harness.audit.toJson()).not.toMatch(/refresh-\d|access-\d/u);
  });

  it('旧 refresh 重放被网关拒绝并吊销令牌族，客户端强制下线', async () => {
    const harness = createHarness();
    await login(harness);
    const first = harness.idp.currentRefreshToken();
    if (first === null) throw new Error('mock 未签发 refresh');
    await harness.session.refresh();
    const rotated = harness.idp.currentRefreshToken();
    if (rotated === null) throw new Error('mock 未轮换 refresh');

    // 直接向网关重放旧令牌：必须拒绝（AUTH-2008）
    await expect(
      harness.idp.refresh({ refreshToken: first, deviceId: 'device-1' }),
    ).rejects.toBeInstanceOf(IdentityError);

    // 家族已被吊销，客户端下一次刷新被强制下线且本地凭证被清除
    const outcome = await harness.session.refresh();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.state).toBe('SIGNED_OUT');
      expect(outcome.reason).toBe('forced_logout');
      expect(outcome.errorCode).toBe('AUTH-2008');
    }
    expect(harness.secrets.has(REFRESH_SECRET_REF)).toBe(false);
    expect(harness.audit.list().some((event) => event.type === 'auth.forced_logout')).toBe(true);
  });
});

describe('72h 离线宽限', () => {
  it('71h 时刷新失败进入 OFFLINE_GRACE 并保留剩余时间', async () => {
    const harness = createHarness();
    await login(harness);
    harness.clock.advance(71 * HOUR);
    harness.idp.failNextRefresh();

    const outcome = await harness.session.refresh();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.state).toBe('OFFLINE_GRACE');
    expect(harness.session.graceRemainingMs()).toBe(HOUR);
    expect(harness.secrets.has(REFRESH_SECRET_REF)).toBe(true);
    expect(harness.audit.list().some((event) => event.type === 'auth.offline.grace')).toBe(true);
  });

  it('满 72h 时转 OFFLINE_LOCKED，重新联网后可恢复 ONLINE', async () => {
    const harness = createHarness();
    await login(harness);
    harness.clock.advance(72 * HOUR);
    harness.idp.failNextRefresh();

    const locked = await harness.session.refresh();
    expect(locked.ok).toBe(false);
    if (!locked.ok) {
      expect(locked.state).toBe('OFFLINE_LOCKED');
      expect(locked.reason).toBe('grace_expired');
    }
    expect(harness.session.graceRemainingMs()).toBe(0);

    // spec/27 §7.3：恢复在线靠刷新令牌重新确认，不在锁定态删除凭证
    const recovered = await harness.session.refresh();
    expect(recovered).toEqual({ ok: true, state: 'ONLINE' });
  });
});

describe('登出', () => {
  it('登出调用网关撤销并清除本地 refresh', async () => {
    const harness = createHarness();
    await login(harness);
    await harness.session.signOut();
    expect(harness.idp.calls().logout).toBe(1);
    expect(harness.secrets.has(REFRESH_SECRET_REF)).toBe(false);
    expect(harness.session.state()).toBe('SIGNED_OUT');
    expect(harness.audit.list().some((event) => event.type === 'auth.logout')).toBe(true);
  });
});
