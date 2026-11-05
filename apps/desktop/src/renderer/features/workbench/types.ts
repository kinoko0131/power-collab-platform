/**
 * 工作模式渲染层契约类型。
 *
 * 这些类型只描述「界面需要什么」，不是运行时真相：运行时状态以 spec/12 §3.1
 * 的 Session/Task 状态为准，W-* 仅由 `toWorkState` 投影（spec/37 §3.1、PBC A-01）。
 * K1 尚未落地的通道（aster.v1.project/session/agent）在此只给出消费侧契约；
 * 运行时通过 `getAsterV1()` 探测，缺失时一律返回 ASTER-IPC-UNIMPLEMENTED。
 *
 * 作者：Sam（@sam）
 */
import type { TerminalEvent } from '@aster/contracts';

import type {
  DirectoryPageResult,
  OpenedTextFileResult,
  SavedTextFileResult,
} from '@aster/contracts';

export type PageId =
  | 'workbench'
  | 'chat'
  | 'plugins'
  | 'automations'
  | 'templates'
  | 'artifacts'
  | 'diff'
  | 'terminal'
  | 'settings'
  | 'account';

/** 六个界面状态：只做投影，禁止写入 tasks.status（spec/37 §3.1） */
export type WorkState = 'W-DRAFT' | 'W-PLAN' | 'W-RUN' | 'W-GATE' | 'W-HOLD' | 'W-SETTLED';

/** 运行时状态闭集（spec/12 §3.1，11 个） */
export type RuntimeStatus =
  | 'created'
  | 'planning'
  | 'awaiting_plan_approval'
  | 'executing'
  | 'awaiting_tool_approval'
  | 'reviewing_diff'
  | 'paused'
  | 'recovering'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type RiskLevel = 'R0' | 'R1' | 'R2' | 'R3';
/** 审批作用域只有 once | task；不开放 project（spec/12 §5.4、D-37-02） */
export type ApprovalScope = 'once' | 'task';
export type ApprovalDecision = 'allowed' | 'denied';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export type ToolStatus = 'running' | 'success' | 'failed' | 'denied' | 'not_executed';
export type DiffLineKind = 'context' | 'add' | 'del';
export type HunkDecision = 'pending' | 'accepted' | 'rejected';

/** 提交给主进程的逐 hunk 决策：只允许明确的接受/拒绝 */
export interface HunkDecisionInput {
  readonly hunkId: string;
  readonly decision: 'accepted' | 'rejected';
}

/** 权限三档：只在发送时随请求下传，不改变运行时策略 */
export type PermissionMode = 'full' | 'standard' | 'readonly';

export interface UiError {
  readonly code: string;
  readonly message: string;
  readonly recoverAction: string;
}

/** 打开目录后的信任确认入参；由视图呈现，控制器只消费结论 */
export interface TrustPromptInput {
  readonly projectId: string;
  readonly path: string;
  readonly name: string;
}

/**
 * 变更预览：按主进程真实推送形状消费（tool.result / fs.propose_patch）。
 * 只有 path/status/additions/deletions 是宿主给定的事实；`unified` 若宿主提供则原样渲染，
 * 不在此拼造 before/after，缺 unified 时只展示统计。
 */
export interface DiffPreviewFile {
  readonly path: string;
  readonly status: 'added' | 'modified' | 'deleted';
  readonly additions: number;
  readonly deletions: number;
  readonly unified?: string;
  /** 模型提议路径的逐 hunk 数据：有值时卡片按 hunk 渲染并支持接受/拒绝 */
  readonly hunks?: readonly DiffHunk[];
}

/** 真实变更上下文：应用/回滚只认宿主给出的 diffId + checkpointId */
export interface DiffRef {
  readonly diffId: string;
  readonly checkpointId: string;
}

export interface ChatMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  readonly at: number;
  /** 流式文本渐入：只影响呈现，不代表运行时仍在生成 */
  readonly streaming?: boolean;
  /** 断流/取消后保留的半截消息；渲染层只加一行“回复已中断” */
  readonly truncated?: boolean;
}

export interface ActivityLine {
  readonly id: string;
  readonly kind: 'step' | 'tool' | 'note' | 'approval';
  readonly text: string;
  readonly at: number;
  readonly status: ToolStatus | 'note';
}

export interface PlanStep {
  readonly stepId: string;
  readonly title: string;
  readonly summary: string;
  readonly target: string;
  readonly risk: RiskLevel;
  readonly acceptance: string;
  readonly status: StepStatus;
  /** 该步骤是否需要 L0 决策（审批 / diff 应用） */
  readonly gate: 'none' | 'approval' | 'diff';
}

/**
 * 计划进入执行态的授权来源（渲染层内部标记，不是契约字段）。
 *
 * 「人工批准」与「无审批门时的代码自动放行」是两件不同的事实：ADR-029 已删除数据层的
 * 虚假审批声明（TaskPlan.approved 恒为代码自置 true），若界面继续用同一句「计划已批准」
 * 覆盖两者，自动放行的那条计划会被用户以为自己批准过——误导发生在决策者身上，比数据层更糟。
 * 因此界面标签只允许由本字段驱动，禁止由「是否处于等待批准态」反推。
 */
export type PlanProvenance = 'human-approved' | 'auto-ordered';

export interface Plan {
  readonly planId: string;
  readonly taskId: string;
  readonly goal: string;
  readonly riskSummary: string;
  readonly steps: readonly PlanStep[];
  readonly createdAt: number;
}

export interface ApprovalPreview {
  readonly command?: string;
  readonly paths?: readonly string[];
  readonly domains?: readonly string[];
}

export interface ApprovalRequest {
  readonly approvalRequestId: string;
  readonly taskId: string;
  readonly stepId: string;
  readonly callId: string;
  readonly tool: string;
  readonly risk: RiskLevel;
  readonly summary: string;
  readonly preview: ApprovalPreview;
  readonly policySource: 'user' | 'enterprise';
  /** R1 应用与白名单 R2 才允许任务级预授权（D-37-02） */
  readonly allowTaskScope: boolean;
  readonly askedAt: number;
  /** 300s 等待窗口，由 approval.asked 一次性给出（spec/12 §5.6） */
  readonly expiresAt: number;
}

export interface ApprovalRecord {
  readonly approvalRequestId: string;
  readonly decision: ApprovalDecision;
  readonly scope: ApprovalScope;
  readonly reason: 'user' | 'timeout' | 'policy';
  readonly at: number;
}

/** 任务级预授权：30 分钟、可撤销、不跨任务继承（D-37-02） */
export interface PreauthGrant {
  readonly tool: string;
  readonly risk: RiskLevel;
  readonly grantedAt: number;
  readonly expiresAt: number;
}

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface DiffHunk {
  readonly hunkId: string;
  readonly header: string;
  readonly lines: readonly DiffLine[];
  readonly decision: HunkDecision;
}

export interface DiffFile {
  readonly path: string;
  readonly status: 'added' | 'modified' | 'deleted';
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
  readonly hunks: readonly DiffHunk[];
}

export interface DiffProposal {
  readonly diffId: string;
  readonly taskId: string;
  readonly checkpointId: string;
  readonly createdAt: number;
  readonly files: readonly DiffFile[];
}

export interface TerminalState {
  readonly taskId: string;
  readonly command: string;
  readonly cwd: string;
  readonly running: boolean;
  readonly cancelledAt: number | null;
  readonly lines: readonly TerminalLine[];
  /** 主进程下发的真实终端 ID：取消命令必须带上它；历史/预览数据可以为空 */
  readonly terminalId?: string | null;
}

export interface TerminalLine {
  readonly seq: number;
  readonly stream: 'stdout' | 'stderr' | 'system';
  readonly text: string;
  readonly at: number;
  /** 该行之后输出已被上限截断（主进程置位） */
  readonly truncated?: boolean;
}

export interface SessionSummary {
  readonly taskId: string;
  readonly projectId: string;
  readonly title: string;
  readonly state: WorkState;
  readonly updatedAt: number;
  readonly pendingDecision: number;
  /** 失败态标识：只做展示区分，不新增工作态枚举；失败原因在详情 TaskView */
  readonly failed?: boolean;
}

export interface ProjectSummary {
  readonly projectId: string;
  readonly name: string;
  readonly path: string;
}

export interface AttachmentChip {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
}

export interface ModelOption {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
}

export interface UiPreferences {
  readonly plugins: boolean;
  readonly skills: boolean;
  readonly theme: 'light' | 'dark';
  readonly motion: 'full' | 'reduced';
}

export interface ComposerState {
  readonly permission: PermissionMode;
  readonly modelId: string;
  readonly attachments: readonly AttachmentChip[];
  readonly workspacePath: string | null;
  /** 当前展开的弹出层；同一时刻只允许一个 */
  readonly openMenu: 'model' | 'workspace' | 'projectFilter' | null;
}

export interface PendingApproval {
  readonly request: ApprovalRequest;
  readonly softReminder: boolean;
}

/** 会话产物（P7 二期）：预览截图等真实落盘文件的投影，点击走 preview.openArtifact */
export interface PreviewArtifact {
  readonly artifactId: string;
  readonly name: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly at: number;
}

export interface TaskView {
  readonly taskId: string;
  readonly title: string;
  readonly goal: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly runtimeStatus: RuntimeStatus;
  readonly plan: Plan | null;
  /** 计划的授权来源；未知（宿主恢复的历史任务）时界面不得声称任何审批含义 */
  readonly planProvenance?: PlanProvenance | null;
  readonly messages: readonly ChatMessage[];
  readonly activities: readonly ActivityLine[];
  readonly approvals: readonly ApprovalRecord[];
  readonly preauth: PreauthGrant | null;
  readonly diff: DiffProposal | null;
  /** 无真实上下文的变更预览：只读展示；有 diffRef 时才提供应用/回滚 */
  readonly diffPreview?: readonly DiffPreviewFile[] | null;
  /** 宿主推送的变更上下文（tool.result 里的 diffId/checkpointId） */
  readonly diffRef?: DiffRef | null;
  readonly diffAppliedAt: number | null;
  readonly diffRevertedAt: number | null;
  readonly terminal: TerminalState | null;
  readonly summary: string | null;
  readonly pendingApproval: PendingApproval | null;
  /** 用户取消落地时间；有值时状态徽标显示“已取消” */
  readonly cancelledAt?: number | null;
  /** 断流失败保留的契约错误码（重启后仍可诊因） */
  readonly lastErrorCode?: string;
  /** 会话级技能选择：由 session.load 从会话记录回填 */
  readonly skillPackageIds?: readonly string[];
  /** 会话产物：只有真实落盘的截图才会出现在这里（没有就不渲染分组） */
  readonly artifacts?: readonly PreviewArtifact[];
}

export interface WorkbenchState {
  readonly page: PageId;
  readonly projects: readonly ProjectSummary[];
  readonly activeProjectId: string | null;
  readonly expandedProjectIds: readonly string[];
  readonly projectFilter: string;
  readonly projectsCollapsed: boolean;
  readonly sessions: readonly SessionSummary[];
  readonly tasks: readonly TaskView[];
  readonly activeTaskId: string | null;
  readonly draft: string;
  readonly now: number;
  readonly busy: boolean;
  /** 模型重试中的瞬态状态：仅用于消息流单行提示，turn.done/error 后清空 */
  readonly retrying: { readonly taskId: string; readonly attempt: number } | null;
  readonly cancelRequested: boolean;
  readonly lastDiffAt: number | null;
  readonly toast: string | null;
  readonly error: UiError | null;
  readonly channelAvailable: boolean;
  readonly composer: ComposerState;
  readonly models: readonly ModelOption[];
  readonly preferences: UiPreferences;
  readonly paletteOpen: boolean;
  /** 数据来源：host 为真实通道，demo 为预览场景（界面有明确标识） */
  readonly dataSource: 'host' | 'demo';
}

/** 网关返回值：错误只带契约码与可读原因，不在渲染层伪造成功 */
export type GatewayResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: UiError;
    };

export interface TaskStart {
  readonly task: TaskView;
}

export type StepOutcome =
  | { readonly kind: 'done'; readonly summary: string }
  | { readonly kind: 'approval'; readonly request: ApprovalRequest }
  | { readonly kind: 'diff'; readonly diff: DiffProposal }
  | { readonly kind: 'failed'; readonly error: UiError };

/** K1 事件：文本增量与计划就绪；事件名由宿主通道承载，渲染层只消费 */
export type AgentUiEvent =
  | { readonly type: 'text'; readonly taskId: string; readonly delta: string }
  | { readonly type: 'text.end'; readonly taskId: string }
  | { readonly type: 'retrying'; readonly taskId: string; readonly attempt: number }
  | { readonly type: 'retry.clear'; readonly taskId: string }
  | { readonly type: 'plan'; readonly taskId: string; readonly plan: Plan }
  | { readonly type: 'activity'; readonly taskId: string; readonly line: ActivityLine }
  | { readonly type: 'terminal'; readonly taskId: string; readonly terminal: TerminalState }
  | { readonly type: 'settled'; readonly taskId: string; readonly summary: string }
  /**
   * 变更事件：主进程把 diff.proposed 投影为 tool.result，payload 只有
   * diffId/checkpointId 与文件统计（无正文字段）。这里原样消费这些真实字段；
   * 完整 hunk 内容仍由 runStep 返回的 DiffProposal 提供。
   */
  | {
      readonly type: 'diff';
      readonly taskId: string;
      readonly diffId: string | null;
      readonly checkpointId: string | null;
      readonly files: readonly DiffPreviewFile[];
    }
  /** 回合开始：busy 的唯一启动源（来自 agent.send 成功后宿主确认的 turnId） */
  | { readonly type: 'turn.start'; readonly taskId: string }
  /** 回合被取消：终态为 cancelled，消息流追加一行“已停止” */
  | { readonly type: 'turn.cancelled'; readonly taskId: string }
  /** 回合失败：清 busy 并展示面向用户的错误 */
  | { readonly type: 'turn.error'; readonly taskId: string; readonly error: UiError };

export interface SendContext {
  readonly permission: PermissionMode;
  readonly modelId: string;
  readonly workspacePath: string | null;
  readonly attachments: readonly AttachmentChip[];
  /** 当前会话（真实宿主中 taskId 即 sessionId）；为空时由网关新建 */
  readonly sessionId: string | null;
  /** 当前项目归属；可选，缺失时不向 session.create 下发归属 */
  readonly projectId?: string | null;
  /** 既有消息，作为模型上下文一并下发 */
  readonly history: readonly ChatMessage[];
  /**
   * @文件引用：只传相对路径，正文由主进程展开。
   * 渲染层不得自行读取/拼接文件内容。
   */
  readonly fileRefs?: readonly string[];
}

/** fs.events 推送批次（主进程已做 schema 校验，渲染层只消费） */
export interface FsEventsBatch {
  readonly workspaceId: string;
  readonly events: readonly {
    readonly type: 'add' | 'change' | 'unlink' | 'rename';
    readonly path: string;
  }[];
  readonly truncated: boolean;
}

/** 宿主适配器契约；通道名固定为 aster.v1.*，渲染层不自造 IPC 名 */
export interface WorkspaceFsGateway {
  /** 读取目录一页（aster.v1.fs.readDir）；懒加载与忽略规则由主进程裁定 */
  readonly readDir: (
    workspaceId: string,
    path: string,
    cursor?: string | null,
  ) => Promise<GatewayResult<DirectoryPageResult>>;
  /** 读取单个文本文件（aster.v1.fs.readFile），sha256 作为保存基线 */
  readonly readFile: (
    workspaceId: string,
    path: string,
  ) => Promise<GatewayResult<OpenedTextFileResult>>;
  /** 保存（aster.v1.fs.save）：带 expectedSha256 时由主进程检测外部改动冲突 */
  readonly saveFile: (
    workspaceId: string,
    path: string,
    content: string,
    options?: { readonly expectedSha256?: string; readonly overwrite?: boolean },
  ) => Promise<GatewayResult<SavedTextFileResult>>;
  /**
   * 订阅工作区增量事件（aster.v1.fs.subscribeEvents / fs.events）。
   * 可选：预览网关没有真实 watcher 时不提供，UI 只退化为手动刷新。
   */
  readonly subscribeEvents?: (
    workspaceId: string,
    listener: (batch: FsEventsBatch) => void,
  ) => () => void;
}

export interface AppGateway {
  readonly available: boolean;
  readonly source: 'host' | 'demo';
  listProjects(): Promise<GatewayResult<readonly ProjectSummary[]>>;
  listSessions(projectId: string): Promise<GatewayResult<readonly SessionSummary[]>>;
  createSession(projectId: string | null, title: string): Promise<GatewayResult<SessionSummary>>;
  /** 恢复会话内容；宿主未提供读取通道时明确报错，不做本地伪造 */
  loadTask(taskId: string): Promise<GatewayResult<TaskView>>;
  pickFolder(): Promise<GatewayResult<string>>;
  /**
   * 真实打开所选目录（aster.v1.workspace.open），返回可关联会话的 projectId。
   * `rebindProjectId` 用于目录移动/改名后的重新绑定：宿主校验根内仍能命中会话引用文件，
   * 通过后迁移会话归属并更新 descriptor 的 rootPath；失败不改旧记录。
   */
  openWorkspace(path: string, rebindProjectId?: string): Promise<GatewayResult<string>>;
  /** 用户确认后的目录信任（aster.v1.workspace.setTrust）；仅本次会话有效，不按路径持久化 */
  setWorkspaceTrust(
    workspaceId: string,
    trust: 'trusted' | 'restricted',
  ): Promise<GatewayResult<null>>;
  listModels(): Promise<GatewayResult<readonly ModelOption[]>>;
  /**
   * 真实文件读写端口（aster.v1.fs.*）。
   * 可选：预览/测试网关可以整体缺失，UI 据此不渲染文件区，绝不落回假数据。
   */
  readonly fs?: WorkspaceFsGateway | undefined;
  subscribe(listener: (event: AgentUiEvent) => void): () => void;
  startTask(goal: string, context: SendContext, now: number): Promise<GatewayResult<TaskStart>>;
  cancelTurn(taskId: string, now: number): Promise<GatewayResult<null>>;
  approvePlan(taskId: string, planId: string, now: number): Promise<GatewayResult<null>>;
  rejectPlan(taskId: string, planId: string, now: number): Promise<GatewayResult<null>>;
  runStep(taskId: string, stepId: string, now: number): Promise<GatewayResult<StepOutcome>>;
  decideApproval(
    taskId: string,
    approvalRequestId: string,
    decision: ApprovalDecision,
    scope: ApprovalScope,
    now: number,
  ): Promise<GatewayResult<null>>;
  applyDiff(
    taskId: string,
    diffId: string,
    checkpointId: string,
    now: number,
    decisions?: readonly HunkDecisionInput[],
  ): Promise<GatewayResult<null>>;
  revertDiff(
    taskId: string,
    diffId: string,
    checkpointId: string,
    now: number,
  ): Promise<GatewayResult<null>>;
  /** P1 终端：sessionId 即 taskId，工作目录由主进程按会话解析 */
  runTerminal(sessionId: string, command: string): Promise<GatewayResult<{ terminalId: string }>>;
  cancelTerminal(terminalId: string): Promise<GatewayResult<{ cancelled: boolean }>>;
  subscribeTerminal(listener: (event: TerminalEvent) => void): () => void;
  /** 网关是否真的接到终端通道；false 时不渲染任何终端按钮 */
  readonly terminalAvailable?: boolean;
  /** 任务视图里点开产物；路径归属校验在主进程，渲染层只传 artifactId */
  openPreviewArtifact(taskId: string, artifactId: string): Promise<GatewayResult<null>>;
}
