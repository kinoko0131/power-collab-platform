/**
 * IPC 来源守卫单测（spec/33 §3 G1、spec/34 §1.4：security 位置）。
 * 前缀必须精确到 renderer/index.html；目录、相邻目录与远程协议一律拒绝。
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { isTrustedSourceUrl } from './guard.js';

// apps/desktop/src/main/ipc → 仓库根，共 5 层
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const RENDERER_HTML = path.join(REPO_ROOT, 'apps/desktop/dist/renderer/index.html');
const RENDERER_URL = pathToFileURL(RENDERER_HTML).href;
const ALLOWED_PREFIXES = [RENDERER_URL];

describe('isTrustedSourceUrl', () => {
  it('接受渲染页自身以及带 hash 的地址', () => {
    expect(isTrustedSourceUrl(RENDERER_URL, ALLOWED_PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(`${RENDERER_URL}#main`, ALLOWED_PREFIXES)).toBe(true);
  });

  it('拒绝 http(s)、目录外文件、前缀相近目录、目录地址与空字符串', () => {
    expect(isTrustedSourceUrl('https://example.com/', ALLOWED_PREFIXES)).toBe(false);
    expect(isTrustedSourceUrl('http://localhost:3000/index.html', ALLOWED_PREFIXES)).toBe(false);
    expect(isTrustedSourceUrl('file:///tmp/evil.html', ALLOWED_PREFIXES)).toBe(false);

    const similarDirectory = pathToFileURL(
      path.join(REPO_ROOT, 'apps/desktop/dist/renderer-evil/index.html'),
    ).href;
    expect(isTrustedSourceUrl(similarDirectory, ALLOWED_PREFIXES)).toBe(false);

    const directoryUrl = pathToFileURL(path.join(REPO_ROOT, 'apps/desktop/dist/renderer/')).href;
    expect(isTrustedSourceUrl(directoryUrl, ALLOWED_PREFIXES)).toBe(false);

    expect(isTrustedSourceUrl('', ALLOWED_PREFIXES)).toBe(false);
  });

  it('空或空字符串前缀不会误放行远程地址', () => {
    expect(isTrustedSourceUrl('https://example.com/', [])).toBe(false);
    expect(isTrustedSourceUrl('https://example.com/', [''])).toBe(false);
  });

  // R-01 回归：旧实现用 startsWith 判前缀，以下三种地址都会被误判为可信
  it('R-01 回归：拒绝同前缀伪装路径（后缀文件、目录穿越、编码穿越）', () => {
    expect(isTrustedSourceUrl(`${RENDERER_URL}.bak`, ALLOWED_PREFIXES)).toBe(false);
    expect(isTrustedSourceUrl(`${RENDERER_URL}/../../evil.html`, ALLOWED_PREFIXES)).toBe(false);
    expect(isTrustedSourceUrl(`${RENDERER_URL}%2F..%2Fevil.html`, ALLOWED_PREFIXES)).toBe(false);
  });

  it('query 与 hash 差异仍是同一页面，不应误拒', () => {
    expect(isTrustedSourceUrl(`${RENDERER_URL}?v=1`, ALLOWED_PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(`${RENDERER_URL}#/settings`, ALLOWED_PREFIXES)).toBe(true);
  });

  // O-1：补齐三条防御分支，避免"未覆盖的短路逻辑被改成放行"无人发现
  it('空前缀不得短路放行，混合列表仍按有效前缀匹配', () => {
    expect(isTrustedSourceUrl(RENDERER_URL, [''])).toBe(false);
    expect(isTrustedSourceUrl(RENDERER_URL, ['', RENDERER_URL])).toBe(true);
  });

  it('无法解析的地址与非法百分号编码一律拒绝（fail-closed）', () => {
    expect(isTrustedSourceUrl('not-a-url', ALLOWED_PREFIXES)).toBe(false);
    // `%E0%A4%A` 的 UTF-8 续字节非法，decodeURIComponent 抛 URIError，必须退回原始 pathname 并拒绝
    expect(isTrustedSourceUrl('file:///%E0%A4%A', ALLOWED_PREFIXES)).toBe(false);
  });

  it('O-2：host 不同的 file URL 不可信（file://evilhost/...）', () => {
    const hostUrl = `file://evilhost${new URL(RENDERER_URL).pathname}`;
    expect(isTrustedSourceUrl(hostUrl, ALLOWED_PREFIXES)).toBe(false);
    // 白名单自身带 host 时也必须精确一致：本地 host 为空串
    expect(
      isTrustedSourceUrl(RENDERER_URL, [`file://evilhost${new URL(RENDERER_URL).pathname}`]),
    ).toBe(false);
  });
});
