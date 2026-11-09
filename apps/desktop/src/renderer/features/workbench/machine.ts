/**
 * 工作模式状态机（纯函数）。
 *
 * 只做界面投影与本地交互状态，不产生运行时事实：
 * - `toWorkState` 把 spec/12 的 11 个运行时状态映射为 spec/37 的 6 个界面状态；
 * - 审批窗口 300s / 软提醒 90s、预授权 30 分钟全部来自契约常量，不由视图估算；
 * - 计划进入执行态有两条来源：`plan.approved`（真实人工批准）与 `plan.ordered`（无 approval 门
 *   时的代码自动放行）；两者结构动作相同、provenance 不同，界面标签只由 provenance 驱动；
 * - 自动推进只发生在「计划进入执行态后」与「步骤完成后的下一个 pending 步骤」，
 *   遇到 approval/diff 由 gateway 返回的事件停在 W-GATE（D-37-01）。
 *
 * 作者：Sam（@sam）
 */
import type {
  ActivityLine,
  ApprovalDecision,
  ApprovalRecord,
  ApprovalScope,
  ChatMessage,
  ComposerState,
  DiffHunk,
  HunkDecision,
  ModelOption,
  PendingApproval,
  Plan,
  PlanProvenance,
  PlanStep,
  ProjectSummary,
  RuntimeStatus,
  SessionSummary,
  TaskView,
  TerminalLine,
  TerminalState,
  ToolStatus,
  UiError,
  UiPreferences,
  WorkState,
  WorkbenchState,
} from './types.js';
import { t } from './i18n.js';

/** 审批等待窗口（spec/12 §5.6，硬超时；到期即 denied(reason=timeout)） */
export const APPROVAL_WINDOW_MS = 300_000;
/** 90s 只是软提醒，不改变决定、不写事件、不刷新 expiresAt */
export const APPROVAL_SOFT_REMIND_MS = 90_000;
/** 任务级预授权有效期（D-37-02 / spec/37 v0.2，自批准时刻起算） */
export const PREAUTH_WINDOW_MS = 30 * 60 * 1000;

/** 渲染层终端行上限：超出后只保留最近 500 行，避免长命令撑爆状态 */
export const TERMINAL_LINE_LIMIT = 500;

export type WorkbenchAction =
  | { readonly type: 'page'; readonly page: WorkbenchState['page'] }
  | { readonly type: 'draft'; readonly value: string }
  | { readonly type: 'busy'; readonly value: boolean }
  | { readonly type: 'cancel.requested'; readonly value: boolean }
  | { readonly type: 'clock'; readonly now: number }
  | { readonly type: 'composer.patch'; readonly patch: Partial<ComposerState> }
  | { readonly type: 'models'; readonly models: readonly ModelOption[] }
  | { readonly type: 'preferences'; readonly preferences: UiPreferences }
  | { readonly type: 'palette'; readonly open: boolean }
  | { readonly type: 'projects.loaded'; readonly projects: readonly ProjectSummary[] }
  | { readonly type: 'project.selected'; readonly projectId: string }
  | { readonly type: 'project.expanded'; readonly projectId: string; readonly expanded: boolean }
  | { readonly type: 'project.filter'; readonly value: string }
  | { readonly type: 'projects.collapse'; readonly collapsed: boolean }
  | { readonly type: 'sessions.loaded'; readonly sessions: readonly SessionSummary[] }
  | { readonly type: 'session.created'; readonly session: SessionSummary }
  | { readonly type: 'task.created'; readonly task: TaskView }
  | { readonly type: 'task.restored'; readonly task: TaskView }
  | { readonly type: 'plan.ready'; readonly plan: Plan }
  /** 真实人工批准：唯一能把 provenance 写成 human-approved 的动作 */
  | { readonly type: 'plan.approved'; readonly at: number }
  /**
   * 自动放行：计划没有 approval 门时代码直接开始执行。
   * 结构与 plan.approved 相同（步骤重置 + executing + 启动下一步），差别只在「没有人点过批准」，
   * 因此必须是独立动作，界面才能按 provenance 显示不同文案（ADR-029 在渲染层的收尾）。
   */
  | { readonly type: 'plan.ordered'; readonly at: number }
  | { readonly type: 'plan.rejected'; readonly at: number }
  | {
      readonly type: 'step.completed';
      readonly stepId: string;
      readonly summary: string;
      readonly at: number;
    }
  | {
      readonly type: 'step.failed';
      readonly stepId: string;
      readonly error: UiError;
      readonly at: number;
    }
  /** 信任补授后原地重开失败步骤：不重置其它步骤，也不新开回合 */
  | { readonly type: 'step.resumed'; readonly stepId: string; readonly at: number }
  | { readonly type: 'approval.requested'; readonly request: PendingApproval['request'] }
  | {
      readonly type: 'approval.decided';
      readonly decision: ApprovalDecision;
      readonly scope: ApprovalScope;
      readonly at: number;
    }
  | { readonly type: 'preauth.revoked'; readonly at: number }
  | { readonly type: 'diff.proposed'; readonly diff: NonNullable<TaskView['diff']> }
  /** 变更预览：消费宿主真实推送的文件统计与 diffId/checkpointId */
  | {
      readonly type: 'diff.preview';
      readonly files: NonNullable<TaskView['diffPreview']>;
      readonly diffRef: NonNullable<TaskView['diffRef']> | null;
    }
  | { readonly type: 'diff.hunk'; readonly hunkId: string; readonly decision: HunkDecision }
  | { readonly type: 'diff.applied'; readonly at: number }
  | { readonly type: 'diff.reverted'; readonly at: number }
  | { readonly type: 'task.paused'; readonly at: number }
  | { readonly type: 'task.resumed'; readonly at: number }
  | {
      readonly type: 'task.settled';
      readonly status: 'completed' | 'failed' | 'cancelled';
      readonly summary: string;
      readonly at: number;
    }
  | { readonly type: 'agent.text'; readonly taskId: string; readonly delta: string }
  | { readonly type: 'agent.text.end'; readonly taskId: string }
  | { readonly type: 'retry.status'; readonly taskId: string; readonly attempt: number }
  | { readonly type: 'retry.clear'; readonly taskId: string }
  | { readonly type: 'agent.activity'; readonly taskId: string; readonly line: ActivityLine }
  | { readonly type: 'agent.terminal'; readonly taskId: string; readonly terminal: TerminalState }
  | { readonly type: 'terminal.lines'; readonly lines: readonly TerminalLine[] }
  | { readonly type: 'terminal.cancelled'; readonly at: number }
  | { readonly type: 'session.selected'; readonly taskId: string }
  | { readonly type: 'new.task'; readonly at: number }
  | { readonly type: 'toast'; readonly message: string | null }
  | { readonly type: 'error'; readonly error: UiError | null };

export function createInitialState(
  now: number,
  channelAvailable: boolean,
  source: 'host' | 'demo' = 'host',
): WorkbenchState {
  return {
    page: 'workbench',
    projects: [],
    activeProjectId: null,
    expandedProjectIds: [],
    projectFilter: '',
    projectsCollapsed: false,
    sessions: [],
    tasks: [],
    activeTaskId: null,
    draft: '',
    now,
    busy: false,
    retrying: null,
    cancelRequested: false,
    lastDiffAt: null,
    toast: null,
    error: null,
    channelAvailable,
    composer: {
      permission: 'standard',
      modelId: 'deepseek-chat',
      attachments: [],
      workspacePath: null,
      openMenu: null,
    },
    models: [{ id: 'deepseek-chat', label: 'DeepSeek Chat', detail: 'deepseek.com' }],
    preferences: { plugins: true, skills: true, theme: 'light', motion: 'full' },
    paletteOpen: false,
    dataSource: source,
  };
}

/** 运行时 → 呈现层：多对一映射，禁止新增第七态（PBC A-01） */
export function toWorkState(task: TaskView): WorkState {
  const status = task.runtimeStatus;
  if (status === 'created' || status === 'planning') return 'W-DRAFT';
  if (status === 'awaiting_plan_approval') return 'W-PLAN';
  if (status === 'executing') return 'W-RUN';
  if (status === 'awaiting_tool_approval' || status === 'reviewing_diff') return 'W-GATE';
  if (status === 'paused' || status === 'recovering') return 'W-HOLD';
  return 'W-SETTLED';
}

export function activeTask(state: WorkbenchState): TaskView | null {
  if (state.activeTaskId === null) return null;
  return state.tasks.find((task) => task.taskId === state.activeTaskId) ?? null;
}

export function remainingApprovalMs(pending: PendingApproval | null, now: number): number {
  if (pending === null) return 0;
  return Math.max(0, pending.request.expiresAt - now);
}

export function currentStep(task: TaskView | null): PlanStep | null {
  if (task?.plan === null || task?.plan === undefined) return null;
  return task.plan.steps.find((step) => step.status === 'running') ?? null;
}

function messageId(task: TaskView, suffix: string): string {
  return `${task.taskId}-m${String(task.messages.length + 1)}-${suffix}`;
}

function activityId(task: TaskView): string {
  return `${task.taskId}-a${String(task.activities.length + 1)}`;
}

function addMessage(
  task: TaskView,
  role: ChatMessage['role'],
  text: string,
  at: number,
  streaming = false,
): TaskView {
  const message: ChatMessage = {
    id: messageId(task, role),
    role,
    text,
    at,
    streaming,
  };
  return { ...task, messages: [...task.messages, message], updatedAt: at };
}

function addActivity(
  task: TaskView,
  kind: ActivityLine['kind'],
  text: string,
  status: ActivityLine['status'],
  at: number,
): TaskView {
  const line: ActivityLine = { id: activityId(task), kind, text, at, status };
  return { ...task, activities: [...task.activities, line], updatedAt: at };
}

function updateSteps(task: TaskView, steps: readonly PlanStep[], at: number): TaskView {
  if (task.plan === null) return task;
  return { ...task, plan: { ...task.plan, steps }, updatedAt: at };
}

function setStepStatus(
  task: TaskView,
  stepId: string,
  status: PlanStep['status'],
  at: number,
): TaskView {
  if (task.plan === null) return task;
  return updateSteps(
    task,
    task.plan.steps.map((step) => (step.stepId === stepId ? { ...step, status } : step)),
    at,
  );
}

/** 开始下一个 pending 步骤；没有剩余步骤即收尾（D-37-01 的自动继续） */
function advance(task: TaskView, at: number): TaskView {
  if (task.plan === null) return task;
  const next = task.plan.steps.find((step) => step.status === 'pending');
  if (next === undefined) {
    // 收尾措辞只认落盘证据：diffAppliedAt 由宿主的应用回执写入。
    // 纯文本回答/只读回合没有应用过任何变更，界面不得声称"变更已应用并保留回退点"。
    const applied = task.diffAppliedAt !== null;
    // diffRef/diffPreview 是可选字段，缺省即 undefined：必须用空值判定，
    // 写成 `!== null` 会把「从未提案过」误判成「已提案」
    const proposed = task.diff !== null || task.diffRef != null || task.diffPreview != null;
    const summary = applied
      ? '全部步骤已完成，变更已应用并保留回退点。'
      : proposed
        ? '全部步骤已完成，变更已提案但尚未应用。'
        : '全部步骤已完成，本回合没有产生工作区变更。';
    return addMessage(
      { ...task, runtimeStatus: 'completed', summary, updatedAt: at },
      'assistant',
      summary,
      at,
    );
  }
  const index = task.plan.steps.findIndex((step) => step.stepId === next.stepId);
  const started = setStepStatus(task, next.stepId, 'running', at);
  return addActivity(
    started,
    'step',
    `步骤 ${String(index + 1)}/${String(task.plan.steps.length)} · ${next.title}`,
    'running',
    at,
  );
}

/**
 * 计划进入执行态的唯一实现。
 *
 * 人工批准与自动放行在「结构动作」上完全一致（步骤全部重置为 pending、置 executing、启动首个
 * pending 步骤），差异只在授权来源与活动文案。共用同一段实现是刻意的：自动推进若另写一份，
 * 最先漂移掉的恰恰是步骤重置，而漏掉重置会把上一回合的步骤状态带进新的执行序。
 */
function enterExecution(
  task: TaskView,
  at: number,
  provenance: PlanProvenance,
  activityKey: string,
): TaskView {
  if (task.plan === null) return task;
  const reset = updateSteps(
    task,
    task.plan.steps.map((step) => ({ ...step, status: 'pending' as const })),
    at,
  );
  const running: TaskView = {
    ...reset,
    runtimeStatus: 'executing',
    planProvenance: provenance,
    updatedAt: at,
  };
  return advance(addActivity(running, 'note', t(activityKey), 'note', at), at);
}

function sessionOf(task: TaskView, projectId: string): SessionSummary {
  return {
    taskId: task.taskId,
    projectId,
    title: task.title,
    state: toWorkState(task),
    updatedAt: task.updatedAt,
    pendingDecision: task.pendingApproval === null ? 0 : 1,
  };
}

function mapTask(state: WorkbenchState, fn: (task: TaskView) => TaskView): WorkbenchState {
  const task = activeTask(state);
  if (task === null) return state;
  const updated = fn(task);
  const tasks = state.tasks.map((item) => (item.taskId === updated.taskId ? updated : item));
  const existing = state.sessions.find((item) => item.taskId === updated.taskId);
  const sessions = state.sessions.map((item) =>
    item.taskId === updated.taskId
      ? sessionOf(updated, existing?.projectId ?? state.activeProjectId ?? 'local')
      : item,
  );
  return { ...state, tasks, sessions };
}

/** 按 taskId 更新，不要求该任务处于激活态（流式事件可能来自后台会话） */
function mapTaskById(
  state: WorkbenchState,
  taskId: string,
  fn: (task: TaskView) => TaskView,
): WorkbenchState {
  const target = state.tasks.find((item) => item.taskId === taskId);
  if (target === undefined) return state;
  const updated = fn(target);
  const tasks = state.tasks.map((item) => (item.taskId === taskId ? updated : item));
  const existing = state.sessions.find((item) => item.taskId === taskId);
  const sessions = state.sessions.map((item) =>
    item.taskId === taskId
      ? sessionOf(updated, existing?.projectId ?? state.activeProjectId ?? 'local')
      : item,
  );
  return { ...state, tasks, sessions };
}

function recordApproval(
  task: TaskView,
  decision: ApprovalDecision,
  scope: ApprovalScope,
  reason: ApprovalRecord['reason'],
  at: number,
): TaskView {
  const request = task.pendingApproval?.request;
  if (request === undefined) return task;
  const record: ApprovalRecord = {
    approvalRequestId: request.approvalRequestId,
    decision,
    scope,
    reason,
    at,
  };
  return { ...task, approvals: [...task.approvals, record], pendingApproval: null, updatedAt: at };
}

function timeoutApproval(task: TaskView, now: number): TaskView {
  const pending = task.pendingApproval;
  if (pending === null) return task;
  const recorded = recordApproval(task, 'denied', 'once', 'timeout', now);
  const failed = setStepStatus(recorded, findRunningStepId(task), 'failed', now);
  const noted = addActivity(failed, 'approval', '审批超时（300s），已按拒绝处理', 'denied', now);
  // 超时必须收口：本轮结束，不能留在 executing 让任务永远卡住
  return { ...noted, runtimeStatus: 'failed', summary: '审批超时，本轮已结束。' };
}

function findRunningStepId(task: TaskView): string {
  if (task.plan === null) return '';
  return task.plan.steps.find((step) => step.status === 'running')?.stepId ?? '';
}

function clock(state: WorkbenchState, now: number): WorkbenchState {
  const task = activeTask(state);
  // 时钟只为审批/预授权倒计时服务：两者都不存在时保持同一引用，
  // 触发方（controller.commit）据此跳过监听通知，避免每秒整树重渲染。
  if (task === null) return state;
  if (task.pendingApproval === null) {
    return task.preauth === null ? state : { ...state, now };
  }
  if (now >= task.pendingApproval.request.expiresAt) {
    return mapTask({ ...state, now }, (item) => timeoutApproval(item, now));
  }
  const softReminder = task.pendingApproval.request.expiresAt - now <= APPROVAL_SOFT_REMIND_MS;
  return mapTask({ ...state, now }, (item) => ({
    ...item,
    pendingApproval:
      item.pendingApproval === null ? null : { ...item.pendingApproval, softReminder },
  }));
}

function approvalDecided(
  state: WorkbenchState,
  action: Extract<WorkbenchAction, { type: 'approval.decided' }>,
): WorkbenchState {
  return mapTask(state, (task) => {
    const pending = task.pendingApproval;
    if (pending === null) return task;
    if (action.decision === 'denied') {
      const recorded = recordApproval(task, 'denied', 'once', 'user', action.at);
      const failed = setStepStatus(recorded, pending.request.stepId, 'failed', action.at);
      const planned: TaskView = { ...failed, runtimeStatus: 'planning' };
      const noted = addActivity(planned, 'approval', '已拒绝，正在调整方案', 'denied', action.at);
      return addMessage(
        noted,
        'assistant',
        '已拒绝该操作，我会调整方案后重新给出计划。',
        action.at,
      );
    }
    const recorded = recordApproval(task, 'allowed', action.scope, 'user', action.at);
    const resumed: TaskView = { ...recorded, runtimeStatus: 'executing' };
    const granted: TaskView =
      action.scope === 'task'
        ? {
            ...resumed,
            preauth: {
              tool: pending.request.tool,
              risk: pending.request.risk,
              grantedAt: action.at,
              expiresAt: action.at + PREAUTH_WINDOW_MS,
            },
          }
        : resumed;
    const text = action.scope === 'task' ? '本任务内允许，后续同参数调用不再询问' : '已允许一次';
    return addActivity(granted, 'approval', text, 'success', action.at);
  });
}

function appendDelta(task: TaskView, delta: string, at: number): TaskView {
  const last = task.messages[task.messages.length - 1];
  if (last !== undefined && last.role === 'assistant' && last.streaming === true) {
    const messages = task.messages.map((message, index) =>
      index === task.messages.length - 1 ? { ...message, text: message.text + delta } : message,
    );
    return { ...task, messages, updatedAt: at };
  }
  const message: ChatMessage = {
    id: messageId(task, 'stream'),
    role: 'assistant',
    text: delta,
    at,
    streaming: true,
  };
  return { ...task, messages: [...task.messages, message], updatedAt: at };
}

function endStream(task: TaskView, at: number): TaskView {
  if (task.messages.length === 0) return task;
  const messages = task.messages.map((message, index) =>
    index === task.messages.length - 1 && message.streaming === true
      ? { ...message, streaming: false }
      : message,
  );
  return { ...task, messages, updatedAt: at };
}

export function reduce(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
  switch (action.type) {
    case 'page':
      return { ...state, page: action.page, composer: { ...state.composer, openMenu: null } };
    case 'draft':
      return { ...state, draft: action.value };
    case 'busy':
      return { ...state, busy: action.value };
    case 'retry.status':
      return { ...state, retrying: { taskId: action.taskId, attempt: action.attempt } };
    case 'retry.clear':
      // 只清对应回合，避免旧回合的迟到终态误清新回合提示
      return state.retrying !== null && state.retrying.taskId === action.taskId
        ? { ...state, retrying: null }
        : state;
    case 'cancel.requested':
      return { ...state, cancelRequested: action.value };
    case 'clock':
      return clock(state, action.now);
    case 'toast':
      return { ...state, toast: action.message };
    case 'error':
      return { ...state, error: action.error };
    case 'composer.patch': {
      // 无实质变化（例如重复关闭已关闭的菜单）返回原引用：
      // controller.commit 据此跳过通知，避免指针事件触发整树重建。
      const keys = Object.keys(action.patch) as (keyof ComposerState)[];
      if (keys.every((key) => state.composer[key] === action.patch[key])) return state;
      return { ...state, composer: { ...state.composer, ...action.patch } };
    }
    case 'models':
      return { ...state, models: action.models };
    case 'preferences':
      return { ...state, preferences: action.preferences };
    case 'palette':
      return { ...state, paletteOpen: action.open };
    case 'projects.loaded':
      return {
        ...state,
        projects: action.projects,
        activeProjectId: state.activeProjectId ?? action.projects[0]?.projectId ?? null,
        expandedProjectIds:
          state.expandedProjectIds.length === 0 && action.projects[0] !== undefined
            ? [action.projects[0].projectId]
            : state.expandedProjectIds,
      };
    case 'project.selected':
      return { ...state, activeProjectId: action.projectId };
    case 'project.expanded':
      return {
        ...state,
        expandedProjectIds: action.expanded
          ? [...state.expandedProjectIds.filter((id) => id !== action.projectId), action.projectId]
          : state.expandedProjectIds.filter((id) => id !== action.projectId),
      };
    case 'project.filter':
      return { ...state, projectFilter: action.value };
    case 'projects.collapse':
      return { ...state, projectsCollapsed: action.collapsed };
    case 'sessions.loaded':
      // 宿主 session.list 一次回传全部会话：以回传为准整体替换，
      // 否则“保留其他项目会话”会与同一份回传重叠，导致列表出现重复行
      return { ...state, sessions: action.sessions };
    case 'session.created':
      return { ...state, sessions: [action.session, ...state.sessions] };
    case 'task.created': {
      const task: TaskView = { ...action.task, pendingApproval: null, preauth: null };
      const projectId = state.activeProjectId ?? 'local';
      const sessions = [
        sessionOf(task, projectId),
        ...state.sessions.filter((item) => item.taskId !== task.taskId),
      ];
      return {
        ...state,
        page: 'chat',
        tasks: [...state.tasks.filter((item) => item.taskId !== task.taskId), task],
        sessions,
        activeTaskId: task.taskId,
        draft: '',
        lastDiffAt: null,
        error: null,
        // busy 由回合事件（turn.start/turn.end/turn.cancelled/turn.error）驱动，创建任务不重置
        busy: state.busy,
        cancelRequested: state.cancelRequested,
      };
    }
    case 'task.restored': {
      const task = action.task;
      return {
        ...state,
        page: 'chat',
        tasks: [...state.tasks.filter((item) => item.taskId !== task.taskId), task],
        activeTaskId: task.taskId,
        busy: false,
        error: null,
        composer: { ...state.composer, openMenu: null },
      };
    }
    case 'plan.ready':
      return mapTask(state, (task) => {
        const cleaned = endStream(task, action.plan.createdAt);
        const planned: TaskView = {
          ...cleaned,
          plan: {
            ...action.plan,
            steps: action.plan.steps.map((step) => ({ ...step, status: 'pending' as const })),
          },
          // 新计划到达即作废上一份计划的授权来源：否则旧 provenance 会挂在新计划上，
          // 让界面把「上一轮批准过」误读成「这一轮也批准过」
          planProvenance: null,
          runtimeStatus: 'awaiting_plan_approval',
          updatedAt: action.plan.createdAt,
        };
        if (cleaned.messages.length > 0) return planned;
        return addMessage(
          planned,
          'assistant',
          `已生成计划，共 ${String(action.plan.steps.length)} 步。批准后我会自动执行到下一个需要你决策的位置。`,
          action.plan.createdAt,
        );
      });
    case 'plan.approved':
      return mapTask(state, (task) =>
        enterExecution(task, action.at, 'human-approved', 'plan.approved.activity'),
      );
    case 'plan.ordered':
      return mapTask(state, (task) =>
        enterExecution(task, action.at, 'auto-ordered', 'plan.ordered.activity'),
      );
    case 'plan.rejected':
      return mapTask(state, (task) => {
        const rejected: TaskView = {
          ...task,
          runtimeStatus: 'cancelled',
          summary: '计划已取消，未执行任何步骤。',
          updatedAt: action.at,
        };
        return addMessage(rejected, 'system', rejected.summary ?? '', action.at);
      });
    case 'step.completed':
      return mapTask(state, (task) => {
        const done = setStepStatus(task, action.stepId, 'done', action.at);
        const noted = addActivity(done, 'tool', action.summary, 'success', action.at);
        return advance(noted, action.at);
      });
    case 'step.failed':
      return mapTask(state, (task) => {
        const failed = setStepStatus(task, action.stepId, 'failed', action.at);
        const noted = addActivity(failed, 'tool', action.error.message, 'failed', action.at);
        return { ...noted, runtimeStatus: 'failed', summary: action.error.message };
      });
    case 'step.resumed':
      return mapTask(state, (task) => {
        const resumed = setStepStatus(task, action.stepId, 'running', action.at);
        // 只把失败步骤重开为执行态；已完成步骤保持不动，避免重放写操作
        return { ...resumed, runtimeStatus: 'executing', summary: null, updatedAt: action.at };
      });
    case 'approval.requested':
      return mapTask(state, (task) => {
        const requested: TaskView = {
          ...task,
          runtimeStatus: 'awaiting_tool_approval',
          pendingApproval: { request: action.request, softReminder: false },
          updatedAt: action.request.askedAt,
        };
        return addActivity(
          requested,
          'approval',
          `等待审批 · ${action.request.tool}`,
          'running',
          action.request.askedAt,
        );
      });
    case 'approval.decided':
      return approvalDecided(state, action);
    case 'preauth.revoked':
      return mapTask(state, (task) => {
        const cleared: TaskView = { ...task, preauth: null, updatedAt: action.at };
        return addActivity(
          cleared,
          'note',
          '本任务授权已撤销，后续调用将重新询问',
          'note',
          action.at,
        );
      });
    case 'diff.proposed':
      return mapTask(state, (task) => {
        const proposed: TaskView = {
          ...task,
          diff: action.diff,
          diffAppliedAt: null,
          diffRevertedAt: null,
          runtimeStatus: 'reviewing_diff',
          updatedAt: action.diff.createdAt,
        };
        const noted = addActivity(
          proposed,
          'note',
          `变更已生成 · ${String(action.diff.files.length)} 个文件`,
          'note',
          action.diff.createdAt,
        );
        return addMessage(
          noted,
          'assistant',
          '变更集已生成，请在变更审阅中应用或回退。',
          action.diff.createdAt,
        );
      });
    case 'diff.preview':
      return mapTask(state, (task) => ({
        ...task,
        diffPreview: action.files,
        diffRef: action.diffRef,
        updatedAt: state.now,
      }));
    case 'diff.hunk':
      return mapTask(state, (task) => {
        if (task.diff === null && task.diffPreview == null) return task;
        // 任务路径与模型提议（预览）都要支持逐 hunk 表态
        const decide = <T extends { readonly hunks?: readonly DiffHunk[] }>(file: T): T =>
          file.hunks === undefined
            ? file
            : {
                ...file,
                hunks: file.hunks.map((hunk) =>
                  hunk.hunkId === action.hunkId ? { ...hunk, decision: action.decision } : hunk,
                ),
              };
        const diff =
          task.diff === null ? null : { ...task.diff, files: task.diff.files.map(decide) };
        const preview = task.diffPreview?.map(decide) ?? null;
        return { ...task, diff, diffPreview: preview };
      });
    case 'diff.applied':
      return {
        ...mapTask(state, (task) => ({
          ...task,
          runtimeStatus: 'executing',
          diffAppliedAt: action.at,
          updatedAt: action.at,
        })),
        lastDiffAt: action.at,
        toast: '变更已原子应用，回退点已保留',
      };
    case 'diff.reverted':
      return {
        ...mapTask(state, (task) => ({
          ...task,
          diffRevertedAt: action.at,
          diffAppliedAt: null,
          updatedAt: action.at,
        })),
        toast: '已回退到应用前的回退点',
      };
    case 'task.paused':
      return mapTask(state, (task) => {
        const paused: TaskView = { ...task, runtimeStatus: 'paused', updatedAt: action.at };
        return addActivity(paused, 'note', '任务已暂停 · 仍占用活动名额', 'note', action.at);
      });
    case 'task.resumed':
      return mapTask(state, (task) => {
        const resumed: TaskView = { ...task, runtimeStatus: 'executing', updatedAt: action.at };
        return addActivity(resumed, 'note', '任务已继续', 'note', action.at);
      });
    case 'task.settled':
      return mapTask(state, (task) => {
        const settled: TaskView = {
          ...task,
          runtimeStatus: action.status,
          summary: action.summary,
          // cancelled 是如实终态：写入取消时间，徽标显示“已取消”而不是成功
          cancelledAt:
            action.status === 'cancelled'
              ? (task.cancelledAt ?? action.at)
              : (task.cancelledAt ?? null),
          updatedAt: action.at,
        };
        return addMessage(settled, 'system', action.summary, action.at);
      });
    case 'agent.text':
      return mapTaskById(state, action.taskId, (task) =>
        appendDelta(task, action.delta, state.now),
      );
    case 'agent.text.end':
      return mapTaskById(state, action.taskId, (task) => endStream(task, state.now));
    case 'agent.activity':
      return mapTaskById(state, action.taskId, (task) => ({
        ...task,
        activities: [...task.activities, action.line],
        updatedAt: action.line.at,
      }));
    case 'agent.terminal':
      return mapTaskById(state, action.taskId, (task) => ({
        ...task,
        terminal: action.terminal,
        updatedAt: action.terminal.lines.at(-1)?.at ?? task.updatedAt,
      }));
    case 'terminal.lines':
      return mapTask(state, (task) => {
        if (task.terminal === null) return task;
        return {
          ...task,
          terminal: {
            ...task.terminal,
            lines: [...task.terminal.lines, ...action.lines].slice(-TERMINAL_LINE_LIMIT),
          },
        };
      });
    case 'terminal.cancelled':
      return mapTask(state, (task) => {
        if (task.terminal === null) return task;
        const line: TerminalLine = {
          seq: task.terminal.lines.length + 1,
          stream: 'system',
          text: '已请求取消命令；在途输出可能继续到达。',
          at: action.at,
        };
        return {
          ...task,
          terminal: {
            ...task.terminal,
            running: false,
            cancelledAt: action.at,
            lines: [...task.terminal.lines, line],
          },
        };
      });
    case 'session.selected': {
      const task = state.tasks.find((item) => item.taskId === action.taskId);
      return {
        ...state,
        page: task === undefined ? state.page : 'chat',
        activeTaskId: task === undefined ? state.activeTaskId : task.taskId,
        error: task === undefined ? state.error : null,
      };
    }
    case 'new.task':
      return {
        ...state,
        page: 'workbench',
        activeTaskId: null,
        draft: '',
        error: null,
        toast: null,
        busy: false,
        cancelRequested: false,
        now: action.at,
        composer: { ...state.composer, openMenu: null },
      };
    default:
      return state;
  }
}

/** 工具状态 → 呈现层图标语义（不得只靠颜色表达） */
export function toolStatusLabel(status: ToolStatus): string {
  if (status === 'running') return '执行中';
  if (status === 'success') return '成功';
  if (status === 'failed') return '失败';
  if (status === 'denied') return '已拒绝';
  return '未执行';
}

export function runtimeLabel(status: RuntimeStatus): string {
  return status;
}
