/**
 * 标签页/面包屑/编辑区视图模型测试。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  activateEditorTab,
  breadcrumbsForPath,
  closeEditorTab,
  createEditorTabs,
  openEditorTab,
  resolveEditorPaneView,
  syncTabFromSession,
  updateEditorTab,
  type EditorTab,
} from './editor-view-model.js';

function tab(path: string, overrides: Partial<EditorTab> = {}): EditorTab {
  return { path, name: path.split('/').pop() ?? path, dirty: false, readOnly: false, ...overrides };
}

describe('tabs', () => {
  it('打开已存在文件只激活不重建', () => {
    let state = openEditorTab(createEditorTabs(), tab('a.ts', { dirty: true }));
    state = openEditorTab(state, tab('b.ts'));
    state = openEditorTab(state, tab('a.ts'));
    expect(state.tabs).toHaveLength(2);
    expect(state.activePath).toBe('a.ts');
    expect(state.tabs[0]?.dirty).toBe(true);
  });

  it('关闭激活标签优先激活右邻，其次左邻', () => {
    let state = createEditorTabs();
    state = openEditorTab(state, tab('a.ts'));
    state = openEditorTab(state, tab('b.ts'));
    state = openEditorTab(state, tab('c.ts'));
    state = activateEditorTab(state, 'b.ts');
    state = closeEditorTab(state, 'b.ts');
    expect(state.activePath).toBe('c.ts');
    state = closeEditorTab(state, 'c.ts');
    expect(state.activePath).toBe('a.ts');
    state = closeEditorTab(state, 'a.ts');
    expect(state.activePath).toBeNull();
  });

  it('关闭非激活标签不改变激活项', () => {
    let state = openEditorTab(createEditorTabs(), tab('a.ts'));
    state = openEditorTab(state, tab('b.ts'));
    state = closeEditorTab(state, 'a.ts');
    expect(state.activePath).toBe('b.ts');
  });

  it('更新脏标记与只读态', () => {
    const state = updateEditorTab(
      openEditorTab(createEditorTabs(), tab('a.ts')),
      'a.ts',
      { dirty: true, readOnly: true },
    );
    expect(state.tabs[0]).toMatchObject({ dirty: true, readOnly: true });
  });

  it('从会话同步标签状态', () => {
    const state = syncTabFromSession(openEditorTab(createEditorTabs(), tab('a.ts')), {
      path: 'a.ts',
      phase: 'conflict',
      readOnly: false,
    });
    expect(state.tabs[0]?.dirty).toBe(true);
  });
});

describe('breadcrumbsForPath', () => {
  it('逐段生成面包屑', () => {
    expect(breadcrumbsForPath('src/features/a.ts')).toEqual([
      { label: 'src', path: 'src' },
      { label: 'features', path: 'src/features' },
      { label: 'a.ts', path: 'src/features/a.ts' },
    ]);
  });

  it('容忍 ./ 前缀与多余斜杠', () => {
    expect(breadcrumbsForPath('./src//a.ts').map((item) => item.label)).toEqual(['src', 'a.ts']);
  });
});

describe('resolveEditorPaneView', () => {
  it('区分空态、加载、错误与就绪', () => {
    expect(resolveEditorPaneView({ activePath: null })).toEqual({ kind: 'empty' });
    expect(resolveEditorPaneView({ activePath: 'a.ts', loadingPath: 'a.ts' })).toEqual({
      kind: 'loading',
      path: 'a.ts',
    });
    expect(
      resolveEditorPaneView({ activePath: 'a.ts', error: { path: 'a.ts', code: 'X' } }),
    ).toEqual({ kind: 'error', path: 'a.ts', code: 'X' });
    expect(resolveEditorPaneView({ activePath: 'a.ts' })).toEqual({ kind: 'ready', path: 'a.ts' });
  });

  it('其他文件的错误不影响当前编辑区', () => {
    expect(
      resolveEditorPaneView({ activePath: 'a.ts', error: { path: 'b.ts', code: 'X' } }),
    ).toEqual({ kind: 'ready', path: 'a.ts' });
  });
});
