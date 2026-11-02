/**
 * agent.ping 的结果 schema 单独成文件，供通道定义与协议校验共用，
 * 避免两份手写结构漂移。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';

export const AgentPingResultSchema = z.object({
  pong: z.literal(true),
  seq: z.number().int().min(1),
  agentPid: z.number().int().positive(),
  echo: z.string().min(1).max(128),
});

export type AgentPingResult = z.infer<typeof AgentPingResultSchema>;
