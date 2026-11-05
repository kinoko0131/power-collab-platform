/**
 * 运行时领域类型（spec/12 §1/§3/§5、spec/13 §1、spec/15 §2）。
 * 只做类型与常量，不引入 IO；跨包契约一律在 packages/contracts，本文件不得外泄为新契约。
 *
 * 作者：Sam（@sam）
 */
import type { ErrorCode } from '@aster/contracts';

export const TASK_STATES = [
  'created',
  'planning',
  'awaiting_plan_approval',
  'executing',
  'awaiting_tool_approval',
  'reviewing_diff',
  'paused',
  'recovering',
  'completed',
  'failed',
  'cancelled',
] as const;

export type TaskState = (typeof TASK_STATES)[number];

export const TERMINAL_TASK_STATES = ['completed', 'failed', 'cancelled'] as const;
export type TerminalTaskState = (typeof TERMINAL_TASK_STATES)[number];

export function isTerminalState(state: TaskState): state is TerminalTaskState {
  return (TERMINAL_TASK_STATES as readonly string[]).includes(state);
}

export const SESSION_STATES = ['created', 'active', 'idle', 'archived', 'deleted'] as const;
export type SessionState = (typeof SESSION_STATES)[number];

export const TOOL_RISKS = ['R0', 'R1', 'R2', 'R3'] as const;
export type ToolRisk = (typeof TOOL_RISKS)[number];

export const TOOL_STATUSES = [
  'ok',
  'error',
  'denied',
  'timeout',
  'cancelled',
  'not_executed',
  'unknown_outcome',
] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];

export const TOOL_CONCURRENCY = [
  'parallel',
  'per_file',
  'per_session',
  'per_task',
  'exclusive',
] as const;
export type ToolConcurrency = (typeof TOOL_CONCURRENCY)[number];
export type ExecutionMode = 'parallel' | 'sequential' | 'exclusive';

/** 任务记录：状态机操作的最小载体，持久化由主进程负责 */
export interface TaskRecord {
  readonly taskId: string;
  readonly sessionId: string;
  readonly mode: 'ide' | 'solo';
  readonly state: TaskState;
  readonly planId: string | null;
  readonly approvedPlanId: string | null;
  readonly currentStepId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PlanStep {
  readonly stepId: string;
  readonly intent: string;
  readonly tools: readonly string[];
  readonly targets: readonly string[];
  readonly risk: ToolRisk;
  readonly acceptance: string;
}

export interface TaskPlan {
  readonly planId: string;
  readonly taskId: string;
  readonly version: number;
  readonly goal: string;
  readonly steps: readonly PlanStep[];
  // ADR-029：移除 approved 字段。原 `approved: boolean` 始终由代码置为 true，
  // 无法区分"真实人工批准"与"内部常量"，审计含义为虚假权威声明。
  // 写盘安全仍由 per-tool 令牌路径保证；计划本身是内部执行顺序，不是授权凭证。
}

export interface ToolArtifact {
  readonly kind: 'diff' | 'file' | 'log' | 'screenshot' | 'trace';
  readonly ref: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface ToolError {
  /** 必须是契约注册表中的码，禁止运行时自造未登记错误码 */
  readonly code: ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: Record<string, string | number | boolean>;
}

export interface ToolMetrics {
  readonly durationMs: number;
  readonly bytesIn: number;
  readonly bytesOut: number;
  readonly queueMs: number;
}

export interface ToolResult {
  readonly callId: string;
  readonly status: ToolStatus;
  readonly settledBy: 'executed' | 'synthesized';
  readonly batchId?: string;
  readonly indexInBatch?: number;
  readonly output?: unknown;
  /** 执行层按 maxOutputBytes 截断时为 true；output 会被替换为带 preview 的明确标记 */
  readonly truncated?: boolean;
  readonly artifacts?: readonly ToolArtifact[];
  readonly diffRef?: string;
  readonly error?: ToolError;
  readonly metrics: ToolMetrics;
}

export interface ToolInvocation {
  readonly callId: string;
  readonly batchId?: string;
  readonly indexInBatch?: number;
  readonly taskId: string;
  /** 用于 per_session 屏障；缺失时退化为 taskId */
  readonly sessionId?: string;
  readonly stepId: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly argsHash: string;
  readonly approvalToken?: string;
  readonly deadlineMs: number;
  readonly traceId: string;
  readonly dryRun?: boolean;
}

export const EMPTY_METRICS: ToolMetrics = {
  durationMs: 0,
  bytesIn: 0,
  bytesOut: 0,
  queueMs: 0,
};
