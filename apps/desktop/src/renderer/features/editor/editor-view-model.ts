/**
 * 编辑器标签页/面包屑视图模型（renderer 侧，纯函数）。
 *
 * 作者：Sam（@sam）
 */

export interface EditorTab {
  readonly path: string;
  readonly name: string;
  readonly dirty: boolean;
  readonly readOnly: boolean;
}

export interface EditorTabsState {
  readonly tabs: readonly EditorTab[];
  readonly activePath: string | null;
}

export interface Breadcrumb {
  readonly label: string;
  readonly path: string;
}

export type EditorPaneView =
  | { readonly kind: 'empty' }
  | { readonly kind: 'loading'; readonly path: string }
  | { readonly kind: 'error'; readonly path: string; readonly code: string }
  | { readonly kind: 'ready'; readonly path: string };

export function createEditorTabs(): EditorTabsState {
  return { tabs: [], activePath: null };
}

/** 打开文件：已存在则仅激活，不重建标签，避免丢失脏状态 */
export function openEditorTab(state: EditorTabsState, tab: EditorTab): EditorTabsState {
  if (state.tabs.some((item) => item.path === tab.path)) {
    return { ...state, activePath: tab.path };
  }
  return { tabs: [...state.tabs, tab], activePath: tab.path };
}

/**
 * 关闭标签：关闭当前激活项时优先激活右邻，其次左邻。
 * 关闭非激活项不改变 activePath。
 */
export function closeEditorTab(state: EditorTabsState, path: string): EditorTabsState {
  const index = state.tabs.findIndex((item) => item.path === path);
  if (index < 0) {
    return state;
  }
  const tabs = state.tabs.filter((item) => item.path !== path);
  if (state.activePath !== path) {
    return { ...state, tabs };
  }
  const neighbor = tabs[index] ?? tabs[index - 1] ?? null;
  return { tabs, activePath: neighbor?.path ?? null };
}

export function activateEditorTab(state: EditorTabsState, path: string): EditorTabsState {
  if (!state.tabs.some((item) => item.path === path)) {
    return state;
  }
  return { ...state, activePath: path };
}

export function updateEditorTab(
  state: EditorTabsState,
  path: string,
  patch: Partial<Pick<EditorTab, 'dirty' | 'readOnly'>>,
): EditorTabsState {
  return {
    ...state,
    tabs: state.tabs.map((item) => (item.path === path ? { ...item, ...patch } : item)),
  };
}

/** 渲染进程不直接依赖包内实现，只消费 IPC 投影出的最小会话字段 */
export interface EditorSessionView {
  readonly path: string;
  readonly phase: 'clean' | 'dirty' | 'saving' | 'conflict';
  readonly readOnly: boolean;
}

/** 从编辑器会话同步标签的脏标记与只读态 */
export function syncTabFromSession(
  state: EditorTabsState,
  session: EditorSessionView,
): EditorTabsState {
  return updateEditorTab(state, session.path, {
    dirty: session.phase !== 'clean',
    readOnly: session.readOnly,
  });
}

/** 工作区相对路径 → 面包屑；根目录不产生空标签 */
export function breadcrumbsForPath(filePath: string): Breadcrumb[] {
  const segments = filePath
    .replace(/^\.?\//u, '')
    .split('/')
    .filter((segment) => segment.length > 0);
  return segments.map((label, index) => ({
    label,
    path: segments.slice(0, index + 1).join('/'),
  }));
}

/** 依据激活标签与加载/错误状态推导编辑区视图 */
export function resolveEditorPaneView(input: {
  readonly activePath: string | null;
  readonly loadingPath?: string | null;
  readonly error?: { readonly path: string; readonly code: string } | null;
}): EditorPaneView {
  if (input.error != null && input.error.path === input.activePath) {
    return { kind: 'error', path: input.error.path, code: input.error.code };
  }
  if (input.activePath === null) {
    return { kind: 'empty' };
  }
  if (input.loadingPath === input.activePath) {
    return { kind: 'loading', path: input.activePath };
  }
  return { kind: 'ready', path: input.activePath };
}
