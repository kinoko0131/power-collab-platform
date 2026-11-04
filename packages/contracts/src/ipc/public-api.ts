/**
 * preload 暴露面契约：window.aster = { v1: ... }，v1 下只有这些显式方法，禁止泛化 invoke。
 * 类型由通道 schema 推导，且方法路径必须与 registry 中登记的通道名严格一一对应
 * （`aster.v1.<domain>.<method>` → `<domain>.<method>`）；由文件末尾的类型断言在编译期兜底，
 * 任何新增通道忘记落 preload 都会直接编译失败（spec/11 §3.4）。
 *
 * 作者：Sam（@sam）
 */
import type { z } from 'zod';
import type { IpcResult } from '../result.js';
import type { AgentPushEvent } from '../events.js';
import type { IPC_CHANNELS } from './registry.js';
import type {
  agentApplyDiff,
  agentApprove,
  agentCancel,
  agentRevertDiff,
  agentRunStep,
  agentSend,
  agentUnsubscribeEvents,
} from './agent.js';
import type { AgentPingResult } from './agent-ping-schema.js';
import type {
  previewConsole,
  previewNavigate,
  previewOpenArtifact,
  previewScreenshot,
} from './preview.js';
import type { AppHealth, AppVersion } from './app.js';
import type { AuthLoginResult, AuthMeResult, AuthStartupState } from './auth.js';
import type {
  automationApply,
  automationList,
  automationRun,
  automationRuns,
} from './automation.js';
import type {
  MarketChangeEvent,
  marketDetail,
  marketDownload,
  marketEvents,
  marketInstall,
  marketInvoke,
  marketList,
  marketSetEnabled,
  marketUninstall,
  marketUpdate,
} from './market.js';
import type { skillsLoad } from './skills.js';
import type {
  TerminalEvent,
  terminalCancel,
  terminalRun,
  terminalUnsubscribe,
} from './terminal.js';
import type { sessionCreate, sessionLoad, sessionRename, sessionUpdate } from './product.js';
import type { StepOutcome, TaskView } from './task-view.js';
import type {
  DirectoryPageResult,
  FsEventsPayload,
  ModelChatResult,
  ModelListResult,
  ModelRemoveResult,
  ModelSaveResult,
  OpenedTextFileResult,
  RecentProjectsResult,
  SavedTextFileResult,
  SettingsSaveResult,
  SettingsSnapshot,
  WatchSubscriptionResult,
  WorkspaceCreateResult,
  WorkspaceOpenResult,
  WorkspacePickFolderResult,
  WorkspaceSetTrustResult,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsUnsubscribeEvents,
  fsUnwatch,
  fsWatch,
  modelChat,
  modelRemove,
  modelSave,
  settingsSet,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspaceRemoveRecent,
  workspaceSetTrust,
} from './host.js';
import type {
  UpdateActionResult,
  UpdateInstallResult,
  UpdateStatus,
  updateCheck,
  updateInstall,
} from './update.js';

export interface AgentPingInput {
  readonly taskId?: string;
}

/** 通道请求去掉 traceId：traceId 由 preload 每次调用生成，渲染进程不得伪造 */
type RequestInput<C extends { readonly request: z.ZodTypeAny }> = Omit<
  z.infer<C['request']>,
  'traceId'
>;

/** 联合请求必须逐支 Omit，否则 Omit 会把 op 分发结构压平成公共字段 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * `window.aster.v1` 的全部暴露面。键路径必须与契约通道路径完全一致：
 * `agent.subscribeEvents` / `agent.unsubscribeEvents` 直接对应同名通道，
 * 不再额外提供 `onEvent` 之类的别名（别名会让“少暴露一个通道”重新变成静默错误）。
 */
export interface PreloadApi {
  readonly app: {
    getVersion(): Promise<IpcResult<AppVersion>>;
    health(): Promise<IpcResult<AppHealth>>;
  };
  readonly project: {
    list(): Promise<IpcResult<{ projects: import('./product.js').ProjectSummary[] }>>;
  };
  readonly session: {
    list(): Promise<IpcResult<{ sessions: import('./product.js').SessionSummary[] }>>;
    load(input: RequestInput<typeof sessionLoad>): Promise<IpcResult<TaskView>>;
    create(input?: RequestInput<typeof sessionCreate>): Promise<
      IpcResult<{
        sessionId: string;
        state: import('./product.js').SessionInitialState;
      }>
    >;
    rename(
      input: RequestInput<typeof sessionRename>,
    ): Promise<IpcResult<{ sessionId: string; name: string }>>;
    /** 会话元数据白名单更新：目前只写 skillPackageIds；改名仍走 rename */
    update(
      input: RequestInput<typeof sessionUpdate>,
    ): Promise<IpcResult<{ sessionId: string; skillPackageIds: string[] }>>;
  };
  readonly agent: {
    ping(input?: AgentPingInput): Promise<IpcResult<AgentPingResult>>;
    send(input: RequestInput<typeof agentSend>): Promise<IpcResult<{ turnId: string }>>;
    cancel(input: RequestInput<typeof agentCancel>): Promise<IpcResult<{ cancelled: boolean }>>;
    approve(
      input: RequestInput<typeof agentApprove>,
    ): Promise<IpcResult<{ ok: true; expiresAt: number }>>;
    /** 订阅主进程事件投影（aster.v1.agent.events）。返回取消函数。 */
    subscribeEvents(listener: (event: AgentPushEvent) => void): () => void;
    unsubscribeEvents(
      input: RequestInput<typeof agentUnsubscribeEvents>,
    ): Promise<IpcResult<{ ok: true }>>;
    runStep(input: RequestInput<typeof agentRunStep>): Promise<IpcResult<StepOutcome>>;
    applyDiff(input: RequestInput<typeof agentApplyDiff>): Promise<IpcResult<{ ok: true }>>;
    revertDiff(input: RequestInput<typeof agentRevertDiff>): Promise<IpcResult<{ ok: true }>>;
  };
  readonly account: {
    /** 只读账户视图：身份/组织/部门/角色/许可，无写操作 */
    get(): Promise<IpcResult<import('./account.js').AccountView>>;
  };
  readonly auth: {
    /** 阻塞式登录；`login.cancel()` 中断进行中的设备码轮询 */
    login: {
      (): Promise<IpcResult<AuthLoginResult>>;
      cancel(): Promise<IpcResult<{ ok: true }>>;
    };
    logout(): Promise<IpcResult<{ ok: true }>>;
    me(): Promise<IpcResult<AuthMeResult>>;
    /** 只读启动恢复状态；不触发网络探测 */
    startupState(): Promise<IpcResult<{ state: AuthStartupState }>>;
  };
  readonly workspace: {
    open(input: RequestInput<typeof workspaceOpen>): Promise<IpcResult<WorkspaceOpenResult>>;
    create(input: RequestInput<typeof workspaceCreate>): Promise<IpcResult<WorkspaceCreateResult>>;
    listRecent(
      input?: RequestInput<typeof workspaceListRecent>,
    ): Promise<IpcResult<RecentProjectsResult>>;
    removeRecent(
      input: RequestInput<typeof workspaceRemoveRecent>,
    ): Promise<IpcResult<{ ok: true }>>;
    setTrust(
      input: RequestInput<typeof workspaceSetTrust>,
    ): Promise<IpcResult<WorkspaceSetTrustResult>>;
    pickFolder(): Promise<IpcResult<WorkspacePickFolderResult>>;
  };
  readonly fs: {
    readDir(input: RequestInput<typeof fsReadDir>): Promise<IpcResult<DirectoryPageResult>>;
    readFile(input: RequestInput<typeof fsReadFile>): Promise<IpcResult<OpenedTextFileResult>>;
    save(input: RequestInput<typeof fsSave>): Promise<IpcResult<SavedTextFileResult>>;
    watch(input: RequestInput<typeof fsWatch>): Promise<IpcResult<WatchSubscriptionResult>>;
    unwatch(input: RequestInput<typeof fsUnwatch>): Promise<IpcResult<{ ok: true }>>;
    /**
     * 订阅 fs.events 推送（aster.v1.fs.events）。必须显式传 workspaceId：
     * 主进程按该工作区建立 watcher，切换项目时渲染层先取消旧订阅再订阅新项目。
     */
    subscribeEvents(
      workspaceId: string,
      listener: (payload: FsEventsPayload) => void,
    ): () => void;
    unsubscribeEvents(
      input: RequestInput<typeof fsUnsubscribeEvents>,
    ): Promise<IpcResult<{ ok: true }>>;
  };
  readonly settings: {
    get(): Promise<IpcResult<SettingsSnapshot>>;
    set(input: RequestInput<typeof settingsSet>): Promise<IpcResult<SettingsSaveResult>>;
  };
  readonly model: {
    chat(input: RequestInput<typeof modelChat>): Promise<IpcResult<ModelChatResult>>;
    list(): Promise<IpcResult<ModelListResult>>;
    /** 自定义模型保存（create/update，可选 verify）；与 settings.set 分离 */
    save(input: RequestInput<typeof modelSave>): Promise<IpcResult<ModelSaveResult>>;
    /** 自定义模型删除；响应内给出回落端点 */
    remove(input: RequestInput<typeof modelRemove>): Promise<IpcResult<ModelRemoveResult>>;
  };
  /** P1 终端：执行/取消受工作区信任约束；输出走推送通道 */
  readonly terminal: {
    run(input: RequestInput<typeof terminalRun>): Promise<IpcResult<{ terminalId: string }>>;
    cancel(input: RequestInput<typeof terminalCancel>): Promise<IpcResult<{ cancelled: boolean }>>;
    subscribe(listener: (event: TerminalEvent) => void): () => void;
    unsubscribe(input: RequestInput<typeof terminalUnsubscribe>): Promise<IpcResult<{ ok: true }>>;
  };
  readonly update: {
    check(input?: RequestInput<typeof updateCheck>): Promise<IpcResult<UpdateStatus>>;
    status(): Promise<IpcResult<UpdateStatus>>;
    download(): Promise<IpcResult<UpdateActionResult>>;
    install(input?: RequestInput<typeof updateInstall>): Promise<IpcResult<UpdateInstallResult>>;
  };
  /** M1 市场闭环：列表 / 验签安装 / 带文件入参调用 / 详情 / 卸载 / 更新 / 启停 / 变化订阅 */
  readonly market: {
    list(): Promise<IpcResult<z.infer<typeof marketList.response>>>;
    install(packageId: string): Promise<IpcResult<z.infer<typeof marketInstall.response>>>;
    invoke(
      input: Omit<RequestInput<typeof marketInvoke>, 'traceId'>,
    ): Promise<IpcResult<z.infer<typeof marketInvoke.response>>>;
    detail(packageId: string): Promise<IpcResult<z.infer<typeof marketDetail.response>>>;
    uninstall(packageId: string): Promise<IpcResult<z.infer<typeof marketUninstall.response>>>;
    update(packageId: string): Promise<IpcResult<z.infer<typeof marketUpdate.response>>>;
    setEnabled(
      input: Omit<RequestInput<typeof marketSetEnabled>, 'traceId'>,
    ): Promise<IpcResult<z.infer<typeof marketSetEnabled.response>>>;
    /** 真实下载并安装：下载地址只能来自服务端目录，渲染层无法指定 url */
    download(packageId: string): Promise<IpcResult<z.infer<typeof marketDownload.response>>>;
    /** 订阅安装/更新/卸载/启停变化；返回退订函数，页面不轮询 */
    events(listener: (event: MarketChangeEvent) => void): () => void;
  };
  /** skill 数据资产的受控读取；renderer 只消费结果，选择逻辑在 main 内 selector */
  readonly skills: {
    load(
      input: RequestInput<typeof skillsLoad>,
    ): Promise<IpcResult<z.infer<typeof skillsLoad.response>>>;
  };
  /** 自动化 v1：只生成文本，不执行工具、不写工作区、不建会话 */
  readonly automation: {
    list(): Promise<IpcResult<z.infer<typeof automationList.response>>>;
    apply(
      input: DistributiveOmit<z.infer<typeof automationApply.request>, 'traceId'>,
    ): Promise<IpcResult<z.infer<typeof automationApply.response>>>;
    run(
      input: Omit<RequestInput<typeof automationRun>, 'automationId'> & {
        automationId: string;
      },
    ): Promise<IpcResult<z.infer<typeof automationRun.response>>>;
    runs(
      input: Omit<RequestInput<typeof automationRuns>, 'automationId'> & {
        automationId: string;
      },
    ): Promise<IpcResult<z.infer<typeof automationRuns.response>>>;
  };
  /**
   * 内置浏览器预览（P7 二期）：Agent 打开页面 / 截图 / 取控制台，
   * 以及任务视图里点开已落盘产物（打开动作由主进程解析归属）。
   */
  readonly preview: {
    navigate(
      input: RequestInput<typeof previewNavigate>,
    ): Promise<IpcResult<z.infer<typeof previewNavigate.response>>>;
    screenshot(
      input: RequestInput<typeof previewScreenshot>,
    ): Promise<IpcResult<z.infer<typeof previewScreenshot.response>>>;
    console(
      input: RequestInput<typeof previewConsole>,
    ): Promise<IpcResult<z.infer<typeof previewConsole.response>>>;
    openArtifact(
      input: RequestInput<typeof previewOpenArtifact>,
    ): Promise<IpcResult<z.infer<typeof previewOpenArtifact.response>>>;
  };
}

/** contextBridge 上 `window.aster` 的完整形状；渲染进程与 preload 共用这一份类型。 */
export interface AsterBridge {
  readonly v1: PreloadApi;
}

/** 从通道名 `aster.v1.<domain>.<method>` 中剥出 `<domain>.<method>` */
type StripPrefix<N extends string> = N extends `aster.v1.${infer Path}` ? Path : never;
type ChannelPath = StripPrefix<(typeof IPC_CHANNELS)[number]['name']>;

/**
 * 递归收集 PreloadApi 的可调用路径：
 * 普通方法产出 `<namespace>.<method>`；可调用且带子方法的对象（如 `auth.login.cancel`）
 * 同时产出自身路径与子路径，保证通道名可以是一对一的一一映射。
 */
type JoinPath<P extends string, K extends string> = P extends '' ? K : `${P}.${K}`;
type ApiPathOf<T, P extends string = ''> =
  | (T extends (...args: never[]) => unknown ? P : never)
  | (T extends object
      ? {
          [K in keyof T & string]: ApiPathOf<T[K], JoinPath<P, K>>;
        }[keyof T & string]
      : never);
type ApiPath = ApiPathOf<PreloadApi>;

type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * 编译期守卫：preload 暴露面与 IPC_CHANNELS 必须双向相等。
 * 少暴露一个通道、或多加一个未登记方法，这里的赋值都会报类型错误。
 */
export const BRIDGE_PATHS_ALIGNED: SameKeys<ApiPath, ChannelPath> = true;
