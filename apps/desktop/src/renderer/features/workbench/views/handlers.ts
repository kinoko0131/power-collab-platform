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
  /** 任务视图产物点开：传 artifactId，路径归属校验在主进程 */
  readonly onOpenArtifact?: ((artifactId: string) => Promise<GatewayResult<null>>) | undefined;
  readonly onRetry: () => void;
  readonly onPage: (page: PageId) => void;
}
