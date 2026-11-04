/**
 * 内置预览安全策略单测：地址白名单与 guest 参数收紧。
 * 这些断言是「预览不能把宿主拖下水」的最小证据面。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import type { WebPreferences } from 'electron';

import {
  PREVIEW_PARTITION,
  hardenPreviewWebPreferences,
  isAllowedPreviewUrl,
  lockDownPreviewGuest,
  normalizePreviewUrl,
  shouldAttachPreview,
} from './preview-policy.js';

describe('normalizePreviewUrl', () => {
  it.each([
    ['https://example.com/', 'https://example.com/'],
    ['example.com', 'http://example.com/'],
    ['localhost:8899/preview', 'http://localhost:8899/preview'],
    ['127.0.0.1:8899', 'http://127.0.0.1:8899/'],
    ['  https://example.com/a?x=1#top  ', 'https://example.com/a?x=1#top'],
  ])('放行 %s', (input, expected) => {
    const result = normalizePreviewUrl(input);
    expect(result).toEqual({ ok: true, url: expected });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['file:///etc/passwd', 'scheme'],
    ['/etc/passwd', 'local-path'],
    ['\\etc\\passwd', 'local-path'],
    ['C:\\Users\\me\\secret.txt', 'local-path'],
    ['javascript:alert(1)', 'scheme'],
    ['data:text/html,<h1>x</h1>', 'scheme'],
    ['about:blank', 'scheme'],
    ['ftp://example.com', 'scheme'],
  ])('拒绝 %s（%s）', (input, reason) => {
    const result = normalizePreviewUrl(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(reason);
  });

  it('非法主机形态归入 invalid', () => {
    const result = normalizePreviewUrl('not a url');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('invalid');
  });

  it('http:/// 形式（双斜杠后紧跟斜杠）判非法', () => {
    expect(normalizePreviewUrl('http:///etc/passwd')).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('isAllowedPreviewUrl', () => {
  it.each(['https://example.com/', 'http://127.0.0.1:8899/x', 'http://localhost:8080/'])(
    '放行 %s',
    (url) => {
      expect(isAllowedPreviewUrl(url)).toBe(true);
    },
  );

  it.each([
    'file:///etc/passwd',
    'about:blank',
    'data:text/html,x',
    'javascript:void(0)',
    'chrome://settings',
    '',
    'not-a-url',
  ])('拒绝 %s', (url) => {
    expect(isAllowedPreviewUrl(url)).toBe(false);
  });
});

describe('hardenPreviewWebPreferences', () => {
  it('抹掉 preload 并强制隔离/沙箱，且固定到预览分区', () => {
    const prefs: Record<string, unknown> = {
      preload: '/tmp/evil.js',
      nodeIntegration: true,
      nodeIntegrationInSubFrames: true,
      contextIsolation: false,
      sandbox: false,
      webSecurity: false,
      allowRunningInsecureContent: true,
      experimentalFeatures: true,
      webviewTag: true,
      plugins: true,
      devTools: true,
    };
    hardenPreviewWebPreferences(prefs as unknown as WebPreferences);
    expect(prefs).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      plugins: false,
      devTools: false,
      partition: PREVIEW_PARTITION,
    });
    expect('preload' in prefs).toBe(false);
  });
});

describe('shouldAttachPreview', () => {
  it('http(s) 才允许附加', () => {
    expect(shouldAttachPreview({}, 'https://example.com/')).toBe(true);
    expect(shouldAttachPreview({}, 'file:///etc/passwd')).toBe(false);
    expect(shouldAttachPreview({}, '/etc/passwd')).toBe(false);
    expect(shouldAttachPreview({}, undefined)).toBe(false);
    expect(shouldAttachPreview({}, 42)).toBe(false);
  });

  it('被拒绝时依然先收紧参数（表达式求值顺序不可依赖，此处只断言副作用）', () => {
    const prefs: Record<string, unknown> = { nodeIntegration: true, preload: '/tmp/x.js' };
    expect(shouldAttachPreview(prefs as unknown as WebPreferences, 'file:///etc/passwd')).toBe(
      false,
    );
    expect(prefs['nodeIntegration']).toBe(false);
    expect(prefs['preload']).toBeUndefined();
  });
});

describe('lockDownPreviewGuest', () => {
  it('禁新窗口，且 will-navigate / will-redirect 拦截白名单外地址', () => {
    const calls: string[] = [];
    const listeners = new Map<string, (event: { preventDefault(): void }, url: string) => void>();
    const guest = {
      setWindowOpenHandler: (handler: () => { readonly action: string }): void => {
        calls.push(handler().action);
      },
      on: (event: string, listener: (e: { preventDefault(): void }, url: string) => void): void => {
        listeners.set(event, listener);
      },
    };
    lockDownPreviewGuest(guest);
    expect(calls).toEqual(['deny']);
    expect([...listeners.keys()].sort()).toEqual(['will-navigate', 'will-redirect']);

    const prevent = (): void => void calls.push('prevented');
    for (const listener of listeners.values()) {
      listener({ preventDefault: prevent }, 'https://example.com/');
      listener({ preventDefault: prevent }, 'file:///etc/passwd');
    }
    expect(calls.filter((entry) => entry === 'prevented')).toHaveLength(2);
  });
});
