/**
 * 主进程 ↔ Agent utility 进程的最小消息协议（spec/12 §2）。
 * 所有消息带版本号与 traceId；request/response 额外携带每任务 seq，
 * 接收方必须校验 seq 严格 +1，否则拒绝并回报 ASTER-AGENT-SEQ-INVALID。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { AppErrorSchema } from './errors.js';
import { AgentPingResultSchema } from './ipc/agent-ping-schema.js';
import { TraceIdSchema } from './ipc/channel.js';

export const AGENT_PROTOCOL_VERSION = 1 as const;

export const WORKER_SHUTDOWN_REASONS = ['app-quit', 'restart', 'manual'] as const;
export type WorkerShutdownReason = (typeof WORKER_SHUTDOWN_REASONS)[number];

export const AGENT_METHODS = ['ping'] as const;
export type AgentMethod = (typeof AGENT_METHODS)[number];

const baseFields = {
  v: z.literal(AGENT_PROTOCOL_VERSION),
  id: z.string().min(1).max(64),
  seq: z.number().int().min(1),
  traceId: TraceIdSchema,
  taskId: z.string().min(1).max(128),
};

export const WorkerRequestSchema = z.object({
  kind: z.literal('request'),
  ...baseFields,
  method: z.enum(AGENT_METHODS),
  payload: z.unknown(),
});
export type WorkerRequest = z.infer<typeof WorkerRequestSchema>;

export const WorkerResponseSchema = z
  .object({
    kind: z.literal('response'),
    ...baseFields,
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: AppErrorSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.ok && value.error !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '成功响应不得携带 error' });
    }
    if (!value.ok && value.error === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '失败响应必须携带 error' });
    }
    if (!value.ok && value.result !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '失败响应不得携带 result' });
    }
  });
export type WorkerResponse = z.infer<typeof WorkerResponseSchema>;

export const WorkerReadySchema = z.object({
  kind: z.literal('ready'),
  v: z.literal(AGENT_PROTOCOL_VERSION),
  pid: z.number().int().positive(),
  startedAt: z.number().int().min(0),
});
export type WorkerReady = z.infer<typeof WorkerReadySchema>;

export const WorkerHeartbeatSchema = z.object({
  kind: z.literal('heartbeat'),
  v: z.literal(AGENT_PROTOCOL_VERSION),
  pid: z.number().int().positive(),
  at: z.number().int().min(0),
  uptimeMs: z.number().int().min(0),
});
export type WorkerHeartbeat = z.infer<typeof WorkerHeartbeatSchema>;

export const WorkerShutdownSchema = z.object({
  kind: z.literal('shutdown'),
  v: z.literal(AGENT_PROTOCOL_VERSION),
  reason: z.enum(WORKER_SHUTDOWN_REASONS),
});
export type WorkerShutdown = z.infer<typeof WorkerShutdownSchema>;

export const WorkerByeSchema = z.object({
  kind: z.literal('bye'),
  v: z.literal(AGENT_PROTOCOL_VERSION),
  pid: z.number().int().positive(),
});
export type WorkerBye = z.infer<typeof WorkerByeSchema>;

export const MainToWorkerMessageSchema = z.discriminatedUnion('kind', [
  WorkerRequestSchema,
  WorkerShutdownSchema,
]);

export const WorkerToMainMessageSchema = z.union([
  WorkerResponseSchema,
  WorkerReadySchema,
  WorkerHeartbeatSchema,
  WorkerByeSchema,
]);

export type MainToWorkerMessage = z.infer<typeof MainToWorkerMessageSchema>;
export type WorkerToMainMessage = z.infer<typeof WorkerToMainMessageSchema>;

/** 成功响应中 result 必须符合方法对应的结果 schema */
export function validateWorkerResponseResult(response: WorkerResponse): boolean {
  if (!response.ok) {
    return true;
  }
  const parsed = AgentPingResultSchema.safeParse(response.result);
  return parsed.success;
}
