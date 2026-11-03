/**
 * Electron 主进程入口（M0-T02）。
 *
 * 启动顺序固定为：单实例锁 → app ready → 安全策略 → Agent 监督器启动 →
 * 创建窗口 → 注册 IPC Router/Handlers → 加载本地渲染页。
 * 退出时保证 supervisor 只 stop 一次，并在 will-quit 中最多等待 2s。
 *
 * 作者：Sam（@sam）
 */
import { app, powerMonitor, shell, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentSupervisor } from './lifecycle/agent-supervisor.js';
import { createUtilityAgentProcess } from './lifecycle/agent-process.js';
import { createLogger } from './lifecycle/logger.js';
import { assembleAuth } from './ipc/auth-host.js';
import { createIpcHandlers } from './ipc/handlers.js';
import { registerIpcRouter } from './ipc/router.js';
import { createRevokeRetryHook } from './services/auth/index.js';
import type { RevokeRetryHook } from './services/auth/index.js';
import { applySessionSecurityPolicy, createAllowedUrlPrefixes } from './security.js';
import { createMainWindow } from './window.js';

/**
 * esbuild 构建期注入的版本号（来源为根 package.json）。
 * 此处声明供 TypeScript 静态检查使用。
 */
declare const __APP_VERSION__: string;

const logger = createLogger({ module: 'desktop-main' });

// 构建产物固定为 dist/main/index.js，由此推导其余入口的绝对路径
const entryDir = __dirname;
const preloadPath = path.join(entryDir, '..', 'preload', 'index.js');
const rendererHtmlPath = path.join(entryDir, '..', 'renderer', 'index.html');
const agentWorkerPath = path.join(entryDir, '..', 'workers', 'agent', 'index.js');
const allowedUrlPrefixes = createAllowedUrlPrefixes(rendererHtmlPath);

let mainWindow: BrowserWindow | null = null;
let supervisor: AgentSupervisor | null = null;
let revokeHook: RevokeRetryHook | null = null;
let stopPromise: Promise<void> | null = null;
let quitAllowed = false;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 返回第一个存在的候选路径；开发态资源探测专用，打包态只认 app root */
function firstExisting(candidates: readonly string[]): string | undefined {
  return candidates.find((candidate) => existsSync(candidate));
}

/**
 * before-quit 只触发一次 stop；will-quit 先拦截，等 stop 完成（最多 2s）
 * 或超时后再放行，避免重复进入退出流程导致进程悬挂。
 */
function registerQuitHandlers(): void {
  app.on('before-quit', () => {
    if (stopPromise !== null) {
      return;
    }
    logger.info('app.quit');
    // 退出先停调度，避免退出流程里继续发起网络请求
    revokeHook?.stop();
    const current = supervisor;
    stopPromise =
      current === null
        ? Promise.resolve()
        : current.stop().catch(() => {
            logger.error('app.stop_failed', { result: 'error' });
          });
  });

  app.on('will-quit', (event) => {
    if (quitAllowed) {
      return;
    }
    event.preventDefault();
    const pending = stopPromise ?? Promise.resolve();
    void Promise.race([pending, delay(2000)]).then(() => {
      quitAllowed = true;
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}

function focusExistingWindow(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  logger.info('app.second_instance', { reason: 'focus' });
}

async function start(): Promise<void> {
  await app.whenReady();
  applySessionSecurityPolicy();
  logger.info('app.start', { pid: process.pid });

  // 构建期注入版本（见 scripts/build.mjs），避免无 package.json 的启动路径回落到 Electron 版本
  const version = __APP_VERSION__;
  const buildId = process.env['ASTER_BUILD_ID'] ?? version;
  const startedAt = Date.now();

  const agentSupervisor = new AgentSupervisor({
    spawn: () =>
      createUtilityAgentProcess({ workerPath: agentWorkerPath, moduleName: 'aster-agent' }),
    logger,
  });
  supervisor = agentSupervisor;
  agentSupervisor.start();

  // 依赖清单路径：构建期由 scripts/build.mjs 把仓库根 config/ 复制到 app root（dist 之外），
  // 因此 bundled 与 `electron dist/main/index.js` 都解析到同一位置。
  // 开发态也装配身份运行时（manifest development/test=mock，自模拟回调跑通登录）；
  // 打包态必须解析到真实 manifest，缺失由注册表 fail-closed 抛 ASTER-DEP-CONTRACT-MISMATCH。
  const appRoot = app.getAppPath();
  // dist/main → 仓库根，仅开发态用于向上探测资源
  const repoRootFromDist = path.resolve(entryDir, '..', '..', '..', '..');
  const configManifestPath = app.isPackaged
    ? path.join(appRoot, 'config', 'external-deps.manifest.json')
    : (firstExisting([
        path.join(appRoot, 'config', 'external-deps.manifest.json'),
        path.join(repoRootFromDist, 'config', 'external-deps.manifest.json'),
        path.resolve(process.cwd(), 'config', 'external-deps.manifest.json'),
      ]) ?? path.join(appRoot, 'config', 'external-deps.manifest.json'));
  const fixturesRoot = app.isPackaged
    ? undefined
    : firstExisting([
        path.resolve(process.cwd(), 'fixtures', 'mock', 'dingtalk-oidc'),
        path.join(repoRootFromDist, 'fixtures', 'mock', 'dingtalk-oidc'),
      ]);

  let authRuntime: Awaited<ReturnType<typeof assembleAuth>> | undefined;
  try {
    // 启动时解析一次，结果直接注入 AuthService；IPC 通道不再重复解析
    const runtime = await assembleAuth({
      isPackaged: app.isPackaged,
      configManifestPath,
      ...(fixturesRoot === undefined ? {} : { fixturesRoot }),
      dir: path.join(app.getPath('userData'), 'auth'),
      deviceId: os.hostname() || 'device-unknown',
      logger,
      openBrowser: (url) => shell.openExternal(url),
    });
    authRuntime = runtime;
    logger.info('deps.idp.dingtalk', { result: runtime.resolved.mode });
    logger.info('auth.service_assembled', { result: runtime.resolved.mode });
  } catch (error: unknown) {
    const code = (error as { code?: unknown }).code;
    logger.error('deps.idp.dingtalk_failed', {
      code: typeof code === 'string' ? code : 'unknown',
    });
  }

  const window = createMainWindow({
    preloadPath,
    logger,
    // 仅测试环境开放 DevTools；prod 与 dev 一律关闭
    devToolsEnabled: process.env['ASTER_ENV'] === 'test',
    allowedUrlPrefixes,
  });
  mainWindow = window;
  window.on('closed', () => {
    mainWindow = null;
  });

  registerIpcRouter({
    logger,
    getMainWindow: () => mainWindow,
    allowedUrlPrefixes,
    handlers: createIpcHandlers({
      version,
      buildId,
      startedAt,
      agent: agentSupervisor,
      ...(authRuntime === undefined
        ? {}
        : { host: { auth: authRuntime.host }, taskGate: authRuntime.taskGate }),
    }),
  });

  // 先渲染界面，再在后台启动恢复：恢复慢不得拖住首屏（门禁由 startup 状态拦截任务）
  await window.loadFile(rendererHtmlPath);

  if (authRuntime !== undefined) {
    const runtime = authRuntime;
    // 后台恢复会话：restored 进可用态 / unauthenticated 静默回登录 / offline 保留凭证
    void runtime.startupAuth.restore();
    // 吊销补偿：启动立即补一次，之后定时补；系统从睡眠恢复时也立即补
    const hook = createRevokeRetryHook({
      sessions: runtime.sessions,
      logger,
      intervalMs: 30_000,
    });
    revokeHook = hook;
    hook.start();
    powerMonitor.on('resume', () => {
      // 休眠/唤醒常伴随网络恢复：离线态再试一次恢复，已有凭证无需重扫
      if (runtime.startupAuth.state() === 'offline') {
        void runtime.startupAuth.restore();
      }
      void hook.checkNow();
    });
  }
}

registerQuitHandlers();

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  // 第二实例不创建任何窗口或进程，立即退出，交由已有实例聚焦
  logger.info('app.second_instance_exit', { reason: 'single-instance-lock' });
  app.quit();
} else {
  // 必须在 ready 之前开启全局沙箱，否则渲染进程仍有 Node 能力
  app.enableSandbox();
  app.on('second-instance', focusExistingWindow);
  void start().catch(() => {
    logger.error('app.start_failed', { result: 'error' });
    app.quit();
  });
}
