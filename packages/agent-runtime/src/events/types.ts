/**
 * 事件类型白名单（spec/12 §6）。
 * UI 只是投影：运行时只能发这组事件名，禁止自造事件。
 *
 * 作者：Sam（@sam）
 */
export const AGENT_EVENT_TYPES = [
  'session.created',
  'session.updated',
  'session.archived',
  'task.created',
  'task.state_changed',
  'task.paused',
  'task.resumed',
  'task.recovered',
  'task.completed',
  'task.failed',
  'task.cancelled',
  'plan.ready',
  'plan.approved',
  'plan.ordered',
  'plan.rejected',
  'plan.updated',
  'step.started',
  'step.completed',
  'step.failed',
  'tool.invoke',
  'tool.requested',
  'tool.approval_required',
  'tool.approved',
  'tool.denied',
  'tool.batch_started',
  'tool.started',
  'tool.progress',
  'tool.result',
  'tool.timeout',
  'tool.cancelled',
  'tool.batch_settled',
  'diff.proposed',
  'diff.reviewed',
  'diff.rejected',
  'diff.applied',
  'checkpoint.created',
  'checkpoint.restore_started',
  'checkpoint.restored',
  'checkpoint.failed',
  'checkpoint.retention_exceeded',
  'context.built',
  'context.budget_warning',
  'context.replace',
  'context.compressed',
  'context.compaction_started',
  'context.compaction_summary',
  'context.compaction_finished',
  'context.compaction_aborted',
] as const;

export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

export type EventVisibility = 'ui' | 'internal';

export interface AgentEvent {
  readonly eventId: string;
  readonly taskId: string;
  /** 每个 task 内从 1 开始单调递增，不允许跳号或回退 */
  readonly seq: number;
  readonly type: AgentEventType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly visibility: EventVisibility;
  readonly createdAt: number;
}
