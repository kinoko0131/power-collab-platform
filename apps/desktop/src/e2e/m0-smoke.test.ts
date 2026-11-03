/**
 * M0 端到端冒烟（spec/33 §3 G1、§5 证据契约；spec/34 §1.4：e2e 位置）。
 * 真实拉起 Electron，验证 preload 暴露面、渲染进程隔离、IPC 往返、Agent 每任务 seq、CSP 与导航拦截。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';

// apps/desktop/src/e2e → 仓库根，共 4 层
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const MAIN_ENTRY = path.join(REPO_ROOT, 'apps/desktop/dist/main/index.js');
const DESKTOP_PACKAGE_JSON = path.join(REPO_ROOT, 'apps/desktop/package.json');
const SMOKE_TASK_ID = 'e2e-smoke';

/** 读取根 package.json 的 version（E2E 断言版本来源） */
function readRootPackageVersion(): string {
  const raw: unknown = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  if (typeof raw === 'object' && raw !== null) {
    const version = Reflect.get(raw, 'version');
    if (typeof version === 'string' && version.length > 0) {
      return version;
    }
  }
  throw new Error('根 package.json 缺少 version');
}

/** electron 包默认导出是 Electron 可执行文件路径字符串 */
function resolveElectronExecutable(): string {
  const desktopRequire = createRequire(DESKTOP_PACKAGE_JSON);
  const resolved: unknown = desktopRequire('electron');
  if (typeof resolved !== 'string') {
    throw new Error('electron 默认导出不是可执行文件路径');
  }
  return resolved;
}

function createLaunchEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  env['ASTER_ENV'] = 'test';
  env['ASTER_BUILD_ID'] = 'e2e-m0';
  return env;
}

/**
 * Electron 启动参数：入口必须是最后一个参数。
 * CI（Linux 无头）下 Chromium 沙箱不可用，追加 --no-sandbox 等参数；
 * 本地（含 macOS）不追加，保持与真实用户环境一致（F-03）。
 */
function createLaunchArgs(): string[] {
  const args: string[] = [];
  if (process.env.CI === 'true' && process.platform === 'linux') {
    args.push('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  }
  args.push(MAIN_ENTRY);
  return args;
}

/** 在页面上下文里读取嵌套字段，避免在 Node 侧依赖 DOM 类型 */
function readPath(value: unknown, ...keys: readonly string[]): unknown {
  let current: unknown = value;
  for (const key of keys) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    current = Reflect.get(current, key);
  }
  return current;
}

async function readAsterKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => Object.keys(Reflect.get(globalThis, 'aster') ?? {}));
}

async function findLeakedGlobals(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    ['require', 'process', 'module', 'ipcRenderer'].filter(
      (key) => Reflect.get(globalThis, key) !== undefined,
    ),
  );
}

async function callGetVersion(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const api = Reflect.get(globalThis, 'aster');
    return api.app.getVersion();
  });
}

async function callHealth(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const api = Reflect.get(globalThis, 'aster');
    return api.app.health();
  });
}

async function callPing(page: Page, taskId: string): Promise<unknown> {
  return page.evaluate(async (id) => {
    const api = Reflect.get(globalThis, 'aster');
    return api.agent.ping({ taskId: id });
  }, taskId);
}

async function waitForAgentReady(page: Page): Promise<unknown> {
  const deadline = Date.now() + 15_000;
  let lastHealth: unknown;
  while (Date.now() < deadline) {
    lastHealth = await callHealth(page);
    if (
      readPath(lastHealth, 'ok') === true &&
      readPath(lastHealth, 'value', 'agent', 'state') === 'ready'
    ) {
      return lastHealth;
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`Agent 未在 15s 内就绪，最后一次 health：${JSON.stringify(lastHealth)}`);
}

it('M0 冒烟：隔离基线 + 版本/健康 + ping seq + CSP + 导航拦截', async () => {
  const rootVersion = readRootPackageVersion();
  const executablePath = resolveElectronExecutable();
  let app: ElectronApplication | undefined;

  try {
    app = await electron.launch({
      executablePath,
      args: createLaunchArgs(),
      cwd: REPO_ROOT,
      env: createLaunchEnv(),
    });

    const page = await app.firstWindow();
    await page.waitForFunction(() => Reflect.get(globalThis, 'aster') !== undefined, undefined, {
      timeout: 15_000,
    });

    // 1) preload 暴露面：白名单必须与契约登记命名空间一致，且不泄露 Node / ipcRenderer 能力
    //    M1 合入 main 后暴露面扩展为 app / agent / workspace / fs / settings / model
    expect((await readAsterKeys(page)).sort()).toEqual([
      'agent',
      'app',
      'fs',
      'model',
      'settings',
      'workspace',
    ]);
    expect(await findLeakedGlobals(page)).toEqual([]);

    // 2) 版本
    const versionEnvelope = await callGetVersion(page);
    if (readPath(versionEnvelope, 'ok') !== true) {
      throw new Error(`app.getVersion 未返回成功信封：${JSON.stringify(versionEnvelope)}`);
    }
    const reportedVersion = readPath(versionEnvelope, 'value', 'version');
    if (typeof reportedVersion !== 'string' || reportedVersion.length === 0) {
      throw new Error(`app.getVersion 缺少 version：${JSON.stringify(versionEnvelope)}`);
    }
    expect
      .soft(reportedVersion, 'value.version 必须等于根 package.json 的 version')
      .toBe(rootVersion);

    const buildId = readPath(versionEnvelope, 'value', 'buildId');
    expect(typeof buildId).toBe('string');
    expect(String(buildId).length).toBeGreaterThan(0);

    // 3) 健康：轮询到 Agent ready（最长 15s，间隔 250ms）
    const healthEnvelope = await waitForAgentReady(page);
    expect(readPath(healthEnvelope, 'value', 'status')).toBe('ok');
    const uptimeMs = readPath(healthEnvelope, 'value', 'uptimeMs');
    expect(typeof uptimeMs).toBe('number');
    expect(Number(uptimeMs)).toBeGreaterThanOrEqual(0);
    const startedAt = readPath(healthEnvelope, 'value', 'startedAt');
    expect(typeof startedAt).toBe('number');
    expect(Number(startedAt)).toBeGreaterThan(0);

    // 4) 同一 taskId 连续 ping：seq 必须严格 +1
    const firstPing = await callPing(page, SMOKE_TASK_ID);
    if (readPath(firstPing, 'ok') !== true) {
      throw new Error(`首次 ping 失败：${JSON.stringify(firstPing)}`);
    }
    expect(readPath(firstPing, 'value', 'seq')).toBe(1);
    expect(readPath(firstPing, 'value', 'pong')).toBe(true);
    expect(readPath(firstPing, 'value', 'echo')).toBe(SMOKE_TASK_ID);
    const agentPid = readPath(firstPing, 'value', 'agentPid');
    expect(typeof agentPid).toBe('number');
    expect(Number(agentPid)).toBeGreaterThan(0);

    const secondPing = await callPing(page, SMOKE_TASK_ID);
    if (readPath(secondPing, 'ok') !== true) {
      throw new Error(`第二次 ping 失败：${JSON.stringify(secondPing)}`);
    }
    expect(readPath(secondPing, 'value', 'seq')).toBe(2);

    // 5) 渲染页在 CSP 下真正执行：DOM 出现版本号与 buildId
    await page.waitForFunction(
      (tokens) => {
        const documentRef = Reflect.get(globalThis, 'document');
        const text = String(documentRef.body.innerText);
        return tokens.every((token) => text.includes(token));
      },
      [reportedVersion, String(buildId)],
      { timeout: 10_000 },
    );

    // 6) will-navigate 拦截远程跳转
    await page.evaluate(() => {
      const locationRef = Reflect.get(globalThis, 'location');
      locationRef.href = 'https://example.com';
    });
    await page.waitForTimeout(1_000);
    expect(page.url().startsWith('file://')).toBe(true);

    // 7) CSP meta 存在
    const hasCspMeta = await page.evaluate(() => {
      const documentRef = Reflect.get(globalThis, 'document');
      return documentRef.querySelector('meta[http-equiv="Content-Security-Policy"]') !== null;
    });
    expect(hasCspMeta).toBe(true);
  } finally {
    if (app !== undefined) {
      const electronProcess = app.process();
      await app.close();
      // 等待进程退出码落定，确认没有残留 Electron 进程
      for (
        let index = 0;
        index < 20 && electronProcess.exitCode === null && !electronProcess.killed;
        index += 1
      ) {
        await new Promise((resolve) => {
          setTimeout(resolve, 100);
        });
      }
      expect
        .soft(
          electronProcess.exitCode !== null || electronProcess.killed,
          '测试结束后不得残留 Electron 进程',
        )
        .toBe(true);
    }
  }
});
