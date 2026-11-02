/**
 * 编辑器会话状态机（与 spec/22 的保存/冲突分支对齐）。
 *
 * 会话只描述「当前文件」的可编辑性、脏标记与冲突状态；真正的落盘由
 * save-flow 调用 workspace-fs 完成，保证状态机与 IO 解耦、可单测。
 *
 * 作者：Sam（@sam）
 */
import { languageForPath } from './language.js';

export type EditorReadOnlyReason =
  | 'workspace-read-only'
  | 'trust-required'
  | 'file-too-large'
  | 'binary'
  | 'encoding-unknown'
  | 'encoding-not-saveable'
  | 'file-read-only';

export type EditorPhase = 'clean' | 'dirty' | 'saving' | 'conflict';

export interface EditorConflict {
  readonly diskSha256: string | null;
  readonly exists: boolean;
}

export interface EditorSessionState {
  readonly path: string;
  readonly phase: EditorPhase;
  /** 编辑器缓冲区当前内容 */
  readonly content: string;
  /** 最近一次成功读取/保存的磁盘哈希，作为冲突基线 */
  readonly baseSha256: string | null;
  /** 最近一次成功读取/保存的内容，用于判断是否真的产生改动 */
  readonly savedContent: string;
  readonly readOnly: boolean;
  readonly readOnlyReasons: readonly EditorReadOnlyReason[];
  readonly warnings: readonly string[];
  readonly conflict: EditorConflict | null;
  readonly lastErrorCode: string | null;
  readonly language: string;
  readonly encoding: string;
}

export interface EditorOpenFile {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
  readonly encoding: string;
  readonly sizeBytes: number;
  readonly readOnly: boolean;
  readonly readOnlyReasons: readonly string[];
  readonly warnings: readonly string[];
}

export interface EditorPolicy {
  readonly readOnly: boolean;
  readonly reasons: readonly EditorReadOnlyReason[];
  readonly warnings: readonly string[];
}

const FILE_REASON_MAP: Readonly<Record<string, EditorReadOnlyReason>> = {
  'too-large': 'file-too-large',
  binary: 'binary',
  'encoding-unknown': 'encoding-unknown',
  'save-unsupported-encoding': 'encoding-not-saveable',
};

/** 合并文件级与工作区级只读原因；任一命中即只读 */
export function buildEditorPolicy(input: {
  readonly file: EditorOpenFile;
  readonly workspaceReadOnly: boolean;
  readonly trustState?: 'trusted' | 'restricted';
}): EditorPolicy {
  const reasons: EditorReadOnlyReason[] = [];
  for (const reason of input.file.readOnlyReasons) {
    const mapped = FILE_REASON_MAP[reason];
    if (mapped !== undefined && !reasons.includes(mapped)) {
      reasons.push(mapped);
    }
  }
  if (input.file.readOnly && reasons.length === 0) {
    reasons.push('file-read-only');
  }
  if (input.workspaceReadOnly) {
    reasons.push('workspace-read-only');
  }
  if (input.trustState === 'restricted') {
    reasons.push('trust-required');
  }
  return { readOnly: reasons.length > 0, reasons, warnings: input.file.warnings };
}

export function createEditorSession(
  file: EditorOpenFile,
  policy: EditorPolicy,
): EditorSessionState {
  return {
    path: file.path,
    phase: 'clean',
    content: file.content,
    baseSha256: file.sha256,
    savedContent: file.content,
    readOnly: policy.readOnly,
    readOnlyReasons: policy.reasons,
    warnings: policy.warnings,
    conflict: null,
    lastErrorCode: null,
    language: languageForPath(file.path),
    encoding: file.encoding,
  };
}

export type EditorEvent =
  | { readonly type: 'contentChanged'; readonly content: string }
  | { readonly type: 'saveRequested' }
  | { readonly type: 'saveSucceeded'; readonly sha256: string }
  | { readonly type: 'saveFailed'; readonly code: string }
  | { readonly type: 'saveConflict'; readonly diskSha256: string | null; readonly exists: boolean }
  | {
      readonly type: 'externalChanged';
      readonly diskSha256: string | null;
      readonly exists: boolean;
    }
  | { readonly type: 'conflictDismissed' }
  | { readonly type: 'reload'; readonly content: string; readonly sha256: string };

/**
 * 纯 reducer：不产生副作用，便于 UI 与保存流程共享同一套状态语义。
 *
 * 关键约束：
 * - 只读会话忽略编辑事件；
 * - 保存中不接受新的保存请求（避免并发写）；
 * - 冲突未解决前保持 conflict 阶段，编辑仍可继续但不会自动保存。
 */
export function applyEditorEvent(
  state: EditorSessionState,
  event: EditorEvent,
): EditorSessionState {
  switch (event.type) {
    case 'contentChanged': {
      if (state.readOnly || state.phase === 'saving') {
        return state;
      }
      const dirty = event.content !== state.savedContent;
      return { ...state, content: event.content, phase: dirty ? 'dirty' : 'clean' };
    }
    case 'saveRequested': {
      if (state.readOnly) {
        return { ...state, lastErrorCode: 'ASTER-FS-READ-ONLY' };
      }
      if (state.phase !== 'dirty') {
        return state;
      }
      return { ...state, phase: 'saving', lastErrorCode: null };
    }
    case 'saveSucceeded':
      return {
        ...state,
        phase: 'clean',
        savedContent: state.content,
        baseSha256: event.sha256,
        conflict: null,
        lastErrorCode: null,
      };
    case 'saveFailed':
      return {
        ...state,
        // 保存失败回退到 dirty，保留用户编辑内容
        phase: state.phase === 'saving' ? 'dirty' : state.phase,
        lastErrorCode: event.code,
      };
    case 'saveConflict':
    case 'externalChanged':
      return {
        ...state,
        phase: 'conflict',
        conflict: { diskSha256: event.diskSha256, exists: event.exists },
        lastErrorCode: null,
      };
    case 'conflictDismissed':
      // 选择「覆盖」：清空冲突标记，内容仍为脏，由上层带 overwrite 再保存
      return {
        ...state,
        phase: state.content === state.savedContent ? 'clean' : 'dirty',
        conflict: null,
      };
    case 'reload':
      return {
        ...state,
        phase: 'clean',
        content: event.content,
        savedContent: event.content,
        baseSha256: event.sha256,
        conflict: null,
        lastErrorCode: null,
      };
    default:
      return state;
  }
}

export function hasUnsavedChanges(state: EditorSessionState): boolean {
  return state.phase === 'dirty' || state.phase === 'saving' || state.phase === 'conflict';
}
