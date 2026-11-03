/**
 * 页面层回调集合：由 app-shell 组装，视图只依赖接口，便于测试注入。
 * 作者：Sam（@sam）
 */
import type { PageId, PermissionMode } from '../types.js';

export interface PageHandlers {
  readonly onDraft: (value: string) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly onAttach: (files: readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onPermission: (mode: PermissionMode) => void;
  readonly onModel: (modelId: string) => void;
  readonly onMenu: (menu: 'permission' | 'model' | 'workspace' | 'projectFilter' | null) => void;
  readonly onWorkspace: () => void;
  readonly onQuick: (prompt: string) => void;
  readonly onNotice: (message: string) => void;
  readonly onApprovePlan: () => void;
  readonly onRejectPlan: () => void;
  readonly onAllowOnce: () => void;
  readonly onAllowTask: () => void;
  readonly onDeny: () => void;
  readonly onRevokePreauth: () => void;
  readonly onApplyDiff: () => void;
  readonly onRevertDiff: () => void;
  readonly onHunk: (hunkId: string, decision: 'accepted' | 'rejected') => void;
  readonly onCancelTerminal: () => void;
  readonly onRetry: () => void;
  readonly onPage: (page: PageId) => void;
}
