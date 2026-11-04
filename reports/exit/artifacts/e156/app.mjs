/**
 * dev-only 真实桌面端取证件（不属于产品代码、不进安装包、不参与任何门禁）。
 * 职责：用 Playwright 真实拉起 Electron 主进程（apps/desktop/dist/main/index.js），
 * 在真实渲染界面里点真实按钮完成登录，并把「浏览器授权」那一步交给真实 Chromium。
 *
 * 作者：Sam（@sam）
 */
// 本文件的 evaluate 回调在真实 Chromium 渲染进程内执行，document 由浏览器提供，
// 不属于 Node 作用域；脚本本身不参与任何门禁，只在取证机手工运行。
/* eslint-disable no-undef */
import { chromium } from 'playwright';
import { ROOT, desktopMainEntry, electronExecutable } from './lib.mjs';
import { BASE, PORTS } from './services.mjs';

/** 拉起真实桌面端；userData 隔离，绝不复用登录用户的 Application Support */
export async function launchApp({ userDataDir, env = {} }) {
  const app = await import('playwright').then((m) => m._electron.launch({
    executablePath: electronExecutable(),
    args: [`--user-data-dir=${userDataDir}`, desktopMainEntry()],
    cwd: ROOT,
    env: {
      ...process.env,
      ASTER_ENV: 'development',
      ASTER_IDP_GATEWAY_BASE_URL: BASE.gateway,
      ASTER_ADMIN_BASE_URL: BASE.admin,
      ...env,
    },
  }));
  const logLines = [];
  const child = app.process();
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => logLines.push(...chunk.split('\n')));
  child.stderr.on('data', (chunk) => logLines.push(...chunk.split('\n')));
  const page = await app.firstWindow();
  await page.waitForFunction(() => Reflect.get(globalThis, 'aster') !== undefined, undefined, {
    timeout: 30_000,
  });
  return { app, page, logLines };
}

export function appLogText(logLines) {
  return logLines.join('');
}

/** 渲染层读取登录门禁；返回是否停在登录页与按钮文案 */
export async function readLoginGate(page) {
  return page.evaluate(() => {
    const gate = document.querySelector('.pc-auth');
    const button = document.querySelector('.pc-auth__primary');
    return {
      gatePresent: gate !== null,
      title: gate?.querySelector('.pc-auth__title')?.textContent ?? null,
      body: gate?.querySelector('.pc-auth__body')?.textContent ?? null,
      buttonText: button?.textContent ?? null,
      buttonDisabled: button?.disabled ?? null,
      workbenchPresent: document.querySelector('.pc-app') !== null,
    };
  });
}

/** preload 统一信封：{ok, value|error, traceId}；本驱动只取 value，并把错误码原样抛出 */
function unwrap(envelope) {
  if (envelope === null || typeof envelope !== 'object' || !('ok' in envelope)) return envelope;
  if (envelope.ok === true) return envelope.value;
  const code = envelope.error?.code ?? 'ASTER-IPC-UNKNOWN';
  const message = envelope.error?.messageZh ?? envelope.error?.message ?? '';
  const error = new Error(`${code} ${message}`);
  error.code = code;
  throw error;
}

/** 走真实 preload 通道读取会话（不打印任何令牌） */
export async function readAuthMe(page) {
  return page.evaluate(async () => {
    const api = Reflect.get(globalThis, 'aster')?.v1;
    return JSON.parse(JSON.stringify(await api.auth.me()));
  }).then(unwrap);
}

export async function callBridge(page, expression, args) {
  return page.evaluate(
    new Function('arg', `return (${expression})(arg)`),
    args,
  );
}

/** 桌面端 → 后台 /me：用真实会话 access token（只出主进程一次，不外泄） */
export async function readAccount(page) {
  return page.evaluate(async () => {
    const api = Reflect.get(globalThis, 'aster')?.v1;
    return JSON.parse(JSON.stringify(await api.account.get()));
  }).then(unwrap);
}

/**
 * 浏览器腿优先用本机 Google Chrome（channel:'chrome'），
 * 回落到 Playwright 自带 Chromium；返回实际引擎供证据标注。
 */
export async function openBrowser() {
  const attempts = [
    { name: 'chrome-channel', options: { channel: 'chrome', headless: true } },
    { name: 'playwright-chromium', options: { headless: true } },
    {
      name: 'cache-chromium-1223',
      options: {
        headless: true,
        executablePath: '/Users/samqiu/Library/Caches/ms-playwright/chromium-1223/chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      },
    },
  ];
  const errors = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch(attempt.options);
      browser.__engine = attempt.name;
      return browser;
    } catch (error) {
      errors.push(`${attempt.name}: ${String(error.message).split('\n')[0]}`);
    }
  }
  throw new Error(`浏览器无法启动：${errors.join(' | ')}`);
}

/**
 * 在真实 Chromium 里完成「浏览器授权」：
 * 打开网关核对页 → 点「使用钉钉确认」→ 跟到本地仿真钉钉 → 回到网关回调页。
 * 返回回调页文案与最终 URL，用于判定回调是否 200 落地。
 */
export async function authorizeInBrowser(browser, verificationUri) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const hops = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) hops.push(frame.url());
  });
  await page.goto(verificationUri, { waitUntil: 'domcontentloaded' });
  const confirm = page.getByRole('button', { name: '使用钉钉确认' });
  const confirmPresent = await confirm.count();
  if (confirmPresent > 0) {
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), confirm.click()]);
  }
  const text = (await page.locator('body').innerText()).replace(/\s+/gu, ' ').trim();
  const result = { finalUrl: page.url(), hops, confirmPresent, bodyText: text.slice(0, 200) };
  await context.close();
  return result;
}

/** 拒绝授权分支：点「不是我，拒绝登录」 */
export async function denyInBrowser(browser, verificationUri) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(verificationUri, { waitUntil: 'domcontentloaded' });
  const deny = page.getByRole('button', { name: '不是我，拒绝登录' });
  const present = await deny.count();
  if (present > 0) {
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), deny.click()]);
  }
  const text = (await page.locator('body').innerText()).replace(/\s+/gu, ' ').trim();
  const result = { finalUrl: page.url(), present, bodyText: text.slice(0, 200) };
  await context.close();
  return result;
}

export { PORTS };
