/**
 * 页面层回调集合：由 app-shell 组装，视图只依赖接口，便于测试注入。
 * 作者：Sam（@sam）
 */
import type { GatewayResult, HunkDecision, PageId } from '../types.js';
import type { MentionItem } from '../workspace-files-controller.js';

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
  /** 逐 hunk 接受/拒绝：只有真实 hunkId 时才由卡片触发 */
  readonly onHunkDecision?:
    | ((hunkId: string, decision: Exclude<HunkDecision, 'pending'>) => void)
    | undefined;
  readonly onAllowOnce: () => void;
  readonly onAllowTask: () => void;
  readonly onDeny: () => void;
  readonly onRevokePreauth: () => void;
  /** 任务视图产物点开：传 artifactId，路径归属校验在主进程 */
  readonly onOpenArtifact?: ((artifactId: string) => Promise<GatewayResult<null>>) | undefined;
  readonly onRetry: () => void;
  /** 错误卡片上的可行动出口：目录移动/改名后重新绑定、未信任时允许写入 */
  readonly onRebindProject?: (() => void) | undefined;
  readonly onTrustWorkspace?: (() => void) | undefined;
  /**
   * 从未绑过项目时（首次使用）「重新绑定」无从下手，改为选一个项目目录并新建归属。
   * `hasRebindTarget` 必须每次渲染现取：项目可在本回合之后才被选中。
   */
  readonly onPickProject?: (() => void) | undefined;
  readonly hasRebindTarget?: (() => boolean) | undefined;
  readonly onPage: (page: PageId) => void;
  /** P1 终端：两个入口都在才渲染面板，避免出现没有真实执行的按钮 */
  readonly onRunTerminal?:
    | ((command: string) => Promise<GatewayResult<{ terminalId: string }>>)
    | undefined;
  readonly onCancelTerminal?:
    | ((terminalId: string) => Promise<GatewayResult<{ cancelled: boolean }>>)
    | undefined;
}
