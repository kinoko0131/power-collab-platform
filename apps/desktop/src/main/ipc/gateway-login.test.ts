/**
 * 设备码登录（生产形态）桌面端闭环：假网关 → start → pending → authorized → me → logout。
 *
 * 真实服务器网关尚未实现；本测试只证明客户端协议与状态机可用，
 * 且生产装配不读取钉钉 appKey/appSecret、不启动本机回环。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { Logger } from '../lifecycle/logger.js';
import { createAuthRuntime } from './auth-host.js';
import type { AuthRuntime } from './auth-host.js';
import {
  CALLBACK_PORT_ENV,
  CALLBACK_REDIRECT_URI_ENV,
  resolveIdentityDependency,
} from '../services/auth/index.js';
import type { Clock, ResolvedIdentityDependency } from '../services/auth/index.js';
import type { EncryptionBackend } from '../services/settings/secret-types.js';

type PollState = 'pending' | 'authorized' | 'denied' | 'expired' | 'used' | 'unknown';

class FakeClock implements Clock {
  private value = 1_700_000_000_000;

  now(): number {
    return this.value;
  }

  sleep(ms: number): Promise<void> {
    this.value += ms;
    return Promise.resolve();
  }
}

function testBackend(state: { available: boolean; locked: boolean }): EncryptionBackend {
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

/** 假网关：状态队列驱动 /auth/device/token，其余端点固定应答 */
interface FakeGateway {
  readonly url: string;
  readonly requests: readonly { path: string; body: Record<string, unknown> }[];
  setStates(states: readonly PollState[]): void;
  /** 让 /auth/device/token 永不应答：用于验证 cancelLogin 能中断在途轮询 */
  holdTokens(): void;
  close(): Promise<void>;
}

const AUTHORIZED_BODY = {
  status: 'authorized',
  tokens: {
    accessToken: 'gw-access-1',
    refreshToken: 'gw-refresh-1',
    expiresInSec: 3600,
    corpId: 'corp-1',
  },
  user: {
    userId: 'u-1',
    unionId: 'un-1',
    displayName: '张三',
    title: '工程师',
    deptIds: [7],
    status: 'active',
  },
  orgId: 'org-1',
  orgName: '示例科技',
  deptId: 7,
  deptPath: '示例科技/研发部',
  roles: ['engineer'],
  clearance: 'L1',
} as const;

async function startFakeGateway(): Promise<FakeGateway> {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  let states: PollState[] = [];
  let holdTokens = false;
  let baseUrl = '';

  const reply = (res: ServerResponse, body: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = chunks.length === 0 ? '' : Buffer.concat(chunks).toString('utf8');
      const body = raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      requests.push({ path: url.pathname, body });

      if (url.pathname === '/auth/device/code') {
        reply(res, {
          deviceCode: 'dev-code-1',
          userCode: 'ABCD-1234',
          verificationUri: `${baseUrl}/auth/device/verify?user_code=ABCD-1234`,
          expiresIn: 180,
          interval: 1,
        });
        return;
      }
      if (url.pathname === '/auth/device/token') {
        // 持有应答让请求停在传输层，供取消用例确定性中断
        if (holdTokens) return;
        const state = states.shift() ?? 'unknown';
        reply(res, state === 'authorized' ? AUTHORIZED_BODY : { status: state });
        return;
      }
      if (url.pathname === '/auth/refresh') {
        reply(res, {
          tokens: {
            accessToken: 'gw-access-2',
            refreshToken: 'gw-refresh-2',
            expiresInSec: 3600,
          },
        });
        return;
      }
      if (url.pathname === '/auth/logout') {
        reply(res, { ok: true });
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('假网关端口分配失败');
  baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    url: baseUrl,
    requests,
    setStates(next) {
      states = [...next];
    },
    holdTokens() {
      holdTokens = true;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(() => resolve());
        server.once('error', reject);
      }),
  };
}

interface Harness {
  readonly runtime: AuthRuntime;
  readonly dependency: ResolvedIdentityDependency;
  readonly clock: FakeClock;
  readonly logs: readonly { event: string; fields?: Record<string, unknown> }[];
}

async function createHarness(options: {
  readonly gatewayUrl: string;
  readonly isPackaged?: boolean;
  readonly env?: Record<string, string | undefined>;
}): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-gateway-'));
  const clock = new FakeClock();
  const base = await resolveIdentityDependency({
    isPackaged: false,
    mode: 'mock',
    env: { ASTER_ENV: 'development' },
    clock,
  });
  // 网关形态：凭证为空，登录/刷新均走网关
  const dependency: ResolvedIdentityDependency = {
    ...base,
    flow: 'device-code',
    gatewayBaseUrl: options.gatewayUrl,
    credentials: { appKey: '', appSecret: '' },
  };
  const logs: { event: string; fields?: Record<string, unknown> }[] = [];
  const logger: Logger = {
    debug: () => undefined,
    info: (event, fields) => logs.push({ event, ...(fields === undefined ? {} : { fields }) }),
    warn: (event, fields) => logs.push({ event, ...(fields === undefined ? {} : { fields }) }),
    error: (event, fields) => logs.push({ event, ...(fields === undefined ? {} : { fields }) }),
  };
  const runtime = createAuthRuntime({
    dependency,
    dir,
    deviceId: 'device-gateway',
    logger,
    openExternal: async () => undefined,
    secretsBackend: testBackend({ available: true, locked: false }),
    clock,
    isPackaged: options.isPackaged ?? true,
    env: options.env ?? {},
  });
  return { runtime, dependency, clock, logs };
}

describe('设备码登录闭环（假网关）', () => {
  it('start → pending×3 → authorized → auth.me → logout', async () => {
    const gateway = await startFakeGateway();
    gateway.setStates(['pending', 'pending', 'pending', 'authorized']);
    const h = await createHarness({ gatewayUrl: gateway.url });

    const begun = await h.runtime.authService.beginDeviceLogin();
    expect(begun.userCode).toBe('ABCD-1234');
    expect(begun.verificationUri).toContain('/auth/device/verify');
    // deviceCode 不得出现在任何可展示结构里
    expect(JSON.stringify(begun)).not.toContain('dev-code-1');

    const statuses: string[] = [];
    let authorized = false;
    for (let index = 0; index < 4 && !authorized; index += 1) {
      const result = await h.runtime.authService.pollDeviceLogin();
      statuses.push(result.status);
      authorized = result.status === 'authorized';
    }
    expect(statuses).toEqual(['pending', 'pending', 'pending', 'authorized']);

    const traceId = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    const signal = new AbortController().signal;
    const meFn = h.runtime.host.me;
    const logoutFn = h.runtime.host.logout;
    if (meFn === undefined || logoutFn === undefined) throw new Error('auth 通道未装配');
    const me = (await meFn({ traceId }, signal)) as {
      authenticated: boolean;
    };
    expect(me.authenticated).toBe(true);
    expect(JSON.stringify(me)).not.toContain('gw-access-1');
    expect(JSON.stringify(me)).not.toContain('gw-refresh-1');

    // access TTL 收敛到 15 分钟（会话过期 = 900s - 30s 提前量）
    const session = h.runtime.sessions.currentSession();
    expect(session).not.toBeNull();
    expect((session?.expiresAt ?? 0) - h.clock.now()).toBe(870_000);

    await logoutFn({ traceId }, signal);
    const after = (await meFn({ traceId }, signal)) as {
      authenticated: boolean;
    };
    expect(after.authenticated).toBe(false);
    await gateway.close();
  });

  it('刷新走身份网关，不直连钉钉', async () => {
    const gateway = await startFakeGateway();
    gateway.setStates(['authorized']);
    const h = await createHarness({ gatewayUrl: gateway.url });
    await h.runtime.authService.beginDeviceLogin();
    await h.runtime.authService.pollDeviceLogin();

    await h.runtime.sessions.refresh({
      adapter: h.dependency.adapter,
      appKey: '',
      appSecret: '',
    });
    // 凭证为空仍能刷新成功 ⇒ 刷新只经 /auth/refresh，未触碰钉钉端点
    expect(gateway.requests.filter((request) => request.path === '/auth/refresh')).toHaveLength(1);
    expect(h.runtime.sessions.currentSession()).not.toBeNull();
    await gateway.close();
  });

  it('pending 不建立会话', async () => {
    const gateway = await startFakeGateway();
    gateway.setStates(['pending']);
    const h = await createHarness({ gatewayUrl: gateway.url });
    await h.runtime.authService.beginDeviceLogin();
    await expect(h.runtime.authService.pollDeviceLogin()).resolves.toEqual({ status: 'pending' });
    expect(h.runtime.sessions.currentSession()).toBeNull();
    await gateway.close();
  });

  const terminalStates: readonly [PollState, string][] = [
    ['denied', 'AUTH-2005'],
    ['expired', 'AUTH-2004'],
    ['used', 'AUTH-2008'],
    ['unknown', 'AUTH-2003'],
  ];

  it.each(terminalStates)('五态映射：%s → %s', async (state, code) => {
    const gateway = await startFakeGateway();
    gateway.setStates([state]);
    const h = await createHarness({ gatewayUrl: gateway.url });
    await h.runtime.authService.beginDeviceLogin();
    await expect(h.runtime.authService.pollDeviceLogin()).rejects.toMatchObject({ code });
    expect(h.runtime.sessions.currentSession()).toBeNull();
    await gateway.close();
  });
});

describe('取消登录（auth.login.cancel）', () => {
  it('无进行中登录时幂等返回成功，且不发起请求、不改会话', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    const traceId = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    const signal = new AbortController().signal;
    const cancel = h.runtime.host.cancelLogin;
    if (cancel === undefined) throw new Error('cancelLogin 未装配');
    const before = gateway.requests.length;

    await expect(cancel({ traceId }, signal)).resolves.toEqual({ ok: true });
    await expect(cancel({ traceId }, signal)).resolves.toEqual({ ok: true });

    expect(gateway.requests).toHaveLength(before);
    expect(h.runtime.sessions.currentSession()).toBeNull();
    await gateway.close();
  });

  it('中断在途轮询：登录以 AUTH-2005 结束，不建会话、不留凭证与待吊销标记', async () => {
    const gateway = await startFakeGateway();
    gateway.holdTokens();
    const h = await createHarness({ gatewayUrl: gateway.url });
    const traceId = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    const signal = new AbortController().signal;
    const login = h.runtime.host.login;
    const cancel = h.runtime.host.cancelLogin;
    if (login === undefined || cancel === undefined) throw new Error('auth 通道未装配');

    const pending = login({ traceId }, signal);
    // 等首个 /auth/device/token 真正在途，再取消，保证覆盖"轮询中断"而非"未开始"
    await vi.waitFor(() => {
      expect(gateway.requests.some((request) => request.path === '/auth/device/token')).toBe(true);
    });
    await cancel({ traceId }, signal);

    await expect(pending).rejects.toMatchObject({ code: 'AUTH-2005' });
    expect(h.runtime.sessions.currentSession()).toBeNull();
    // 取消不得留下 refresh 密文，也不得产生待吊销标记
    await expect(h.runtime.sessions.hasStoredSession()).resolves.toBe(false);
    await expect(h.runtime.sessions.retryPendingRevocations()).resolves.toBe('none');
    // 取消不是登出：不调用吊销，也不记登录成功
    expect(gateway.requests.some((request) => request.path === '/auth/logout')).toBe(false);
    expect(h.logs.some((entry) => entry.event === 'auth.login.success')).toBe(false);
    await gateway.close();
  });
});

describe('启动状态只读视图（auth.startupState）', () => {
  it('直接返回内存五态，不触发网络探测、不带凭证', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    const traceId = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    const signal = new AbortController().signal;
    const read = h.runtime.host.startupState;
    if (read === undefined) throw new Error('startupState 未装配');
    const before = gateway.requests.length;

    expect(await read({ traceId }, signal)).toEqual({ state: 'idle' });
    expect(gateway.requests).toHaveLength(before);
    expect(JSON.stringify(await read({ traceId }, signal))).not.toContain('token');
    await gateway.close();
  });
});

describe('网关不可达（fail-closed，会话保留）', () => {
  it('拒绝新登录与刷新，但不清除已有会话', async () => {
    const gateway = await startFakeGateway();
    gateway.setStates(['authorized']);
    const h = await createHarness({ gatewayUrl: gateway.url });
    await h.runtime.authService.beginDeviceLogin();
    await h.runtime.authService.pollDeviceLogin();
    expect(h.runtime.sessions.currentSession()).not.toBeNull();

    await gateway.close();

    await expect(h.runtime.authService.beginDeviceLogin()).rejects.toMatchObject({
      code: 'AUTH-2002',
    });
    await expect(
      h.runtime.sessions.refresh({
        adapter: h.dependency.adapter,
        appKey: '',
        appSecret: '',
      }),
    ).rejects.toMatchObject({ code: 'AUTH-2002' });
    // 关键：网络故障不得等价于"被撤销"，会话与 refresh 均保留
    expect(h.runtime.sessions.currentSession()).not.toBeNull();
  });
});

describe('渲染层暴露面（单流程）', () => {
  it('preload 不暴露未登记的设备码通道，auth 面仍只有 login/logout/me', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(new URL('../../preload/api.ts', import.meta.url), 'utf8');
    // 新增通道必须先登记 contracts，未登记前 preload 不得私自加面
    expect(source).not.toContain('login.start');
    expect(source).not.toContain('loginStart');
    expect(source).not.toContain('pollDeviceLogin');
    expect(source).not.toContain('deviceCode');
    // 单一登录入口：auth 面只引用 contracts 已登记的三条通道
    const authFace = source.slice(source.indexOf('auth: Object.freeze({'));
    expect(authFace).toContain('authLogin');
    expect(authFace).toContain('authLogout');
    expect(authFace).toContain('authMe');
    expect(authFace).not.toContain('authLoginStart');
    expect(authFace).not.toContain('authLoginPoll');
  });
});

describe('生产装配硬约束', () => {
  it('生产配置本机回环回调 → 启动即拒绝 AUTH-2013', async () => {
    const gateway = await startFakeGateway();
    await expect(
      createHarness({
        gatewayUrl: gateway.url,
        isPackaged: true,
        env: { [CALLBACK_PORT_ENV]: '53682' },
      }),
    ).rejects.toMatchObject({ code: 'AUTH-2013' });
    await expect(
      createHarness({
        gatewayUrl: gateway.url,
        isPackaged: true,
        env: { [CALLBACK_REDIRECT_URI_ENV]: 'http://127.0.0.1:53682/auth/callback' },
      }),
    ).rejects.toMatchObject({ code: 'AUTH-2013' });
    await gateway.close();
  });

  it('生产装配不读取钉钉 appKey/appSecret（网关分支在密钥读取之前）', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(
      new URL('../services/auth/dependency-registry.ts', import.meta.url),
      'utf8',
    );
    const gatewayIndex = source.indexOf('GATEWAY_BASE_URL_ENV] ??');
    const appKeyIndex = source.indexOf('APP_ID_ENV_KEY] ??');
    expect(gatewayIndex).toBeGreaterThan(-1);
    expect(appKeyIndex).toBeGreaterThan(-1);
    // 密钥读取必须排在网关判定之后：生产路径命中网关即 return，永不执行密钥行
    expect(gatewayIndex).toBeLessThan(appKeyIndex);

    const base = await resolveIdentityDependency({
      isPackaged: false,
      mode: 'mock',
      env: { ASTER_ENV: 'development' },
      clock: new FakeClock(),
    });
    // mock/loopback 形态的 credentials 可存在；网关形态由上方 Harness 断言为空
    expect(base.flow).toBe('loopback');
  });
});
