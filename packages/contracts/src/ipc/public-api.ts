/**
 * preload 暴露面契约：window.aster 只有这些显式方法，禁止泛化 invoke。
 * 类型由通道 schema 推导，避免手写重复类型（spec/11 §3.4）。
 *
 * M1 workspace/file 与 M3 settings/model 通道在此一并声明；
 * 新增通道必须先在 registry.ts 登记，再落到这里与 preload 实现。
 *
 * 作者：Sam（@sam）
 */
import type { z } from 'zod';
import type { IpcResult } from '../result.js';
import type { AgentPushEvent } from '../events.js';
import type { agentApprove, agentCancel, agentSend } from './agent.js';
import type { AgentPingResult } from './agent-ping-schema.js';
import type { AppHealth, AppVersion } from './app.js';
import type { sessionCreate, sessionRename } from './product.js';
import type {
  DirectoryPageResult,
  ModelChatResult,
  ModelListResult,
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
  fsUnwatch,
  fsWatch,
  modelChat,
  settingsSet,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspaceRemoveRecent,
  workspaceSetTrust,
} from './host.js';

export interface AgentPingInput {
  readonly taskId?: string;
}

/** 通道请求去掉 traceId：traceId 由 preload 每次调用生成，渲染进程不得伪造 */
type RequestInput<C extends { readonly request: z.ZodTypeAny }> = Omit<
  z.infer<C['request']>,
  'traceId'
>;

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
    create(input?: RequestInput<typeof sessionCreate>): Promise<
      IpcResult<{
        sessionId: string;
        state: import('./product.js').SessionInitialState;
      }>
    >;
    rename(
      input: RequestInput<typeof sessionRename>,
    ): Promise<IpcResult<{ sessionId: string; name: string }>>;
  };
  readonly agent: {
    ping(input?: AgentPingInput): Promise<IpcResult<AgentPingResult>>;
    send(input: RequestInput<typeof agentSend>): Promise<IpcResult<{ turnId: string }>>;
    cancel(input: RequestInput<typeof agentCancel>): Promise<IpcResult<{ cancelled: boolean }>>;
    approve(
      input: RequestInput<typeof agentApprove>,
    ): Promise<IpcResult<{ ok: true; expiresAt: number }>>;
    /**
     * 订阅主进程事件投影（aster.v1.agent.events）。
     * 返回取消函数；调用后主进程停止向本窗口推送。
     */
    onEvent(listener: (event: AgentPushEvent) => void): () => void;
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
  };
  readonly settings: {
    get(): Promise<IpcResult<SettingsSnapshot>>;
    set(input: RequestInput<typeof settingsSet>): Promise<IpcResult<SettingsSaveResult>>;
  };
  readonly model: {
    chat(input: RequestInput<typeof modelChat>): Promise<IpcResult<ModelChatResult>>;
    list(): Promise<IpcResult<ModelListResult>>;
  };
}
