/**
 * 验收代理自建用例：B-05 安全核心的行为边界/攻击向量。
 *
 * 覆盖实现的运行时行为（非静态源码扫描）：
 * - window.ts：webPreferences、window.open、导航拦截、webview 拦截；
 * - security.ts：权限请求/检查一律拒绝；
 * - router.ts：通配通道不会被注册、超时后迟到的结果不得回流、响应 schema 清洗。
 *
 * electron 由验收目录的 electron-stub.ts 通过 alias 注入，不启动真实窗口。
 *
 * 作者：验收代理（Sam @sam）
 */
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { __captured } from 'electron';
import { appHealth, findIpcChannel } from '@aster/contracts';
import { registerIpcRouter } from '../../apps/desktop/src/main/ipc/router.js';
import {
  applySessionSecurityPolicy,
  createAllowedUrlPrefixes,
} from '../../apps/desktop/src/main/security.js';
import { createMainWindow } from '../../apps/desktop/src/main/window.js';

type AnyRecord = Record<string, unknown>;

const ALLOWED = pathToFileURL('/app/dist/renderer/index.html').href;
const PREFIXES: readonly string[] = [ALLOWED];
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const VALID_HEALTH = {
  status: 'ok',
  uptimeMs: 10,
  startedAt: 1,
  agent: { state: 'ready', restarts: 0, lastHeartbeatAt: null },
};
const MAIN_FRAME = { frameTreeNodeId: 7, processId: 4242 };
const silentLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

function trustedEvent(url = ALLOWED) {
  return { senderFrame: { ...MAIN_FRAME, url } };
}

function fakeMainWindow() {
  return {
    webContents: {
      isDestroyed: () => false,
      mainFrame: MAIN_FRAME,
    },
  };
}

function registrationHarness(handlers: ReadonlyMap<string, unknown>) {
  __captured.registrations.length = 0;
  registerIpcRouter({
    logger: silentLogger as never,
    getMainWindow: () => fakeMainWindow() as never,
    allowedUrlPrefixes: PREFIXES,
    handlers: handlers as never,
  });
  return __captured.registrations;
}

function invokeRouter(handlers: ReadonlyMap<string, unknown>) {
  const registrations = registrationHarness(handlers);
  const registration = registrations[0];
  if (registration === undefined) {
    throw new Error('router 没有注册任何通道');
  }
  return registration.handler as unknown as (
    event: unknown,
    request: unknown,
  ) => Promise<AnyRecord>;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('window.ts 行为', () => {
  it('webPreferences 安全开关全部生效，且 devTools 随参数关闭', () => {
    __captured.windows.length = 0;
    createMainWindow({
      preloadPath: '/app/dist/preload/index.js',
      logger: silentLogger as never,
      devToolsEnabled: false,
      allowedUrlPrefixes: PREFIXES,
    });
    const win = __captured.windows[0] as AnyRecord;
    const prefsRecord = (win['options'] as AnyRecord)['webPreferences'] as AnyRecord;
    expect(prefsRecord['contextIsolation']).toBe(true);
    expect(prefsRecord['nodeIntegration']).toBe(false);
    expect(prefsRecord['sandbox']).toBe(true);
    expect(prefsRecord['webSecurity']).toBe(true);
    expect(prefsRecord['allowRunningInsecureContent']).toBe(false);
    expect(prefsRecord['webviewTag']).toBe(false);
    expect(prefsRecord['devTools']).toBe(false);
  });

  it('window.open 一律 deny，外链与穿越导航被 preventDefault，正常页面放行', () => {
    __captured.windows.length = 0;
    createMainWindow({
      preloadPath: '/app/dist/preload/index.js',
      logger: silentLogger as never,
      devToolsEnabled: true,
      allowedUrlPrefixes: PREFIXES,
    });
    const win = __captured.windows[0] as AnyRecord;
    const listeners = win['listeners'] as AnyRecord;

    const openHandler = listeners['window-open-handler'] as () => AnyRecord;
    expect(openHandler()).toEqual({ action: 'deny' });

    const navigate = listeners['will-navigate'] as (e: AnyRecord, url: string) => void;
    const blocked = vi.fn();
    navigate({ preventDefault: blocked }, 'https://example.com/');
    expect(blocked).toHaveBeenCalledTimes(1);

    const traversal = vi.fn();
    navigate({ preventDefault: traversal }, `${ALLOWED}/../../evil.html`);
    expect(traversal).toHaveBeenCalledTimes(1);

    const allowedSpy = vi.fn();
    navigate({ preventDefault: allowedSpy }, `${ALLOWED}#section`);
    expect(allowedSpy).not.toHaveBeenCalled();

    const webview = vi.fn();
    (listeners['will-attach-webview'] as (e: AnyRecord) => void)({ preventDefault: webview });
    expect(webview).toHaveBeenCalledTimes(1);
  });
});

describe('security.ts 行为', () => {
  it('权限请求回调恒为 false，权限检查处理器恒为 false，白名单精确到 index.html', () => {
    __captured.permissionRequestHandlers.length = 0;
    __captured.permissionCheckHandlers.length = 0;
    applySessionSecurityPolicy();
    expect(__captured.permissionRequestHandlers).toHaveLength(1);
    expect(__captured.permissionCheckHandlers).toHaveLength(1);

    const request = __captured.permissionRequestHandlers[0];
    for (const permission of ['media', 'geolocation', 'notifications', '__unknown__']) {
      let granted: boolean | undefined;
      request?.(null, permission, (value) => {
        granted = value;
      });
      expect(granted).toBe(false);
    }
    expect(__captured.permissionCheckHandlers[0]?.(null, 'media')).toBe(false);

    const prefixes = createAllowedUrlPrefixes('/app/dist/renderer/index.html');
    expect(prefixes).toEqual([ALLOWED]);
    expect(prefixes[0]?.endsWith('/')).toBe(false);
  });
});

describe('router.ts 攻击面', () => {
  it('通配通道与未登记通道名不会被注册，注册面恰为已登记通道', () => {
    const registrations = registrationHarness(
      new Map<string, unknown>([
        ['*', async () => VALID_HEALTH],
        ['evil.channel', async () => VALID_HEALTH],
        [appHealth.name, async () => VALID_HEALTH],
      ]),
    );
    expect(registrations.map((item) => item.channel)).toEqual([appHealth.name]);
  });

  it('超时后迟到的成功结果不得回流为成功信封', async () => {
    vi.useFakeTimers();
    const channel = findIpcChannel(appHealth.name);
    if (channel === undefined) throw new Error('契约中缺少 app.health 通道');
    const timeoutMs = channel.timeoutMs;

    const invoke = invokeRouter(
      new Map<string, unknown>([
        [
          appHealth.name,
          () => new Promise((resolve) => setTimeout(() => resolve(VALID_HEALTH), timeoutMs * 2)),
        ],
      ]),
    );

    const pending = invoke(trustedEvent(), { traceId: TRACE_ID });
    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result['ok']).toBe(false);
    expect((result['error'] as AnyRecord)['code']).toBe('ASTER-TIMEOUT');

    // 迟到的成功值在超时之后结算，也不能把信封改写为成功
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(result['ok']).toBe(false);
  });

  it('响应中夹带未声明字段时不得透传给渲染进程', async () => {
    const invoke = invokeRouter(
      new Map<string, unknown>([
        [appHealth.name, async () => ({ ...VALID_HEALTH, pwn: 'injected' })],
      ]),
    );
    const result = await invoke(trustedEvent(), { traceId: TRACE_ID });
    if (result['ok'] === true) {
      expect(Object.keys(result['value'] as AnyRecord)).not.toContain('pwn');
    } else {
      expect((result['error'] as AnyRecord)['code']).toBe('ASTER-INTERNAL');
    }
  });

  it('来源 URL 大小写变体与穿越变体一律 ASTER-IPC-DENIED', async () => {
    const invoke = invokeRouter(new Map<string, unknown>([[appHealth.name, async () => VALID_HEALTH]]));
    for (const url of [
      ALLOWED.replace('index.html', 'INDEX.HTML'),
      `${ALLOWED}/../../evil.html`,
      `${ALLOWED}.bak`,
      'file:///app/dist/renderer/',
    ]) {
      const result = await invoke(trustedEvent(url), { traceId: TRACE_ID });
      expect(result['ok']).toBe(false);
      expect((result['error'] as AnyRecord)['code']).toBe('ASTER-IPC-DENIED');
    }
  });
});
