/**
 * Agent 进程监督器（M0-T04）。
 * 职责：拉起 utility 进程、心跳巡检、崩溃重启、请求往返与优雅停止。
 * 刻意不依赖 electron，进程创建通过 AgentProcessHandle 注入，便于用假时钟单测。
 *
 * 作者：Sam（@sam）
 */
import {
  AGENT_PROTOCOL_VERSION,
  AgentPingResultSchema,
  WorkerToMainMessageSchema,
  createAppError,
  createTraceId,
  type AgentPingResult,
  type AppError,
  type ErrorCode,
  type WorkerRequest,
  type WorkerResponse,
} from '@aster/contracts';
import type { Logger } from './logger.js';

export type AgentState = 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped';

export interface AgentSnapshot {
  readonly state: AgentState;
  readonly restarts: number;
  readonly lastHeartbeatAt: number | null;
  readonly pid: number | null;
}

/** 主进程可操作的进程句柄；真实实现见 agent-process.ts，测试用假进程 */
export interface AgentProcessHandle {
  readonly pid: number;
  postMessage(message: unknown): void;
  onMessage(callback: (message: unknown) => void): void;
  onExit(callback: (code: number | null) => void): void;
  kill(): void;
}

/** 时钟抽象：所有延迟与超时都必须走这里，禁止直接调用全局定时器 */
export interface Scheduler {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface AgentSupervisorOptions {
  readonly spawn: () => AgentProcessHandle;
  readonly logger: Logger;
  readonly scheduler?: Scheduler;
  readonly maxRestarts?: number;
  readonly restartWindowMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly heartbeatTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly restartDelayMs?: number;
  readonly gracefulKillMs?: number;
}

const DEFAULT_MAX_RESTARTS = 5;
const DEFAULT_RESTART_WINDOW_MS = 60_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 5_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 3_000;
const DEFAULT_RESTART_DELAY_MS = 200;
const DEFAULT_GRACEFUL_KILL_MS = 500;

interface PendingRequest {
  readonly request: WorkerRequest;
  readonly resolve: (result: AgentPingResult) => void;
  readonly reject: (error: AppError) => void;
  readonly signal: AbortSignal | undefined;
  timer: unknown;
  onAbort: (() => void) | undefined;
  settled: boolean;
}

function createDefaultScheduler(): Scheduler {
  // 句柄在此适配层还原为 Node 定时器；注入替身可返回任意值
  const toNodeTimer = (handle: unknown): NodeJS.Timeout => handle as NodeJS.Timeout;
  return {
    now: (): number => Date.now(),
    setTimeout: (callback, ms): unknown => setTimeout(callback, ms),
    clearTimeout: (handle): void => clearTimeout(toNodeTimer(handle)),
    setInterval: (callback, ms): unknown => setInterval(callback, ms),
    clearInterval: (handle): void => clearInterval(toNodeTimer(handle)),
  };
}

export class AgentSupervisor {
  private readonly logger: Logger;
  private readonly scheduler: Scheduler;
  private state: AgentState = 'stopped';
  private process: AgentProcessHandle | null = null;
  /** 累计重启次数（跨窗口不清零），供 snapshot().restarts 展示 */
  private restarts = 0;
  /** 重启窗口内的发生时间，用于限制「60s 内最多 5 次」 */
  private restartTimes: number[] = [];
  private lastHeartbeatAt: number | null = null;
  private heartbeatTimeoutReported = false;
  private heartbeatTimer: unknown = null;
  private restartTimer: unknown = null;
  private stopKillTimer: unknown = null;
  private stopPromise: Promise<void> | null = null;
  private stopResolver: (() => void) | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly seqByTask = new Map<string, number>();
  constructor(private readonly options: AgentSupervisorOptions) {
    this.logger = options.logger;
    this.scheduler = options.scheduler ?? createDefaultScheduler();
  }
  start(): void {
    if (this.process !== null) return;
    this.state = 'starting';
    this.startHeartbeatMonitor();
    this.spawnAgentProcess();
  }
  async request(
    method: 'ping',
    options: { readonly traceId: string; readonly taskId: string; readonly signal?: AbortSignal },
  ): Promise<AgentPingResult> {
    const { traceId, taskId, signal } = options;
    const handle = this.process;
    if (handle === null || this.state !== 'ready') {
      // 进程不可用时快速失败，避免调用方等到请求超时
      return Promise.reject(
        createAppError('ASTER-AGENT-UNAVAILABLE', traceId, { agentState: this.state }),
      );
    }
    // INV-10：同一任务 seq 严格 +1。
    // 只在投递成功后推进序号：投递失败或已取消时消息未送达 worker，
    // 若仍占用序号，worker 的期望值会永久落后，该任务后续请求全部被判 SEQ-INVALID。
    const seq = (this.seqByTask.get(taskId) ?? 0) + 1;
    const request: WorkerRequest = {
      kind: 'request',
      v: AGENT_PROTOCOL_VERSION,
      id: createTraceId(this.scheduler.now()),
      seq,
      traceId,
      taskId,
      method,
      payload: {},
    };
    return new Promise<AgentPingResult>((resolve, reject) => {
      const pending: PendingRequest = {
        request,
        resolve,
        reject,
        signal,
        timer: null,
        onAbort: undefined,
        settled: false,
      };
      // 已取消的请求直接拒绝，不再占用进程与计时器
      if (signal?.aborted === true) {
        reject(createAppError('ASTER-CANCELLED', traceId));
        return;
      }
      if (signal !== undefined) {
        pending.onAbort = (): void => {
          this.settlePending(pending, { error: createAppError('ASTER-CANCELLED', traceId) });
        };
        signal.addEventListener('abort', pending.onAbort, { once: true });
      }
      this.pending.set(request.id, pending);
      pending.timer = this.scheduler.setTimeout((): void => {
        this.settlePending(pending, {
          error: createAppError('ASTER-TIMEOUT', traceId, { seq, method }),
        });
      }, this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
      try {
        handle.postMessage(request);
        // 投递成功才占用该序号，保证主进程与 worker 的期望值同步
        this.seqByTask.set(taskId, seq);
      } catch {
        this.settlePending(pending, {
          error: createAppError('ASTER-AGENT-UNAVAILABLE', traceId, { agentState: this.state }),
        });
      }
    });
  }
  async stop(): Promise<void> {
    if (this.stopPromise !== null) return this.stopPromise;
    this.state = 'stopped';
    this.clearHeartbeatMonitor();
    this.clearRestartTimer();
    this.rejectAllPending('ASTER-AGENT-UNAVAILABLE');
    const handle = this.process;
    if (handle === null) {
      this.stopPromise = Promise.resolve();
      return this.stopPromise;
    }
    this.stopPromise = new Promise<void>((resolve) => {
      const settle = (): void => {
        if (this.stopKillTimer !== null) {
          this.scheduler.clearTimeout(this.stopKillTimer);
          this.stopKillTimer = null;
        }
        this.stopResolver = null;
        resolve();
      };
      this.stopResolver = settle;
      // 先挂超时兜底再发 shutdown，避免进程同步退出时留下未清理的定时器
      this.stopKillTimer = this.scheduler.setTimeout(() => {
        try {
          handle.kill();
        } catch {
          this.logger.warn('agent.kill_failed', { reason: 'kill-failed' });
        }
        settle();
      }, this.options.gracefulKillMs ?? DEFAULT_GRACEFUL_KILL_MS);
      try {
        handle.postMessage({ kind: 'shutdown', v: AGENT_PROTOCOL_VERSION, reason: 'app-quit' });
      } catch {
        this.logger.warn('agent.stop.post_failed', { reason: 'post-failed' });
      }
    });
    return this.stopPromise;
  }
  snapshot(): AgentSnapshot {
    const { state, restarts, lastHeartbeatAt } = this;
    return { state, restarts, lastHeartbeatAt, pid: this.process?.pid ?? null };
  }
  private spawnAgentProcess(): void {
    this.restartTimer = null;
    let handle: AgentProcessHandle;
    try {
      handle = this.options.spawn();
    } catch {
      this.state = 'failed';
      this.clearHeartbeatMonitor();
      this.logger.error('agent.spawn_failed', { reason: 'spawn-failed', agentState: this.state });
      return;
    }
    this.process = handle;
    this.state = 'starting';
    this.heartbeatTimeoutReported = false;
    // 新进程 seq 表为空；监督器同步清零，否则重启后必然触发 SEQ-INVALID。
    // 跨重启的任务级 seq 连续性属于 M3 的 journal 恢复范围，不在 M0 骨架内。
    this.seqByTask.clear();
    handle.onMessage((message) => {
      this.handleWorkerMessage(message);
    });
    handle.onExit((code) => {
      this.handleExit(code);
    });
    this.logger.info('agent.spawn', { pid: handle.pid, agentState: this.state });
  }
  private handleWorkerMessage(raw: unknown): void {
    const parsed = WorkerToMainMessageSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('agent.message_invalid', { reason: 'invalid-message' });
      return;
    }
    const message = parsed.data;
    switch (message.kind) {
      case 'ready':
        this.state = 'ready';
        this.lastHeartbeatAt = this.scheduler.now();
        this.logger.info('agent.ready', { pid: message.pid, agentState: this.state });
        return;
      case 'heartbeat':
        // 心跳只更新活动时间，不作为状态迁移依据
        this.lastHeartbeatAt = this.scheduler.now();
        this.logger.debug('agent.heartbeat', { pid: message.pid });
        return;
      case 'bye':
        this.logger.info('agent.bye', { pid: message.pid });
        return;
      case 'response':
        this.handleResponse(message);
        return;
      default:
        throw new Error(`unexpected worker message: ${String(message)}`);
    }
  }
  private handleResponse(response: WorkerResponse): void {
    const pending = this.pending.get(response.id);
    // 四个关联字段全部匹配才认领，防止迟到/串台响应污染其他请求
    const matched =
      pending !== undefined &&
      pending.request.seq === response.seq &&
      pending.request.traceId === response.traceId &&
      pending.request.taskId === response.taskId;
    if (!matched) {
      this.logger.warn('agent.response_unmatched', { reason: 'response-mismatch' });
      return;
    }
    const result = AgentPingResultSchema.safeParse(response.result);
    if (!response.ok || !result.success) {
      this.settlePending(pending, {
        error: response.error ?? createAppError('ASTER-INTERNAL', pending.request.traceId),
      });
      return;
    }
    this.settlePending(pending, { result: result.data });
  }
  private handleExit(code: number | null): void {
    const pid = this.process?.pid ?? null;
    this.process = null;
    this.heartbeatTimeoutReported = false;
    this.rejectAllPending('ASTER-AGENT-UNAVAILABLE');
    if (this.state === 'stopped') {
      this.logger.info('agent.exit', { pid: pid ?? -1, reason: 'stopped', count: code ?? -1 });
      this.stopResolver?.();
      return;
    }
    if (this.state === 'failed') return;
    const now = this.scheduler.now();
    // 只统计窗口内的重启；窗口外的历史失败不计入熔断，避免长期运行被旧故障拖垮
    const windowMs = this.options.restartWindowMs ?? DEFAULT_RESTART_WINDOW_MS;
    this.restartTimes = this.restartTimes.filter((at) => now - at < windowMs);
    if (this.restartTimes.length >= (this.options.maxRestarts ?? DEFAULT_MAX_RESTARTS)) {
      this.state = 'failed';
      this.clearHeartbeatMonitor();
      this.logger.error('agent.restart_limit', {
        restarts: this.restarts,
        reason: 'restart-limit',
        code: 'ASTER-AGENT-UNAVAILABLE',
      });
      return;
    }
    this.restartTimes.push(now);
    this.restarts += 1;
    this.state = 'restarting';
    this.logger.warn('agent.restart', {
      restarts: this.restarts,
      reason: 'process-exit',
      code: 'ASTER-AGENT-UNAVAILABLE',
      pid: pid ?? -1,
    });
    this.restartTimer = this.scheduler.setTimeout(
      (): void => this.spawnAgentProcess(),
      this.options.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS,
    );
  }
  private startHeartbeatMonitor(): void {
    if (this.heartbeatTimer === null) {
      this.heartbeatTimer = this.scheduler.setInterval(
        (): void => this.checkHeartbeat(),
        this.options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
      );
    }
  }
  private checkHeartbeat(): void {
    if (this.state !== 'ready' || this.lastHeartbeatAt === null || this.heartbeatTimeoutReported) {
      return;
    }
    const elapsed = this.scheduler.now() - this.lastHeartbeatAt;
    if (elapsed <= (this.options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS)) return;
    this.heartbeatTimeoutReported = true;
    this.logger.warn('agent.heartbeat_timeout', {
      reason: 'heartbeat-timeout',
      durationMs: elapsed,
      pid: this.process?.pid ?? -1,
    });
    // 杀进程后由 exit 回调统一走重启流程，避免这里直接改状态造成双路径
    try {
      this.process?.kill();
    } catch {
      this.logger.warn('agent.kill_failed', { reason: 'kill-failed' });
    }
  }
  private clearHeartbeatMonitor(): void {
    if (this.heartbeatTimer === null) return;
    this.scheduler.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
  private clearRestartTimer(): void {
    if (this.restartTimer === null) return;
    this.scheduler.clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }
  private settlePending(
    pending: PendingRequest,
    outcome: { result: AgentPingResult } | { error: AppError },
  ): void {
    if (pending.settled) return;
    pending.settled = true;
    if (pending.timer !== null) {
      this.scheduler.clearTimeout(pending.timer);
      pending.timer = null;
    }
    if (pending.signal !== undefined && pending.onAbort !== undefined) {
      pending.signal.removeEventListener('abort', pending.onAbort);
    }
    this.pending.delete(pending.request.id);
    if ('error' in outcome) {
      pending.reject(outcome.error);
      return;
    }
    pending.resolve(outcome.result);
  }
  private rejectAllPending(code: ErrorCode): void {
    for (const pending of [...this.pending.values()]) {
      this.settlePending(pending, { error: createAppError(code, pending.request.traceId) });
    }
  }
}
