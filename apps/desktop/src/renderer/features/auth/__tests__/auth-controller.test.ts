// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 登录控制器：startupState 五态、登录、取消、离线与通道降级。
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import type { AppError, AuthLoginResult, AuthMeResult, IpcResult } from '@aster/contracts';
import { AuthController } from '../auth-controller.js';
import type { AuthBridge, AuthLoginMethod, AuthStartupState } from '../auth-bridge.js';
import type { AuthView } from '../auth-model.js';

const SESSION: NonNullable<AuthMeResult['session']> = {
  sessionId: 's-1',
  userId: 'u-1',
  orgId: 'org-1',
  deptId: 0,
  deptPath: '总公司',
  roles: ['member'],
  clearance: 'L2',
  deviceId: 'device-1',
  expiresAt: 1_800_000_000_000,
  issuedAt: 1_700_000_000_000,
};

const ME_AUTH: AuthMeResult = { authenticated: true, mode: 'mock', session: SESSION };
const ME_UNAUTH: AuthMeResult = { authenticated: false, mode: 'mock', session: null };
const LOGIN_OK: AuthLoginResult = { mode: 'mock', session: SESSION };

function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value, traceId: 'test' };
}

function fail<T>(code: string): IpcResult<T> {
  const error: AppError = {
    code: code as AppError['code'],
    message: 'test failure',
    retryable: false,
    traceId: 'test',
    recoverActions: ['retry'],
  };
  return { ok: false, error };
}

function bridgeOf(overrides: Partial<AuthBridge> = {}): AuthBridge {
  const login = vi.fn(async () => ok(LOGIN_OK)) as AuthLoginMethod;
  return {
    login,
    logout: vi.fn(async () => ok({ ok: true as const })),
    me: vi.fn(async () => ok(ME_UNAUTH)),
    ...overrides,
  };
}

function setup(bridge: AuthBridge | null) {
  const views: AuthView[] = [];
  const onReady = vi.fn();
  const controller = new AuthController({
    bridge,
    onChange: (view) => views.push(view),
    onReady,
  });
  return { controller, views, onReady };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('启动恢复：auth.startupState', () => {
  it.each<[AuthStartupState, AuthView['phase']]>([
    ['idle', 'unauthenticated'],
    ['restoring', 'restoring'],
    ['ready', 'ready'],
    ['unauthenticated', 'unauthenticated'],
    ['offline', 'offline'],
  ])('state=%s 进入 %s', async (state, phase) => {
    const { controller, views } = setup(
      bridgeOf({ startupState: vi.fn(async () => ok({ state })) }),
    );
    await controller.start();

    expect(views[0]?.phase).toBe('restoring');
    expect(views.at(-1)?.phase).toBe(phase);
  });

  it('state=ready 直接交接工作台，不闪登录页', async () => {
    const { controller, views, onReady } = setup(
      bridgeOf({ startupState: vi.fn(async () => ok({ state: 'ready' as const })) }),
    );
    await controller.start();

    expect(views.map((view) => view.phase)).toEqual(['restoring', 'ready']);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('state=offline 只给重试出口，不出现「重新登录」引导', async () => {
    const { controller, views } = setup(
      bridgeOf({ startupState: vi.fn(async () => ok({ state: 'offline' as const })) }),
    );
    await controller.start();

    const view = views.at(-1);
    expect(view?.phase).toBe('offline');
    expect(view?.body).toContain('无需重新扫码');
    expect(view?.primary?.kind).toBe('retry');
    expect(view?.secondary).toBeNull();
    expect(view?.primary?.label).not.toBe('重新登录');
  });

  it('startupState 缺失时退回 me()：已登录交接，未登录显示登录页', async () => {
    const authed = setup(bridgeOf({ me: vi.fn(async () => ok(ME_AUTH)) }));
    await authed.controller.start();
    expect(authed.views.at(-1)?.phase).toBe('ready');
    expect(authed.onReady).toHaveBeenCalledWith(SESSION);

    const anon = setup(bridgeOf());
    await anon.controller.start();
    expect(anon.views.at(-1)?.phase).toBe('unauthenticated');
  });

  it('startupState 调用失败时退回 me()，不据此推断离线', async () => {
    const { controller, views } = setup(
      bridgeOf({
        startupState: vi.fn(async () => fail<{ state: AuthStartupState }>('ASTER-INTERNAL')),
        me: vi.fn(async () => ok(ME_UNAUTH)),
      }),
    );
    await controller.start();

    expect(views.at(-1)?.phase).toBe('unauthenticated');
  });

  it('me 返回 AUTH-2002 时进入错误态，不再近似为离线', async () => {
    const { controller, views } = setup(
      bridgeOf({ me: vi.fn(async () => fail<AuthMeResult>('AUTH-2002')) }),
    );
    await controller.start();

    expect(views.at(-1)?.phase).toBe('error');
    expect(views.at(-1)?.title).toBe('无法连接身份服务');
  });

  it('me 返回未实现码时降级为未登录页', async () => {
    const { controller, views } = setup(
      bridgeOf({ me: vi.fn(async () => fail<AuthMeResult>('ASTER-IPC-UNIMPLEMENTED')) }),
    );
    await controller.start();

    expect(views.at(-1)?.phase).toBe('unauthenticated');
    expect(views.at(-1)?.hint).toContain('登录服务尚未接通');
  });
});

describe('登录与取消', () => {
  it('登录成功从 authorizing 交接工作台', async () => {
    const { controller, views, onReady } = setup(bridgeOf());
    await controller.start();
    await controller.login();

    expect(views.at(-1)?.phase).toBe('ready');
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('登录失败按码进入错误态，AUTH-2008 给出重新登录出口', async () => {
    const { controller, views } = setup(
      bridgeOf({ login: vi.fn(async () => fail<AuthLoginResult>('AUTH-2008')) as AuthLoginMethod }),
    );
    await controller.start();
    await controller.login();

    expect(views.at(-1)?.phase).toBe('error');
    expect(views.at(-1)?.title).toBe('凭证已被安全策略撤销');
    expect(views.at(-1)?.primary?.kind).toBe('relogin');
  });

  it('取消：回到未登录、可再次发起，并丢弃取消后的迟到结果', async () => {
    const first = deferred<IpcResult<AuthLoginResult>>();
    const cancelFn = vi.fn(async () => ok({ ok: true as const }));
    const login = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(async () => ok(LOGIN_OK)) as AuthLoginMethod;
    login.cancel = cancelFn;
    const { controller, views, onReady } = setup(bridgeOf({ login }));

    await controller.start();
    void controller.login();
    await tick();

    expect(views.at(-1)?.phase).toBe('authorizing');
    expect(views.at(-1)?.secondary?.kind).toBe('cancel');
    expect(views.at(-1)?.secondary?.disabled).toBe(false);

    expect(await controller.cancel()).toBe(true);
    expect(cancelFn).toHaveBeenCalledTimes(1);
    expect(views.at(-1)?.phase).toBe('unauthenticated');

    // 取消后可再次发起登录
    void controller.login();
    await tick();
    expect(views.at(-1)?.phase).toBe('ready');
    expect(onReady).toHaveBeenCalledTimes(1);

    // 取消前那次登录的迟到成功不得再造成二次交接
    first.resolve(ok(LOGIN_OK));
    await tick();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('取消后迟到的 AUTH-2005 按「用户自己取消」处理，不渲染「授权被拒绝」', async () => {
    const first = deferred<IpcResult<AuthLoginResult>>();
    const login = vi.fn(() => first.promise) as AuthLoginMethod;
    login.cancel = vi.fn(async () => ok({ ok: true as const }));
    const { controller, views, onReady } = setup(bridgeOf({ login }));

    await controller.start();
    void controller.login();
    await tick();
    await controller.cancel();

    expect(views.at(-1)?.phase).toBe('unauthenticated');

    first.resolve(fail<AuthLoginResult>('AUTH-2005'));
    await tick();

    expect(views.at(-1)?.phase).toBe('unauthenticated');
    expect(views.at(-1)?.title).toBe('登录电力协作平台');
    expect(views.at(-1)?.title).not.toBe('授权被拒绝');
    expect(onReady).not.toHaveBeenCalled();
  });

  it('取消后重新发起，旧登录的 AUTH-2005 不会打断新一轮等待', async () => {
    const first = deferred<IpcResult<AuthLoginResult>>();
    const second = deferred<IpcResult<AuthLoginResult>>();
    const login = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise) as AuthLoginMethod;
    login.cancel = vi.fn(async () => ok({ ok: true as const }));
    const { controller, views } = setup(bridgeOf({ login }));

    await controller.start();
    void controller.login();
    await tick();
    await controller.cancel();
    void controller.login();
    await tick();
    expect(views.at(-1)?.phase).toBe('authorizing');

    first.resolve(fail<AuthLoginResult>('AUTH-2005'));
    await tick();

    expect(views.at(-1)?.phase).toBe('authorizing');
    second.resolve(ok(LOGIN_OK));
    await tick();
    expect(views.at(-1)?.phase).toBe('ready');
  });

  it('取消通道缺失时按钮禁用、cancel() 返回 false，不做本地假取消', async () => {
    const pending = deferred<IpcResult<AuthLoginResult>>();
    const login = vi.fn(() => pending.promise) as AuthLoginMethod;
    const { controller, views } = setup(bridgeOf({ login }));
    await controller.start();
    void controller.login();
    await tick();

    expect(views.at(-1)?.phase).toBe('authorizing');
    expect(views.at(-1)?.secondary?.disabled).toBe(true);
    expect(await controller.cancel()).toBe(false);
    expect(views.at(-1)?.phase).toBe('authorizing');

    pending.resolve(ok(LOGIN_OK));
    await tick();
  });

  it('桥完全缺失时降级为未登录页，登录不崩溃', async () => {
    const { controller, views, onReady } = setup(null);
    await controller.start();
    expect(views.at(-1)?.phase).toBe('unauthenticated');

    await controller.login();
    expect(views.at(-1)?.phase).toBe('error');
    expect(views.at(-1)?.title).toBe('登录失败');
    expect(onReady).not.toHaveBeenCalled();
  });
});
