/**
 * Electron 主进程入口（M0-T02）。
 *
 * 启动顺序固定为：单实例锁 → app ready → 安全策略 → Agent 监督器启动 →
 * 创建窗口 → 注册 IPC Router/Handlers → 加载本地渲染页。
 * 退出时保证 supervisor 只 stop 一次，并在 will-quit 中最多等待 2s。
 *
 * 作者：Sam（@sam）
 */
import { app, type BrowserWindow } from 'electron';
import path from 'node:path';
import { AgentSupervisor } from './lifecycle/agent-supervisor.js';
import { createUtilityAgentProcess } from './lifecycle/agent-process.js';
import { createLogger } from './lifecycle/logger.js';
import { createIpcHandlers } from './ipc/handlers.js';
import { registerIpcRouter } from './ipc/router.js';
import { applySessionSecurityPolicy, createAllowedUrlPrefixes } from './security.js';
import { DependencyRegistry } from './services/auth/index.js';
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
let stopPromise: Promise<void> | null = null;
let quitAllowed = false;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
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

  // 依赖清单的真实路径接线：随应用根目录交付，运行形态由 Electron app.isPackaged 判定。
  // 仅在打包产物上做启动自检（生产必须解析为 real）；失败只记录码值，不阻断启动（登录时再面向用户报错）。
  // 开发态不执行，避免 cwd 与 fixtures 相对路径不一致造成的启动噪音。
  const identityRegistry = new DependencyRegistry({
    isPackaged: app.isPackaged,
    configManifestPath: path.join(app.getAppPath(), 'config', 'external-deps.manifest.json'),
  });
  if (app.isPackaged) {
    void identityRegistry
      .resolve('idp.dingtalk')
      .then((resolved) => {
        logger.info('deps.idp.dingtalk', {
          mode: resolved.mode,
          profileId: resolved.profileId ?? '',
        });
      })
      .catch((error: unknown) => {
        const code = (error as { code?: unknown }).code;
        logger.error('deps.idp.dingtalk_failed', {
          code: typeof code === 'string' ? code : 'unknown',
        });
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
    }),
  });

  await window.loadFile(rendererHtmlPath);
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
