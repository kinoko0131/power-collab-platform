/**
 * Agent 事件名白名单（唯一来源：`docs/spec/12-Agent运行时协议.md` §6.2 事件表）。
 *
 * 归属裁决（M2 CR-04）：M2 曾把 47 项白名单放在 `@aster/agent-runtime/src/events/types.ts`，
 * 渲染层若也要按白名单校验事件投影会出现两份真相。契约包为跨进程唯一来源，运行时改为从
 * `@aster/contracts` 导入；M2 分支内的副本在合入时删除（本分支不改 M2 路径）。
 *
 * 已知偏差：M2 当前列表含 `tool.invoke`，但 spec/12 §6.2 中它是 RPC 方法名（`tool.requested`
 * 的触发条件写作“收到 tool.invoke”），不是事件名；故本白名单不含 `tool.invoke`，
 * 由 M2 修复批次改为 `tool.requested`。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';

/** 会话与任务（13） */
const SESSION_TASK_EVENTS = [
  'session.created',
  'session.updated',
  'session.archived',
  'turn.started',
  'turn.ended',
  'task.created',
  'task.state_changed',
  'task.paused',
  'task.resumed',
  'task.recovered',
  'task.completed',
  'task.failed',
  'task.cancelled',
] as const;

/** 计划与步骤（8） */
const PLAN_STEP_EVENTS = [
  'plan.ready',
  'plan.updated',
  'plan.approved',
  'plan.rejected',
  'step.started',
  'step.completed',
  'step.failed',
  'todo.updated',
] as const;

/** 工具与审批（14） */
const TOOL_APPROVAL_EVENTS = [
  'tool.requested',
  'tool.approval_required',
  'tool.approved',
  'tool.denied',
  'tool.started',
  'tool.progress',
  'tool.result',
  'tool.timeout',
  'tool.cancelled',
  'tool.batch_started',
  'tool.batch_settled',
  'approval.asked',
  'approval.decided',
  'approval.policy_changed',
] as const;

/** 变更与快照（9） */
const DIFF_CHECKPOINT_EVENTS = [
  'diff.proposed',
  'diff.reviewed',
  'diff.applied',
  'diff.rejected',
  'checkpoint.created',
  'checkpoint.restore_started',
  'checkpoint.restored',
  'checkpoint.failed',
  'checkpoint.retention_exceeded',
] as const;

/** 上下文、模型与子会话（20） */
const CONTEXT_MODEL_EVENTS = [
  'context.built',
  'context.compressed',
  'context.compaction_started',
  'context.compaction_summary',
  'context.compaction_finished',
  'context.compaction_aborted',
  'context.replace',
  'context.budget_warning',
  'model.request_started',
  'model.text_delta',
  'model.tool_call_delta',
  'model.usage',
  'model.error',
  'model.request_done',
  'model.attempt_started',
  'model.attempt_ended',
  'model.retry_decided',
  'subagent.spawned',
  'subagent.message',
  'subagent.result',
] as const;

/** 通用（1） */
const GENERAL_EVENTS = ['notice'] as const;

export const AGENT_EVENT_NAMES = [
  ...SESSION_TASK_EVENTS,
  ...PLAN_STEP_EVENTS,
  ...TOOL_APPROVAL_EVENTS,
  ...DIFF_CHECKPOINT_EVENTS,
  ...CONTEXT_MODEL_EVENTS,
  ...GENERAL_EVENTS,
] as const;

export type AgentEventName = (typeof AGENT_EVENT_NAMES)[number];

export const AgentEventNameSchema = z.enum(AGENT_EVENT_NAMES);

/** UI 只消费 `ui`；`internal` 仅用于诊断与审计（spec/12 §6.3 第 3 条） */
export const EventVisibilitySchema = z.enum(['ui', 'internal']);
export type EventVisibility = z.infer<typeof EventVisibilitySchema>;

export function isAgentEventName(value: string): value is AgentEventName {
  return (AGENT_EVENT_NAMES as readonly string[]).includes(value);
}
