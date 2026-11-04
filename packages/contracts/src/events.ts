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
import { TraceIdSchema } from './ipc/channel.js';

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

/**
 * K1 渲染面事件投影（K2 已按此命名写代码，禁止各自发明）。
 * 与上面的运行时内部事件白名单是两层：运行时事件经投影后才允许 M→R 推送。
 *
 * `turn.status` 为增量补充（spec/12 §6.2 的 `model.retry_decided` 面向 UI 的投影）：
 * 只承载非终态进度（当前仅 `retrying{attempt,delayMs}`），不替代 `turn.done`。
 */
export const AGENT_PUSH_EVENT_NAMES = [
  'plan.proposed',
  'plan.approved',
  'step.started',
  'step.finished',
  'tool.call',
  'tool.result',
  'text.delta',
  'approval.requested',
  'task.settled',
  'turn.done',
  'turn.status',
  'error',
] as const;

export type AgentPushEventName = (typeof AGENT_PUSH_EVENT_NAMES)[number];

export const AgentPushEventNameSchema = z.enum(AGENT_PUSH_EVENT_NAMES);

/** 审批范围：once 单次 / task 本任务内复用（spec/12 §5.8，禁止 project 级） */
export const ApprovalScopeSchema = z.enum(['once', 'task']);
export type ApprovalScope = z.infer<typeof ApprovalScopeSchema>;

/** 用户审批决定（IPC 入参）；事件投影中归一为 allowed/denied */
export const ApprovalDecisionSchema = z.enum(['approved', 'denied']);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/** M→R 推送专用通道名（不在 IPC_CHANNELS 内，不是 invoke 通道） */
export const AGENT_EVENTS_CHANNEL = 'aster.v1.agent.events' as const;

export const AgentApprovalRequestedPayloadSchema = z.object({
  approvalId: z.string().min(1).max(128),
  /** 默认建议范围（前端可直接用该值构造 agent.approve）；R3 恒为 once */
  scope: ApprovalScopeSchema,
  /** 本次审批允许的范围选项；R3 只允许 once */
  scopes: z.array(ApprovalScopeSchema).min(1).max(2),
  /** 相对当前时刻的剩余毫秒数（300s 窗口） */
  deadlineMs: z.number().int().positive(),
  risk: z.string().min(1).max(32).optional(),
  preview: z.string().max(512).optional(),
  /** 审批针对的工具名与调用/步骤标识：渲染卡与审计回溯依赖 */
  tool: z.string().min(1).max(128).optional(),
  callId: z.string().min(1).max(128).optional(),
  stepId: z.string().min(1).max(128).optional(),
});

/**
 * M→R 事件信封。sessionId/turnId/seq 为 K2 去重与排序的硬约束；
 * seq 按 turnId 单调递增且严格 +1（由主进程事件总线维护）。
 */
export const AgentPushEventSchema = z.object({
  eventId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  type: AgentPushEventNameSchema,
  seq: z.number().int().min(1),
  sessionId: z.string().min(1).max(128),
  turnId: z.string().min(1).max(128),
  traceId: TraceIdSchema,
  ts: z.number().int().min(0),
  payload: z.record(z.string(), z.unknown()),
});
export type AgentPushEvent = z.infer<typeof AgentPushEventSchema>;
