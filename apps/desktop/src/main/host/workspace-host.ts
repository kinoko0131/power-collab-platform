/**
 * 工作区与文件系统宿主适配层（K1）。
 *
 * 这里是 `aster.v1.workspace.*` / `aster.v1.fs.*` 的真实调用链：
 * 通道请求 → workspace-fs（open/create/readDirectory/readTextFile/saveTextFile/watcher）
 * 与 editor-host（只读策略、脏标记、保存冲突语义）。宿主层不重新实现业务规则，
 * 只做「已装配的 descriptor 注册表 + 错误码映射 + 最近项目持久化」。
 *
 * 安全约束：
 * - 未知 workspaceId 一律 ASTER-FS-INVALID-ARGS，不猜测路径；
 * - 保存前必须同时通过 readOnly 与 trustState 校验（fail-closed）；
 * - 监听器在 unwatch / dispose 时关闭，避免进程退出时残留句柄。
 *
 * 作者：Sam（@sam）
 */
import {
  createAppError,
  createTraceId,
  ErrorCodeSchema,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsSubscribeEvents,
  fsUnsubscribeEvents,
  fsUnwatch,
  fsWatch,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspaceRemoveRecent,
  workspaceSetTrust,
} from '@aster/contracts';
import {
  buildEditorPolicy,
  createEditorSession,
  saveEditorSession,
  type EditorOpenFile,
  type EditorSavePort,
  type EditorSessionState,
} from '@aster/editor-host';
import {
  createWorkspace,
  createWorkspaceId,
  createWorkspaceWatcher,
  MAX_RECENT_PROJECTS,
  openWorkspace,
  readDirectory,
  readTextFile,
  refreshRecentProjectAvailability,
  removeRecentProject,
  saveTextFile,
  setWorkspaceTrust,
  toRecentProjectEntry,
  upsertRecentProject,
  type SavedTextFile,
  type WorkspaceDescriptor,
  type WorkspaceRoot,
  type WorkspaceWatcher,
  type WatchFactory,
  type WorkspaceWatchEvent,
} from '@aster/workspace-fs';
import { stat } from 'node:fs/promises';
import type { z } from 'zod';
import { assertFsOk, fsResultError } from './fs-errors.js';
import type { RecentProjectStore } from './recent-store.js';
import {
  upsertDescriptorRecord,
  type WorkspaceDescriptorStore,
} from './workspace-descriptor-store.js';

type WorkspaceOpenRequest = z.infer<typeof workspaceOpen.request>;
type WorkspaceCreateRequest = z.infer<typeof workspaceCreate.request>;
type WorkspaceListRecentRequest = z.infer<typeof workspaceListRecent.request>;
type WorkspaceRemoveRecentRequest = z.infer<typeof workspaceRemoveRecent.request>;
type WorkspaceSetTrustRequest = z.infer<typeof workspaceSetTrust.request>;
type FsReadDirRequest = z.infer<typeof fsReadDir.request>;
type FsReadFileRequest = z.infer<typeof fsReadFile.request>;
type FsSaveRequest = z.infer<typeof fsSave.request>;
type FsWatchRequest = z.infer<typeof fsWatch.request>;
type FsUnwatchRequest = z.infer<typeof fsUnwatch.request>;

/** fs.events 去抖窗口与单批上限（超出部分丢弃并由 truncated 标记） */
const FS_EVENTS_DEBOUNCE_MS = 250;
const MAX_FS_EVENTS_PER_BATCH = 200;
/** 监听层额外忽略：构建产物目录不进事件流（node_modules/.git 由内置规则覆盖） */
const FS_EVENTS_IGNORES: readonly string[] = ['dist/'];

/** 监听事件出口：`fs.watch` 与 `fs.events` 都走这里，由主进程决定推送到哪个窗口 */
export interface WatchEventBatch {
  readonly subscriptionId: string;
  readonly workspaceId: string;
  readonly events: readonly WorkspaceWatchEvent[];
  /** 批次超过 200 条时为 true（只保留前 200 条） */
  readonly truncated: boolean;
}
export type WatchEventSink = (batch: WatchEventBatch) => void;

export interface WorkspaceHostOptions {
  readonly store: RecentProjectStore;
  /**
   * descriptor 根路径持久化；重启后按路径重开会话级根。
   * 缺省不持久化（测试/嵌入式场景），恢复请求返回 null 由上层 fail-closed。
   */
  readonly descriptors?: WorkspaceDescriptorStore;
  /**
   * 当前被会话引用的 projectId 列表：淘汰超限 descriptor 时必须先保住它们。
   * 缺省视为“无引用信息”，沿用纯时间淘汰。
   */
  readonly referencedProjectIds?: () => Promise<readonly string[]>;
  readonly now?: () => number;
  readonly onWatchEvent?: WatchEventSink;
  /** fs.events 推送出口（渲染层订阅后由主进程 webContents.send 转发） */
  readonly onFsEvent?: WatchEventSink;
  /** fs.events 去抖窗口，默认 250ms（200~300ms 区间） */
  readonly fsDebounceMs?: number;
  /** 测试注入假 watcher；生产使用 workspace-fs 默认实现 */
  readonly watchFactory?: WatchFactory;
  readonly onStoreCorrupt?: () => void;
}

export interface WorkspaceHost {
  readonly workspace: {
    open(request: WorkspaceOpenRequest): Promise<unknown>;
    create(request: WorkspaceCreateRequest): Promise<unknown>;
    listRecent(request: WorkspaceListRecentRequest): Promise<unknown>;
    removeRecent(request: WorkspaceRemoveRecentRequest): Promise<unknown>;
    setTrust(request: WorkspaceSetTrustRequest): Promise<unknown>;
  };
  readonly fs: {
    readDir(request: FsReadDirRequest): Promise<unknown>;
    readFile(request: FsReadFileRequest): Promise<unknown>;
    save(request: FsSaveRequest): Promise<unknown>;
    watch(request: FsWatchRequest): Promise<unknown>;
    unwatch(request: FsUnwatchRequest): Promise<unknown>;
    /** fs.events：订阅工作区增量事件（递归 + 去抖 + 忽略目录） */
    subscribeEvents(request: { readonly traceId: string; readonly workspaceId: string }): Promise<unknown>;
    unsubscribeEvents(request: FsUnwatchRequest): Promise<unknown>;
  };
  /**
   * 当前可写工作区（最近打开的一个）。Agent 回合端口据此做 diff/apply/revert，
   * 未打开工作区时返回 null，由端口 fail-closed。
   */
  activeWorkspace(): {
    readonly root: WorkspaceRoot;
    readonly readOnly: boolean;
    readonly trustState: WorkspaceDescriptor['trustState'];
  } | null;
  /** 活动工作区的稳定 projectId（= workspace.open 返回的 workspaceId），无则 null */
  activeProjectId(): string | null;
  /**
   * 终端等同步消费方：按 projectId 取本次运行内已打开（含重启后重开）的工作区视图。
   * 只查内存，不触发重开；未打开返回 null，由调用方 fail-closed。
   */
  workspaceForProject(projectId: string): {
    readonly root: WorkspaceRoot;
    readonly readOnly: boolean;
    readonly trustState: WorkspaceDescriptor['trustState'];
  } | null;
  /**
   * 重启恢复：按持久化根路径重开该项目的会话级工作区（restricted，写入 fail-closed）。
   * 路径不存在、ID 与记录不一致或未配置持久化时返回 null；绝不猜路径、绝不回落活动根。
   */
  restoreProjectWorkspace(projectId: string): Promise<{
    readonly root: WorkspaceRoot;
    readonly readOnly: boolean;
    readonly trustState: WorkspaceDescriptor['trustState'];
  } | null>;
  /**
   * 重新绑定后清理旧 projectId 的内存与落盘 descriptor。
   * 只允许在会话已迁移到新根之后调用；失败抛出存储错误，由调用方决定是否回滚。
   */
  forgetProjectWorkspace(projectId: string): Promise<void>;
  dispose(): Promise<void>;
}

interface WatcherHandle {
  readonly workspaceId: string;
  readonly watcher: WorkspaceWatcher;
}

const UNKNOWN_WORKSPACE = 'unknown_workspace';

export function createWorkspaceHost(options: WorkspaceHostOptions): WorkspaceHost {
  // workspaceId 只在本进程内有效：descriptor 是“本次运行已打开”的凭证
  const descriptors = new Map<string, WorkspaceDescriptor>();
  /**
   * 重启后按路径重开的会话级 descriptor。
   * 单独一张表，避免“打开一个旧会话”就把重开根塞进 activity 选择（activeWorkspace 只看 descriptors）。
   */
  const restoredDescriptors = new Map<string, WorkspaceDescriptor>();
  const watchers = new Map<string, WatcherHandle>();

  function findDescriptor(workspaceId: string): WorkspaceDescriptor | undefined {
    return descriptors.get(workspaceId) ?? restoredDescriptors.get(workspaceId);
  }

  function requireDescriptor(
    workspaceId: string,
    traceId: string,
    channel: string,
  ): WorkspaceDescriptor {
    const descriptor = findDescriptor(workspaceId);
    if (descriptor === undefined) {
      throw createAppError('ASTER-FS-INVALID-ARGS', traceId, {
        channel,
        reason: UNKNOWN_WORKSPACE,
      });
    }
    return descriptor;
  }

  function requireRoot(
    descriptor: WorkspaceDescriptor,
    traceId: string,
    channel: string,
  ): NonNullable<WorkspaceDescriptor['roots'][number]> {
    const root = descriptor.roots[0];
    if (root === undefined) {
      throw createAppError('ASTER-FS-INVALID-ARGS', traceId, { channel, reason: 'empty_roots' });
    }
    return root;
  }

  async function remember(descriptor: WorkspaceDescriptor): Promise<void> {
    try {
      const loaded = await options.store.load();
      if (loaded.corrupt) {
        options.onStoreCorrupt?.();
      }
      const next = upsertRecentProject(
        loaded.entries,
        toRecentProjectEntry({ path: descriptor.rootPath, lastOpenedAt: descriptor.openedAt }),
      );
      await options.store.save(next);
    } catch {
      // 最近项目只是辅助信息，持久化失败不应让“打开工作区”失败
      options.onStoreCorrupt?.();
    }
    // 归属恢复单独落盘：最近项目列表会被用户删除，但会话根不能因此失效
    if (options.descriptors !== undefined) {
      try {
        const records = await options.descriptors.load();
        let referenced: ReadonlySet<string> | undefined;
        if (options.referencedProjectIds !== undefined) {
          try {
            referenced = new Set(await options.referencedProjectIds());
          } catch {
            // 引用查询失败时不要按时间淘汰（可能误删被引用根），本次保持旧文件
            return;
          }
        }
        await options.descriptors.save(
          upsertDescriptorRecord(
            records,
            {
              workspaceId: descriptor.workspaceId,
              rootPath: descriptor.rootPath,
              openedAt: descriptor.openedAt,
            },
            referenced,
          ),
        );
      } catch {
        options.onStoreCorrupt?.();
      }
    }
  }

  /** 用户重新打开同一路径时，用新 descriptor 取代重开表里的旧副本 */
  function promote(descriptor: WorkspaceDescriptor): void {
    descriptors.set(descriptor.workspaceId, descriptor);
    restoredDescriptors.delete(descriptor.workspaceId);
  }

  /** 信任升级只改内存 descriptor；重开根保留在重开表，避免被误当成活动根 */
  function storeDescriptor(descriptor: WorkspaceDescriptor): void {
    if (restoredDescriptors.has(descriptor.workspaceId)) {
      restoredDescriptors.set(descriptor.workspaceId, descriptor);
    } else {
      descriptors.set(descriptor.workspaceId, descriptor);
    }
  }

  async function isAvailable(projectPath: string): Promise<boolean> {
    try {
      return (await stat(projectPath)).isDirectory();
    } catch {
      return false;
    }
  }

  function workspaceView(descriptor: WorkspaceDescriptor): {
    readonly root: WorkspaceRoot;
    readonly readOnly: boolean;
    readonly trustState: WorkspaceDescriptor['trustState'];
  } | null {
    const root = descriptor.roots[0];
    if (root === undefined) return null;
    return { root, readOnly: descriptor.readOnly, trustState: descriptor.trustState };
  }

  /** 最近打开的描述符：会话归属与 agent 写入根都以它为准 */
  function latestDescriptor(): WorkspaceDescriptor | null {
    let latest: WorkspaceDescriptor | null = null;
    for (const descriptor of descriptors.values()) {
      if (latest === null || descriptor.openedAt > latest.openedAt) {
        latest = descriptor;
      }
    }
    return latest;
  }

  return {
    workspace: {
      async open(request) {
        const result = await openWorkspace({
          path: request.path,
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        // 不再把 M1 新码降级为过渡码；旧码引用仅允许存在于契约声明，
        // 通道声明的迁移由集成方在 M1 合入后的契约批次执行（见 errors.ts 弃用计划第 3 条）
        const descriptor = assertFsOk(result, request.traceId, workspaceOpen.name);
        promote(descriptor);
        await remember(descriptor);
        return {
          workspaceId: descriptor.workspaceId,
          rootPath: descriptor.rootPath,
          trustState: descriptor.trustState,
          readOnly: descriptor.readOnly,
          hasGitDir: descriptor.hasGitDir,
          openedAt: descriptor.openedAt,
        };
      },

      async create(request) {
        const result = await createWorkspace({
          parentPath: request.parentPath,
          name: request.name,
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        if (!result.ok) {
          // 库把 EEXIST 归为 INVALID-ARGS + reason；契约要求可区分的 WORKSPACE-EXISTS
          if (
            result.error.code === 'ASTER-FS-INVALID-ARGS' &&
            result.error.details?.['reason'] === 'already_exists'
          ) {
            throw createAppError('ASTER-WORKSPACE-EXISTS', request.traceId, {
              channel: workspaceCreate.name,
            });
          }
          throw fsResultError(result.error, request.traceId, workspaceCreate.name, {
            'ASTER-FS-NOT-A-DIRECTORY': 'ASTER-FS-INVALID-ARGS',
          });
        }
        const descriptor = result.value;
        promote(descriptor);
        await remember(descriptor);
        return { workspaceId: descriptor.workspaceId, rootPath: descriptor.rootPath };
      },

      async listRecent(request) {
        const loaded = await options.store.load();
        if (loaded.corrupt) {
          // 损坏降级为空列表，前端仍能进入“选择目录”流程
          options.onStoreCorrupt?.();
        }
        const refreshed = await refreshRecentProjectAvailability(loaded.entries, isAvailable);
        const limit = request.limit ?? MAX_RECENT_PROJECTS;
        return { items: refreshed.slice(0, limit) };
      },

      async removeRecent(request) {
        const loaded = await options.store.load();
        if (loaded.corrupt) {
          options.onStoreCorrupt?.();
        }
        await options.store.save(removeRecentProject(loaded.entries, request.path));
        return { ok: true } as const;
      },

      async setTrust(request) {
        const descriptor = requireDescriptor(
          request.workspaceId,
          request.traceId,
          workspaceSetTrust.name,
        );
        const next = setWorkspaceTrust(descriptor, request.trust);
        storeDescriptor(next);
        return { workspaceId: next.workspaceId, trustState: next.trustState };
      },
    },

    fs: {
      async readDir(request) {
        const descriptor = requireDescriptor(request.workspaceId, request.traceId, fsReadDir.name);
        const root = requireRoot(descriptor, request.traceId, fsReadDir.name);
        const result = await readDirectory({
          root,
          relativePath: request.path,
          ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
          ...(request.pageSize === undefined ? {} : { limit: request.pageSize }),
        });
        return assertFsOk(result, request.traceId, fsReadDir.name, {
          // fs.readDir 未声明 NOT-A-DIRECTORY，按参数错误暴露
          'ASTER-FS-NOT-A-DIRECTORY': 'ASTER-FS-INVALID-ARGS',
        });
      },

      async readFile(request) {
        const descriptor = requireDescriptor(request.workspaceId, request.traceId, fsReadFile.name);
        const root = requireRoot(descriptor, request.traceId, fsReadFile.name);
        const result = await readTextFile({ root, relativePath: request.path });
        return assertFsOk(result, request.traceId, fsReadFile.name, {
          'ASTER-FS-NOT-A-DIRECTORY': 'ASTER-FS-INVALID-ARGS',
        });
      },

      async save(request) {
        const descriptor = requireDescriptor(request.workspaceId, request.traceId, fsSave.name);
        const root = requireRoot(descriptor, request.traceId, fsSave.name);
        // 写前双重校验：只读工作区与未信任工作区都必须在落盘前拒绝
        if (descriptor.readOnly) {
          throw createAppError('ASTER-FS-READ-ONLY', request.traceId, { channel: fsSave.name });
        }
        if (descriptor.trustState !== 'trusted') {
          throw createAppError('ASTER-WORKSPACE-UNTRUSTED', request.traceId, {
            channel: fsSave.name,
          });
        }

        const opened: EditorOpenFile = {
          path: request.path,
          content: request.content,
          sha256: request.expectedSha256 ?? '',
          encoding: 'utf-8',
          sizeBytes: 0,
          readOnly: false,
          readOnlyReasons: [],
          warnings: [],
        };
        const policy = buildEditorPolicy({
          file: opened,
          workspaceReadOnly: descriptor.readOnly,
          trustState: descriptor.trustState,
        });
        const session: EditorSessionState = {
          ...createEditorSession(opened, policy),
          // fs.save 是显式落盘请求，不依赖编辑器 reducer 的脏标记
          phase: 'dirty',
          baseSha256: request.expectedSha256 ?? null,
        };

        // 保存结果由端口回调写回；用对象持有以便在闭包外读取（避免控制流窄化误判）
        const captured: { saved: SavedTextFile | null } = { saved: null };
        const port: EditorSavePort = {
          async save(editorRequest) {
            const result = await saveTextFile({
              root,
              relativePath: editorRequest.path,
              content: editorRequest.content,
              ...(editorRequest.expectedSha256 === undefined
                ? {}
                : { expectedSha256: editorRequest.expectedSha256 }),
              ...(editorRequest.overwrite === true ? { overwrite: true } : {}),
            });
            if (!result.ok) {
              if (result.error.code === 'ASTER-FS-CHANGED') {
                const disk = result.error.details?.['disk'];
                return {
                  ok: false,
                  code: result.error.code,
                  diskSha256: typeof disk === 'string' && disk !== 'missing' ? disk : null,
                };
              }
              return { ok: false, code: result.error.code };
            }
            captured.saved = result.value;
            return { ok: true, sha256: result.value.sha256 };
          },
        };

        const flow = await saveEditorSession(
          session,
          port,
          request.overwrite === true ? { overwrite: true } : {},
        );

        if (flow.outcome.kind === 'saved') {
          const file = captured.saved;
          if (file === null) {
            throw createAppError('ASTER-INTERNAL', request.traceId, { channel: fsSave.name });
          }
          return {
            path: file.path,
            sha256: file.sha256,
            sizeBytes: file.sizeBytes,
            created: file.created,
          };
        }
        if (flow.outcome.kind === 'conflict') {
          throw createAppError('ASTER-FS-CHANGED', request.traceId, {
            channel: fsSave.name,
            diskSha256: flow.outcome.diskSha256 ?? 'missing',
          });
        }
        if (flow.outcome.kind === 'failed') {
          const parsed = ErrorCodeSchema.safeParse(flow.outcome.code);
          if (parsed.success) {
            throw createAppError(parsed.data, request.traceId, { channel: fsSave.name });
          }
          throw createAppError('ASTER-INTERNAL', request.traceId, {
            channel: fsSave.name,
            reason: flow.outcome.code,
          });
        }
        // blocked：写前校验已覆盖 read-only；not-dirty 仅可能来自空内容边界
        throw createAppError(
          flow.outcome.reason === 'read-only' ? 'ASTER-FS-READ-ONLY' : 'ASTER-FS-INVALID-ARGS',
          request.traceId,
          { channel: fsSave.name, reason: flow.outcome.reason },
        );
      },

      async watch(request) {
        const descriptor = requireDescriptor(request.workspaceId, request.traceId, fsWatch.name);
        const root = requireRoot(descriptor, request.traceId, fsWatch.name);
        const subscriptionId = `sub_${createTraceId()}`;
        const allowed = request.paths === undefined ? null : [...request.paths];
        // v1 边界：watcher 只建立/关闭订阅，主进程不向渲染进程推送文件变更事件，
        // 契约中也没有 `aster.v1.fs.events` 通道。`onWatchEvent` 仅作为未来接线的内部钩子，
        // K2 不得据此假定能收到 fs 事件；变更后的刷新必须由渲染进程重新 readDir/readFile。
        const result = await createWorkspaceWatcher({
          root,
          onChange: (events) => {
            const filtered =
              allowed === null
                ? events
                : events.filter((event) =>
                    allowed.some(
                      (prefix) => event.path === prefix || event.path.startsWith(`${prefix}/`),
                    ),
                  );
            if (filtered.length === 0) {
              return;
            }
            options.onWatchEvent?.({
              subscriptionId,
              workspaceId: request.workspaceId,
              events: filtered,
              truncated: false,
            });
          },
          ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
        });
        const watcher = assertFsOk(result, request.traceId, fsWatch.name, {
          'ASTER-FS-NOT-A-DIRECTORY': 'ASTER-FS-INVALID-ARGS',
        });
        watchers.set(subscriptionId, { workspaceId: request.workspaceId, watcher });
        return { subscriptionId };
      },

      async unwatch(request) {
        const handle = watchers.get(request.subscriptionId);
        if (handle === undefined) {
          // 契约声明幂等：重复取消不报错
          return { ok: true } as const;
        }
        watchers.delete(request.subscriptionId);
        await handle.watcher.close();
        return { ok: true } as const;
      },

      /**
       * fs.events 订阅：直接基于 workspace-fs 的递归 watcher。
       * - 250ms 去抖（保存链路的 tmp+rename 会被合并成一次）；
       * - 忽略 node_modules/.git/dist，避免依赖目录噪音；
       * - 单批上限 200 条，超出标记 truncated，防止一次大操作刷爆 IPC。
       */
      async subscribeEvents(request) {
        const descriptor = requireDescriptor(
          request.workspaceId,
          request.traceId,
          fsSubscribeEvents.name,
        );
        const root = requireRoot(descriptor, request.traceId, fsSubscribeEvents.name);
        const subscriptionId = `sub_${createTraceId()}`;
        const result = await createWorkspaceWatcher({
          root,
          delayMs: options.fsDebounceMs ?? FS_EVENTS_DEBOUNCE_MS,
          customIgnore: FS_EVENTS_IGNORES,
          onChange: (events) => {
            const limited = events.slice(0, MAX_FS_EVENTS_PER_BATCH);
            options.onFsEvent?.({
              subscriptionId,
              workspaceId: request.workspaceId,
              events: limited,
              truncated: events.length > limited.length,
            });
          },
          ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
        });
        const watcher = assertFsOk(result, request.traceId, fsSubscribeEvents.name, {
          'ASTER-FS-NOT-A-DIRECTORY': 'ASTER-FS-INVALID-ARGS',
        });
        watchers.set(subscriptionId, { workspaceId: request.workspaceId, watcher });
        return { subscriptionId };
      },

      async unsubscribeEvents(request) {
        const handle = watchers.get(request.subscriptionId);
        if (handle === undefined) {
          // 幂等：重复解绑不报错；切换项目时渲染层先解绑旧订阅
          return { ok: true } as const;
        }
        watchers.delete(request.subscriptionId);
        await handle.watcher.close();
        return { ok: true } as const;
      },
    },

    activeWorkspace() {
      // 取最近打开的描述符；没有打开过任何工作区时返回 null（不猜路径）
      const latest = latestDescriptor();
      if (latest === null) return null;
      const root = latest.roots[0];
      if (root === undefined) return null;
      return { root, readOnly: latest.readOnly, trustState: latest.trustState };
    },

    activeProjectId() {
      // 直接复用 open 的稳定 ID，避免 rootPath/realRootPath 差异导致两套哈希
      return latestDescriptor()?.workspaceId ?? null;
    },

    workspaceForProject(projectId) {
      // 会话级根与重启重开的根都在 findDescriptor 覆盖范围内，保持同步零等待
      const descriptor = findDescriptor(projectId);
      if (descriptor === undefined) return null;
      return workspaceView(descriptor);
    },

    async restoreProjectWorkspace(projectId) {
      // 已在本进程打开（含此前重开过）直接复用，避免重复 realpath
      const existing = findDescriptor(projectId);
      if (existing !== undefined) return workspaceView(existing);
      if (options.descriptors === undefined) return null;

      const record = (await options.descriptors.load()).find(
        (item) => item.workspaceId === projectId,
      );
      if (record === undefined) return null;

      // 按持久化路径重开；openWorkspace 默认 restricted，写入门禁仍要求用户显式信任
      const result = await openWorkspace({
        path: record.rootPath,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      if (!result.ok) return null;
      // 路径移动/符号链接目标变化会得到不同 workspaceId：宁可不可还原，也不串到别的目录
      if (result.value.workspaceId !== projectId) return null;

      const descriptor: WorkspaceDescriptor = { ...result.value, openedAt: record.openedAt };
      restoredDescriptors.set(projectId, descriptor);
      return workspaceView(descriptor);
    },

    async forgetProjectWorkspace(projectId) {
      descriptors.delete(projectId);
      restoredDescriptors.delete(projectId);
      if (options.descriptors === undefined) return;
      const records = await options.descriptors.load();
      await options.descriptors.save(records.filter((item) => item.workspaceId !== projectId));
    },

    async dispose() {
      const handles = [...watchers.values()];
      watchers.clear();
      await Promise.all(handles.map((handle) => handle.watcher.close()));
    },
  };
}

/** 供 project.list 复用的稳定项目 ID（与 workspace.open 的 workspaceId 同一算法）。 */
export function projectIdForPath(projectPath: string): string {
  return createWorkspaceId(projectPath);
}
