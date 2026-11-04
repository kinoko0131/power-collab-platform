/**
 * 页面层回调集合：由 app-shell 组装，视图只依赖接口，便于测试注入。
 * 作者：Sam（@sam）
 */
import type { GatewayResult, PageId } from '../types.js';

export interface PageHandlers {
  readonly onDraft: (value: string) => void;
  readonly onSend: () => void;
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
  /** 错误卡片上的可行动出口：目录移动/改名后重新绑定、未信任时允许写入 */
  readonly onRebindProject?: (() => void) | undefined;
  readonly onTrustWorkspace?: (() => void) | undefined;
  readonly onPage: (page: PageId) => void;
}
