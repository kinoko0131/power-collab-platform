/**
 * 保存流程编排（PBC-WKS-08）。
 *
 * 把状态机事件与落盘端口串起来：只读拦截 → 保存中 → 成功/失败/冲突。
 * 端口由上层注入，测试可用内存实现，无需触碰真实文件系统。
 *
 * 作者：Sam（@sam）
 */
import { applyEditorEvent, type EditorSessionState } from './editor-session.js';

export interface EditorSaveRequest {
  readonly path: string;
  readonly content: string;
  readonly expectedSha256?: string;
  readonly overwrite?: boolean;
}

export type EditorSavePortResult =
  | { readonly ok: true; readonly sha256: string }
  | {
      readonly ok: false;
      readonly code: string;
      readonly diskSha256?: string | null;
      readonly exists?: boolean;
    };

export interface EditorSavePort {
  save(request: EditorSaveRequest): Promise<EditorSavePortResult>;
}

export type SaveFlowOutcome =
  | { readonly kind: 'saved'; readonly sha256: string }
  | { readonly kind: 'conflict'; readonly diskSha256: string | null; readonly exists: boolean }
  | { readonly kind: 'failed'; readonly code: string }
  | { readonly kind: 'blocked'; readonly reason: 'read-only' | 'not-dirty' };

export interface SaveFlowResult {
  readonly state: EditorSessionState;
  readonly outcome: SaveFlowOutcome;
}

/**
 * 执行一次保存。
 *
 * 冲突码固定为 `ASTER-FS-CHANGED`；端口返回其他错误码时按失败处理并回退 dirty。
 */
export async function saveEditorSession(
  state: EditorSessionState,
  port: EditorSavePort,
  options: { readonly overwrite?: boolean } = {},
): Promise<SaveFlowResult> {
  if (state.readOnly) {
    return {
      state: applyEditorEvent(state, { type: 'saveRequested' }),
      outcome: { kind: 'blocked', reason: 'read-only' },
    };
  }
  const requested = applyEditorEvent(state, { type: 'saveRequested' });
  if (requested.phase !== 'saving') {
    return { state: requested, outcome: { kind: 'blocked', reason: 'not-dirty' } };
  }

  const request: EditorSaveRequest = {
    path: state.path,
    content: state.content,
    ...(state.baseSha256 === null ? {} : { expectedSha256: state.baseSha256 }),
    ...(options.overwrite === true ? { overwrite: true } : {}),
  };
  const result = await port.save(request);

  if (result.ok) {
    return {
      state: applyEditorEvent(requested, { type: 'saveSucceeded', sha256: result.sha256 }),
      outcome: { kind: 'saved', sha256: result.sha256 },
    };
  }
  if (result.code === 'ASTER-FS-CHANGED') {
    const diskSha256 = result.diskSha256 ?? null;
    return {
      state: applyEditorEvent(requested, {
        type: 'saveConflict',
        diskSha256,
        exists: result.exists ?? diskSha256 !== null,
      }),
      outcome: { kind: 'conflict', diskSha256, exists: result.exists ?? diskSha256 !== null },
    };
  }
  return {
    state: applyEditorEvent(requested, { type: 'saveFailed', code: result.code }),
    outcome: { kind: 'failed', code: result.code },
  };
}

/** 冲突选择「重新加载」：用磁盘内容替换缓冲区并清除脏标记 */
export function resolveConflictByReload(
  state: EditorSessionState,
  disk: { readonly content: string; readonly sha256: string },
): EditorSessionState {
  return applyEditorEvent(state, { type: 'reload', content: disk.content, sha256: disk.sha256 });
}

/** 冲突选择「保留我的修改」：清除冲突标记，等待下一次带 overwrite 的保存 */
export function resolveConflictKeepMine(state: EditorSessionState): EditorSessionState {
  return applyEditorEvent(state, { type: 'conflictDismissed' });
}
