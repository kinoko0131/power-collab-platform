/**
 * agent 命名空间通道：仅实现骨架级 ping，用于验证主进程 ↔ utility 进程往返。
 * 完整任务协议留待 M3-T01。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { ApprovalDecisionSchema, ApprovalScopeSchema } from '../events.js';
import { AgentPingResultSchema } from './agent-ping-schema.js';
import { defineIpcChannel, TraceIdSchema } from './channel.js';
import { StepOutcomeSchema } from './task-view.js';

export const agentPing = defineIpcChannel({
  name: 'aster.v1.agent.ping',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    // 每任务 seq 严格单调 +1（INV-10），没有任务上下文时使用健康检查伪任务
    taskId: z.string().min(1).max(128),
  }),
  response: AgentPingResultSchema,
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-AGENT-UNAVAILABLE',
    'ASTER-AGENT-SEQ-INVALID',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 3_000,
  permission: 'agent.read',
  idempotent: true,
});

export type AgentPingRequest = z.infer<typeof agentPing.request>;

/**
 * 提交一轮用户输入。返回 turnId，后续 plan/step/tool 事件都以该 turnId 归属。
 * 会话不存在时返回 ASTER-SESSION-NOT-FOUND（可区分，不再一律 AGENT-UNAVAILABLE）。
 */
export const agentSend = defineIpcChannel({
  name: 'aster.v1.agent.send',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    sessionId: z.string().min(1).max(128),
    content: z.string().min(1).max(65_536),
  }),
  response: z.object({ turnId: z.string().min(1).max(128) }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-SESSION-NOT-FOUND',
    'ASTER-AGENT-UNAVAILABLE',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 3_000,
  permission: 'agent.write',
  idempotent: false,
});

/** 中止当前回合；幂等，重复取消返回 cancelled=false。 */
export const agentCancel = defineIpcChannel({
  name: 'aster.v1.agent.cancel',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    sessionId: z.string().min(1).max(128),
    turnId: z.string().min(1).max(128),
  }),
  response: z.object({ cancelled: z.boolean() }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-SESSION-NOT-FOUND',
    'ASTER-AGENT-UNAVAILABLE',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 3_000,
  permission: 'agent.write',
  idempotent: true,
});

/**
 * 审批应答。scope 只允许 once|task；R3 只允许 once（由主进程审批服务二次校验）。
 * 过期、重放、未知审批都会返回可区分错误码，不允许静默同意（fail-closed）。
 */
export const agentApprove = defineIpcChannel({
  name: 'aster.v1.agent.approve',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    approvalId: z.string().min(1).max(128),
    decision: ApprovalDecisionSchema,
    scope: ApprovalScopeSchema,
    reason: z.string().min(1).max(512).optional(),
  }),
  response: z.object({
    ok: z.literal(true),
    /** 该审批窗口的绝对过期时间（epoch ms），便于前端对齐倒计时 */
    expiresAt: z.number().int().min(0),
  }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-IPC-DENIED',
    'ASTER-TIMEOUT',
    'ASTER-APPROVAL-INVALID',
    'ASTER-APPROVAL-EXPIRED',
    'ASTER-APPROVAL-REPLAY',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 5_000,
  permission: 'agent.approve',
  idempotent: false,
});

/**
 * 订阅 M→R 事件推送。主进程按 subscriptionId 记录发送端与有界队列；
 * renderer 取消订阅或窗口销毁后立即停止推送（背压 + 取消）。
 */
export const agentSubscribeEvents = defineIpcChannel({
  name: 'aster.v1.agent.subscribeEvents',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ subscriptionId: z.string().min(1).max(128) }),
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-IPC-DENIED', 'ASTER-INTERNAL'],
  timeoutMs: 3_000,
  permission: 'agent.read',
  idempotent: false,
});

export const agentUnsubscribeEvents = defineIpcChannel({
  name: 'aster.v1.agent.unsubscribeEvents',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    subscriptionId: z.string().min(1).max(128),
  }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-IPC-DENIED', 'ASTER-INTERNAL'],
  timeoutMs: 3_000,
  permission: 'agent.read',
  idempotent: true,
});

/**
 * 推进计划中的单个步骤，直到出现下一个**停点**才返回（spec/12 §3.2）。
 * 停点语义与既有 `agent.events` 事件一一对应，不新造平行语义：
 *   done     → 步骤验收通过，继续下一步（step.completed，§6.2 计划与步骤）
 *   approval → T06 awaiting_tool_approval（tool.approval_required / approval.asked，§5.6）
 *   diff     → T10 reviewing_diff（diff.proposed，§6.2 变更与快照）
 *   failed   → T19/T23 步骤失败（step.failed，可重试时由调用方决定重试）
 */
export const agentRunStep = defineIpcChannel({
  name: 'aster.v1.agent.runStep',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    taskId: z.string().min(1).max(128),
    stepId: z.string().min(1).max(128),
  }),
  response: StepOutcomeSchema,
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-AGENT-UNAVAILABLE',
    'ASTER-PLAN-STEP-NOT-FOUND',
    'ASTER-TASK-STATE-INVALID',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 120_000,
  permission: 'agent.write',
  idempotent: false,
});

/**
 * 应用一份已审阅的 diff。必须携带创建 diff 时的 checkpointId（INV-04），
 * 应用前由宿主校验基线哈希；冲突、checkpoint 缺失都必须显式失败。
 */
export const agentApplyDiff = defineIpcChannel({
  name: 'aster.v1.agent.applyDiff',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    taskId: z.string().min(1).max(128),
    diffId: z.string().min(1).max(128),
    checkpointId: z.string().min(1).max(128),
    /** 可选：逐 hunk 显式决策；缺省时按整体应用处理（拒绝项不落盘） */
    hunks: z
      .array(
        z.object({
          hunkId: z.string().min(1).max(128),
          decision: z.enum(['accepted', 'rejected']),
        }),
      )
      .max(200)
      .optional(),
  }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-AGENT-UNAVAILABLE',
    'ASTER-WORKSPACE-UNTRUSTED',
    'ASTER-FS-READ-ONLY',
    'ASTER-CKPT-NOT-FOUND',
    'ASTER-CKPT-CONFLICT',
    'ASTER-FS-CHANGED',
    'ASTER-FS-PATCH-CONFLICT',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 30_000,
  permission: 'agent.approve',
  idempotent: false,
});

/** 回滚已应用的 diff；语义与 applyDiff 对称，失败时保留现场并返回可区分错误码。 */
export const agentRevertDiff = defineIpcChannel({
  name: 'aster.v1.agent.revertDiff',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    taskId: z.string().min(1).max(128),
    diffId: z.string().min(1).max(128),
    checkpointId: z.string().min(1).max(128),
  }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-AGENT-UNAVAILABLE',
    'ASTER-WORKSPACE-UNTRUSTED',
    'ASTER-FS-READ-ONLY',
    'ASTER-CKPT-NOT-FOUND',
    'ASTER-CKPT-ROLLBACK-FAILED',
    'ASTER-CKPT-CONFLICT',
    'ASTER-INTERNAL',
  ],
  timeoutMs: 30_000,
  permission: 'agent.approve',
  idempotent: true,
});

export type AgentSendRequest = z.infer<typeof agentSend.request>;
export type AgentApproveRequest = z.infer<typeof agentApprove.request>;
export type AgentSubscribeEventsRequest = z.infer<typeof agentSubscribeEvents.request>;
