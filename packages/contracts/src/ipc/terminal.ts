/**
 * 终端执行通道（P1）：用户在工作区内跑命令、看实时输出、取消。
 *
 * 可调用通道只有 run / cancel / subscribe / unsubscribe；
 * 输出走主进程 → 渲染进程的两条推送通道，不进 IPC_CHANNELS 台账。
 * 命令不接受 shell 字符串，`command + args` 直接进 spawn，避免二次解析。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { TraceIdSchema, defineIpcChannel } from './channel.js';

/** 主进程推送：逐行输出（stdout/stderr 合并时序，保留流标记） */
export const TERMINAL_LINES_CHANNEL = 'aster.v1.terminal.lines';
/** 主进程推送：进程结束（含取消/超时/截断标记） */
export const TERMINAL_EXIT_CHANNEL = 'aster.v1.terminal.exit';

export const TerminalStreamSchema = z.enum(['stdout', 'stderr']);

export const TerminalLineEventSchema = z.object({
  type: z.literal('terminal.lines'),
  terminalId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  seq: z.number().int().min(1),
  stream: TerminalStreamSchema,
  text: z.string(),
  /** 该行之后输出已超限并被丢弃；由主进程在最后一条可见行上置 true */
  truncated: z.boolean(),
});

export const TerminalExitEventSchema = z.object({
  type: z.literal('terminal.exit'),
  terminalId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  seq: z.number().int().min(1),
  code: z.number().int().nullable(),
  signal: z.string().nullable(),
  cancelled: z.boolean(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
});

export type TerminalLineEvent = z.infer<typeof TerminalLineEventSchema>;
export type TerminalExitEvent = z.infer<typeof TerminalExitEventSchema>;
export type TerminalEvent = TerminalLineEvent | TerminalExitEvent;

export const TerminalEventSchema = z.discriminatedUnion('type', [
  TerminalLineEventSchema,
  TerminalExitEventSchema,
]);

export const terminalRun = defineIpcChannel({
  name: 'aster.v1.terminal.run',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    /** 任务即会话：工作目录由该会话自己的 projectId 解析，渲染层不能指定路径 */
    sessionId: z.string().min(1).max(128),
    command: z.string().min(1).max(256),
    args: z.array(z.string().max(1024)).max(32).optional(),
    timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  }),
  response: z.object({ terminalId: z.string().min(1).max(128) }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-IPC-DENIED',
    'ASTER-INTERNAL',
    'ASTER-SESSION-NOT-FOUND',
    'ASTER-WORKSPACE-UNTRUSTED',
    'ASTER-TERM-BLOCKED',
    'ASTER-TERM-SPAWN-FAILED',
    'ASTER-TERM-OUTPUT-LIMIT',
  ],
  timeoutMs: 10_000,
  permission: 'terminal.execute',
  idempotent: false,
});

export const terminalCancel = defineIpcChannel({
  name: 'aster.v1.terminal.cancel',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    terminalId: z.string().min(1).max(128),
  }),
  response: z.object({ cancelled: z.boolean() }),
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-IPC-DENIED', 'ASTER-INTERNAL'],
  timeoutMs: 5_000,
  permission: 'terminal.execute',
  idempotent: true,
});

export const terminalSubscribe = defineIpcChannel({
  name: 'aster.v1.terminal.subscribe',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ subscriptionId: z.string().min(1).max(128) }),
  errorCodes: [
    'ASTER-IPC-INVALID-ARGS',
    'ASTER-TIMEOUT',
    'ASTER-IPC-DENIED',
    'ASTER-INTERNAL',
    'ASTER-IPC-UNIMPLEMENTED',
  ],
  timeoutMs: 3_000,
  permission: 'terminal.read',
  idempotent: false,
});

export const terminalUnsubscribe = defineIpcChannel({
  name: 'aster.v1.terminal.unsubscribe',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    subscriptionId: z.string().min(1).max(128),
  }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-IPC-DENIED', 'ASTER-INTERNAL'],
  timeoutMs: 3_000,
  permission: 'terminal.read',
  idempotent: true,
});

export type TerminalRunRequest = z.infer<typeof terminalRun.request>;
export type TerminalCancelRequest = z.infer<typeof terminalCancel.request>;
