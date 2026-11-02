/**
 * 并发闸门（spec/12 §9.1）：单会话 1 个活动任务，全应用 2 个（配置上限 1–4）。
 *
 * 严格 FIFO：超额任务不抢占、不插队；release 后按入队顺序自动补位。
 * 该模块只维护内存账本，持久化与重启恢复由主进程调度器负责。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';

export interface QuotaLimits {
  readonly maxPerApp?: number;
  readonly maxPerSession?: number;
}

export interface QuotaRequest {
  readonly taskId: string;
  readonly sessionId: string;
}

export interface QuotaDecision {
  readonly status: 'granted' | 'queued';
  /** 排队名次从 1 开始；granted 时为 0 */
  readonly position: number;
  /** queued 时附带的规范错误码，供调用方上报；granted 为 null */
  readonly reasonCode: 'ASTER-TASK-QUOTA-EXCEEDED' | null;
}

const MIN_LIMIT = 1;
const MAX_LIMIT = 4;

function assertLimit(name: string, value: number): void {
  if (!Number.isInteger(value) || value < MIN_LIMIT || value > MAX_LIMIT) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: `invalid_${name}`, value });
  }
}

export class TaskQuotaGate {
  private readonly maxPerApp: number;
  private readonly maxPerSession: number;
  private readonly active = new Map<string, string>();
  private readonly queue: QuotaRequest[] = [];

  constructor(limits: QuotaLimits = {}) {
    const maxPerApp = limits.maxPerApp ?? 2;
    const maxPerSession = limits.maxPerSession ?? 1;
    assertLimit('max_per_app', maxPerApp);
    assertLimit('max_per_session', maxPerSession);
    this.maxPerApp = maxPerApp;
    this.maxPerSession = maxPerSession;
  }

  /**
   * fail-closed：名额不足直接抛 ASTER-TASK-QUOTA-EXCEEDED，绝不返回 queued 静默吞掉。
   * 需要排队语义的调用方必须显式使用 enqueue。
   */
  request(taskId: string, sessionId: string): QuotaDecision {
    this.assertNotRequested(taskId);
    if (this.canGrant(sessionId)) {
      this.active.set(taskId, sessionId);
      return { status: 'granted', position: 0, reasonCode: null };
    }
    throw new AgentRuntimeError('ASTER-TASK-QUOTA-EXCEEDED', {
      reason: this.active.size >= this.maxPerApp ? 'app_limit' : 'session_limit',
      taskId,
      sessionId,
      active: this.active.size,
      maxPerApp: this.maxPerApp,
      sessionActive: this.sessionActiveCount(sessionId),
      maxPerSession: this.maxPerSession,
    });
  }

  /** 显式 FIFO 排队：调用方主动选择等待时使用，返回排位并携带规范错误码 */
  enqueue(taskId: string, sessionId: string): QuotaDecision {
    this.assertNotRequested(taskId);
    if (this.canGrant(sessionId)) {
      this.active.set(taskId, sessionId);
      return { status: 'granted', position: 0, reasonCode: null };
    }
    this.queue.push({ taskId, sessionId });
    return {
      status: 'queued',
      position: this.queue.length,
      reasonCode: 'ASTER-TASK-QUOTA-EXCEEDED',
    };
  }

  /** 释放名额并返回本次被提升的任务（可能为空数组） */
  release(taskId: string): readonly QuotaRequest[] {
    if (!this.active.has(taskId)) {
      throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
        reason: 'task_not_active',
        taskId,
      });
    }
    this.active.delete(taskId);
    return this.drain();
  }

  /** 取消排队：只对尚未获得名额的任务有效 */
  dequeue(taskId: string): boolean {
    const index = this.queue.findIndex((item) => item.taskId === taskId);
    if (index < 0) {
      return false;
    }
    this.queue.splice(index, 1);
    return true;
  }

  activeCount(): number {
    return this.active.size;
  }

  sessionActiveCount(sessionId: string): number {
    let count = 0;
    for (const value of this.active.values()) {
      if (value === sessionId) {
        count += 1;
      }
    }
    return count;
  }

  queuedTaskIds(): readonly string[] {
    return this.queue.map((item) => item.taskId);
  }

  private assertNotRequested(taskId: string): void {
    if (this.active.has(taskId) || this.queue.some((item) => item.taskId === taskId)) {
      throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
        reason: 'task_already_requested',
        taskId,
      });
    }
  }

  private canGrant(sessionId: string): boolean {
    return (
      this.active.size < this.maxPerApp && this.sessionActiveCount(sessionId) < this.maxPerSession
    );
  }

  /** FIFO 补位：只提升队首可放行的任务；被会话上限挡住的队首保持原位，不倒序 */
  private drain(): readonly QuotaRequest[] {
    const granted: QuotaRequest[] = [];
    let index = 0;
    while (index < this.queue.length && this.active.size < this.maxPerApp) {
      const candidate = this.queue[index];
      if (candidate === undefined) {
        break;
      }
      if (this.sessionActiveCount(candidate.sessionId) >= this.maxPerSession) {
        index += 1;
        continue;
      }
      this.queue.splice(index, 1);
      this.active.set(candidate.taskId, candidate.sessionId);
      granted.push(candidate);
    }
    return granted;
  }
}
