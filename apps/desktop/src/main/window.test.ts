/**
 * 主窗口行为测试（B-05 阻断项）。
 * 使用假 BrowserWindow / webContents 覆盖：webPreferences 安全开关精确值、
 * setWindowOpenHandler 返回 deny、will-navigate 白名单内放行且白名单外 preventDefault、
 * will-attach-webview 一律 preventDefault、window.created 日志与 ready-to-show 后 show()。
 *
 * 作者：Sam（@sam）
 */
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LogFields, LogLevel, Logger } from './lifecycle/logger.js';
import { createMainWindow } from './window.js';

interface LogRecord {
  readonly level: LogLevel;
  readonly event: string;
  readonly fields: LogFields | undefined;
  readonly traceId: string | undefined;
}

interface CreatedWindowOptions {
  readonly width: number;
  readonly height: number;
  readonly show: boolean;
  readonly webPreferences: Readonly<Record<string, unknown>>;
}

interface FakeWebContents {
  emit(event: string, ...args: unknown[]): void;
  invokeWindowOpenHandler(): { readonly action: string };
}

interface FakeWindow {
  readonly webContents: FakeWebContents;
  readonly shownCount: number;
  emit(event: string, ...args: unknown[]): void;
  getOptions(): unknown;
  getBounds(): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  isMaximized(): boolean;
  show(): void;
}

const electronMock = vi.hoisted(() => ({
  instances: [] as unknown[],
}));

// electron 在 node 环境不可用：用最小事件发射器替身复刻窗口与 webContents 的注册/触发语义
vi.mock('electron', () => {
  type Listener = (...args: unknown[]) => void;

  class FakeEmitter {
    private readonly listeners = new Map<string, Listener[]>();
    private readonly onceListeners = new Map<string, Listener[]>();

    on(event: string, listener: Listener): this {
      const list = this.listeners.get(event) ?? [];
      list.push(listener);
      this.listeners.set(event, list);
      return this;
    }

    once(event: string, listener: Listener): this {
      const list = this.onceListeners.get(event) ?? [];
      list.push(listener);
      this.onceListeners.set(event, list);
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const listener of [...(this.listeners.get(event) ?? [])]) {
        listener(...args);
      }
      const once = this.onceListeners.get(event) ?? [];
      this.onceListeners.delete(event);
      for (const listener of once) {
        listener(...args);
      }
    }
  }

  class FakeWebContentsImpl extends FakeEmitter {
    private windowOpenHandler: (() => { readonly action: string }) | undefined;

    setWindowOpenHandler(handler: () => { readonly action: string }): void {
      this.windowOpenHandler = handler;
    }

    invokeWindowOpenHandler(): { readonly action: string } {
      if (this.windowOpenHandler === undefined) {
        throw new Error('未注册 setWindowOpenHandler');
      }
      return this.windowOpenHandler();
    }
  }

  class FakeBrowserWindowImpl extends FakeEmitter {
    readonly webContents = new FakeWebContentsImpl();
    private shown = 0;

    constructor(private readonly options: { readonly width: number; readonly height: number }) {
      super();
      electronMock.instances.push(this);
    }

    getOptions(): unknown {
      return this.options;
    }

    getBounds(): {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    } {
      return { x: 0, y: 0, width: this.options.width, height: this.options.height };
    }

    isMaximized(): boolean {
      return false;
    }

    show(): void {
      this.shown += 1;
    }

    get shownCount(): number {
      return this.shown;
    }
  }

  return { BrowserWindow: FakeBrowserWindowImpl };
});

const PRELOAD_PATH = '/app/dist/preload/index.js';
const ALLOWED_URL = pathToFileURL('/app/dist/renderer/index.html').href;
const ALLOWED_PREFIXES: readonly string[] = [ALLOWED_URL];

beforeEach(() => {
  electronMock.instances.length = 0;
});

function createFakeLogger(records: LogRecord[]): Logger {
  const record =
    (level: LogLevel) =>
    (event: string, fields?: LogFields, traceId?: string): void => {
      records.push({ level, event, fields, traceId });
    };
  return {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
}

function getCreatedWindow(): FakeWindow {
  const created = electronMock.instances[0];
  if (created === undefined) {
    throw new Error('createMainWindow 未创建窗口');
  }
  return created as unknown as FakeWindow;
}

function createWindowUnderTest(devToolsEnabled = true): {
  readonly window: FakeWindow;
  readonly logs: readonly LogRecord[];
} {
  const logs: LogRecord[] = [];
  createMainWindow({
    preloadPath: PRELOAD_PATH,
    logger: createFakeLogger(logs),
    devToolsEnabled,
    allowedUrlPrefixes: ALLOWED_PREFIXES,
  });
  return { window: getCreatedWindow(), logs };
}

function emitNavigation(window: FakeWindow, url: string): boolean {
  const state = { prevented: false };
  window.webContents.emit(
    'will-navigate',
    {
      preventDefault: (): void => {
        state.prevented = true;
      },
    },
    url,
  );
  return state.prevented;
}

describe('webPreferences 安全开关', () => {
  it('精确断言隔离、沙箱、webSecurity、webviewTag 与 preload/devTools', () => {
    const { window } = createWindowUnderTest(true);
    const options = window.getOptions() as CreatedWindowOptions;
    const prefs = options.webPreferences;

    expect(options.show).toBe(false);
    expect(options.width).toBe(1120);
    expect(options.height).toBe(760);

    expect(prefs['contextIsolation']).toBe(true);
    expect(prefs['nodeIntegration']).toBe(false);
    expect(prefs['sandbox']).toBe(true);
    expect(prefs['webSecurity']).toBe(true);
    expect(prefs['allowRunningInsecureContent']).toBe(false);
    // P7：webviewTag 仅用于内置预览，guest 的安全参数由 will-attach-webview 强制
    expect(prefs['webviewTag']).toBe(true);
    expect(prefs['plugins']).toBe(false);
    expect(prefs['preload']).toBe(PRELOAD_PATH);
    expect(prefs['devTools']).toBe(true);
  });

  it('devToolsEnabled 为 false 时下发给 BrowserWindow 的 devTools 也为 false', () => {
    const { window } = createWindowUnderTest(false);
    const options = window.getOptions() as CreatedWindowOptions;
    expect(options.webPreferences['devTools']).toBe(false);
  });
});

describe('弹窗与导航拦截', () => {
  it('setWindowOpenHandler 注册的回调必须返回 deny', () => {
    const { window } = createWindowUnderTest();
    expect(window.webContents.invokeWindowOpenHandler()).toEqual({ action: 'deny' });
  });

  it('will-navigate：白名单内（含 hash）不 preventDefault', () => {
    const { window } = createWindowUnderTest();
    expect(emitNavigation(window, `${ALLOWED_URL}#main`)).toBe(false);
  });

  it.each([
    { label: '远程 https', url: 'https://example.com/' },
    { label: '目录外本地文件', url: pathToFileURL('/tmp/evil.html').href },
    { label: '同目录其他文件', url: pathToFileURL('/app/dist/renderer/other.html').href },
    { label: 'renderer 目录本身', url: pathToFileURL('/app/dist/renderer/').href },
  ])('will-navigate：$label → preventDefault', ({ url }) => {
    const { window } = createWindowUnderTest();
    expect(emitNavigation(window, url)).toBe(true);
  });

  it.each([
    { label: 'https', src: 'https://example.com/' },
    { label: 'http + 端口', src: 'http://127.0.0.1:8899/index.html' },
  ])('will-attach-webview：$label 允许附加，但 webPreferences 被宿主收紧', ({ src }) => {
    const { window } = createWindowUnderTest();
    const state = { prevented: false };
    const prefs: Record<string, unknown> = {
      preload: '/tmp/evil-preload.js',
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      webSecurity: false,
    };
    window.webContents.emit(
      'will-attach-webview',
      { preventDefault: (): void => void (state.prevented = true) },
      prefs,
      { src },
    );

    expect(state.prevented).toBe(false);
    expect(prefs['preload']).toBeUndefined();
    expect(prefs['nodeIntegration']).toBe(false);
    expect(prefs['contextIsolation']).toBe(true);
    expect(prefs['sandbox']).toBe(true);
    expect(prefs['webSecurity']).toBe(true);
    expect(prefs['partition']).toBe('aster-preview');
  });

  it.each([
    { label: 'file://', src: 'file:///etc/passwd' },
    { label: '本地绝对路径', src: '/etc/passwd' },
    { label: 'about:blank', src: 'about:blank' },
    { label: 'data:', src: 'data:text/html,<h1>x</h1>' },
    { label: '空 src', src: '' },
  ])('will-attach-webview：$label → preventDefault', ({ src }) => {
    const { window } = createWindowUnderTest();
    const state = { prevented: false };
    window.webContents.emit(
      'will-attach-webview',
      { preventDefault: (): void => void (state.prevented = true) },
      {},
      { src },
    );
    expect(state.prevented).toBe(true);
  });

  it('did-attach-webview 给 guest 挂上禁弹窗与导航白名单', () => {
    const { window } = createWindowUnderTest();
    let denyCount = 0;
    const blocked: string[] = [];
    const guest = {
      setWindowOpenHandler: (): void => void (denyCount += 1),
      on: (event: string, listener: (e: { preventDefault(): void }, url: string) => void): void => {
        if (event !== 'will-navigate') return;
        listener({ preventDefault: (): void => void blocked.push('hit') }, 'file:///etc/passwd');
      },
    };
    window.webContents.emit('did-attach-webview', {}, guest);
    expect(denyCount).toBe(1);
    expect(blocked).toHaveLength(1);
  });
});

describe('窗口日志与显示时机', () => {
  it('创建时记录 window.created，ready-to-show 后才 show() 并记录 window.ready', () => {
    const { window, logs } = createWindowUnderTest();

    expect(window.shownCount).toBe(0);

    const created = logs.filter((log) => log.event === 'window.created');
    expect(created).toHaveLength(1);
    expect(created[0]?.fields?.['width']).toBe(1120);
    expect(created[0]?.fields?.['height']).toBe(760);
    expect(created[0]?.fields?.['maximized']).toBe(false);

    window.emit('ready-to-show');
    expect(window.shownCount).toBe(1);

    const ready = logs.filter((log) => log.event === 'window.ready');
    expect(ready).toHaveLength(1);
    expect(ready[0]?.fields?.['windowState']).toBe('ready');
  });

  it('closed / unresponsive / responsive 事件按级别写入日志', () => {
    const { window, logs } = createWindowUnderTest();

    window.emit('closed');
    const closed = logs.find((log) => log.event === 'window.closed');
    expect(closed?.fields?.['windowState']).toBe('closed');

    window.webContents.emit('unresponsive');
    const unresponsive = logs.find((log) => log.event === 'window.unresponsive');
    expect(unresponsive?.level).toBe('warn');
    expect(unresponsive?.fields?.['windowState']).toBe('unresponsive');

    window.webContents.emit('responsive');
    const responsive = logs.find((log) => log.event === 'window.responsive');
    expect(responsive?.level).toBe('info');
    expect(responsive?.fields?.['windowState']).toBe('responsive');
  });
});
