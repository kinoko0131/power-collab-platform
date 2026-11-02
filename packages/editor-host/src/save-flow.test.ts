/**
 * 保存流程测试：只读拦截、成功/失败/冲突分支与覆盖重试。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  applyEditorEvent,
  buildEditorPolicy,
  createEditorSession,
  type EditorOpenFile,
  type EditorSessionState,
} from './editor-session.js';
import {
  resolveConflictByReload,
  resolveConflictKeepMine,
  saveEditorSession,
  type EditorSavePort,
  type EditorSaveRequest,
} from './save-flow.js';

function openFile(overrides: Partial<EditorOpenFile> = {}): EditorOpenFile {
  return {
    path: 'src/a.ts',
    content: 'v1',
    sha256: 'sha-v1',
    encoding: 'utf-8',
    sizeBytes: 2,
    readOnly: false,
    readOnlyReasons: [],
    warnings: [],
    ...overrides,
  };
}

function dirtyState(file = openFile()): EditorSessionState {
  const policy = buildEditorPolicy({ file, workspaceReadOnly: false });
  return applyEditorEvent(createEditorSession(file, policy), {
    type: 'contentChanged',
    content: 'v2',
  });
}

function fakePort(result: Awaited<ReturnType<EditorSavePort['save']>>): {
  port: EditorSavePort;
  requests: EditorSaveRequest[];
} {
  const requests: EditorSaveRequest[] = [];
  return {
    requests,
    port: {
      async save(request) {
        requests.push(request);
        return result;
      },
    },
  };
}

describe('saveEditorSession', () => {
  it('成功保存后状态回到 clean 并刷新基线', async () => {
    const { port, requests } = fakePort({ ok: true, sha256: 'sha-v2' });
    const result = await saveEditorSession(dirtyState(), port);
    expect(result.outcome).toEqual({ kind: 'saved', sha256: 'sha-v2' });
    expect(result.state.phase).toBe('clean');
    expect(result.state.baseSha256).toBe('sha-v2');
    expect(requests[0]).toEqual({ path: 'src/a.ts', content: 'v2', expectedSha256: 'sha-v1' });
  });

  it('基线冲突进入 conflict 并携带磁盘哈希', async () => {
    const { port } = fakePort({
      ok: false,
      code: 'ASTER-FS-CHANGED',
      diskSha256: 'sha-disk',
      exists: true,
    });
    const result = await saveEditorSession(dirtyState(), port);
    expect(result.outcome).toEqual({ kind: 'conflict', diskSha256: 'sha-disk', exists: true });
    expect(result.state.phase).toBe('conflict');
  });

  it('文件被外部删除时冲突标记 exists=false', async () => {
    const { port } = fakePort({
      ok: false,
      code: 'ASTER-FS-CHANGED',
      diskSha256: null,
      exists: false,
    });
    const result = await saveEditorSession(dirtyState(), port);
    expect(result.outcome).toEqual({ kind: 'conflict', diskSha256: null, exists: false });
  });

  it('其他错误回退 dirty 并记录错误码', async () => {
    const { port } = fakePort({ ok: false, code: 'ASTER-FS-DISK-FULL' });
    const result = await saveEditorSession(dirtyState(), port);
    expect(result.outcome).toEqual({ kind: 'failed', code: 'ASTER-FS-DISK-FULL' });
    expect(result.state.phase).toBe('dirty');
    expect(result.state.content).toBe('v2');
  });

  it('只读与无改动时阻止保存且不调用端口', async () => {
    const calls: EditorSaveRequest[] = [];
    const port: EditorSavePort = {
      async save(request) {
        calls.push(request);
        return { ok: true, sha256: 'x' };
      },
    };
    const readonlyPolicy = buildEditorPolicy({ file: openFile(), workspaceReadOnly: true });
    const readonlyState = createEditorSession(openFile(), readonlyPolicy);
    const blocked = await saveEditorSession(readonlyState, port);
    expect(blocked.outcome).toEqual({ kind: 'blocked', reason: 'read-only' });

    const clean = createEditorSession(
      openFile(),
      buildEditorPolicy({ file: openFile(), workspaceReadOnly: false }),
    );
    const noop = await saveEditorSession(clean, port);
    expect(noop.outcome).toEqual({ kind: 'blocked', reason: 'not-dirty' });
    expect(calls).toEqual([]);
  });

  it('覆盖模式跳过基线校验', async () => {
    const { port, requests } = fakePort({ ok: true, sha256: 'sha-v2' });
    await saveEditorSession(dirtyState(), port, { overwrite: true });
    expect(requests[0]?.overwrite).toBe(true);
  });
});

describe('冲突解决', () => {
  it('重载使用磁盘内容并清除脏标记', () => {
    const conflicted = applyEditorEvent(dirtyState(), {
      type: 'saveConflict',
      diskSha256: 'sha-disk',
      exists: true,
    });
    const reloaded = resolveConflictByReload(conflicted, { content: 'disk', sha256: 'sha-disk' });
    expect(reloaded.phase).toBe('clean');
    expect(reloaded.content).toBe('disk');
    expect(reloaded.conflict).toBeNull();
  });

  it('保留我的修改后仍是 dirty，可再次覆盖保存', () => {
    const conflicted = applyEditorEvent(dirtyState(), {
      type: 'saveConflict',
      diskSha256: 'sha-disk',
      exists: true,
    });
    const kept = resolveConflictKeepMine(conflicted);
    expect(kept.phase).toBe('dirty');
    expect(kept.content).toBe('v2');
    expect(kept.conflict).toBeNull();
  });
});
