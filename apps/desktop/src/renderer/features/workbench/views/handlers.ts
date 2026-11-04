/**
 * 页面层回调集合：由 app-shell 组装，视图只依赖接口，便于测试注入。
 * 作者：Sam（@sam）
 */
import type { GatewayResult, PageId } from '../types.js';
import type { MentionItem } from '../files/workspace-files-controller.js';

export interface PageHandlers {
  readonly onDraft: (value: string) => void;
  /** fileRefs：@ 选中的真实文件路径，正文由主进程展开 */
  readonly onSend: (fileRefs?: readonly string[]) => void;
  /** @ 候选查询；未接通真实工作区时为 undefined，输入框不展示假候选 */
  readonly mentionQuery?: ((prefix: string) => Promise<readonly MentionItem[]>) | undefined;
  readonly onStop: () => void;
  readonly onModel: (modelId: string) => void;
  readonly onMenu: (menu: 'model' | 'workspace' | 'projectFilter' | null) => void;
  readonly onQuick: (prompt: string) => void;
  readonly onNotice: (message: string) => void;
  readonly onApprovePlan: () => void;
  readonly onRejectPlan: () => void;
  /** 应用/回滚走真实网关；未接线时不渲染对应按钮 */
  readonly onApplyDiff?: (() => Promise<GatewayResult<null>>) | undefined;
  readonly onRevertDiff?: (() => Promise<GatewayResult<null>>) | undefined;
  readonly onAllowOnce: () => void;
  readonly onAllowTask: () => void;
  readonly onDeny: () => void;
  readonly onRevokePreauth: () => void;
  readonly onRetry: () => void;
  readonly onPage: (page: PageId) => void;
}
