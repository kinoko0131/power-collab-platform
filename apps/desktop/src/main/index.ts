/**
 * Electron 主进程入口（M0-T02）。
 *
 * 启动顺序固定为：单实例锁 → app ready → 安全策略 → Agent 监督器启动 →
 * 创建窗口 → 注册 IPC Router/Handlers → 加载本地渲染页。
 * 退出时保证 supervisor 只 stop 一次，并在 will-quit 中最多等待 2s。
 *
 * 作者：Sam（@sam）
 */
import { app, dialog, type BrowserWindow } from 'electron';
import path from 'node:path';
import { ApprovalService } from './agent/approval-service.js';
import { AgentEventHub } from './agent/event-hub.js';
import { createHostAdapters, type HostAdapters } from './host/index.js';
import { AgentSupervisor } from './lifecycle/agent-supervisor.js';
import { createUtilityAgentProcess } from './lifecycle/agent-process.js';
import { createLogger } from './lifecycle/logger.js';
import { createIpcHandlers } from './ipc/handlers.js';
import { registerIpcRouter } from './ipc/router.js';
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
let hostAdapters: HostAdapters | null = null;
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
    // 关闭文件监听器，避免退出时残留句柄
    void hostAdapters?.dispose().catch(() => {
      logger.error('app.dispose_failed', { result: 'error' });
    });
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

  // 事件中心：唯一的 M→R 投影出口；审批与模型增量都通过它推送
  const events = new AgentEventHub({ logger });

  // 审批服务先于宿主创建：回合端口的 approval 停点需要注册等待
  const approvalService = new ApprovalService({
    emit: (input) => events.publish(input),
    emitRuntime: (name, input) => events.publishRuntime(name, input),
    hasAnswerer: () => events.hasSubscribers(),
  });

  // 宿主装配：workspace/fs 走真实库；model 走 M3 网关并把 text.delta 投影到事件中心。
  // 会话/回合端口在这里实例化并注入，运行期不再返回 SESSION/AGENT-UNAVAILABLE。
  const userData = app.getPath('userData');
  const host = createHostAdapters({
    recentStorePath: path.join(userData, 'recent-projects.json'),
    agentStateRoot: path.join(userData, 'agent-state'),
    checkpointRoot: path.join(userData, 'checkpoints'),
    events,
    approvals: approvalService,
    model: {
      emit: (input) => {
        events.publish(input);
      },
    },
    onStoreCorrupt: () => {
      logger.warn('workspace.store_corrupt', { code: 'ASTER-WORKSPACE-STORE-CORRUPT' });
    },
  });
  hostAdapters = host;

  const window = createMainWindow({
    preloadPath,
    logger,
    // 仅测试环境开放 DevTools；prod 与 dev 一律关闭
    devToolsEnabled: process.env['ASTER_ENV'] === 'test',
    allowedUrlPrefixes,
  });
  mainWindow = window;
  window.on('closed', () => {
    // 窗口销毁后不再有审批应答者，悬挂请求立即失败（fail-closed）
    approvalService.abortAll('window-closed');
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
      host,
      approvals: approvalService,
      events,
      // 会话/回合端口在装配根注入：session.load / agent.runStep 等走真实实现
      sessions: host.sessions,
      turns: host.turns,
      pickFolder: async () => {
        if (mainWindow === null || mainWindow.isDestroyed()) {
          return null;
        }
        const selected = await dialog.showOpenDialog(mainWindow, {
          title: '选择项目目录',
          properties: ['openDirectory'],
        });
        return selected.canceled ? null : (selected.filePaths[0] ?? null);
      },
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
