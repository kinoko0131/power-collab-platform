/**
 * M1 工作区 UI 演示页入口（仅用于截图与性能基线，不参与桌面壳默认入口）。
 *
 * 用 mock 数据组装文件树 / 标签页 / 面包屑 / 编辑区 / 最近项目，
 * 并测量 10k 节点目录树的渲染耗时。
 *
 * 作者：Sam（@sam）
 */
import {
  createFileTreeState,
  reduceFileTree,
  type FileTreeNode,
  type FileTreeState,
} from '../files/file-tree-model.js';
import { FILE_TREE_ROW_HEIGHT, createFileTreeView } from '../files/file-tree-view.js';
import {
  createBreadcrumbsView,
  createEditorPaneView,
  createEditorTabsView,
} from '../editor/editor-view.js';
import {
  createEditorTabs,
  openEditorTab,
  type EditorTabsState,
} from '../editor/editor-view-model.js';
import { createRecentProjectsView } from '../files/recent-projects-view.js';

const labels = {
  tree: {
    empty: '此目录为空',
    loading: '正在读取目录…',
    error: (code: string) => `读取失败（${code}）`,
    openDirectory: '文件树',
  },
  tabs: {
    closeTab: (path: string) => `关闭 ${path}`,
    unsaved: '有未保存的修改',
    readOnly: '只读',
  },
  pane: {
    emptyTitle: '未打开文件',
    emptyHint: '从左侧文件树选择一个文件开始编辑',
    loading: '正在打开文件…',
    error: (code: string) => `打开失败（${code}）`,
    readOnly: '只读',
    reason: (code: string) => `原因：${code}`,
    warning: (code: string) => `提示：${code}`,
  },
  recent: {
    title: '最近项目',
    empty: '暂无最近项目',
    open: (name: string) => `打开 ${name}`,
    remove: (name: string) => `从列表移除 ${name}`,
    missing: '路径已失效',
    status: (status: string) => status,
    openedAgo: (value: number, unit: 'minute' | 'hour' | 'day') => {
      const unitLabel = unit === 'minute' ? '分钟前' : unit === 'hour' ? '小时前' : '天前';
      return `${value} ${unitLabel}`;
    },
  },
};

const MOCK_TREE: readonly FileTreeNode[] = [
  {
    path: 'src',
    name: 'src',
    kind: 'dir',
    children: [
      {
        path: 'src/main',
        name: 'main',
        kind: 'dir',
        children: [
          { path: 'src/main/index.ts', name: 'index.ts', kind: 'file' },
          { path: 'src/main/window.ts', name: 'window.ts', kind: 'file' },
        ],
      },
      {
        path: 'src/renderer',
        name: 'renderer',
        kind: 'dir',
        children: [
          { path: 'src/renderer/app.tsx', name: 'app.tsx', kind: 'file' },
          { path: 'src/renderer/theme.css', name: 'theme.css', kind: 'file' },
        ],
      },
      { path: 'src/shared', name: 'shared', kind: 'dir', children: [] },
    ],
  },
  {
    path: 'packages',
    name: 'packages',
    kind: 'dir',
    children: [
      { path: 'packages/ui-kit', name: 'ui-kit', kind: 'dir', children: [] },
      { path: 'packages/editor-host', name: 'editor-host', kind: 'dir', children: [] },
    ],
  },
  { path: 'AGENTS.md', name: 'AGENTS.md', kind: 'file' },
  { path: 'README.md', name: 'README.md', kind: 'file' },
  { path: 'tsconfig.json', name: 'tsconfig.json', kind: 'file' },
  { path: 'legacy-link', name: 'legacy-link', kind: 'symlink' },
];

const MOCK_CODE = `import { createFileTreeView } from './file-tree-view.js';

// 虚拟滚动：只渲染可视窗口内的行
const rows = buildFileTreeRows(state);
const window = computeVirtualWindow({
  total: rows.length,
  rowHeight: 24,
  viewportHeight: 640,
  scrollTop: 0,
  overscan: 4,
});
`;

/** 生成 10k 节点的扁平目录，用于渲染耗时基线 */
function createLargeTree(count: number): readonly FileTreeNode[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `assets/generated/file-${String(index).padStart(5, '0')}.ts`,
    name: `file-${String(index).padStart(5, '0')}.ts`,
    kind: 'file' as const,
  }));
}

function mountRecentProjects(): void {
  const host = document.querySelector<HTMLElement>('#recent');
  if (host === null) {
    return;
  }
  const now = Date.parse('2026-11-03T12:00:00Z');
  createRecentProjectsView(host, {
    labels: labels.recent,
    onOpen: () => undefined,
    onRemove: () => undefined,
    now: () => now,
  }).update([
    {
      path: '/Users/samqiu/Downloads/LocalAgent',
      name: 'LocalAgent',
      lastOpenedAt: Date.parse('2026-11-03T11:58:00Z'),
      indexStatus: 'ready',
      available: true,
    },
    {
      path: '/Users/samqiu/work/powercollab-web',
      name: 'powercollab-web',
      lastOpenedAt: Date.parse('2026-11-03T09:30:00Z'),
      indexStatus: 'indexing',
      available: true,
    },
    {
      path: '/Users/samqiu/archive/old-demo',
      name: 'old-demo',
      lastOpenedAt: Date.parse('2026-11-01T08:00:00Z'),
      indexStatus: 'idle',
      available: false,
    },
  ]);
}

let treeState: FileTreeState = createFileTreeState();
let tabsState: EditorTabsState = createEditorTabs();

function mountWorkbench(): void {
  const treeHost = document.querySelector<HTMLElement>('#tree');
  const tabsHost = document.querySelector<HTMLElement>('#tabs');
  const crumbsHost = document.querySelector<HTMLElement>('#crumbs');
  const paneHost = document.querySelector<HTMLElement>('#pane');
  if (treeHost === null || tabsHost === null || crumbsHost === null || paneHost === null) {
    return;
  }

  treeState = reduceFileTree(treeState, { type: 'rootsLoaded', roots: MOCK_TREE });
  treeState = reduceFileTree(treeState, { type: 'toggle', path: 'src' });
  treeState = reduceFileTree(treeState, { type: 'toggle', path: 'src/main' });
  treeState = reduceFileTree(treeState, { type: 'select', path: 'src/main/index.ts' });

  const treeView = createFileTreeView(treeHost, {
    labels: labels.tree,
    onToggle: (path) => {
      treeState = reduceFileTree(treeState, { type: 'toggle', path });
      treeView.update(treeState);
    },
    onSelect: (path) => {
      treeState = reduceFileTree(treeState, { type: 'select', path });
      treeView.update(treeState);
      if (path.endsWith('.ts') || path.endsWith('.md') || path.endsWith('.json')) {
        tabsState = openEditorTab(tabsState, {
          path,
          name: path.split('/').pop() ?? path,
          dirty: false,
          readOnly: false,
        });
        renderEditor();
      }
    },
  });
  treeView.update(treeState);

  const tabsView = createEditorTabsView(tabsHost, {
    labels: labels.tabs,
    onActivate: (path) => {
      tabsState = { ...tabsState, activePath: path };
      renderEditor();
    },
    onClose: () => undefined,
  });

  const crumbsView = createBreadcrumbsView(crumbsHost);

  const paneView = createEditorPaneView(paneHost, {
    labels: labels.pane,
    onHostReady: (host, path) => {
      const pre = document.createElement('pre');
      pre.className = 'demo-code';
      pre.textContent = path.endsWith('.md') ? '# README\n\n工作区与编辑器模块。' : MOCK_CODE;
      host.append(pre);
    },
  });

  tabsState = openEditorTab(tabsState, {
    path: 'src/main/index.ts',
    name: 'index.ts',
    dirty: true,
    readOnly: false,
  });
  tabsState = openEditorTab(tabsState, {
    path: 'src/renderer/app.tsx',
    name: 'app.tsx',
    dirty: false,
    readOnly: false,
  });
  tabsState = openEditorTab(tabsState, {
    path: 'README.md',
    name: 'README.md',
    dirty: false,
    readOnly: true,
  });

  function renderEditor(): void {
    const active = tabsState.activePath;
    tabsView.update(tabsState);
    crumbsView.update(active);
    paneView.update(
      active === null ? { kind: 'empty' } : { kind: 'ready', path: active },
      active !== null && tabsState.tabs.some((tab) => tab.path === active && tab.readOnly)
        ? { readOnly: true, reasons: ['large-file'], warnings: [] }
        : null,
    );
  }

  renderEditor();

  document.querySelector('#state-empty')?.addEventListener('click', () => {
    tabsState = { ...tabsState, activePath: null };
    renderEditor();
  });
  document.querySelector('#state-loading')?.addEventListener('click', () => {
    paneView.update({ kind: 'loading', path: 'src/main/index.ts' }, null);
  });
  document.querySelector('#state-error')?.addEventListener('click', () => {
    paneView.update(
      { kind: 'error', path: 'src/main/index.ts', code: 'ASTER-FS-PERMISSION' },
      null,
    );
  });
  document.querySelector('#state-ready')?.addEventListener('click', () => {
    tabsState = { ...tabsState, activePath: 'README.md' };
    renderEditor();
  });

  const perfHost = document.querySelector<HTMLElement>('#perf');
  if (perfHost !== null) {
    const largeTree = createLargeTree(10_000);
    const largeState = reduceFileTree(createFileTreeState(), {
      type: 'rootsLoaded',
      roots: largeTree,
    });
    const measure = (): number => {
      const started = performance.now();
      treeView.update(largeState);
      return performance.now() - started;
    };
    measure();
    const samples = Array.from({ length: 20 }, measure).sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)] ?? 0;
    const renderedRows = treeHost.querySelectorAll('.pn-tree__row').length;
    const viewport = treeHost.querySelector<HTMLElement>('.pn-tree__scroll')?.clientHeight ?? 0;
    // 测量结束后恢复 mock 目录，保证截图内容与断言不受影响
    treeView.update(treeState);
    perfHost.textContent = `10k 节点目录树一次更新中位数：${median.toFixed(2)} ms（${samples.length} 次采样）；实际 DOM 行数 ${renderedRows}（视口 ${viewport}px / 行高 ${FILE_TREE_ROW_HEIGHT}px + overscan）`;
  }
}

mountRecentProjects();
mountWorkbench();
