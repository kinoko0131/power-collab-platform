#!/usr/bin/env node
/**
 * dev-only 探针（不属于产品代码，不参与任何门禁）。
 * 目的：在进入 E1/E5 全链取证前，先确认三件事——
 * 1. Playwright 能在本机真实拉起 apps/desktop/dist/main/index.js 的 Electron；
 * 2. 渲染进程能读到 preload 暴露面（window.aster.v1.*）；
 * 3. 主进程 shell.openExternal 在本机是否可用（E1「桌面发起 → 浏览器」的那一步）。
 *
 * 作者：Sam（@sam）
 */
// evaluate 回调在真实 Chromium 渲染进程内执行，document 由浏览器提供。
/* eslint-disable no-undef */
import { createRequire } from 'node:module';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const ROOT = '/Users/samqiu/Downloads/LocalAgent';
const requireFromDesktop = createRequire(path.join(ROOT, 'apps/desktop/package.json'));
const executablePath = requireFromDesktop('electron');

const app = await electron.launch({
  executablePath: typeof executablePath === 'string' ? executablePath : undefined,
  args: [
    `--user-data-dir=/tmp/powercollab-e156/probe-userdata`,
    path.join(ROOT, 'apps/desktop/dist/main/index.js'),
  ],
  cwd: ROOT,
  env: { ...process.env, ASTER_ENV: 'development', ASTER_BUILD_ID: 'e156-probe' },
});

const page = await app.firstWindow();
await page.waitForFunction(() => Reflect.get(globalThis, 'aster') !== undefined, undefined, {
  timeout: 20_000,
});
const keys = await page.evaluate(() => Object.keys(Reflect.get(globalThis, 'aster') ?? {}));
const v1Keys = await page.evaluate(() =>
  Object.keys(Reflect.get(Reflect.get(globalThis, 'aster') ?? {}, 'v1') ?? {}),
);
console.log('PROBE aster keys =', JSON.stringify(keys));
console.log('PROBE aster.v1 keys =', JSON.stringify(v1Keys.sort()));
console.log('PROBE auth present =', v1Keys.includes('auth'), 'update present =', v1Keys.includes('update'));
console.log(
  'PROBE auth methods =',
  JSON.stringify(
    await page.evaluate(() =>
      Object.keys(Reflect.get(Reflect.get(Reflect.get(globalThis, 'aster'), 'v1') ?? {}, 'auth') ?? {}),
    ),
  ),
);
console.log('PROBE login screen =', await page.evaluate(() => document.querySelectorAll('.pc-auth').length));
console.log('PROBE primary button =', await page.evaluate(() => {
  const b = document.querySelector('.pc-auth__primary');
  return b ? { text: b.textContent, hidden: b.hidden, disabled: b.disabled } : null;
}));
console.log('PROBE app path =', JSON.stringify(await app.evaluate(() => process.versions.electron)));
console.log('PROBE userData =', JSON.stringify(await app.evaluate(() => process.env.ASTER_ENV)));
await app.close();
console.log('PROBE closed ok');
