/**
 * 验收代理自建用例（第三轮 O-1）：R-01 修复后的新增绕过向量。
 *
 * 目的：验证 host 比较（`file://evilhost`）与多次编码/混合分隔符已被拒绝，
 * 而不是只覆盖实现方自测里那几种。全部用例直接驱动纯函数，不经过实现方测试。
 *
 * 作者：验收代理（Sam @sam）
 */
import { describe, expect, it } from 'vitest';

import { isTrustedSourceUrl } from '../../apps/desktop/src/main/ipc/guard.js';

const ALLOWED = 'file:///app/dist/renderer/index.html';
const PREFIXES: readonly string[] = [ALLOWED];

describe('O-1：新增绕过向量必须全部拒绝', () => {
  it.each([
    ['协议大写 + 远程主机', 'FILE://EVILHOST/x'],
    ['远程主机 + Windows 盘符', 'file://evilhost/C:/x'],
    ['远程主机 + 同名文件', 'file://evilhost/app/dist/renderer/index.html'],
    ['双重百分号编码穿越', `${ALLOWED}%252e%252e%252fevil.html`],
    ['混合分隔符穿越（反斜杠）', `${ALLOWED}..%5c..%5cevil.html`],
    ['混合分隔符（正斜杠后接编码反斜杠）', `${ALLOWED}/..%5c..%5cevil.html`],
    ['编码点 + 编码斜杠', `${ALLOWED}%2e%2e%2fevil.html`],
    ['UNC 风格主机', 'file:///\\\\evilhost\\share\\index.html'],
    ['盘符前缀伪造', 'file:///C:/app/dist/renderer/index.html'],
    ['空 host 与非空 host 混用', 'file://:0/app/dist/renderer/index.html'],
  ])('%s 必须拒绝', (_label, url) => {
    expect(isTrustedSourceUrl(url, PREFIXES)).toBe(false);
  });

  it('对照：本地同源地址仍然放行（含编码形式的同名文件）', () => {
    expect(isTrustedSourceUrl(ALLOWED, PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(`${ALLOWED}#a`, PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl('file:///app/dist/renderer/index%2Ehtml', PREFIXES)).toBe(true);
  });
});
