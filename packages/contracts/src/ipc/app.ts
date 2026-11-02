/**
 * app 命名空间通道：版本与健康检查。
 * 健康检查用于 E2E 冒烟与诊断页，不返回任何敏感字段。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

export const appGetVersion = defineIpcChannel({
  name: 'aster.v1.app.getVersion',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    version: z.string().min(1).max(64),
    buildId: z.string().min(1).max(64),
  }),
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'],
  timeoutMs: 1_000,
  permission: 'app.read',
  idempotent: true,
});

export const appHealth = defineIpcChannel({
  name: 'aster.v1.app.health',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    status: z.enum(['ok', 'degraded']),
    uptimeMs: z.number().int().min(0),
    startedAt: z.number().int().min(0),
    agent: z.object({
      state: z.enum(['starting', 'ready', 'restarting', 'failed', 'stopped']),
      restarts: z.number().int().min(0),
      lastHeartbeatAt: z.number().int().min(0).nullable(),
    }),
  }),
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'],
  timeoutMs: 2_000,
  permission: 'app.read',
  idempotent: true,
});

export type AppVersion = z.infer<typeof appGetVersion.response>;
export type AppHealth = z.infer<typeof appHealth.response>;
