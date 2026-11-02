/**
 * 渲染进程隔离基线（spec/11 §2.2、spec/34 §1.4：security 位置）。
 * 静态扫描窗口配置、安全策略、渲染源码与 CSP，防止隔离开关被静默放宽。
 *
 * 作者：Sam（@sam）
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// apps/desktop/src/security → 仓库根，共 4 层
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function readSource(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

function listFilesRecursively(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFilesRecursively(fullPath) : [fullPath];
  });
}

describe('BrowserWindow 安全开关', () => {
  it('window.ts 必须开启隔离与沙箱，禁止 nodeIntegration', () => {
    const windowSource = readSource('apps/desktop/src/main/window.ts');

    expect(windowSource).toMatch(/contextIsolation:\s*true/);
    expect(windowSource).toMatch(/nodeIntegration:\s*false/);
    expect(windowSource).toMatch(/sandbox:\s*true/);
    expect(windowSource).toMatch(/webSecurity:\s*true/);
    expect(windowSource).not.toMatch(/nodeIntegration:\s*true/);

    // preload 入口必须指向构建产物 preload/index.js
    expect(windowSource).toMatch(/preload:\s*options\.preloadPath/);
    expect(readSource('apps/desktop/src/main/index.ts')).toMatch(
      /path\.join\(entryDir, '\.\.', 'preload', 'index\.js'\)/,
    );
  });

  it('权限请求、弹窗与顶层导航都有拒绝路径', () => {
    const securitySource = readSource('apps/desktop/src/main/security.ts');
    const windowSource = readSource('apps/desktop/src/main/window.ts');

    // 会话权限一律拒绝
    expect(securitySource).toMatch(/setPermissionRequestHandler/);

    // 弹窗与导航拦截由主窗口注册：setWindowOpenHandler → deny，will-navigate → preventDefault
    expect(`${securitySource}\n${windowSource}`).toMatch(/setWindowOpenHandler/);
    expect(`${securitySource}\n${windowSource}`).toMatch(/deny/);
    expect(`${securitySource}\n${windowSource}`).toMatch(/will-navigate/);
    expect(windowSource).toMatch(
      /setWindowOpenHandler\(\(\)\s*=>\s*\(\{\s*action:\s*'deny'\s*\}\)\)/,
    );
    expect(windowSource).toMatch(/event\.preventDefault\(\)/);
  });
});

describe('渲染进程依赖边界', () => {
  it('renderer 目录下所有 .ts 不得 import electron 或 node:*', () => {
    const rendererDir = path.join(REPO_ROOT, 'apps/desktop/src/renderer');
    const tsFiles = listFilesRecursively(rendererDir).filter((file) => file.endsWith('.ts'));
    expect(tsFiles.length).toBeGreaterThan(0);

    for (const file of tsFiles) {
      const source = readFileSync(file, 'utf8');
      const displayPath = path.relative(REPO_ROOT, file);

      expect(source, displayPath).not.toMatch(
        /(?:from|import\s*\()\s*['"]electron(?:\/[^'"]*)?['"]/,
      );
      expect(source, displayPath).not.toMatch(/(?:from|import\s*\()\s*['"]node:[^'"]+['"]/);
      expect(source, displayPath).not.toMatch(/require\s*\(\s*['"](?:electron|node:)/);
    }
  });
});

describe('渲染页 CSP', () => {
  it('index.html 声明 CSP：default-src none / script-src self / connect-src none', () => {
    const html = readSource('apps/desktop/src/renderer/index.html');

    expect(html).toMatch(/http-equiv="Content-Security-Policy"/);
    expect(html).toMatch(/default-src 'none'/);
    expect(html).toMatch(/script-src 'self'/);
    expect(html).toMatch(/connect-src 'none'/);
  });
});
