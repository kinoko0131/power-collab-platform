/**
 * 文件树视图模型（renderer 侧，纯函数）。
 *
 * 与 Node 侧 `workspace-fs` 解耦：本模块只消费 `{path,name,kind}` 结构，
 * 由 preload/IPC 注入数据源；因此可以在无 DOM 环境中完整单测。
 *
 * 作者：Sam（@sam）
 */
export type FileNodeKind = 'file' | 'dir' | 'symlink';
export type FileTreeRowKind = FileNodeKind | 'loading';

export interface FileTreeNode {
  readonly path: string;
  readonly name: string;
  readonly kind: FileNodeKind;
  readonly children?: readonly FileTreeNode[];
}

export interface FileTreeRow {
  readonly path: string;
  readonly name: string;
  readonly kind: FileTreeRowKind;
  readonly depth: number;
  readonly expanded: boolean;
  readonly selected: boolean;
}

export interface FileTreeState {
  readonly roots: readonly FileTreeNode[];
  readonly expanded: ReadonlySet<string>;
  readonly loadingPaths: ReadonlySet<string>;
  readonly selectedPath: string | null;
  /** 根节点是否已完成首次加载；用于区分空态与加载态 */
  readonly loaded: boolean;
  readonly error: { readonly path: string; readonly code: string } | null;
}

export type FileTreeAction =
  | { readonly type: 'rootsLoaded'; readonly roots: readonly FileTreeNode[] }
  | {
      readonly type: 'childrenLoaded';
      readonly path: string;
      readonly children: readonly FileTreeNode[];
    }
  | { readonly type: 'toggle'; readonly path: string }
  | { readonly type: 'select'; readonly path: string }
  | { readonly type: 'loading'; readonly path: string; readonly loading: boolean }
  | { readonly type: 'error'; readonly path: string; readonly code: string }
  | { readonly type: 'clearError' };

export function createFileTreeState(): FileTreeState {
  return {
    roots: [],
    expanded: new Set(),
    loadingPaths: new Set(),
    selectedPath: null,
    loaded: false,
    error: null,
  };
}

/** 递归替换某个目录节点的子节点，保持其余树结构引用不变 */
function replaceChildren(
  nodes: readonly FileTreeNode[],
  targetPath: string,
  children: readonly FileTreeNode[],
): FileTreeNode[] {
  return nodes.map((node) => {
    if (node.path === targetPath) {
      return { ...node, children };
    }
    if (node.children === undefined || !targetPath.startsWith(`${node.path}/`)) {
      return node;
    }
    return { ...node, children: replaceChildren(node.children, targetPath, children) };
  });
}

function setInSet(source: ReadonlySet<string>, value: string, present: boolean): Set<string> {
  const next = new Set(source);
  if (present) {
    next.add(value);
  } else {
    next.delete(value);
  }
  return next;
}

export function reduceFileTree(state: FileTreeState, action: FileTreeAction): FileTreeState {
  switch (action.type) {
    case 'rootsLoaded':
      return { ...state, roots: action.roots, loaded: true, error: null };
    case 'childrenLoaded':
      return {
        ...state,
        roots: replaceChildren(state.roots, action.path, action.children),
        loadingPaths: setInSet(state.loadingPaths, action.path, false),
      };
    case 'toggle': {
      const expanded = setInSet(state.expanded, action.path, !state.expanded.has(action.path));
      return { ...state, expanded };
    }
    case 'select':
      return { ...state, selectedPath: action.path };
    case 'loading':
      return { ...state, loadingPaths: setInSet(state.loadingPaths, action.path, action.loading) };
    case 'error':
      return { ...state, error: { path: action.path, code: action.code } };
    case 'clearError':
      return { ...state, error: null };
    default:
      return state;
  }
}

/**
 * 展开状态 + 已加载子节点 → 可视行。
 * 目录已加载但暂无子项时返回空（由 UI 展示「空文件夹」）；
 * 展开但仍在加载时插入一条 loading 占位行。
 */
export function buildFileTreeRows(state: FileTreeState): FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  const walk = (nodes: readonly FileTreeNode[], depth: number): void => {
    for (const node of nodes) {
      const expanded = node.kind === 'dir' && state.expanded.has(node.path);
      rows.push({
        path: node.path,
        name: node.name,
        kind: node.kind,
        depth,
        expanded,
        selected: state.selectedPath === node.path,
      });
      if (!expanded) {
        continue;
      }
      if (node.children === undefined) {
        if (state.loadingPaths.has(node.path)) {
          rows.push({
            path: `${node.path}::loading`,
            name: '',
            kind: 'loading',
            depth: depth + 1,
            expanded: false,
            selected: false,
          });
        }
        continue;
      }
      walk(node.children, depth + 1);
    }
  };
  walk(state.roots, 0);
  return rows;
}

export interface VirtualWindowInput {
  readonly total: number;
  readonly rowHeight: number;
  readonly viewportHeight: number;
  readonly scrollTop: number;
  readonly overscan?: number;
}

export interface VirtualWindow {
  readonly start: number;
  readonly end: number;
  /** 可视窗口的垂直偏移，供绝对定位的行容器使用 */
  readonly offsetY: number;
  readonly totalHeight: number;
}

/**
 * 计算虚拟滚动窗口（end 为开区间）。
 * 10k 行时只渲染约 viewportHeight/rowHeight + 2*overscan 行，
 * 保证渲染耗时与总行数解耦。
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const rowHeight = Math.max(1, input.rowHeight);
  const overscan = Math.max(0, input.overscan ?? 4);
  const totalHeight = input.total * rowHeight;
  if (input.total === 0) {
    return { start: 0, end: 0, offsetY: 0, totalHeight: 0 };
  }
  const visibleCount = Math.ceil(Math.max(0, input.viewportHeight) / rowHeight);
  const rawStart = Math.floor(Math.max(0, input.scrollTop) / rowHeight) - overscan;
  const start = Math.min(Math.max(0, rawStart), Math.max(0, input.total - 1));
  const end = Math.min(input.total, start + visibleCount + overscan * 2);
  return { start, end, offsetY: start * rowHeight, totalHeight };
}

/** 键盘上下移动焦点；到达边界时保持原位 */
export function nextFocusPath(
  rows: readonly FileTreeRow[],
  currentPath: string | null,
  direction: 'up' | 'down',
): string | null {
  if (rows.length === 0) {
    return null;
  }
  if (currentPath === null) {
    return rows[0]?.path ?? null;
  }
  const index = rows.findIndex((row) => row.path === currentPath);
  if (index < 0) {
    return rows[0]?.path ?? null;
  }
  const delta = direction === 'down' ? 1 : -1;
  const next = Math.min(rows.length - 1, Math.max(0, index + delta));
  return rows[next]?.path ?? null;
}
