/**
 * M1 装配证据：AuthService 在组合根被真实构造，IPC 端口拿到的是同一实例。
 * 作者：Sam（@sam）
 */
import { mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTraceId } from '@aster/contracts';
import { assembleAuth, createAuthRuntime } from './auth-host.js';
import { createIpcHandlers } from './handlers.js';
import { AuthService, resolveIdentityDependency, systemClock } from '../services/auth/index.js';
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
