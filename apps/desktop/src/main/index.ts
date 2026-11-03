/**
 * Electron 主进程入口（M0-T02）。
 *
 * 启动顺序固定为：单实例锁 → app ready → 安全策略 → Agent 监督器启动 →
 * 创建窗口 → 注册 IPC Router/Handlers → 加载本地渲染页。
 * 退出时保证 supervisor 只 stop 一次，并在 will-quit 中最多等待 2s。
 *
 * 作者：Sam（@sam）
 */
import { app, powerMonitor, type BrowserWindow } from 'electron';
import type { UpdateCheckRequest, UpdateInstallRequest } from '@aster/contracts';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { AgentSupervisor } from './lifecycle/agent-supervisor.js';
import { createUtilityAgentProcess } from './lifecycle/agent-process.js';
import { createLogger } from './lifecycle/logger.js';
import { createIpcHandlers } from './ipc/handlers.js';
import { registerIpcRouter } from './ipc/router.js';
import { applySessionSecurityPolicy, createAllowedUrlPrefixes } from './security.js';
import {
  loadTrustedKeys,
  loadUpdaterConfig,
  resolveEnvName,
} from './services/updater/config-loader.js';
import { resolveDeviceId } from './services/updater/device.js';
import { UpdateService } from './services/updater/update-service.js';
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
let updaterService: UpdateService | null = null;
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
    updaterService?.stop();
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

  // 更新服务：URL 来自 config/external-deps.manifest.json；密钥环由发布流水线注入。
  // start() 只安排首次检查（30s±20%），不阻塞窗口加载与登录。
  const updaterConfigPath = resolveExternalDepsPath();
  // envName 由运行形态决定（打包态恒 production），清单按 modes[envName] 解析；违规即 fail-closed
  const depEnvName = resolveEnvName(app.isPackaged, process.env['ASTER_ENV']);
  let updaterConfig: ReturnType<typeof loadUpdaterConfig> = null;
  try {
    updaterConfig =
      updaterConfigPath === null
        ? null
        : loadUpdaterConfig(updaterConfigPath, depEnvName, {
            // real 模式下这是唯一来源；缺失则 loadUpdaterConfig 返回 null → 更新被禁用
            baseUrlEnv: process.env['ASTER_UPDATE_BASE_URL'],
          });
  } catch (error) {
    // ASTER-DEP-MODE-ILLEGAL：不回落、不重试，直接禁用更新（fail-closed）
    logger.error('外部依赖清单非法，更新功能已禁用', { error: String(error) });
  }
  const updater: UpdateService | null =
    updaterConfig === null || updaterConfigPath === null
      ? null
      : new UpdateService({
          baseUrl: updaterConfig.baseUrl,
          channel: updaterConfig.channel,
          currentVersion: version,
          currentBuild: Number(process.env['ASTER_BUILD_NUMBER'] ?? 0),
          appPath:
            process.env['ASTER_APP_BUNDLE_PATH'] ?? path.resolve(app.getPath('exe'), '../../..'),
          workDir: path.join(app.getPath('userData'), 'updater'),
          deviceId: resolveDeviceId(path.join(app.getPath('userData'), 'updater')),
          platform: process.platform,
          arch: process.arch,
          trustedKeys: loadTrustedKeys(
            updaterConfig.keyringPath === null
              ? null
              : path.join(path.dirname(updaterConfigPath), updaterConfig.keyringPath),
          ),
          emit: (event) => {
            if (mainWindow !== null && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(event.name, event);
            }
          },
          logger: (message) => logger.info('updater', { message }),
        });
  if (updater !== null) {
    updaterService = updater;
    void updater.start();
    // 睡眠唤醒通常伴随网络恢复：清退避窗口并立即重试（渲染层 online 事件同样走 manual check）
    powerMonitor.on('resume', () => {
      void updater.networkRecovered();
    });
  }

  registerIpcRouter({
    logger,
    getMainWindow: () => mainWindow,
    allowedUrlPrefixes,
    handlers: createIpcHandlers({
      version,
      buildId,
      startedAt,
      agent: agentSupervisor,
      ...(updater === null
        ? {}
        : {
            update: {
              check: (request: UpdateCheckRequest) =>
                updater.check({ manual: request.manual === true }),
              status: () => updater.getStatus(),
              download: async () => ({ status: await updater.download() }),
              install: (request: UpdateInstallRequest) =>
                updater.install({ confirmQuit: request.confirmQuit === true }),
            },
          }),
    }),
  });

  await window.loadFile(rendererHtmlPath);
  // 窗口成功加载视为启动成功，清空崩溃计数与 pending 安装标记
  updater?.recordStartupSuccess();
}

/** 依次尝试环境变量、打包后 resources、开发仓库路径；找不到则更新通道不启用 */
function resolveExternalDepsPath(): string | null {
  const candidates = [
    process.env['ASTER_EXTERNAL_DEPS_PATH'],
    path.join(process.resourcesPath, 'config', 'external-deps.manifest.json'),
    path.join(app.getAppPath(), 'config', 'external-deps.manifest.json'),
  ];
  return (
    candidates.find(
      (candidate): candidate is string => candidate !== undefined && existsSync(candidate),
    ) ?? null
  );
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
