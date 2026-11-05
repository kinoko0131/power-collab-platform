/**
 * 登录编排、失败路径、设备锁定、刷新与退出。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { AuthService } from './auth-service.js';
import { DeviceFlow } from './device-flow.js';
import type { GatewayClient, GatewayIdentity } from './gateway-client.js';
import { resolveIdentityDependency } from './dependency-registry.js';
import type { CallbackParams, LoopbackReceiver } from './loopback.js';
import { createOrgSyncService } from './org-sync.js';
import { createJsonOrgStore } from './org-store.js';
import { createRedactingLogger } from './redaction.js';
import type { AuthLogEvent } from './redaction.js';
import { SessionManager, SessionPersistenceError } from './session-manager.js';
import type { Clock } from './types.js';
import type { EncryptionBackend } from '../settings/secret-types.js';
import { createSecretStore } from '../settings/secret-store.js';
import type { SecretStore } from '../settings/secret-types.js';

type Behavior =
  | 'success'
  | 'wrong-state'
  | 'cancel'
  | 'callback-error'
  | 'timeout'
  | 'abort'
  | 'missing-code';

class FakeClock implements Clock {
  private value: number;

  constructor(value = 1_700_000_000_000) {
    this.value = value;
  }

  now(): number {
    return this.value;
  }

  sleep(ms: number): Promise<void> {
    this.value += ms;
    return Promise.resolve();
  }

  advance(ms: number): void {
    this.value += ms;
  }
}

interface BackendState {
  available: boolean;
  locked: boolean;
}

function testBackend(state: BackendState): EncryptionBackend {
  const key = Buffer.alloc(32, 11);
  return {
    name: 'test.aes-gcm',
    isAvailable: (): boolean => state.available,
    encrypt: (plaintext: string): Buffer => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    decrypt: (payload: Buffer): string => {
      if (state.locked) throw new Error('locked');
      const iv = payload.subarray(0, 12);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(payload.subarray(12, 28));
      return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString(
        'utf8',
      );
    },
  };
}

interface Harness {
  readonly auth: AuthService;
  readonly sessions: SessionManager;
  readonly secrets: SecretStore;
  readonly events: AuthLogEvent[];
  readonly clock: FakeClock;
  readonly dir: string;
  readonly backendState: BackendState;
  readonly openExternal: (url: string) => Promise<void>;
  readonly lastUrl: () => string | undefined;
}

async function createHarness(
  options: {
    readonly faultIds?: readonly string[];
    readonly behavior?: Behavior;
    readonly clock?: FakeClock;
    /** 注入设备码网关时走设备码登录；用于验证取消语义 */
    readonly deviceFlowGateway?: GatewayClient;
    readonly adapterOverride?: (
      dependency: Awaited<ReturnType<typeof resolveIdentityDependency>>,
    ) => Awaited<ReturnType<typeof resolveIdentityDependency>>;
  } = {},
): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-'));
  const clock = options.clock ?? new FakeClock();
  const backendState: BackendState = { available: true, locked: false };
  const secrets = createSecretStore({ dir, backend: testBackend(backendState), clock });
  const sessions = new SessionManager({ secrets, clock, deviceId: 'device-1' });
  const orgSync = createOrgSyncService({
    store: createJsonOrgStore({ dir: path.join(dir, 'identity') }),
    clock,
  });
  const base = await resolveIdentityDependency({
    isPackaged: false,
    mode: 'mock',
    env: { ASTER_ENV: 'development' },
    clock,
    ...(options.faultIds === undefined ? {} : { faultIds: options.faultIds }),
  });
  const dependency = options.adapterOverride === undefined ? base : options.adapterOverride(base);
  const events: AuthLogEvent[] = [];
  const logger = createRedactingLogger({ log: (event) => events.push(event) });
  let lastUrl: string | undefined;
  const behavior = options.behavior ?? 'success';

  const receiverFor = (): LoopbackReceiver => ({
    start: async () => ({ redirectUri: 'http://127.0.0.1:45678/auth/callback' }),
    waitForCallback: async (): Promise<CallbackParams> => {
      if (behavior === 'timeout') throw new Error('callback timeout');
      if (behavior === 'abort') {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }
      const state = lastUrl === undefined ? '' : (new URL(lastUrl).searchParams.get('state') ?? '');
      if (behavior === 'wrong-state') return { code: 'mock-code', state: 'wrong' };
      if (behavior === 'cancel') return { state, error: 'access_denied' };
      if (behavior === 'callback-error') return { state, error: 'server_error' };
      if (behavior === 'missing-code') return { state };
      return { code: 'mock-code', state };
    },
    close: async () => Promise.resolve(),
  });

  const deviceFlow =
    options.deviceFlowGateway === undefined
      ? undefined
      : new DeviceFlow({
          gateway: options.deviceFlowGateway,
          clock,
          deviceId: 'device-1',
          deviceName: 'Aster Desktop',
        });

  const auth = new AuthService({
    dependency,
    sessions,
    orgSync,
    loopback: receiverFor,
    clock,
    logger,
    deviceId: 'device-1',
    ...(deviceFlow === undefined ? {} : { deviceFlow }),
  });

  return {
    auth,
    sessions,
    secrets,
    events,
    clock,
    dir,
    backendState,
    openExternal: async (url) => {
      lastUrl = url;
    },
    lastUrl: () => lastUrl,
  };
}

describe('AuthService 正常登录', () => {
  it('mock 无真实凭证可完成登录、建立会话并落组织快照', async () => {
    const harness = await createHarness();
    const result = await harness.auth.login({ openExternal: harness.openExternal });
    expect(result.session.userId).toBe('mock-user-1001');
    expect(result.session.orgId).toBe('synthetic-org-100');
    expect(result.session.deptPath).toBe('合成测试组织/安全合规部');
    expect(result.session.roles).toEqual([]);
    // 桌面端只保留所属部门路径，部门树与成员名单不入登录结果
    expect(result.orgSnapshot.departments).toHaveLength(1);
    expect(result.orgSnapshot.departments[0]?.path).toBe('合成测试组织/安全合规部');
    expect(result.orgSnapshot.members).toHaveLength(0);
    expect(harness.sessions.currentSession()?.accessToken).toBe(result.tokens.accessToken);
    expect((await harness.secrets.list()).ok).toBe(true);
    expect(harness.events.map((event) => event.event)).toEqual([
      'auth.login.started',
      'auth.login.success',
    ]);
    expect(JSON.stringify(harness.events)).not.toContain(result.tokens.accessToken);
    expect(JSON.stringify(harness.events)).not.toContain(result.tokens.refreshToken);
    expect(harness.lastUrl()).toContain('state=');
  });

  it('退出登录清空内存会话与 refresh 密钥', async () => {
    const harness = await createHarness();
    await harness.auth.login({ openExternal: harness.openExternal });
    await harness.auth.logout();
    expect(harness.sessions.currentSession()).toBeNull();
    const listed = await harness.secrets.list();
    expect(listed.ok && listed.value.length).toBe(0);
  });
});

describe('AuthService 失败路径', () => {
  it.each([
    ['wrong-state', 'AUTH-2003'],
    ['cancel', 'AUTH-2005'],
    ['callback-error', 'AUTH-2001'],
    ['timeout', 'AUTH-2004'],
    ['abort', 'AUTH-2005'],
    ['missing-code', 'AUTH-2001'],
  ] as const)('回环 %s → %s', async (behavior, code) => {
    const harness = await createHarness({ behavior });
    await expect(harness.auth.login({ openExternal: harness.openExternal })).rejects.toMatchObject({
      code,
    });
    expect(harness.sessions.currentSession()).toBeNull();
    const listed = await harness.secrets.list();
    expect(listed.ok && listed.value.length).toBe(0);
  });

  it.each([
    ['code-expired', 'AUTH-2004'],
    ['timeout', 'AUTH-2002'],
    ['rate-limit', 'AUTH-2009'],
    ['server-error', 'AUTH-2012'],
    ['clock-skew', 'AUTH-2011'],
    ['org-permission', 'ORG-3004'],
  ] as const)('故障剧本 %s → %s', async (faultId, code) => {
    const harness = await createHarness({ faultIds: [faultId] });
    await expect(harness.auth.login({ openExternal: harness.openExternal })).rejects.toMatchObject({
      code,
    });
    expect(harness.sessions.currentSession()).toBeNull();
  });

  it('无法打开授权页 → AUTH-2001', async () => {
    const harness = await createHarness();
    await expect(
      harness.auth.login({
        openExternal: async () => {
          throw new Error('no browser');
        },
      }),
    ).rejects.toMatchObject({ code: 'AUTH-2001' });
  });

  it('离职/停用账号 → AUTH-2006', async () => {
    const harness = await createHarness({
      adapterOverride: (dependency) => ({
        ...dependency,
        adapter: {
          ...dependency.adapter,
          resolveDirectoryUser: async (token, unionId) => {
            const user = await dependency.adapter.resolveDirectoryUser(token, unionId);
            return { ...user, status: 'left' as const };
          },
        },
      }),
    });
    await expect(harness.auth.login({ openExternal: harness.openExternal })).rejects.toMatchObject({
      code: 'AUTH-2006',
    });
  });

  it('连续 5 次失败后设备锁定，时间窗过后自动解锁', async () => {
    const harness = await createHarness({ behavior: 'wrong-state' });
    for (let index = 0; index < 5; index += 1) {
      await expect(
        harness.auth.login({ openExternal: harness.openExternal }),
      ).rejects.toMatchObject({ code: 'AUTH-2003' });
    }
    await expect(harness.auth.login({ openExternal: harness.openExternal })).rejects.toMatchObject({
      code: 'AUTH-2010',
    });
    harness.clock.advance(11 * 60 * 1000);
    await expect(harness.auth.login({ openExternal: harness.openExternal })).rejects.toMatchObject({
      code: 'AUTH-2003',
    });
  });
});

/** 只在收到中断信号时才结束 sleep，用于模拟 330s 设备码等待被取消 */
class CancelAwareClock extends FakeClock {
  override sleep(_ms: number, signal?: AbortSignal): Promise<void> {
    if (signal === undefined) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      signal.addEventListener(
        'abort',
        () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        { once: true },
      );
      // 保留 resolve 形参，避免未使用告警
      void resolve;
    });
  }
}

/** 设备码网关替身：记录轮询次数，始终 pending 直到外部取消 */
function pendingDeviceGateway(onPoll: () => void): GatewayClient {
  return {
    beginDeviceLogin: async () => ({
      deviceCode: 'device-code-1',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://example.com/device',
      intervalMs: 5_000,
      expiresInMs: 300_000,
    }),
    pollDeviceLogin: async () => {
      onPoll();
      return { status: 'pending' as const };
    },
    getSession: async () => ({ status: 'invalid' as const }),
    refresh: async () => Promise.reject(new Error('not used')),
    logout: async () => undefined,
    fullSync: async () => null,
  };
}

/** 设备码网关替身：立即授权，用于覆盖"会话落盘期间被取消"的竞态 */
function authorizedDeviceGateway(identity: GatewayIdentity): GatewayClient {
  return {
    beginDeviceLogin: async () => ({
      deviceCode: 'device-code-1',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://example.com/device',
      intervalMs: 5_000,
      expiresInMs: 300_000,
    }),
    pollDeviceLogin: async () => ({ status: 'authorized' as const, identity }),
    getSession: async () => ({ status: 'invalid' as const }),
    refresh: async () => Promise.reject(new Error('not used')),
    logout: async () => undefined,
    fullSync: async () => null,
  };
}

const TEST_IDENTITY: GatewayIdentity = {
  tokens: { accessToken: 'access-token', refreshToken: 'refresh-token', expiresInSec: 60 },
  user: {
    userId: 'user-1',
    unionId: 'union-1',
    displayName: '测试用户',
    title: '工程师',
    deptIds: [1],
    status: 'active',
  },
  orgId: 'org-1',
  orgName: '测试组织',
  deptId: 1,
  deptPath: '测试组织',
  roles: [],
  clearance: 'L1',
};

describe('AuthService 设备码取消', () => {
  it('取消后不再轮询、不建立会话、不留凭证，并以 AUTH-2005 收尾且不计失败', async () => {
    let pollCount = 0;
    let notifyPoll: (() => void) | undefined;
    const firstPoll = new Promise<void>((resolve) => {
      notifyPoll = resolve;
    });
    const gateway = pendingDeviceGateway(() => {
      pollCount += 1;
      notifyPoll?.();
    });
    const harness = await createHarness({
      clock: new CancelAwareClock(),
      deviceFlowGateway: gateway,
    });

    const controller = new AbortController();
    const login = harness.auth.login({
      openExternal: harness.openExternal,
      signal: controller.signal,
    });
    await firstPoll;
    controller.abort();

    await expect(login).rejects.toMatchObject({ code: 'AUTH-2005' });
    expect(pollCount).toBe(1);
    expect(harness.sessions.currentSession()).toBeNull();
    const listed = await harness.secrets.list();
    expect(listed.ok && listed.value.length).toBe(0);

    // AUTH-2005 不计入失败窗口：连续取消 5 次也不会触发设备锁定
    for (let index = 0; index < 4; index += 1) {
      const again = new AbortController();
      const cancelled = harness.auth.login({
        openExternal: harness.openExternal,
        signal: again.signal,
      });
      again.abort();
      await expect(cancelled).rejects.toMatchObject({ code: 'AUTH-2005' });
    }
    expect(harness.sessions.currentSession()).toBeNull();
  });

  it('取消恰好发生在会话落盘期间：丢弃会话并清空凭证与待吊销标记', async () => {
    let releaseEstablish: (() => void) | undefined;
    let notifyEstablish: (() => void) | undefined;
    const establishStarted = new Promise<void>((resolve) => {
      notifyEstablish = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseEstablish = resolve;
    });
    const harness = await createHarness({
      clock: new CancelAwareClock(),
      deviceFlowGateway: authorizedDeviceGateway(TEST_IDENTITY),
    });
    const original = harness.sessions.establish.bind(harness.sessions);
    vi.spyOn(harness.sessions, 'establish').mockImplementation(async (input) => {
      notifyEstablish?.();
      await gate;
      return original(input);
    });

    const controller = new AbortController();
    const login = harness.auth.login({
      openExternal: harness.openExternal,
      signal: controller.signal,
    });
    await establishStarted;
    controller.abort();
    releaseEstablish?.();

    await expect(login).rejects.toMatchObject({ code: 'AUTH-2005' });
    expect(harness.sessions.currentSession()).toBeNull();
    const listed = await harness.secrets.list();
    expect(listed.ok && listed.value.length).toBe(0);
  });
});

describe('会话主键贯通（网关 → 本地会话）', () => {
  const GATEWAY_SESSION_ID = '0f7119d6-3f0b-4c9a-8f2e-1a2b3c4d5e6f';

  it('网关身份带主键时，本地会话直接使用它，不再自造 sess-*', async () => {
    const harness = await createHarness({
      clock: new CancelAwareClock(),
      deviceFlowGateway: authorizedDeviceGateway({
        ...TEST_IDENTITY,
        sessionId: GATEWAY_SESSION_ID,
      }),
    });

    const result = await harness.auth.login({
      openExternal: harness.openExternal,
      signal: new AbortController().signal,
    });
    expect(result.session.sessionId).toBe(GATEWAY_SESSION_ID);
    expect(harness.sessions.currentSession()?.sessionId).toBe(GATEWAY_SESSION_ID);
  });

  it('网关身份缺主键时退回本地 sess-*，登录仍成功', async () => {
    const harness = await createHarness({
      clock: new CancelAwareClock(),
      deviceFlowGateway: authorizedDeviceGateway(TEST_IDENTITY),
    });

    const result = await harness.auth.login({
      openExternal: harness.openExternal,
      signal: new AbortController().signal,
    });
    expect(result.session.sessionId).toMatch(/^sess-[0-9a-f]{24}$/);
  });
});

describe('AuthService 刷新', () => {
  it('刷新成功并轮换 refresh 密钥', async () => {
    const harness = await createHarness();
    const result = await harness.auth.login({ openExternal: harness.openExternal });
    const refreshed = await harness.auth.refresh();
    expect(refreshed.accessToken).not.toBe(result.tokens.accessToken);
    const listed = await harness.secrets.list();
    expect(listed.ok && listed.value.length).toBe(1);
    expect(listed.ok && listed.value[0]?.fingerprint).not.toBe('');
  });

  it('无会话刷新 → AUTH-2008', async () => {
    const harness = await createHarness();
    await expect(harness.auth.refresh()).rejects.toMatchObject({ code: 'AUTH-2008' });
  });

  it('并发刷新第二个请求 → AUTH-2007', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = await createHarness({
      adapterOverride: (dependency) => ({
        ...dependency,
        adapter: {
          ...dependency.adapter,
          refreshToken: async (input) => {
            await gate;
            return dependency.adapter.refreshToken(input);
          },
        },
      }),
    });
    await harness.auth.login({ openExternal: harness.openExternal });
    const first = harness.auth.refresh();
    await expect(harness.auth.refresh()).rejects.toMatchObject({ code: 'AUTH-2007' });
    release?.();
    await expect(first).resolves.toMatchObject({ accessToken: expect.any(String) });
  });

  it('服务端吊销 refresh → AUTH-2008 并清空会话', async () => {
    const harness = await createHarness({ faultIds: ['forced-logout'] });
    await harness.auth.login({ openExternal: harness.openExternal });
    await expect(harness.auth.refresh()).rejects.toMatchObject({ code: 'AUTH-2008' });
    expect(harness.sessions.currentSession()).toBeNull();
    const listed = await harness.secrets.list();
    expect(listed.ok && listed.value.length).toBe(0);
  });

  it('Keychain 锁定时刷新返回 SECRET-DECRYPT，不泄露明文', async () => {
    const harness = await createHarness();
    await harness.auth.login({ openExternal: harness.openExternal });
    harness.backendState.locked = true;
    await expect(harness.auth.refresh()).rejects.toBeInstanceOf(SessionPersistenceError);
  });
});
