/**
 * 任务状态机（spec/12 §3.1–§3.3）。
 *
 * 设计要点：
 * 1) 迁移表是唯一真相，触发名与 24 条迁移一一对应；不允许调用点自行拼 from/to。
 * 2) 守卫失败与「不存在该迁移」都返回 ASTER-TASK-STATE-INVALID，
 *    但 details 区分 illegal_transition 与 guard_failed，便于审计定位。
 * 3) 状态迁移只产出「新任务记录 + 事件」，不产生副作用；先写 journal 再由调用方执行。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import { validatePlan } from './plan.js';
import { isTerminalState, type TaskPlan, type TaskRecord, type TaskState } from '../types.js';

export const TRANSITION_TRIGGERS = [
  'agent.start',
  'plan.ready',
  'plan.invalid_twice',
  'plan.approved',
  'plan.rejected',
  'tool.approval_required',
  'tool.approved',
  'tool.denied_replan',
  'tool.denied_final',
  'diff.proposed',
  'diff.partially_applied',
  'diff.applied_all',
  'diff.rejected_redo',
  'cancel.review',
  'pause',
  'resume',
  'resume_replan',
  'cancel',
  'fail',
  'restart',
  'recovered',
  'unknown_outcome',
  'retry',
  'abandon',
] as const;

export type TransitionTrigger = (typeof TRANSITION_TRIGGERS)[number];

const AWAITING_STATES: readonly TaskState[] = ['awaiting_plan_approval', 'awaiting_tool_approval'];

/** 可被 T15（暂停）覆盖的状态：executing + awaiting_*（spec §3.2 不包含 reviewing_diff） */
const PAUSABLE_STATES: readonly TaskState[] = ['executing', ...AWAITING_STATES];

export interface TransitionFacts {
  readonly workspaceTrusted?: boolean;
  readonly modelConfigured?: boolean;
  readonly modelSupportsTools?: boolean;
  readonly indexReady?: boolean;
  readonly budgetValid?: boolean;
  /** T02 必须拿到真实计划并跑 validatePlan，不能只数失败次数 */
  readonly plan?: TaskPlan;
  readonly invalidPlanCount?: number;
  readonly approvedPlanMatches?: boolean;
  readonly authorizationCoversCall?: boolean;
  readonly approvalTokenValid?: boolean;
  readonly rejectionReplanable?: boolean;
  readonly replanCount?: number;
  readonly filesChanged?: number;
  readonly baselineRecorded?: boolean;
  readonly hashesVerified?: boolean;
  readonly allStepsDone?: boolean;
  readonly noPendingChanges?: boolean;
  readonly rejectionReason?: string;
  readonly inFlightCallsSettled?: boolean;
  readonly driftCheckDone?: boolean;
  readonly planDependencyBroken?: boolean;
  readonly unrecoverable?: boolean;
  readonly retryable?: boolean;
  readonly retryCount?: number;
  readonly unfinishedTask?: boolean;
  readonly reconciled?: boolean;
  readonly unknownOutcome?: boolean;
}

type Guard = (facts: TransitionFacts) => boolean;

interface TransitionRule {
  readonly id: string;
  readonly from: readonly TaskState[];
  readonly to: TaskState;
  readonly trigger: TransitionTrigger;
  readonly guard: Guard;
  readonly guardName: string;
}

const always: Guard = () => true;

function anyNonTerminal(): readonly TaskState[] {
  return [
    'created',
    'planning',
    'awaiting_plan_approval',
    'executing',
    'awaiting_tool_approval',
    'reviewing_diff',
    'paused',
    'recovering',
  ];
}

/**
 * 24 条迁移（T01–T24），顺序与 spec 表格一致；
 * 依赖任意非终态的迁移用 anyNonTerminal() 表达，避免手写枚举漏项。
 */
export const TASK_TRANSITIONS: readonly TransitionRule[] = [
  {
    id: 'T01',
    from: ['created'],
    to: 'planning',
    trigger: 'agent.start',
    guardName: 'workspace_trusted_and_model_ready',
    guard: (f) =>
      f.workspaceTrusted === true &&
      f.modelConfigured === true &&
      f.modelSupportsTools === true &&
      f.indexReady === true &&
      f.budgetValid === true,
  },
  {
    id: 'T02',
    from: ['planning'],
    to: 'awaiting_plan_approval',
    trigger: 'plan.ready',
    guardName: 'plan_schema_valid',
    // fail-closed：没有计划事实一律视为守卫失败；有计划则必须真正通过 schema 校验
    guard: (f) => f.plan !== undefined && validatePlan(f.plan).length === 0,
  },
  {
    id: 'T03',
    from: ['planning'],
    to: 'failed',
    trigger: 'plan.invalid_twice',
    guardName: 'invalid_plan_twice',
    guard: (f) => (f.invalidPlanCount ?? 0) >= 2,
  },
  {
    id: 'T04',
    from: ['awaiting_plan_approval'],
    to: 'executing',
    trigger: 'plan.approved',
    guardName: 'approved_plan_matches_current',
    guard: (f) => f.approvedPlanMatches === true,
  },
  {
    id: 'T05',
    from: ['awaiting_plan_approval'],
    to: 'cancelled',
    trigger: 'plan.rejected',
    guardName: 'plan_rejected',
    guard: always,
  },
  {
    id: 'T06',
    from: ['executing'],
    to: 'awaiting_tool_approval',
    trigger: 'tool.approval_required',
    guardName: 'no_covering_authorization',
    guard: (f) => f.authorizationCoversCall !== true,
  },
  {
    id: 'T07',
    from: ['awaiting_tool_approval'],
    to: 'executing',
    trigger: 'tool.approved',
    guardName: 'approval_token_valid',
    guard: (f) => f.approvalTokenValid === true,
  },
  {
    id: 'T08',
    from: ['awaiting_tool_approval'],
    to: 'planning',
    trigger: 'tool.denied_replan',
    guardName: 'rejection_replanable',
    guard: (f) => f.rejectionReplanable === true,
  },
  {
    id: 'T09',
    from: ['awaiting_tool_approval'],
    to: 'failed',
    trigger: 'tool.denied_final',
    guardName: 'replan_exhausted',
    guard: (f) => (f.replanCount ?? 0) >= 2,
  },
  {
    id: 'T10',
    from: ['executing'],
    to: 'reviewing_diff',
    trigger: 'diff.proposed',
    guardName: 'diff_has_changes_and_baseline',
    guard: (f) => (f.filesChanged ?? 0) > 0 && f.baselineRecorded === true,
  },
  {
    id: 'T11',
    from: ['reviewing_diff'],
    to: 'executing',
    trigger: 'diff.partially_applied',
    guardName: 'applied_hashes_verified',
    guard: (f) => f.hashesVerified === true,
  },
  {
    id: 'T12',
    from: ['reviewing_diff'],
    to: 'completed',
    trigger: 'diff.applied_all',
    guardName: 'all_steps_done_no_pending_changes',
    guard: (f) => f.allStepsDone === true && f.noPendingChanges === true,
  },
  {
    id: 'T13',
    from: ['reviewing_diff'],
    to: 'planning',
    trigger: 'diff.rejected_redo',
    guardName: 'rejection_reason_present',
    guard: (f) => (f.rejectionReason ?? '').trim().length > 0,
  },
  {
    id: 'T14',
    from: ['reviewing_diff'],
    to: 'cancelled',
    trigger: 'cancel.review',
    guardName: 'none',
    guard: always,
  },
  {
    id: 'T15',
    from: PAUSABLE_STATES,
    to: 'paused',
    trigger: 'pause',
    guardName: 'no_in_flight_calls',
    guard: (f) => f.inFlightCallsSettled === true,
  },
  {
    id: 'T16',
    from: ['paused'],
    to: 'executing',
    trigger: 'resume',
    guardName: 'drift_check_done',
    guard: (f) => f.driftCheckDone === true,
  },
  {
    id: 'T17',
    from: ['paused'],
    to: 'planning',
    trigger: 'resume_replan',
    guardName: 'plan_dependency_broken',
    guard: (f) => f.planDependencyBroken === true,
  },
  {
    id: 'T18',
    from: anyNonTerminal(),
    to: 'cancelled',
    trigger: 'cancel',
    guardName: 'none',
    guard: always,
  },
  {
    id: 'T19',
    from: anyNonTerminal(),
    to: 'failed',
    trigger: 'fail',
    guardName: 'unrecoverable',
    guard: (f) => f.unrecoverable === true,
  },
  {
    id: 'T20',
    from: anyNonTerminal(),
    to: 'recovering',
    trigger: 'restart',
    guardName: 'unfinished_task_exists',
    guard: (f) => f.unfinishedTask === true,
  },
  {
    id: 'T21',
    from: ['recovering'],
    to: 'executing',
    trigger: 'recovered',
    guardName: 'journal_reconciled',
    guard: (f) => f.reconciled === true && f.unknownOutcome !== true,
  },
  {
    id: 'T22',
    from: ['recovering'],
    to: 'paused',
    trigger: 'unknown_outcome',
    guardName: 'unknown_outcome_present',
    guard: (f) => f.unknownOutcome === true,
  },
  {
    id: 'T23',
    from: ['failed'],
    to: 'planning',
    trigger: 'retry',
    guardName: 'retryable_and_under_limit',
    guard: (f) => f.retryable === true && (f.retryCount ?? 0) < 2,
  },
  {
    id: 'T24',
    from: ['failed'],
    to: 'cancelled',
    trigger: 'abandon',
    guardName: 'none',
    guard: always,
  },
];

export interface TransitionOutcome {
  readonly ruleId: string;
  readonly from: TaskState;
  readonly to: TaskState;
  readonly task: TaskRecord;
  readonly eventType: 'task.state_changed';
  readonly reasonCode: string;
}

export function findTransition(
  state: TaskState,
  trigger: TransitionTrigger,
): TransitionRule | undefined {
  return TASK_TRANSITIONS.find((rule) => rule.trigger === trigger && rule.from.includes(state));
}

/**
 * 执行一次合法迁移：先校验迁移存在性与守卫，再返回新记录。
 * 非法迁移必须抛规范错误码，禁止静默保持原状态。
 */
export function transition(
  task: TaskRecord,
  trigger: TransitionTrigger,
  facts: TransitionFacts = {},
  now: number = task.updatedAt,
): TransitionOutcome {
  const rule = findTransition(task.state, trigger);
  if (rule === undefined) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'illegal_transition',
      from: task.state,
      trigger,
    });
  }
  if (!rule.guard(facts)) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'guard_failed',
      from: task.state,
      to: rule.to,
      trigger,
      guard: rule.guardName,
    });
  }
  const next: TaskRecord = {
    ...task,
    state: rule.to,
    updatedAt: Math.max(task.updatedAt, now),
  };
  return {
    ruleId: rule.id,
    from: task.state,
    to: rule.to,
    task: next,
    eventType: 'task.state_changed',
    reasonCode: trigger,
  };
}

/** 从任务记录派生：是否允许进入工具执行阶段（INV-01 / spec 13 §10） */
export function assertToolCallable(task: TaskRecord): void {
  if (task.state !== 'executing' && task.state !== 'awaiting_tool_approval') {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'tool_call_not_allowed',
      state: task.state,
    });
  }
  if (task.approvedPlanId === null || task.approvedPlanId !== task.planId) {
    throw new AgentRuntimeError('ASTER-APPROVAL-REQUIRED', { reason: 'plan_not_approved' });
  }
}

/** 终态判定：便于调用方在取消/失败路径上短路 */
export function assertNotTerminal(task: TaskRecord): void {
  if (isTerminalState(task.state)) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'task_terminal',
      state: task.state,
    });
  }
}

export function legalTriggers(state: TaskState): readonly TransitionTrigger[] {
  return TASK_TRANSITIONS.filter((rule) => rule.from.includes(state)).map((rule) => rule.trigger);
}
