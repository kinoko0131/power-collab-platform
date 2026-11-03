/**
 * M1 装配证据：AuthService 在组合根被真实构造，IPC 端口拿到的是同一实例。
 * 作者：Sam（@sam）
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTraceId } from '@aster/contracts';
import { assembleAuth, createAuthRuntime } from './auth-host.js';
import { createIpcHandlers } from './handlers.js';
import {
  AuthService,
  CALLBACK_REDIRECT_URI_ENV,
  DependencyRegistry,
  DomainError,
  resolveIdentityDependency,
  systemClock,
} from '../services/auth/index.js';
import type { LoginResult } from '../services/auth/index.js';
import { createLogger } from '../lifecycle/logger.js';
import type { AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import type { EncryptionBackend } from '../services/settings/secret-types.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../..', import.meta.url));
const fixturesRoot = path.join(REPO_ROOT, 'fixtures', 'mock', 'dingtalk-oidc');
const manifestPath = path.join(REPO_ROOT, 'config', 'external-deps.manifest.json');

/** 与 secret-store.test 一致的同步 AES 替身，避免依赖 Keychain */
const backend: EncryptionBackend = {
  name: 'test-aes',
  isAvailable: () => true,
  encrypt: (plaintext) => Buffer.from(plaintext, 'utf8'),
  decrypt: (payload) => payload.toString('utf8'),
};

const logs: string[] = [];
const logger = createLogger({
  module: 'auth-host-test',
  level: 'debug',
  sink: (line) => logs.push(line),
});

afterEach(() => {
  vi.restoreAllMocks();
  logs.length = 0;
});

async function buildRuntime() {
  // 用真实注册表解析出 mock 依赖（与启动装配走同一条路）
  const dependency = await resolveIdentityDependency({
    isPackaged: false,
    env: {},
    fixturesRoot,
    clock: systemClock,
  });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-'));
  return {
    runtime: createAuthRuntime({
      dependency,
      dir,
      deviceId: 'test-device',
      logger,
      openExternal: async () => undefined,
      secretsBackend: backend,
      clock: systemClock,
    }),
    dependency,
  };
}

describe('M1 AuthService 装配', () => {
  it('组合根真实构造 AuthService，而不是只导出类', async () => {
    const { runtime } = await buildRuntime();
    expect(runtime.authService).toBeInstanceOf(AuthService);
    expect(runtime.host.login).toBeTypeOf('function');
    expect(runtime.host.logout).toBeTypeOf('function');
    expect(runtime.host.me).toBeTypeOf('function');
  });

  it('aster.v1.auth.login 端口调用的是同一个 AuthService 实例，且不泄露 accessToken', async () => {
    const { runtime } = await buildRuntime();
    const session = {
      sessionId: 'sess-test',
      userId: 'user-1',
      orgId: 'org-1',
      deptId: 12,
      deptPath: '总公司/研发',
      roles: ['admin'],
      clearance: 'L3' as const,
      deviceId: 'test-device',
      accessToken: 'secret-access-token',
      expiresAt: 1_700_000_000_000,
      issuedAt: 1_700_000_100_000,
    };
    const spy = vi
      .spyOn(runtime.authService, 'login')
      .mockResolvedValue({ session } as unknown as LoginResult);

    const traceId = createTraceId();
    const signal = new AbortController().signal;

    // 走真实 handler 注册表：handler 闭包里必须持有同一个 runtime.authService
    const handlers = createIpcHandlers({
      version: '0.1.0',
      buildId: 'test-build',
      startedAt: 0,
      agent: {
        snapshot: () => ({ state: 'ready', restarts: 0, lastHeartbeatAt: 0 }),
      } as unknown as AgentSupervisor,
      host: { auth: runtime.host },
    });
    const handler = handlers.get('aster.v1.auth.login');
    expect(handler).toBeDefined();
    const result = await handler?.({ traceId }, { traceId, signal });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      mode: 'mock',
      session: { ...session, accessToken: undefined },
    });
  });

  it('logout 与 me 复用同一 SessionManager 状态', async () => {
    const { runtime } = await buildRuntime();
    const logoutSpy = vi.spyOn(runtime.authService, 'logout').mockResolvedValue();
    const signal = new AbortController().signal;
    const meBefore = await runtime.host.me?.({ traceId: createTraceId() }, signal);
    expect(meBefore).toEqual({ authenticated: false, mode: 'mock', session: null });

    const logout = await runtime.host.logout?.({ traceId: createTraceId() }, signal);
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(logout).toEqual({ ok: true });
  });

  it('auth.login.cancel 无进行中登录时幂等返回成功且不改状态', async () => {
    const { runtime } = await buildRuntime();
    const signal = new AbortController().signal;
    expect(runtime.host.cancelLogin).toBeTypeOf('function');

    expect(await runtime.host.cancelLogin?.({ traceId: createTraceId() }, signal)).toEqual({
      ok: true,
    });
    // 第二次调用仍成功，不产生副作用
    expect(await runtime.host.cancelLogin?.({ traceId: createTraceId() }, signal)).toEqual({
      ok: true,
    });
    expect(runtime.sessions.currentSession()).toBeNull();
  });

  it('auth.login.cancel 中断进行中的登录：login 以 AUTH-2005 收尾且不建立会话', async () => {
    const { runtime } = await buildRuntime();
    const traceId = createTraceId();
    const signal = new AbortController().signal;
    let loginSignal: AbortSignal | undefined;

    // 模拟真实设备码等待：只在收到中断信号时结束
    vi.spyOn(runtime.authService, 'login').mockImplementation(async (options) => {
      loginSignal = options.signal;
      await new Promise<never>((_resolve, reject) => {
        if (options.signal?.aborted === true) {
          reject(new DomainError('AUTH-2005'));
          return;
        }
        options.signal?.addEventListener(
          'abort',
          () => reject(new DomainError('AUTH-2005')),
          { once: true },
        );
      });
      throw new Error('unreachable');
    });

    const handlers = createIpcHandlers({
      version: '0.1.0',
      buildId: 'test-build',
      startedAt: 0,
      agent: {
        snapshot: () => ({ state: 'ready', restarts: 0, lastHeartbeatAt: 0 }),
      } as unknown as AgentSupervisor,
      host: { auth: runtime.host },
    });
    const cancelHandler = handlers.get('aster.v1.auth.login.cancel');
    expect(cancelHandler).toBeDefined();

    const login = runtime.host.login?.({ traceId }, signal);
    // 提前挂接拒收处理器，避免取消瞬间产生未处理拒绝
    const outcome = login?.then(
      () => null,
      (error: unknown) => error,
    );

    expect(await cancelHandler?.({ traceId }, { traceId, signal })).toEqual({ ok: true });
    const error = await outcome;
    expect(error).toMatchObject({ code: 'AUTH-2005' });
    expect(loginSignal?.aborted).toBe(true);
    expect(runtime.sessions.currentSession()).toBeNull();
  });

  it('auth.startupState 只读映射启动恢复状态机', async () => {
    const { runtime } = await buildRuntime();
    const signal = new AbortController().signal;
    expect(runtime.startupAuth.state()).toBe('idle');
    expect(await runtime.host.startupState?.({ traceId: createTraceId() }, signal)).toEqual({
      state: 'idle',
    });

    vi.spyOn(runtime.authService, 'restore').mockResolvedValue({ status: 'offline' });
    await expect(runtime.startupAuth.restore()).resolves.toBe('offline');
    expect(await runtime.host.startupState?.({ traceId: createTraceId() }, signal)).toEqual({
      state: 'offline',
    });
  });
});

/**
 * M5：开发态也装配 AuthService（manifest development/test = mock）。
 * 链路走真实组合根：注册表解析 → 真实回环监听 → mock cassette 回放 → IPC handler 注册表，
 * 唯一替身是「自模拟浏览器」（openBrowser 故意抛错，证明未打开真实浏览器）。
 */
describe('M5 开发态装配（mock 身份源）', () => {
  const agent = {
    snapshot: () => ({ state: 'ready', restarts: 0, lastHeartbeatAt: 0 }),
  } as unknown as AgentSupervisor;

  async function devRuntime(openBrowser: (url: string) => Promise<void>) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-dev-'));
    const runtime = await assembleAuth({
      isPackaged: false,
      configManifestPath: manifestPath,
      fixturesRoot,
      dir,
      deviceId: 'dev-device',
      logger,
      openBrowser,
      secretsBackend: backend,
    });
    const handlers = createIpcHandlers({
      version: '0.1.0',
      buildId: 'test-build',
      startedAt: 0,
      agent,
      host: { auth: runtime.host },
    });
    return { runtime, handlers };
  }

  it('dev 解析为 mock，真实 handler 链路 login → me → logout 全通且不泄露令牌', async () => {
    const { runtime, handlers } = await devRuntime(async () => {
      throw new Error('开发态 mock 不得打开真实浏览器');
    });
    expect(runtime.resolved.mode).toBe('mock');
    expect(runtime.authService).toBeInstanceOf(AuthService);

    const traceId = createTraceId();
    const signal = new AbortController().signal;
    const loginHandler = handlers.get('aster.v1.auth.login');
    const meHandler = handlers.get('aster.v1.auth.me');
    const logoutHandler = handlers.get('aster.v1.auth.logout');
    expect(loginHandler).toBeDefined();
    expect(meHandler).toBeDefined();
    expect(logoutHandler).toBeDefined();

    const login = (await loginHandler?.({ traceId }, { traceId, signal })) as {
      mode: string;
      session: Record<string, unknown>;
    };
    expect(login.mode).toBe('mock');
    expect(login.session['userId']).toBe('mock-user-1001');
    expect(login.session).not.toHaveProperty('accessToken');
    // 内存会话由真实 SessionManager 建立（不是替身返回的假对象）
    expect(runtime.sessions.currentSession()).not.toBeNull();
    const serialized = JSON.stringify(login);
    expect(serialized).not.toContain('mock-user-access-token');
    expect(serialized).not.toContain('mock-user-refresh-token');
    // 真实 AuthService 走完登录编排（不是替身直接返回假会话）
    expect(logs.some((line) => line.includes('"event":"auth.login.success"'))).toBe(true);

    const me = (await meHandler?.({ traceId }, { traceId, signal })) as {
      authenticated: boolean;
      mode: string;
      session: { userId: string } | null;
    };
    expect(me).toMatchObject({
      authenticated: true,
      mode: 'mock',
      session: { userId: 'mock-user-1001' },
    });

    expect(await logoutHandler?.({ traceId }, { traceId, signal })).toEqual({ ok: true });
    expect(logs.some((line) => line.includes('"event":"auth.logout"'))).toBe(true);
    const afterLogout = (await meHandler?.({ traceId }, { traceId, signal })) as {
      authenticated: boolean;
      session: unknown;
    };
    expect(afterLogout).toEqual({ authenticated: false, mode: 'mock', session: null });
  });

  it('打包态缺 manifest 仍在装配处抛 ASTER-DEP-CONTRACT-MISMATCH（不因 dev 放松）', async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), 'aster-app-'));
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-pack-'));
    await expect(
      assembleAuth({
        isPackaged: true,
        configManifestPath: path.join(appRoot, 'config', 'external-deps.manifest.json'),
        dir,
        deviceId: 'pack-device',
        logger,
        openBrowser: async () => undefined,
        secretsBackend: backend,
      }),
    ).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
      cause: expect.stringContaining('配置清单缺失'),
    });
  });
});

/**
 * M8：打包态「mock 不开浏览器」显式断言。
 * 不以 isPackaged 为切换依据，而以解析出的 mode 为唯一依据；
 * 生产解析到 mock 在到达 opener 之前就被终局守卫拦下。
 */
describe('M8 packaged 下 mock 不开浏览器', () => {
  const agent = {
    snapshot: () => ({ state: 'ready', restarts: 0, lastHeartbeatAt: 0 }),
  } as unknown as AgentSupervisor;

  it('packaged 解析为 real（网关设备码）；缺网关抛 CONTRACT-MISMATCH；未装配时 login 为 unbound；opener 0 次', async () => {
    const openBrowser = vi.fn(async () => undefined);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-pack-real-'));

    // ① 有网关基址：打包态解析为 real + 设备码流程，且不携带钉钉凭证
    const resolved = await new DependencyRegistry({
      isPackaged: true,
      configManifestPath: manifestPath,
      env: {
        ASTER_IDP_GATEWAY_BASE_URL: 'https://gw.example.com',
      },
    }).resolve('idp.dingtalk');
    expect(resolved.mode).toBe('real');
    expect(resolved.flow).toBe('device-code');
    expect(resolved.credentials).toEqual({ appKey: '', appSecret: '' });

    // ② 无网关：生产 fail-closed（不回落直连、不回落 mock）；装配失败即 authHost 未建立
    await expect(
      assembleAuth({
        isPackaged: true,
        configManifestPath: manifestPath,
        env: {},
        dir,
        deviceId: 'pack-device',
        logger,
        openBrowser,
        secretsBackend: backend,
      }),
    ).rejects.toMatchObject({ code: 'ASTER-DEP-CONTRACT-MISMATCH' });

    // authHost undefined 的等价状态：不注入 auth 适配器时通道为 unbound
    const handlers = createIpcHandlers({
      version: '0.1.0',
      buildId: 'test-build',
      startedAt: 0,
      agent,
    });
    const traceId = createTraceId();
    const signal = new AbortController().signal;
    await expect(
      handlers.get('aster.v1.auth.login')?.({ traceId }, { traceId, signal }),
    ).rejects.toMatchObject({ code: 'ASTER-IPC-UNIMPLEMENTED' });

    // ③ 整个 packaged 失败路径不得触碰浏览器
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it('反向验证：isPackaged=true 且清单写 production=mock → 真实装配失败，authHost 未建立且 login unbound', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'aster-app-mock-'));
    const manifestFile = path.join(tempRoot, 'external-deps.manifest.json');
    await writeFile(
      manifestFile,
      JSON.stringify({
        schemaVersion: 1,
        deps: [
          {
            depId: 'idp.dingtalk',
            kind: 'identity-idp',
            modes: { development: 'mock', test: 'mock', production: 'mock', default: 'mock' },
          },
        ],
      }),
      'utf8',
    );
    const openBrowser = vi.fn(async () => undefined);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-pack-illegal-'));

    // 与 main/index.ts 启动块同构：装配失败只记码，不建立 authHost。
    // 未装配状态必须由真实失败路径派生，而不是测试里手动省略适配器。
    let authHost: Awaited<ReturnType<typeof assembleAuth>>['host'] | undefined;
    let startupError: unknown;
    try {
      const runtime = await assembleAuth({
        isPackaged: true,
        configManifestPath: manifestFile,
        env: {},
        dir,
        deviceId: 'pack-device',
        logger,
        openBrowser,
        secretsBackend: backend,
      });
      authHost = runtime.host;
    } catch (error: unknown) {
      startupError = error;
    }

    // 不得「因为 packaged 就网开一面」：清单写 mock 也必须被终局守卫拒绝
    expect(startupError).toMatchObject({ code: 'ASTER-DEP-MODE-ILLEGAL' });
    expect(authHost).toBeUndefined();

    const handlers = createIpcHandlers({
      version: '0.1.0',
      buildId: 'test-build',
      startedAt: 0,
      agent,
      ...(authHost === undefined ? {} : { host: { auth: authHost } }),
    });
    const traceId = createTraceId();
    const signal = new AbortController().signal;
    await expect(
      handlers.get('aster.v1.auth.login')?.({ traceId }, { traceId, signal }),
    ).rejects.toMatchObject({ code: 'ASTER-IPC-UNIMPLEMENTED' });
    expect(openBrowser).not.toHaveBeenCalled();
  });
});

/**
 * 回调端点配置：非法 redirect_uri 必须在装配期（启动时）失败，且不触发任何浏览器打开。
 */
describe('R1 回调端点装配期校验', () => {
  it('非法 redirect_uri → assembleAuth 抛 AUTH-2013，openBrowser 0 次', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-auth-callback-'));
    const openBrowser = vi.fn(async () => undefined);
    await expect(
      assembleAuth({
        isPackaged: false,
        configManifestPath: manifestPath,
        fixturesRoot,
        dir,
        deviceId: 'dev-device',
        logger,
        openBrowser,
        env: { [CALLBACK_REDIRECT_URI_ENV]: 'ftp://example.com/auth/callback' },
      }),
    ).rejects.toMatchObject({ code: 'AUTH-2013' });
    expect(openBrowser).not.toHaveBeenCalled();
  });
});
