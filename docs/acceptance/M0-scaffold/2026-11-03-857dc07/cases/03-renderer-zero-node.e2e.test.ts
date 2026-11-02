/**
 * 验收代理自建反例：渲染进程零 Node + 导航/CSP/桥篡改（07 条，真实 Electron）。
 *
 * 执行位置：复制到 `<repo>/.accept/cases/` 后运行；本文件依赖 `apps/desktop/dist/**`，
 * 需先执行 `pnpm test:e2e` 或 `node apps/desktop/scripts/build.mjs` 产出构建物。
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { _electron as electron } from 'playwright';

// .accept/cases → 仓库根，共 2 层
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAIN_ENTRY = path.join(REPO_ROOT, 'apps/desktop/dist/main/index.js');
const DESKTOP_PACKAGE_JSON = path.join(REPO_ROOT, 'apps/desktop/package.json');

function resolveElectronExecutable(): string {
  const desktopRequire = createRequire(DESKTOP_PACKAGE_JSON);
  const resolved: unknown = desktopRequire('electron');
  if (typeof resolved !== 'string') {
    throw new Error('electron 默认导出不是可执行文件路径');
  }
  return resolved;
}

function launchEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  env['ASTER_ENV'] = 'test';
  env['ASTER_BUILD_ID'] = 'accept-verifier';
  return env;
}

it('AC-06..AC-12 渲染进程零 Node / 桥防护 / 导航与 CSP', async () => {
  const executablePath = resolveElectronExecutable();
  const app = await electron.launch({
    executablePath,
    args: [MAIN_ENTRY],
    cwd: REPO_ROOT,
    env: launchEnv(),
  });

  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Reflect.get(globalThis, 'aster') !== undefined, undefined, {
      timeout: 15_000,
    });

    // AC-06 零 Node：require/module/process/ipcRenderer/__dirname 等全部不可达
    const leaked = await page.evaluate(() =>
      [
        'require',
        'module',
        'process',
        'ipcRenderer',
        '__dirname',
        '__filename',
        'Buffer',
        'global',
        'electron',
        'WebView',
      ].filter((key) => Reflect.get(globalThis, key) !== undefined),
    );
    expect(leaked).toEqual([]);

    // AC-07 桥面：仅 app/agent，冻结，原型不可换，属性不可写
    const bridge = await page.evaluate(() => {
      const api = Reflect.get(globalThis, 'aster');
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'aster');
      const before = api;
      try {
        Reflect.set(globalThis, 'aster', { app: {}, agent: {} });
      } catch {
        /* 严格模式抛错也在预期内 */
      }
      return {
        keys: Object.keys(api).sort(),
        appKeys: Object.keys(api.app).sort(),
        agentKeys: Object.keys(api.agent).sort(),
        frozen: Object.isFrozen(api) && Object.isFrozen(api.app) && Object.isFrozen(api.agent),
        writable: descriptor === undefined ? null : descriptor.writable,
        identityKept: Reflect.get(globalThis, 'aster') === before,
        hasInvoke: Reflect.get(api, 'invoke') !== undefined,
      };
    });
    expect(bridge.keys).toEqual(['agent', 'app']);
    expect(bridge.appKeys.sort()).toEqual(['getVersion', 'health']);
    expect(bridge.agentKeys.sort()).toEqual(['ping']);
    expect(bridge.frozen).toBe(true);
    expect(bridge.identityKept).toBe(true);
    expect(bridge.hasInvoke).toBe(false);

    const protoAbuse = await page.evaluate(() => {
      const api = Reflect.get(globalThis, 'aster');
      try {
        Object.setPrototypeOf(api, { invoke: () => 'pwned' });
      } catch {
        return 'throw';
      }
      return Reflect.get(api, 'invoke') === undefined ? 'silent-blocked' : 'abused';
    });
    expect(['throw', 'silent-blocked']).toContain(protoAbuse);

    // AC-08 未注册通道无法从渲染进程触达（无通用 invoke / 无 ipcRenderer）
    const unknownChannel = await page.evaluate(async () => {
      const api = Reflect.get(globalThis, 'aster');
      const result: Record<string, string> = {};
      result['genericInvoke'] = String(typeof Reflect.get(api, 'invoke'));
      result['ipcRenderer'] = String(typeof Reflect.get(globalThis, 'ipcRenderer'));
      try {
        Reflect.get(api, 'invoke');
        Reflect.get(api.agent, 'ping')('aster.v1.evil.echo');
      } catch {
        result['evilCall'] = 'throw';
      }
      return result;
    });
    expect(unknownChannel['genericInvoke']).toBe('undefined');
    expect(unknownChannel['ipcRenderer']).toBe('undefined');

    // AC-09 非法参数：必须收到规范错误码，不能 undefined
    const invalidArgs = await page.evaluate(() =>
      Reflect.get(globalThis, 'aster').agent.ping({ taskId: 123 }),
    );
    expect(invalidArgs.ok).toBe(false);
    expect(invalidArgs.error.code).toBe('ASTER-IPC-INVALID-ARGS');
    expect(typeof invalidArgs.error.traceId).toBe('string');
    expect(invalidArgs.error.traceId.length).toBeGreaterThan(0);
    expect(Array.isArray(invalidArgs.error.recoverActions)).toBe(true);

    // AC-10 window.open 被拒绝：不产生第二个窗口
    const windowCountBefore = app.windows().length;
    const openResult = await page.evaluate(() => {
      try {
        return String(Reflect.apply(Reflect.get(globalThis, 'open'), globalThis, [
          'https://example.com',
        ]));
      } catch {
        return 'throw';
      }
    });
    await page.waitForTimeout(500);
    expect(app.windows().length).toBe(windowCountBefore);
    expect(['null', 'undefined', 'throw']).toContain(openResult);

    // AC-11 外链顶层导航被 will-navigate 拦截
    await page.evaluate(() => {
      Reflect.set(Reflect.get(globalThis, 'location'), 'href', 'https://example.com/accept');
    });
    await page.waitForTimeout(1000);
    expect(page.url().startsWith('file://')).toBe(true);

    // AC-12 CSP：内联脚本被阻断 + connect-src none 阻断外连
    const inlineBlocked = await page.evaluate(async () => {
      const documentRef = Reflect.get(globalThis, 'document');
      const script = documentRef.createElement('script');
      script.textContent = 'globalThis.__inline_probe = 1;';
      documentRef.head.appendChild(script);
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
      return Reflect.get(globalThis, '__inline_probe') === undefined;
    });
    expect(inlineBlocked).toBe(true);

    const egressBlocked = await page.evaluate(async () => {
      try {
        await Reflect.get(globalThis, 'fetch')('https://example.com/accept');
        return false;
      } catch {
        return true;
      }
    });
    expect(egressBlocked).toBe(true);

    const csp = await page.evaluate(() => {
      const meta = Reflect.get(globalThis, 'document').querySelector(
        'meta[http-equiv="Content-Security-Policy"]',
      );
      return meta === null ? '' : String(Reflect.get(meta, 'content'));
    });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain('unsafe-inline');
  } finally {
    await app.close();
  }
});
