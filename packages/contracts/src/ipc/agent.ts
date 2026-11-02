/**
 * agent 命名空间通道：仅实现骨架级 ping，用于验证主进程 ↔ utility 进程往返。
 * 完整任务协议留待 M3-T01。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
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
