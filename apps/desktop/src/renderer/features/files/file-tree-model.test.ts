/**
 * 文件树视图模型测试：展开/加载占位、虚拟窗口与键盘移动。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  buildFileTreeRows,
  computeVirtualWindow,
  createFileTreeState,
  nextFocusPath,
  reduceFileTree,
} from './file-tree-model.js';

const roots = [
  {
    path: 'src',
    name: 'src',
    kind: 'dir' as const,
    children: [
      { path: 'src/a.ts', name: 'a.ts', kind: 'file' as const },
      { path: 'src/lib', name: 'lib', kind: 'dir' as const },
    ],
  },
  { path: 'README.md', name: 'README.md', kind: 'file' as const },
];

describe('reduceFileTree', () => {
  it('加载根节点后可区分空态', () => {
    let state = createFileTreeState();
    expect(state.loaded).toBe(false);
    state = reduceFileTree(state, { type: 'rootsLoaded', roots: [] });
    expect(state.loaded).toBe(true);
    expect(state.roots).toEqual([]);
  });

  it('子节点写入后清除 loading 标记', () => {
    let state = reduceFileTree(createFileTreeState(), { type: 'rootsLoaded', roots });
    state = reduceFileTree(state, { type: 'loading', path: 'src', loading: true });
    state = reduceFileTree(state, {
      type: 'childrenLoaded',
      path: 'src',
      children: [{ path: 'src/b.ts', name: 'b.ts', kind: 'file' }],
    });
    expect(state.loadingPaths.has('src')).toBe(false);
    expect(state.roots[0]?.children?.[0]?.name).toBe('b.ts');
  });

  it('展开/收起只影响目标目录', () => {
    let state = reduceFileTree(createFileTreeState(), { type: 'rootsLoaded', roots });
    state = reduceFileTree(state, { type: 'toggle', path: 'src' });
    expect(state.expanded.has('src')).toBe(true);
    state = reduceFileTree(state, { type: 'toggle', path: 'src' });
    expect(state.expanded.has('src')).toBe(false);
  });
});

describe('buildFileTreeRows', () => {
  it('收起时只展示根节点', () => {
    const state = reduceFileTree(createFileTreeState(), { type: 'rootsLoaded', roots });
    expect(buildFileTreeRows(state).map((row) => row.path)).toEqual(['src', 'README.md']);
  });

  it('展开目录后按深度插入子行', () => {
    let state = reduceFileTree(createFileTreeState(), { type: 'rootsLoaded', roots });
    state = reduceFileTree(state, { type: 'toggle', path: 'src' });
    const rows = buildFileTreeRows(state);
    expect(rows.map((row) => [row.path, row.depth])).toEqual([
      ['src', 0],
      ['src/a.ts', 1],
      ['src/lib', 1],
      ['README.md', 0],
    ]);
  });

  it('展开但未加载时插入 loading 占位行', () => {
    let state = reduceFileTree(createFileTreeState(), { type: 'rootsLoaded', roots: [] });
    state = reduceFileTree(state, {
      type: 'rootsLoaded',
      roots: [{ path: 'src', name: 'src', kind: 'dir' }],
    });
    state = reduceFileTree(state, { type: 'toggle', path: 'src' });
    state = reduceFileTree(state, { type: 'loading', path: 'src', loading: true });
    const loading = buildFileTreeRows(state).find((row) => row.kind === 'loading');
    expect(loading?.depth).toBe(1);
  });

  it('选中路径反映在行模型', () => {
    let state = reduceFileTree(createFileTreeState(), { type: 'rootsLoaded', roots });
    state = reduceFileTree(state, { type: 'select', path: 'README.md' });
    expect(buildFileTreeRows(state).find((row) => row.path === 'README.md')?.selected).toBe(true);
  });
});

describe('computeVirtualWindow', () => {
  it('10k 行只返回可视窗口', () => {
    const window = computeVirtualWindow({
      total: 10_000,
      rowHeight: 28,
      viewportHeight: 560,
      scrollTop: 2800,
      overscan: 4,
    });
    expect(window.start).toBe(96);
    expect(window.end).toBe(124);
    expect(window.totalHeight).toBe(280_000);
    expect(window.offsetY).toBe(2688);
    expect(window.end - window.start).toBeLessThan(32);
  });

  it('空列表返回零窗口', () => {
    expect(
      computeVirtualWindow({ total: 0, rowHeight: 28, viewportHeight: 560, scrollTop: 0 }),
    ).toEqual({ start: 0, end: 0, offsetY: 0, totalHeight: 0 });
  });

  it('滚动到底部时不越界', () => {
    const window = computeVirtualWindow({
      total: 10,
      rowHeight: 20,
      viewportHeight: 100,
      scrollTop: 10_000,
    });
    expect(window.start).toBeLessThanOrEqual(9);
    expect(window.end).toBe(10);
  });
});

describe('nextFocusPath', () => {
  it('上下移动并保持边界', () => {
    const rows = buildFileTreeRows(
      reduceFileTree(createFileTreeState(), { type: 'rootsLoaded', roots }),
    );
    expect(nextFocusPath(rows, null, 'down')).toBe('src');
    expect(nextFocusPath(rows, 'src', 'down')).toBe('README.md');
    expect(nextFocusPath(rows, 'README.md', 'down')).toBe('README.md');
    expect(nextFocusPath(rows, 'src', 'up')).toBe('src');
  });
});
