/**
 * 工作区文件面板控制器（renderer）。
 *
 * 职责边界：
 * - 文件树按当前项目的真实工作区根懒加载（目录展开时才发 `fs.readDir`）；
 * - 编辑器打开/编辑/保存全部走 `fs.readFile` / `fs.save`，不访问 Node 能力；
 * - 外部改动冲突只提示，不自动覆盖；未保存状态由 editor-host 状态机给出；
 * - `@文件引用` 只查询真实条目并回传路径，正文由主进程展开。
 *
 * 作者：Sam（@sam）
 */
import type { DirectoryPageResult } from '@aster/contracts';
import {
  buildEditorPolicy,
  createEditorSession,
  applyEditorEvent,
  saveEditorSession,
  resolveConflictByReload,
  resolveConflictKeepMine,
  type EditorSavePort,
  type EditorSessionState,
} from '@aster/editor-host';
import {
  activateEditorTab,
  closeEditorTab,
  createEditorTabs,
  openEditorTab,
  syncTabFromSession,
  type EditorTabsState,
} from '../editor/editor-view-model.js';
import {
  createFileTreeState,
  reduceFileTree,
  type FileTreeNode,
  type FileTreeState,
} from '../files/file-tree-model.js';
import type { AppGateway, FsEventsBatch, GatewayResult, WorkspaceFsGateway } from './types.js';

export interface WorkspaceFilesSnapshot {
  readonly projectId: string | null;
  readonly workspaceId: string | null;
  readonly rootPath: string | null;
  readonly trustState: 'trusted' | 'restricted' | null;
  readonly tree: FileTreeState;
  readonly tabs: EditorTabsState;
  readonly session: EditorSessionState | null;
  readonly loadingPath: string | null;
  readonly openError: { readonly path: string; readonly code: string } | null;
  readonly saveError: string | null;
  readonly saving: boolean;
  readonly attaching: boolean;
  readonly attachError: string | null;
}

export interface MentionItem {
  readonly path: string;
  readonly name: string;
  readonly kind: 'file' | 'dir';
}

export interface AttachInput {
  readonly projectId: string;
  readonly path: string;
  readonly workspaceId: string;
  readonly trustState: 'trusted' | 'restricted';
}

export interface WorkspaceFilesController {
  readonly subscribe: (listener: (snapshot: WorkspaceFilesSnapshot) => void) => () => void;
  readonly getState: () => WorkspaceFilesSnapshot;
  /** 打开项目工作区并读取根目录（已挂载同一项目时直接复用，避免重置信任） */
  readonly openProject: (projectId: string, path: string) => Promise<void>;
  /** 控制器已打开工作区后同步结果（含信任结论），不重复 open */
  readonly attach: (input: AttachInput) => Promise<void>;
  readonly setTrust: (trustState: 'trusted' | 'restricted') => void;
  readonly refreshRoot: () => Promise<void>;
  readonly toggleDir: (path: string) => Promise<void>;
  readonly selectPath: (path: string) => void;
  readonly openFile: (path: string) => Promise<void>;
  readonly editContent: (content: string) => void;
  readonly save: (options?: { readonly overwrite?: boolean }) => Promise<void>;
  readonly reloadFromDisk: () => Promise<void>;
  readonly keepMine: () => void;
  readonly closeTab: (path: string) => void;
  readonly queryMentions: (prefix: string) => Promise<readonly MentionItem[]>;
  readonly destroy: () => void;
}

const MAX_PAGES = 100;

function emptyTree(): FileTreeState {
  return createFileTreeState();
}

function initialState(): WorkspaceFilesSnapshot {
  return {
    projectId: null,
    workspaceId: null,
    rootPath: null,
    trustState: null,
    tree: emptyTree(),
    tabs: createEditorTabs(),
    session: null,
    loadingPath: null,
    openError: null,
    saveError: null,
    saving: false,
    attaching: false,
    attachError: null,
  };
}

function nameOf(path: string): string {
  const segments = path.split('/');
  return segments[segments.length - 1] ?? path;
}

/** 网关未提供 fs 通道时的确定性失败（不落回任何假数据） */
function unavailable<T>(): GatewayResult<T> {
  return {
    ok: false,
    error: {
      code: 'ASTER-IPC-UNIMPLEMENTED',
      message: '当前网关未提供文件读写通道。',
      recoverAction: 'retry',
    },
  };
}

function toNode(entry: {
  readonly path: string;
  readonly name: string;
  readonly kind: 'file' | 'dir' | 'symlink';
}): FileTreeNode {
  return { path: entry.path, name: entry.name, kind: entry.kind };
}

export function createWorkspaceFilesController(gateway: AppGateway): WorkspaceFilesController {
  const fs: WorkspaceFsGateway | undefined = gateway.fs;
  let state = initialState();
  const listeners = new Set<(snapshot: WorkspaceFilesSnapshot) => void>();
  /** 目录聚合缓存：避免展开/折叠反复走 IPC */
  const cache = new Map<string, readonly FileTreeNode[]>();
  const sessions = new Map<string, EditorSessionState>();
  /** fs.events 解绑函数：切换项目/销毁时必须调用，避免旧项目事件继续推送 */
  let detachEvents: (() => void) | null = null;

  const parentDir = (value: string): string => {
    const index = value.lastIndexOf('/');
    return index <= 0 ? '' : value.slice(0, index);
  };

  const notify = (): void => {
    for (const listener of listeners) listener(state);
  };

  const patch = (next: Partial<WorkspaceFilesSnapshot>): void => {
    state = { ...state, ...next };
    notify();
  };

  const activeSession = (): EditorSessionState | null =>
    state.tabs.activePath === null ? null : (sessions.get(state.tabs.activePath) ?? null);

  const syncSession = (session: EditorSessionState): void => {
    sessions.set(session.path, session);
    state = {
      ...state,
      session: state.tabs.activePath === session.path ? session : state.session,
      tabs: syncTabFromSession(state.tabs, session),
    };
    notify();
  };

  /** 读取目录全部分页（主进程按 1000 条/页返回），保留真实顺序 */
  const readAll = async (
    workspaceId: string,
    path: string,
  ): Promise<GatewayResult<readonly FileTreeNode[]>> => {
    if (fs === undefined) return unavailable<readonly FileTreeNode[]>();
    const nodes: FileTreeNode[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result: GatewayResult<DirectoryPageResult> = await fs.readDir(
        workspaceId,
        path,
        cursor,
      );
      if (!result.ok) return result;
      for (const entry of result.value.entries) nodes.push(toNode(entry));
      if (result.value.nextCursor === null) break;
      cursor = result.value.nextCursor;
    }
    return { ok: true, value: nodes };
  };

  /**
   * 外部改动：只刷新受影响的已展开目录，并把已打开文件标记为冲突；
   * 绝不覆盖用户缓冲区内容（用户选择「重新加载」或「保留我的修改」后才变化）。
   */
  const reloadDir = async (workspaceId: string, dir: string): Promise<void> => {
    if (dir === '') {
      await loadRoot();
      return;
    }
    // 未展开的目录只失效缓存，下次展开时再取最新
    if (!state.tree.expanded.has(dir)) {
      cache.delete(dir);
      return;
    }
    const result = await readAll(workspaceId, dir);
    if (!result.ok) return;
    cache.set(dir, result.value);
    state = {
      ...state,
      tree: reduceFileTree(state.tree, {
        type: 'childrenLoaded',
        path: dir,
        children: result.value,
      }),
    };
    notify();
  };

  const markExternalChange = async (path: string): Promise<void> => {
    const session = sessions.get(path);
    if (session === undefined || session.phase === 'saving') return;
    const workspaceId = state.workspaceId;
    if (fs === undefined || workspaceId === null) return;
    const disk = await fs.readFile(workspaceId, path);
    // 自己保存也会触发 change 事件：磁盘哈希与基线一致时不误报冲突
    if (disk.ok && disk.value.sha256 === session.baseSha256) return;
    syncSession(
      applyEditorEvent(session, {
        type: 'externalChanged',
        diskSha256: disk.ok ? disk.value.sha256 : null,
        exists: disk.ok,
      }),
    );
  };

  const handleFsEvents = async (batch: FsEventsBatch): Promise<void> => {
    if (state.workspaceId === null || batch.workspaceId !== state.workspaceId) return;
    const dirs = new Set<string>();
    const touched: string[] = [];
    for (const event of batch.events) {
      dirs.add(parentDir(event.path));
      // 目录变更事件本身：刷新其父目录才能看到新增/删除
      if (state.tree.expanded.has(event.path)) dirs.add(parentDir(event.path));
      if (sessions.has(event.path)) touched.push(event.path);
    }
    for (const path of touched) await markExternalChange(path);
    const workspaceId = state.workspaceId;
    for (const dir of dirs) {
      await reloadDir(workspaceId, dir);
    }
  };

  const loadRoot = async (): Promise<void> => {
    if (state.workspaceId === null) return;
    const workspaceId = state.workspaceId;
    const result = await readAll(workspaceId, '');
    const tree = result.ok
      ? reduceFileTree(state.tree, { type: 'rootsLoaded', roots: result.value })
      : reduceFileTree(state.tree, {
          type: 'error',
          path: '',
          code: result.error.code,
        });
    cache.clear();
    if (result.ok) cache.set('', result.value);
    state = { ...state, tree };
    notify();
  };

  const openProject = async (projectId: string, projectPath: string): Promise<void> => {
    // 同一项目已挂载：复用既有 descriptor，避免 workspace.open 重置信任状态
    if (state.projectId === projectId && state.workspaceId !== null) return;
    if (fs === undefined) {
      patch({ attachError: 'ASTER-IPC-UNIMPLEMENTED' });
      return;
    }
    patch({ attaching: true, attachError: null });
    const opened = await gateway.openWorkspace(projectPath);
    if (!opened.ok) {
      patch({ attaching: false, attachError: opened.error.code });
      return;
    }
    await attach({
      projectId,
      path: projectPath,
      workspaceId: opened.value,
      trustState: 'restricted',
    });
  };

  const attach = async (input: AttachInput): Promise<void> => {
    detachEvents?.();
    detachEvents = null;
    cache.clear();
    sessions.clear();
    state = {
      ...initialState(),
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      rootPath: input.path,
      trustState: input.trustState,
    };
    notify();
    await loadRoot();
    if (fs?.subscribeEvents !== undefined) {
      const workspaceId = state.workspaceId;
      if (workspaceId !== null) {
        detachEvents = fs.subscribeEvents(workspaceId, (batch) => {
          void handleFsEvents(batch);
        });
      }
    }
    patch({ attaching: false });
  };

  const toggleDir = async (path: string): Promise<void> => {
    if (state.workspaceId === null) return;
    const workspaceId = state.workspaceId;
    const isExpanded = state.tree.expanded.has(path);
    if (isExpanded) {
      state = { ...state, tree: reduceFileTree(state.tree, { type: 'toggle', path }) };
      notify();
      return;
    }
    state = {
      ...state,
      tree: reduceFileTree(state.tree, { type: 'loading', path, loading: true }),
    };
    notify();
    const cached = cache.get(path);
    const result = cached === undefined ? await readAll(workspaceId, path) : null;
    if (cached !== undefined) {
      state = { ...state, tree: reduceFileTree(state.tree, { type: 'toggle', path }) };
      state = {
        ...state,
        tree: reduceFileTree(state.tree, {
          type: 'childrenLoaded',
          path,
          children: cached,
        }),
      };
      notify();
      return;
    }
    if (result !== null && !result.ok) {
      state = {
        ...state,
        tree: reduceFileTree(state.tree, {
          type: 'error',
          path,
          code: result.error.code,
        }),
      };
      notify();
      return;
    }
    const children = result !== null && result.ok ? result.value : [];
    cache.set(path, children);
    state = { ...state, tree: reduceFileTree(state.tree, { type: 'toggle', path }) };
    state = {
      ...state,
      tree: reduceFileTree(state.tree, { type: 'childrenLoaded', path, children }),
    };
    notify();
  };

  const selectPath = (path: string): void => {
    state = { ...state, tree: reduceFileTree(state.tree, { type: 'select', path }) };
    notify();
  };

  const openFile = async (path: string): Promise<void> => {
    if (state.workspaceId === null) return;
    const workspaceId = state.workspaceId;
    if (fs === undefined) {
      patch({ openError: { path, code: 'ASTER-IPC-UNIMPLEMENTED' } });
      return;
    }
    state = {
      ...state,
      tree: reduceFileTree(state.tree, { type: 'select', path }),
      loadingPath: path,
      openError: null,
    };
    notify();
    // 已打开且内容仍在内存：直接激活，保留未保存修改
    const existing = sessions.get(path);
    if (existing !== undefined) {
      state = {
        ...state,
        tabs: activateEditorTab(state.tabs, path),
        session: existing,
        loadingPath: null,
      };
      notify();
      return;
    }
    const result = await fs.readFile(workspaceId, path);
    if (!result.ok) {
      state = {
        ...state,
        loadingPath: null,
        openError: { path, code: result.error.code },
      };
      notify();
      return;
    }
    const policy = buildEditorPolicy({
      file: result.value,
      workspaceReadOnly: false,
      ...(state.trustState === null ? {} : { trustState: state.trustState }),
    });
    const session = createEditorSession(
      {
        path: result.value.path,
        content: result.value.content,
        sha256: result.value.sha256,
        encoding: result.value.encoding,
        sizeBytes: result.value.sizeBytes,
        readOnly: result.value.readOnly,
        readOnlyReasons: result.value.readOnlyReasons,
        warnings: result.value.warnings,
      },
      policy,
    );
    sessions.set(path, session);
    state = {
      ...state,
      loadingPath: null,
      session,
      tabs: openEditorTab(state.tabs, {
        path,
        name: nameOf(path),
        dirty: false,
        readOnly: session.readOnly,
      }),
    };
    notify();
  };

  const editContent = (content: string): void => {
    const session = activeSession();
    if (session === null) return;
    syncSession(applyEditorEvent(session, { type: 'contentChanged', content }));
  };

  const save = async (options: { readonly overwrite?: boolean } = {}): Promise<void> => {
    const session = activeSession();
    if (session === null || state.workspaceId === null) return;
    if (fs === undefined) {
      patch({ saveError: 'ASTER-IPC-UNIMPLEMENTED' });
      return;
    }
    const workspaceId = state.workspaceId;
    const port: EditorSavePort = {
      save: async (request) => {
        const result = await fs.saveFile(workspaceId, request.path, request.content, {
          ...(request.expectedSha256 === undefined
            ? {}
            : { expectedSha256: request.expectedSha256 }),
          ...(request.overwrite === true ? { overwrite: true } : {}),
        });
        if (result.ok) return { ok: true, sha256: result.value.sha256 };
        return { ok: false, code: result.error.code };
      },
    };
    patch({ saving: true, saveError: null });
    const flow = await saveEditorSession(session, port, options);
    syncSession(flow.state);
    if (flow.outcome.kind === 'conflict') {
      // 回读磁盘真实哈希：冲突提示必须显示磁盘现状，而不是虚构值
      const disk = await fs.readFile(workspaceId, session.path);
      const conflictState = disk.ok
        ? applyEditorEvent(flow.state, {
            type: 'externalChanged',
            diskSha256: disk.value.sha256,
            exists: true,
          })
        : applyEditorEvent(flow.state, {
            type: 'externalChanged',
            diskSha256: null,
            exists: false,
          });
      syncSession(conflictState);
    }
    if (flow.outcome.kind === 'failed') {
      patch({ saveError: flow.outcome.code });
    }
    patch({ saving: false });
  };

  const reloadFromDisk = async (): Promise<void> => {
    const session = activeSession();
    if (session === null || state.workspaceId === null) return;
    if (fs === undefined) return;
    const result = await fs.readFile(state.workspaceId, session.path);
    if (!result.ok) {
      patch({ saveError: result.error.code });
      return;
    }
    syncSession(
      resolveConflictByReload(session, {
        content: result.value.content,
        sha256: result.value.sha256,
      }),
    );
  };

  const keepMine = (): void => {
    const session = activeSession();
    if (session === null) return;
    syncSession(resolveConflictKeepMine(session));
  };

  const closeTab = (path: string): void => {
    sessions.delete(path);
    const tabs = closeEditorTab(state.tabs, path);
    const session = tabs.activePath === null ? null : (sessions.get(tabs.activePath) ?? null);
    state = { ...state, tabs, session, openError: null, saveError: null };
    notify();
  };

  /** 查找已加载的目录子项；未展开过则按前缀读取一页建议 */
  const queryMentions = async (prefix: string): Promise<readonly MentionItem[]> => {
    if (state.workspaceId === null) return [];
    const slash = prefix.lastIndexOf('/');
    const dir = slash < 0 ? '' : prefix.slice(0, slash);
    const segment = (slash < 0 ? prefix : prefix.slice(slash + 1)).toLowerCase();
    const cached = cache.get(dir);
    let list: readonly FileTreeNode[];
    if (cached !== undefined) {
      list = cached;
    } else {
      const result = await readAll(state.workspaceId, dir);
      if (!result.ok) return [];
      list = result.value;
    }
    const items: MentionItem[] = [];
    for (const node of list) {
      if (node.kind === 'symlink') continue;
      if (segment.length > 0 && !node.name.toLowerCase().startsWith(segment)) continue;
      items.push({ path: node.path, name: node.name, kind: node.kind });
      if (items.length >= 12) break;
    }
    return items;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getState: () => state,
    openProject,
    attach,
    setTrust(trustState) {
      state = { ...state, trustState };
      notify();
    },
    refreshRoot: loadRoot,
    toggleDir,
    selectPath,
    openFile,
    editContent,
    save,
    reloadFromDisk,
    keepMine,
    closeTab,
    queryMentions,
    destroy() {
      detachEvents?.();
      detachEvents = null;
      listeners.clear();
      cache.clear();
      sessions.clear();
    },
  };
}
