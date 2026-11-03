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
import type { AgentPingResult } from './agent-ping-schema.js';
import type { AppHealth, AppVersion } from './app.js';
import type {
  DirectoryPageResult,
  ModelChatResult,
  OpenedTextFileResult,
  RecentProjectsResult,
  SavedTextFileResult,
  SettingsSaveResult,
  SettingsSnapshot,
  WatchSubscriptionResult,
  WorkspaceCreateResult,
  WorkspaceOpenResult,
  WorkspaceSetTrustResult,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsUnwatch,
  fsWatch,
  modelChat,
  settingsSave,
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

export interface PreloadApi {
  readonly app: {
    getVersion(): Promise<IpcResult<AppVersion>>;
    health(): Promise<IpcResult<AppHealth>>;
  };
  readonly agent: {
    ping(input?: AgentPingInput): Promise<IpcResult<AgentPingResult>>;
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
    save(input: RequestInput<typeof settingsSave>): Promise<IpcResult<SettingsSaveResult>>;
  };
  readonly model: {
    chat(input: RequestInput<typeof modelChat>): Promise<IpcResult<ModelChatResult>>;
  };
  readonly update: {
    check(input?: RequestInput<typeof updateCheck>): Promise<IpcResult<UpdateStatus>>;
    status(): Promise<IpcResult<UpdateStatus>>;
    download(): Promise<IpcResult<UpdateActionResult>>;
    install(input?: RequestInput<typeof updateInstall>): Promise<IpcResult<UpdateInstallResult>>;
  };
}
