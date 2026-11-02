/**
 * 验收代理自建用例：R-01 来源 URL 白名单绕过复现。
 *
 * 不采信实现方 guard.test.ts 的结论，用独立构造的绕过向量直接驱动
 * `isTrustedSourceUrl`（纯函数），验证修复后全部拒绝、正常页面放行。
 *
 * 作者：验收代理（Sam @sam）
 */
import { describe, expect, it } from 'vitest';

import { isTrustedSourceUrl } from '../../apps/desktop/src/main/ipc/guard.js';

const DIR = 'file:///app/dist/renderer';
const ALLOWED = `${DIR}/index.html`;
const PREFIXES: readonly string[] = [ALLOWED];

describe('R-01 独立复现：绕过向量必须全部拒绝', () => {
  it.each([
    ['后缀同名文件', `${ALLOWED}.bak`],
    ['路径穿越', `${ALLOWED}/../../evil.html`],
    ['路径穿越（回退到同级）', `${ALLOWED}/../evil.html`],
    ['URL 编码斜杠穿越', `${ALLOWED}%2F..%2Fevil.html`],
    ['双重编码穿越', `${ALLOWED}%2F..%252Fevil.html`],
    ['点段编码穿越', `${ALLOWED}%2F%2e%2e%2Fevil.html`],
    ['大写变体', `${DIR}/INDEX.HTML`],
    ['尾斜杠（把文件当目录）', `${ALLOWED}/`],
    ['尾点段', `${ALLOWED}/.`],
    ['反斜杠穿越', `${ALLOWED}\\..\\evil.html`],
    ['NUL 字节后缀', `${ALLOWED}%00`],
    ['远程协议', 'https://example.com/app/dist/renderer/index.html'],
    ['data 协议', 'data:text/html,<script>alert(1)</script>'],
    ['javascript 协议', 'javascript:alert(1)'],
    ['相邻目录', `${DIR}-evil/index.html`],
    ['目录本身', `${DIR}/`],
    ['空字符串', ''],
  ])('%s 必须拒绝', (_label, url) => {
    expect(isTrustedSourceUrl(url, PREFIXES)).toBe(false);
  });

  it('正常页面与 query/hash 变体必须放行', () => {
    expect(isTrustedSourceUrl(ALLOWED, PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(`${ALLOWED}#main`, PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(`${ALLOWED}?v=1`, PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(`${ALLOWED}#/settings?x=1`, PREFIXES)).toBe(true);
  });

  it('空前缀或空前缀列表不得放行任何地址', () => {
    expect(isTrustedSourceUrl(ALLOWED, [])).toBe(false);
    expect(isTrustedSourceUrl('https://example.com/', [''])).toBe(false);
    expect(isTrustedSourceUrl(ALLOWED, [''])).toBe(false);
  });

  // 观察项：guard 只比较 pathname，不比较 file: URL 的 host(UNC authority)。
  // 记录实际行为，供结论中作为纵深防御建议（不构成 R-01 回归）。
  it('观察：file: URL 的 host 不被比较（记录当前行为）', () => {
    expect(isTrustedSourceUrl('file://evilhost/app/dist/renderer/index.html', PREFIXES)).toBe(
      true,
    );
  });
});
