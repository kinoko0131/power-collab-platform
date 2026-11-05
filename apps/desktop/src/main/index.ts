/**
 * Electron 主进程入口（M0-T02）。
 *
 * 启动顺序固定为：单实例锁 → app ready → 安全策略 → Agent 监督器启动 →
 * 创建窗口 → 注册 IPC Router/Handlers → 加载本地渲染页。
 * 退出时保证 supervisor 只 stop 一次，并在 will-quit 中最多等待 2s。
 *
 * 作者：Sam（@sam）
 */
import {
  app,
  dialog,
  powerMonitor,
  safeStorage,
  session,
  shell,
  type BrowserWindow,
} from 'electron';
import {
  createAppError,
  createTraceId,
  FS_EVENTS_CHANNEL,
  type ModelChatResult,
  type TerminalCancelRequest,
  type TerminalRunRequest,
  type UpdateCheckRequest,
  type UpdateInstallRequest,
} from '@aster/contracts';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApprovalService } from './agent/approval-service.js';
import { AgentEventHub } from './agent/event-hub.js';
import { createAutomationHost } from './host/automation-host.js';
import { MarketEventHub } from './host/market-events.js';
import { buildMarketWiring } from './market/market-wiring.js';
import { installAuditExportMenu } from './audit/menu.js';
import { createHostAdapters, type HostAdapters } from './host/index.js';
import { TerminalEventHub } from './terminal/terminal-events.js';
import { TerminalService } from './terminal/terminal-service.js';
import { createAgentStateStore } from './host/agent-state-store.js';
import { createPreviewArtifactStore } from './preview-artifacts.js';
import { createPreviewGuestRegistry } from './preview-guest.js';
import { armPreviewRequestEgressGate, createPreviewService } from './preview-service.js';
import { PREVIEW_PARTITION, previewEgressPolicyFromEnv } from './preview-policy.js';
import { ALLOWED_HOSTS_ENV, parseAllowlist, resolveModelProfile } from './host/model-egress.js';
import { createModelSettingsHost, createUserEndpointStore } from './host/model-settings-host.js';
import { createSettingsBridge } from './host/settings-bridge.js';
import { AgentSupervisor } from './lifecycle/agent-supervisor.js';
import { createUtilityAgentProcess } from './lifecycle/agent-process.js';
import { createLogger } from './lifecycle/logger.js';
import { createAccountHost } from './ipc/account-host.js';
import { assembleAuth } from './ipc/auth-host.js';
import { createIpcHandlers } from './ipc/handlers.js';
import { registerIpcRouter } from './ipc/router.js';
import { isPackagedRun } from './services/runtime-mode.js';
import { createRevokeRetryHook } from './services/auth/index.js';
import type { RevokeRetryHook } from './services/auth/index.js';
import {
  applySessionSecurityPolicy,
  configurePreviewSession,
  createAllowedUrlPrefixes,
} from './security.js';
import {
  createApiKeySettings,
  migrateLegacySettings,
  type ApiKeySettings,
} from './services/settings/api-key-settings.js';
import { createElectronSafeStorageBackend } from './services/settings/electron-safe-storage.js';
import { assembleEnterprisePolicy } from './services/enterprise-policy-assembly.js';
import { createSecretStore } from './services/settings/secret-store.js';
import {
  externalDepsCandidates,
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

// 产品显示名统一为中文名；npm scope（@aster/*）仅作为内部包名保留，不面向用户
app.setName('电力协作平台');

const logger = createLogger({ module: 'desktop-main' });

// 构建产物固定为 dist/main/index.js，由此推导其余入口的绝对路径
const entryDir = __dirname;
const preloadPath = path.join(entryDir, '..', 'preload', 'index.js');
const rendererHtmlPath = path.join(entryDir, '..', 'renderer', 'index.html');
const agentWorkerPath = path.join(entryDir, '..', 'workers', 'agent', 'index.js');
const allowedUrlPrefixes = createAllowedUrlPrefixes(rendererHtmlPath);

/**
 * 文本回答步骤等待模型回合收尾的上限。
 * 必须显著小于 `agentRunStep.timeoutMs`（120s）：等满超时要以步骤失败收尾，
 * 而不是让 IPC 先超时、界面看不到错误码。
 */
const TURN_ANSWER_WAIT_MS = 90_000;

let mainWindow: BrowserWindow | null = null;
let supervisor: AgentSupervisor | null = null;
let revokeHook: RevokeRetryHook | null = null;
let hostAdapters: HostAdapters | null = null;
let updaterService: UpdateService | null = null;
let terminalService: TerminalService | null = null;
/** 自动化调度器：退出时先停，避免退出流程继续发起模型请求 */
let automationScheduler: { stop(): void } | null = null;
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
    updaterService?.stop();
    // 终端子进程按进程组回收，避免退出后残留
    terminalService?.dispose();
    // 退出先停调度，避免退出流程里继续发起模型请求
    automationScheduler?.stop();
    if (stopPromise !== null) {
      return;
    }
    logger.info('app.quit');
    // 退出先停调度，避免退出流程里继续发起网络请求
    revokeHook?.stop();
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
  // 预览专用会话必须在任何 <webview> 创建前配置完成（权限拒绝 + 禁下载）
  configurePreviewSession();
  // 出网闸门必须在首屏之前挂上：shouldAttachPreview 只判协议、will-navigate 锁只覆盖文档导航，
  // 首次 `src` 加载与页面自取子资源由分区级请求闸门按同一份主机清单拦截（复用 checkPreviewEgress）。
  armPreviewRequestEgressGate({
    session: session.fromPartition(PREVIEW_PARTITION),
    policy: previewEgressPolicyFromEnv(),
    logger,
  });
  logger.info('app.start', { pid: process.pid });

  // 构建期注入版本（见 scripts/build.mjs），避免无 package.json 的启动路径回落到 Electron 版本
  const version = __APP_VERSION__;
  // 关于面板显式使用中文产品名，避免依赖系统从包名推导
  if (process.platform === 'darwin') {
    app.setAboutPanelOptions({
      applicationName: '电力协作平台',
      applicationVersion: version,
    });
  }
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
  // 运行形态唯一口径：直启（dev:desktop）时 app.isPackaged 也为 true，必须叠加 defaultApp。
  // 身份、更新、模型档位三处共用此值，禁止各自再读 app.isPackaged。
  const packaged = isPackagedRun(app, process.defaultApp);
  const configManifestPath = packaged
    ? path.join(appRoot, 'config', 'external-deps.manifest.json')
    : (firstExisting([
        path.join(appRoot, 'config', 'external-deps.manifest.json'),
        path.join(repoRootFromDist, 'config', 'external-deps.manifest.json'),
        path.resolve(process.cwd(), 'config', 'external-deps.manifest.json'),
      ]) ?? path.join(appRoot, 'config', 'external-deps.manifest.json'));
  const fixturesRoot = packaged
    ? undefined
    : firstExisting([
        path.resolve(process.cwd(), 'fixtures', 'mock', 'dingtalk-oidc'),
        path.join(repoRootFromDist, 'fixtures', 'mock', 'dingtalk-oidc'),
      ]);

  // 身份装配结果：host / taskGate / startupAuth 均从同一 runtime 取用
  let authRuntime: Awaited<ReturnType<typeof assembleAuth>> | undefined;
  try {
    // 启动时解析一次，结果直接注入 AuthService；IPC 通道不再重复解析
    const runtime = await assembleAuth({
      isPackaged: packaged,
      configManifestPath,
      ...(fixturesRoot === undefined ? {} : { fixturesRoot }),
      dir: path.join(app.getPath('userData'), 'auth'),
      deviceId: os.hostname() || 'device-unknown',
      logger,
      openBrowser: (url) => shell.openExternal(url),
    });
    // 启动恢复在窗口加载后异步执行，见下方 authRuntime 分支（不阻塞首屏）
    authRuntime = runtime;
    logger.info('deps.idp.dingtalk', { result: runtime.resolved.mode });
    logger.info('auth.service_assembled', { result: runtime.resolved.mode });
  } catch (error: unknown) {
    const code = (error as { code?: unknown }).code;
    logger.error('deps.idp.dingtalk_failed', {
      code: typeof code === 'string' ? code : 'unknown',
    });
  }

  // 事件中心：唯一的 M→R 投影出口；审批与模型增量都通过它推送
  const events = new AgentEventHub({ logger });
  // 市场变化缓存式推送：安装/更新/卸载/启停完成后立即通知页面，renderer 不轮询
  const marketEvents = new MarketEventHub();

  // 审批服务先于宿主创建：回合端口的 approval 停点需要注册等待
  const approvalService = new ApprovalService({
    emit: (input) => events.publish(input),
    emitRuntime: (name, input) => events.publishRuntime(name, input),
    hasAnswerer: () => events.hasSubscribers(),
  });

  // 宿主装配：workspace/fs 走真实库；model 走 M3 网关并把 text.delta 投影到事件中心。
  // 会话/回合端口在这里实例化并注入，运行期不再返回 SESSION/AGENT-UNAVAILABLE。
  const userData = app.getPath('userData');

  // P7 二期：预览 guest 登记表 + 截图产物目录。截图必须真落盘，
  // 产物根放在 userData 下，与 agent-state 并存；任务视图只存 artifactId。
  const previewGuests = createPreviewGuestRegistry();
  const previewArtifacts = createPreviewArtifactStore({
    root: path.join(userData, 'artifacts'),
  });
  const agentStore = createAgentStateStore(path.join(userData, 'agent-state'));
  const previewService = createPreviewService({
    guests: previewGuests,
    artifacts: previewArtifacts,
    tasks: agentStore,
    openPath: async (target) => shell.openPath(target),
    logger,
  });
  // IPC 适配器：请求已过通道 schema，这里只转发到同一份服务实现
  const previewHost: NonNullable<HostAdapters['preview']> = {
    navigate: (request) => previewService.navigate(request),
    screenshot: (request) => previewService.screenshot(request),
    console: (request) =>
      previewService.readConsole(
        request.limit === undefined
          ? { traceId: request.traceId, sessionId: request.sessionId }
          : { traceId: request.traceId, sessionId: request.sessionId, limit: request.limit },
      ),
    openArtifact: (request) => previewService.openArtifact(request),
  };

  // K3 设置宿主接线：端点记录 + 应用偏好落盘，apiKey 只进 safeStorage（绝不写明文）
  const settingsDir = path.join(userData, 'settings');
  const secretBackend = createElectronSafeStorageBackend();
  const modelProfile = resolveModelProfile(packaged);
  // 一次性迁移：旧混合结构里的选择/keyRef 搬到 app-preferences.json，端点字段留在授权清单。
  // 失败不阻塞启动（设置损坏仍由 settings.get 暴露 ASTER-SETTINGS-STORE）
  await migrateLegacySettings({
    dir: settingsDir,
    log: (line) => logger.info(line),
  }).catch((error: unknown) => {
    logger.warn('settings.legacy_migration_failed', { error: String(error) });
  });
  // 自定义模型端点：与授权清单同目录；启动时预热内存快照，模型列表与校验读同一份
  const userEndpoints = createUserEndpointStore({ dir: settingsDir, clock: { now: Date.now } });
  await userEndpoints.prime().catch((error: unknown) => {
    logger.warn('settings.user_endpoints_corrupt', { error: String(error) });
  });
  // 密钥仓库单实例：apiKeySettings 与自定义模型写入面共用同一加密后端
  const secretStore = createSecretStore({
    dir: settingsDir,
    backend: secretBackend,
    clock: { now: Date.now },
  });
  // 企业策略锁（spec/34 F-SET-06）：装配层注入策略文档 → 一个守卫实例 → 两条真实写路径共用。
  // `document` 是注入参数：本仓库尚无下发通道（`settings.set`/`model.save` 之外没有任何传输层），
  // 下发协议与信任根属需要 ADR 的决策，这里不自造 IPC 通道、端点或数据表；
  // 缺省即"无后台的单机部署"（spec/53 §9：V1 不做组织级远程锁定），此时写路径不受约束。
  // 一旦传入文档而装载失败，装配返回的守卫会把受治理的写入一律拒掉（fail-closed）。
  const enterprisePolicy = await assembleEnterprisePolicy({
    auditFile: path.join(settingsDir, 'settings-audit.jsonl'),
    clock: { now: Date.now },
    storageMode: safeStorage.isEncryptionAvailable() ? 'system-keychain' : 'encrypted-file',
    log: (level, event, fields) =>
      level === 'info' ? logger.info(event, fields) : logger.warn(event, fields),
  });
  const apiKeySettings: ApiKeySettings = createApiKeySettings({
    dir: settingsDir,
    secrets: secretStore,
    clock: { now: Date.now },
    // 仅作记录来源的元数据；后端不可用时 SecretStore 自身 fail-closed，不存在明文降级
    secretStorageMode: safeStorage.isEncryptionAvailable() ? 'system-keychain' : 'encrypted-file',
    // 生产构建不出现 apiKey 写入路径
    allowApiKey: modelProfile === 'dev',
    // 内置端点只在 dev/test 可见，其授权规则与存储写入开关同源
    allowBuiltinEndpoints: modelProfile === 'dev',
    // 选择校验源 = 预置 ∪ 用户自定义端点
    userEndpointIds: async () => userEndpoints.list().map((record) => record.endpointId),
    // 与自定义模型写入面同一个守卫实例：两条写路径共用一份裁决与一份拒绝审计
    policy: enterprisePolicy.guard,
  });
  const settingsBridge = createSettingsBridge(apiKeySettings);
  // 预热快照，使同步的 model.list() 启动即可用（失败不阻塞启动，由 settings.get 暴露错误）
  await settingsBridge.prime();

  // M1 市场端口：装配判定整体搬到 `market/market-wiring.ts`（安全审查 H-3），原因是
  // 「打包态 + 夹具文件都在 + 两个 env 都配好」这一组合在原实现里会被放行。
  // 现在：打包态只认外部密钥环（ASTER_MARKET_KEYRING_PATH 或随包配置目录下的 market-keyring.json，
  // 由发布流水线注入），仓库夹具公钥在该路径上根本不被读取；缺锚或缺安装源即市场不接线（fail-closed）。
  const adminBaseUrl = process.env['ASTER_ADMIN_BASE_URL'];
  const marketRoot = path.join(repoRootFromDist, 'examples', 'm1-market');
  // 夹具公钥与夹具安装源：只有 dev/test 信任锚才会用到
  const marketKeyPath = path.join(marketRoot, 'keys', 'm1-test-key.pub');
  const marketFixtureCatalogDir = path.join(marketRoot, 'plugins', 'hello-world');
  const externalDepsPath = resolveExternalDepsPath();
  const marketConfigDir =
    externalDepsPath === null ? path.dirname(configManifestPath) : path.dirname(externalDepsPath);
  const marketWiring = buildMarketWiring({
    packaged,
    env: process.env,
    configDir: marketConfigDir,
    fixtureKeyPath: marketKeyPath,
    fixtureCatalogDir: marketFixtureCatalogDir,
    installRoot: path.join(userData, 'market', 'plugins'),
    auditFile: path.join(userData, 'market', 'audit', 'market.jsonl'),
    // 文件入参授权根的默认值：用户「文稿」目录，不再写死 demo 目录
    appDocumentsDir: app.getPath('documents'),
    tokenProvider: () => authRuntime?.sessions.currentSession()?.accessToken ?? null,
  });
  // 生效信任锚必须可观测：装配与否都留结构化事件，字段只到文件名与密钥 id 级别
  for (const entry of marketWiring.logs) {
    if (entry.level === 'info') logger.info(entry.event, entry.fields);
    else logger.warn(entry.event, entry.fields);
  }
  const market = marketWiring.options;

  const host = createHostAdapters({
    recentStorePath: path.join(userData, 'recent-projects.json'),
    agentStateRoot: path.join(userData, 'agent-state'),
    checkpointRoot: path.join(userData, 'checkpoints'),
    // 逐 hunk 审阅决策审计（可随审计导出复核；不含文件内容）
    diffAuditFile: path.join(userData, 'audit', 'diff-review.jsonl'),
    events,
    // 会话/任务存储由组合根先建：预览产物的任务视图投影复用同一实例
    agentStore,
    // P7 二期：guest 登记表 + 产物落盘 + 任务视图投影，IPC 与 agent 工具共用
    preview: previewHost,
    previewToolPort: previewService,
    // 市场状态变化经此进入 market.events 推送面
    onMarketChange: (draft) => marketEvents.publish(draft),
    // K3 端口：settings.get/set 走真实加密存储；模型侧解密取 Key（缺 Key → ASTER-SECRET-UNAVAILABLE）
    settings: settingsBridge.settings,
    model: {
      settings: settingsBridge.model,
      // 用户自定义端点并入同一次 catalog 读取：列表与派发同源
      userEndpoints: () => userEndpoints.list(),
      // M1：打包态 fail-closed，只允许内网/白名单私有端点；开发态放行官方云端
      profile: modelProfile,
      emit: (input) => {
        events.publish(input);
      },
    },
    onStoreCorrupt: () => {
      logger.warn('workspace.store_corrupt', { code: 'ASTER-WORKSPACE-STORE-CORRUPT' });
    },
    // fs.events：订阅后由主进程主动推送（单窗口应用，直接发给当前窗口）
    onFsEvent: (batch) => {
      if (mainWindow === null || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send(FS_EVENTS_CHANNEL, batch);
    },
    ...(market === undefined ? {} : { market }),
    // 组合根按回合驱动 model.chat，因此文本回答步骤可以等回合收尾再裁决判据；
    // 90s 留足长回答，同时必须小于 agent.runStep 的 120s IPC 超时，
    // 否则步骤失败会被 ASTER-TIMEOUT 吞掉、界面看不到错误码。
    turnAnswerWaitMs: TURN_ANSWER_WAIT_MS,
  });
  hostAdapters = host;

  // P1 终端：会话 → 项目 → 已打开工作区；restricted/只读在服务层直接拒绝
  const terminalEvents = new TerminalEventHub();
  const terminals = new TerminalService({
    resolveProjectId: async (sessionId) => {
      const listed = await host.sessions.list(AbortSignal.timeout(2_000));
      const session = listed.sessions.find((entry) => entry.id === sessionId);
      return session?.projectId ?? null;
    },
    workspaceForProject: (projectId) => {
      const info = host.workspaceForProject(projectId);
      if (info === null) return null;
      return {
        rootPath: info.root.realRootPath,
        readOnly: info.readOnly,
        trustState: info.trustState,
      };
    },
    emit: (event) => terminalEvents.publish(event),
  });
  terminalService = terminals;

  // 账户只读端口：设置页许可判定与 account.get 共用同一次 /me 读取语义
  const accountHost = createAccountHost({
    adminBaseUrl,
    currentSession: () => authRuntime?.sessions.currentSession() ?? null,
  });

  // 自定义模型写入面：save/remove 独立通道；许可 fail-closed（读取失败即 deny）
  const modelSettings = createModelSettingsHost({
    store: userEndpoints,
    secrets: secretStore,
    clock: { now: Date.now },
    auditFile: path.join(settingsDir, 'settings-audit.jsonl'),
    profile: modelProfile,
    allowlist: new Set(parseAllowlist(process.env[ALLOWED_HOSTS_ENV])),
    presetIds: async () =>
      (await apiKeySettings.authorizedEndpoints())
        .filter((record) => record.enabled)
        .map((record) => record.endpointId),
    currentSelection: async () => (await apiKeySettings.snapshot()).preferences.modelId ?? null,
    // 回落写入走同一 settings.set 服务，避免两份偏好文件
    selectModel: async (endpointId) => {
      await apiKeySettings.set({ preferences: { modelId: endpointId } });
    },
    licenses: async () =>
      (await accountHost({ traceId: 'model-license-check' }, new AbortController().signal))
        .licenses,
    verify: (draft, traceId, signal) => host.model.verify(draft, traceId, signal),
    // 同上：BYO 端点的新建/更新/删除也过同一个企业策略守卫（锁定项本地写 100% 拒绝）
    policy: enterprisePolicy.guard,
  });

  // 自动化：定义/账本落 userData/automation-state，执行走用户当前选中的模型端点
  const automationHost = createAutomationHost({
    dir: path.join(userData, 'automation-state'),
    model: {
      chat: (request, signal) => {
        const chat = host.model?.chat;
        if (chat === undefined) {
          throw createAppError('ASTER-MODEL-UNAVAILABLE', request.traceId);
        }
        return chat(request, signal) as Promise<ModelChatResult>;
      },
    },
    gate: {
      me: async (signal) => {
        const me = authRuntime?.host.me;
        if (me === undefined) return { authenticated: false, mode: 'real' as const };
        return (await me({ traceId: createTraceId() }, signal)) as {
          authenticated: boolean;
          mode: 'mock' | 'real';
        };
      },
      account: async (signal) => accountHost({ traceId: createTraceId() }, signal),
    },
    logger,
  });
  automationScheduler = automationHost.scheduler;

  const window = createMainWindow({
    preloadPath,
    logger,
    // 仅测试环境开放 DevTools；prod 与 dev 一律关闭
    devToolsEnabled: process.env['ASTER_ENV'] === 'test',
    allowedUrlPrefixes,
    previewGuests,
  });
  mainWindow = window;
  // 桌面端唯一的审计导出入口：主进程菜单 + 本地哈希链校验，不新增 IPC 通道
  installAuditExportMenu({
    sources: [
      { label: 'market', path: path.join(userData, 'market', 'audit', 'market.jsonl') },
      { label: 'settings', path: path.join(settingsDir, 'settings-audit.jsonl') },
      { label: 'diff-review', path: path.join(userData, 'audit', 'diff-review.jsonl') },
    ],
    appVersion: app.getVersion(),
    getWindow: () => mainWindow,
    warn: (message) => logger.warn('audit export', { message }),
  });
  window.on('closed', () => {
    // 窗口销毁后不再有审批应答者，悬挂请求立即失败（fail-closed）
    approvalService.abortAll('window-closed');
    mainWindow = null;
  });

  // 更新服务：URL 来自 config/external-deps.manifest.json；密钥环由发布流水线注入。
  // start() 只安排首次检查（30s±20%），不阻塞窗口加载与登录。
  const updaterConfigPath = resolveExternalDepsPath();
  // envName 由运行形态决定（打包态恒 production），清单按 modes[envName] 解析；违规即 fail-closed
  const depEnvName = resolveEnvName(packaged, process.env['ASTER_ENV']);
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
          // real 模式命中服务端通道端点；mock 继续用本地静态夹具，避免开发态需要后台
          ...(updaterConfig.mode === 'real'
            ? {
                manifestPath: ({
                  platform,
                  arch,
                  channel,
                }: {
                  platform: NodeJS.Platform;
                  arch: string;
                  channel: string;
                }) => `updates/${platform}/${arch}/${channel}/manifest.json`,
              }
            : {}),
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
      // 市场变化订阅：与 agent 事件中心平行的独立推送面
      marketEvents,
      // 宿主适配器并入 K3 身份端口与 K8 更新端口：缺省对应通道保持 UNIMPLEMENTED
      host: {
        ...host,
        // 自定义模型写入面：与 settings.set 分离的两条通道
        model: { ...host.model, save: modelSettings.save, remove: modelSettings.remove },
        // 账户页只读：复用身份会话 token 调后台 /me，桌面端不提供写通道
        account: { get: accountHost },
        // P1 终端：执行与事件订阅都由主进程真实服务提供
        terminal: {
          run: (request: TerminalRunRequest) => terminals.run(request),
          cancel: async (request: TerminalCancelRequest) => terminals.cancel(request.terminalId),
          events: terminalEvents,
        },
        ...(authRuntime === undefined ? {} : { auth: authRuntime.host }),
        automation: {
          list: automationHost.ports.list,
          apply: automationHost.ports.apply,
          run: automationHost.ports.run,
          runs: automationHost.ports.runs,
        },
        ...(updater === null
          ? {}
          : {
              update: {
                check: (request: UpdateCheckRequest) =>
                  updater.check({ manual: request.manual === true }),
                status: async () => updater.getStatus(),
                download: async () => ({ status: await updater.download() }),
                install: (request: UpdateInstallRequest) =>
                  updater.install({ confirmQuit: request.confirmQuit === true }),
              },
            }),
      },
      // 发起任务前经会话/启动恢复门禁；缺省时不拦截（仅测试/无身份装配）
      ...(authRuntime === undefined ? {} : { taskGate: authRuntime.taskGate }),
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
        const selectedPath = selected.canceled ? null : (selected.filePaths[0] ?? null);
        if (selectedPath === null) return null;
        // 选目录即打开：注册 descriptor、写入最近项目并成为活动根；
        // 失败不阻断返回路径，显式 workspace.open 仍是权威入口（spec/54 §8）。
        await host.workspace
          ?.open?.({ traceId: createTraceId(), path: selectedPath }, AbortSignal.timeout(10_000))
          .catch((error: unknown) => {
            logger.warn('workspace.auto_open_failed', {
              path: selectedPath,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        return selectedPath;
      },
    }),
  });

  // 先渲染界面，再在后台启动恢复：恢复慢不得拖住首屏（门禁由 startup 状态拦截任务）
  await window.loadFile(rendererHtmlPath);

  // 自动化调度在首屏之后启动：对账 running → interrupted 并开始 30s 周期
  void automationHost.scheduler.start().catch((error: unknown) => {
    logger.error('automation.scheduler_start_failed', { error: String(error) });
  });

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

  // 窗口成功加载视为启动成功，清空崩溃计数与 pending 安装标记
  updater?.recordStartupSuccess();
}

/** 依次尝试环境变量、打包后 resources、开发仓库路径；找不到则更新通道不启用 */
function resolveExternalDepsPath(): string | null {
  const candidates = externalDepsCandidates({
    envPath: process.env['ASTER_EXTERNAL_DEPS_PATH'],
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    cwd: process.cwd(),
  });
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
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
