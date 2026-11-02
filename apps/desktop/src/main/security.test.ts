/**
 * 会话安全策略与 URL 白名单行为测试（B-05 阻断项）。
 * 使用假 session 覆盖：权限请求回调必须被以 false 调用、权限检查恒返回 false、
 * createAllowedUrlPrefixes 只产出精确到 index.html 的单个 file:// URL 且不含目录前缀。
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { applySessionSecurityPolicy, createAllowedUrlPrefixes } from './security.js';

const electronMock = vi.hoisted(() => ({
  requestHandler: undefined as ((...args: never[]) => unknown) | undefined,
  checkHandler: undefined as ((...args: never[]) => unknown) | undefined,
}));

// electron 在 node 环境不可用：session.defaultSession 的两个注册入口只记录回调
vi.mock('electron', () => ({
  session: {
    defaultSession: {
      setPermissionRequestHandler: (handler: (...args: never[]) => unknown): void => {
        electronMock.requestHandler = handler;
      },
      setPermissionCheckHandler: (handler: (...args: never[]) => unknown): void => {
        electronMock.checkHandler = handler;
      },
    },
  },
}));

beforeEach(() => {
  electronMock.requestHandler = undefined;
  electronMock.checkHandler = undefined;
});

type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (allowed: boolean) => void,
  details: unknown,
) => void;

type PermissionCheckHandler = (...args: unknown[]) => boolean;

describe('applySessionSecurityPolicy', () => {
  it('权限请求回调必须被以 false 调用一次', () => {
    applySessionSecurityPolicy();

    const handler = electronMock.requestHandler;
    expect(typeof handler).toBe('function');
    if (handler === undefined) {
      throw new Error('未注册权限请求处理器');
    }

    const callback = vi.fn();
    (handler as unknown as PermissionRequestHandler)({}, 'media', callback, {});

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(false);
    expect(callback.mock.calls[0]).toEqual([false]);
  });

  it('权限检查处理器对所有权限恒返回 false', () => {
    applySessionSecurityPolicy();

    const handler = electronMock.checkHandler;
    expect(typeof handler).toBe('function');
    if (handler === undefined) {
      throw new Error('未注册权限检查处理器');
    }

    const check = handler as unknown as PermissionCheckHandler;
    for (const permission of ['media', 'notifications', 'clipboard-read', 'geolocation']) {
      expect(check({}, permission, {}, {})).toBe(false);
    }
  });
});

describe('createAllowedUrlPrefixes', () => {
  it('只返回精确到 index.html 的单个 file:// URL', () => {
    const relativeHtmlPath = 'apps/desktop/dist/renderer/index.html';
    const prefixes = createAllowedUrlPrefixes(relativeHtmlPath);
    const expected = pathToFileURL(path.resolve(relativeHtmlPath)).href;

    expect(prefixes).toEqual([expected]);
    expect(prefixes).toHaveLength(1);
    expect(prefixes[0]?.endsWith('/index.html')).toBe(true);
    expect(prefixes[0]?.startsWith('file://')).toBe(true);
  });

  it('不返回 renderer 目录前缀，也不以目录分隔符结尾', () => {
    const relativeHtmlPath = 'apps/desktop/dist/renderer/index.html';
    const prefixes = createAllowedUrlPrefixes(relativeHtmlPath);

    const directoryPrefix = pathToFileURL(path.resolve('apps/desktop/dist/renderer')).href;
    expect(prefixes).not.toContain(directoryPrefix);
    expect(prefixes.some((prefix) => prefix.endsWith('/'))).toBe(false);
    // 目录前缀会把同目录其他文件也放行，这里显式验证不会发生
    expect(directoryPrefix.startsWith(prefixes[0] ?? '\u0000')).toBe(false);
  });
});
