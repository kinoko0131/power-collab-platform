/**
 * 编辑器会话状态机测试：脏标记、只读拦截、冲突与重载。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  applyEditorEvent,
  buildEditorPolicy,
  createEditorSession,
  hasUnsavedChanges,
  type EditorOpenFile,
} from './editor-session.js';

function openFile(overrides: Partial<EditorOpenFile> = {}): EditorOpenFile {
  return {
    path: 'src/a.ts',
    content: 'const a = 1;',
    sha256: 'sha-open',
    encoding: 'utf-8',
    sizeBytes: 12,
    readOnly: false,
    readOnlyReasons: [],
    warnings: [],
    ...overrides,
  };
}

describe('buildEditorPolicy', () => {
  it('合并文件级与工作区级只读原因并去重', () => {
    const policy = buildEditorPolicy({
      file: openFile({ readOnly: true, readOnlyReasons: ['too-large', 'encoding-unknown'] }),
      workspaceReadOnly: true,
      trustState: 'restricted',
    });
    expect(policy.readOnly).toBe(true);
    expect(policy.reasons).toEqual([
      'file-too-large',
      'encoding-unknown',
      'workspace-read-only',
      'trust-required',
    ]);
  });

  it('未知文件原因归为 file-read-only', () => {
    const policy = buildEditorPolicy({
      file: openFile({ readOnly: true, readOnlyReasons: ['mystery'] }),
      workspaceReadOnly: false,
    });
    expect(policy.reasons).toEqual(['file-read-only']);
  });

  it('无只读原因时可编辑', () => {
    const policy = buildEditorPolicy({ file: openFile(), workspaceReadOnly: false });
    expect(policy.readOnly).toBe(false);
    expect(policy.reasons).toEqual([]);
  });
});

describe('editor session reducer', () => {
  const policy = buildEditorPolicy({ file: openFile(), workspaceReadOnly: false });

  it('初始为 clean，编辑后变 dirty，改回原文恢复 clean', () => {
    let state = createEditorSession(openFile(), policy);
    expect(state.phase).toBe('clean');
    expect(state.language).toBe('typescript');
    state = applyEditorEvent(state, { type: 'contentChanged', content: 'const a = 2;' });
    expect(state.phase).toBe('dirty');
    expect(hasUnsavedChanges(state)).toBe(true);
    state = applyEditorEvent(state, { type: 'contentChanged', content: 'const a = 1;' });
    expect(state.phase).toBe('clean');
  });

  it('只读会话忽略编辑事件', () => {
    const readonlyPolicy = buildEditorPolicy({ file: openFile(), workspaceReadOnly: true });
    let state = createEditorSession(openFile(), readonlyPolicy);
    state = applyEditorEvent(state, { type: 'contentChanged', content: 'changed' });
    expect(state.phase).toBe('clean');
    expect(state.content).toBe('const a = 1;');
  });

  it('保存请求只在 dirty 时进入 saving；只读时给出错误码', () => {
    let state = createEditorSession(openFile(), policy);
    const noop = applyEditorEvent(state, { type: 'saveRequested' });
    expect(noop.phase).toBe('clean');

    state = applyEditorEvent(state, { type: 'contentChanged', content: 'v2' });
    const saving = applyEditorEvent(state, { type: 'saveRequested' });
    expect(saving.phase).toBe('saving');

    const readonlyPolicy = buildEditorPolicy({ file: openFile(), workspaceReadOnly: true });
    const readonlyState = applyEditorEvent(
      createEditorSession(openFile(), readonlyPolicy),
      { type: 'saveRequested' },
    );
    expect(readonlyState.lastErrorCode).toBe('ASTER-FS-READ-ONLY');
  });

  it('保存成功清除脏标记并刷新基线', () => {
    let state = applyEditorEvent(
      createEditorSession(openFile(), policy),
      { type: 'contentChanged', content: 'v2' },
    );
    state = applyEditorEvent(state, { type: 'saveRequested' });
    state = applyEditorEvent(state, { type: 'saveSucceeded', sha256: 'sha-v2' });
    expect(state.phase).toBe('clean');
    expect(state.baseSha256).toBe('sha-v2');
    expect(state.savedContent).toBe('v2');
  });

  it('保存失败回退 dirty 并记录错误码', () => {
    let state = applyEditorEvent(
      createEditorSession(openFile(), policy),
      { type: 'contentChanged', content: 'v2' },
    );
    state = applyEditorEvent(state, { type: 'saveRequested' });
    state = applyEditorEvent(state, { type: 'saveFailed', code: 'ASTER-FS-PERMISSION' });
    expect(state.phase).toBe('dirty');
    expect(state.lastErrorCode).toBe('ASTER-FS-PERMISSION');
    expect(state.content).toBe('v2');
  });

  it('冲突与外部改动都进入 conflict', () => {
    let state = applyEditorEvent(
      createEditorSession(openFile(), policy),
      { type: 'contentChanged', content: 'mine' },
    );
    state = applyEditorEvent(state, { type: 'saveConflict', diskSha256: 'sha-disk', exists: true });
    expect(state.phase).toBe('conflict');
    expect(state.conflict).toEqual({ diskSha256: 'sha-disk', exists: true });

    const external = applyEditorEvent(
      createEditorSession(openFile(), policy),
      { type: 'externalChanged', diskSha256: null, exists: false },
    );
    expect(external.phase).toBe('conflict');
    expect(external.conflict?.exists).toBe(false);
  });

  it('保留我的修改只清冲突，重载则替换内容', () => {
    let state = applyEditorEvent(
      createEditorSession(openFile(), policy),
      { type: 'contentChanged', content: 'mine' },
    );
    state = applyEditorEvent(state, { type: 'saveConflict', diskSha256: 'sha-disk', exists: true });
    const keep = applyEditorEvent(state, { type: 'conflictDismissed' });
    expect(keep.phase).toBe('dirty');
    expect(keep.content).toBe('mine');

    const reloaded = applyEditorEvent(state, {
      type: 'reload',
      content: 'theirs',
      sha256: 'sha-theirs',
    });
    expect(reloaded.phase).toBe('clean');
    expect(reloaded.content).toBe('theirs');
    expect(reloaded.baseSha256).toBe('sha-theirs');
  });
});
