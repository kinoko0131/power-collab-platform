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
 * K1 只负责通道与装配；Agent 运行时未接通时返回 ASTER-AGENT-UNAVAILABLE。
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

export type AgentSendRequest = z.infer<typeof agentSend.request>;
export type AgentApproveRequest = z.infer<typeof agentApprove.request>;
export type AgentSubscribeEventsRequest = z.infer<typeof agentSubscribeEvents.request>;
