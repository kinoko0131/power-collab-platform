/**
 * 压缩事务（spec/12 §8.4–§8.6）。
 *
 * 压缩不是「删几条消息」，而是带锁的日志事务：
 * started → summary → context.replace（唯一模型可见变更）→ finished，失败则 aborted。
 * 恢复规则保证 C-01 配对完整、C-02 单点提交、C-03 序号可复盘、C-04 无孤儿摘要、C-05 失败不落盘、C-06 锁互斥。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import type { EventJournal } from '../events/journal.js';
import type { AgentEvent, AgentEventType, EventVisibility } from '../events/types.js';
import { estimateHistoryTokens, ConversationHistory } from './history.js';
import { selectCompactionRange, type CompactionRange } from './pairing.js';
import { estimateMessageTokens } from './tokens.js';
import {
  isConversationSummary,
  type ContextMessage,
  type ConversationSummary,
  type ReplacePayload,
  type SummaryRecord,
  type TokenBudget,
} from './types.js';

const DEFAULT_SUMMARY_TIMEOUT_MS = 30_000;

export interface SummaryGeneratorInput {
  readonly messages: readonly ContextMessage[];
  readonly startSeq: number;
  readonly endSeq: number;
  readonly reason: string;
}

export type SummaryGenerator = (input: SummaryGeneratorInput) => Promise<ConversationSummary>;

export interface CompactionEngineOptions {
  readonly journal: EventJournal;
  readonly taskId: string;
  readonly sessionId: string;
  readonly history: ConversationHistory;
  readonly generateSummary: SummaryGenerator;
  readonly now?: () => number;
  readonly summaryTimeoutMs?: number;
}

export interface CompactionBeginInput {
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly reason: string;
}

export interface CompactionHandle {
  readonly transactionId: string;
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly reason: string;
  readonly startedAt: number;
}

export interface CompactionCommit {
  readonly replace: ReplacePayload;
  readonly toTokens: number;
  readonly droppedCount: number;
}

export interface RecoveryAction {
  readonly transactionId: string;
  readonly action: 'finished' | 'aborted';
  readonly reason: string;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new AgentRuntimeError('ASTER-MODEL-CONTEXT', { reason: 'summary_timeout', timeoutMs }),
      );
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }) as Promise<T>;
}

export class CompactionEngine {
  private readonly options: CompactionEngineOptions;
  private readonly locks = new Set<string>();
  private readonly handles = new Map<string, CompactionHandle>();
  private counter = 0;

  constructor(options: CompactionEngineOptions) {
    this.options = options;
  }

  /** 开始事务：先抢会话级锁，再写 started（C-06、C-04 前半段） */
  begin(input: CompactionBeginInput): CompactionHandle {
    if (this.locks.has(this.options.sessionId)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'compaction_locked',
        sessionId: this.options.sessionId,
      });
    }
    if (input.fromSeq > input.toSeq) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'compaction_range_invalid' });
    }
    const inRange = this.options.history
      .activeMessages()
      .filter((message) => message.seq >= input.fromSeq && message.seq <= input.toSeq);
    if (inRange.length === 0) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'compaction_range_empty' });
    }
    const startedAt = (this.options.now ?? Date.now)();
    this.counter += 1;
    const transactionId = `cmp_${startedAt.toString(36)}_${this.counter}`;
    const handle: CompactionHandle = {
      transactionId,
      fromSeq: input.fromSeq,
      toSeq: input.toSeq,
      reason: input.reason,
      startedAt,
    };
    this.locks.add(this.options.sessionId);
    this.handles.set(transactionId, handle);
    this.append('context.compaction_started', {
      transactionId,
      fromSeq: input.fromSeq,
      toSeq: input.toSeq,
      reason: input.reason,
    });
    return handle;
  }

  /** 生成摘要：非法或超时统一转为 ASTER-MODEL-CONTEXT，由调用方 abort */
  async summarize(handle: CompactionHandle): Promise<ConversationSummary> {
    const messages = this.options.history
      .activeMessages()
      .filter((message) => message.seq >= handle.fromSeq && message.seq <= handle.toSeq);
    const timeoutMs = this.options.summaryTimeoutMs ?? DEFAULT_SUMMARY_TIMEOUT_MS;
    const summary = await withTimeout(
      this.options.generateSummary({
        messages,
        startSeq: handle.fromSeq,
        endSeq: handle.toSeq,
        reason: handle.reason,
      }),
      timeoutMs,
    );
    if (!isConversationSummary(summary)) {
      throw new AgentRuntimeError('ASTER-MODEL-CONTEXT', {
        reason: 'summary_invalid',
        transactionId: handle.transactionId,
      });
    }
    return summary;
  }

  /** 提交：summary → context.replace → finished（顺序不可颠倒） */
  commit(handle: CompactionHandle, summary: ConversationSummary): CompactionCommit {
    const tx = handle.transactionId;
    const summaryRef = `summary_${tx}`;
    // 先按当前活动历史取区间序号，再登记摘要，避免摘要消息自身混入 shadowedSeqs
    const shadowedSeqs = this.options.history
      .activeMessages()
      .filter((message) => message.seq >= handle.fromSeq && message.seq <= handle.toSeq)
      .map((message) => message.seq);
    const record: SummaryRecord = {
      transactionId: tx,
      summaryRef,
      summary,
      startSeq: handle.fromSeq,
      endSeq: handle.toSeq,
    };
    this.options.history.recordSummary(record);
    this.append('context.compaction_summary', { transactionId: tx, summaryRef, summary });
    const replace: ReplacePayload = {
      transactionId: tx,
      startSeq: handle.fromSeq,
      endSeq: handle.toSeq,
      shadowedSeqs,
      summaryRef,
    };
    this.append('context.replace', { ...replace }, 'ui');
    this.options.history.applyReplace(replace);
    const toTokens = estimateHistoryTokens(this.options.history.activeMessages());
    this.append('context.compaction_finished', {
      transactionId: tx,
      toTokens,
      shadowedSeqs,
      droppedCount: shadowedSeqs.length,
    });
    this.release(tx);
    return { replace, toTokens, droppedCount: shadowedSeqs.length };
  }

  /** 完整事务：生成摘要失败/非法时 abort 并抛错，绝不让半压缩状态生效（C-05） */
  async compact(input: CompactionBeginInput): Promise<CompactionCommit> {
    const handle = this.begin(input);
    try {
      const summary = await this.summarize(handle);
      return this.commit(handle, summary);
    } catch (error) {
      this.abort(handle, error instanceof Error ? 'summary_failed' : 'unknown');
      throw error;
    }
  }

  abort(handle: CompactionHandle, reason: string): void {
    if (!this.handles.has(handle.transactionId)) {
      return;
    }
    this.append('context.compaction_aborted', { transactionId: handle.transactionId, reason });
    this.release(handle.transactionId);
  }

  private release(transactionId: string): void {
    this.handles.delete(transactionId);
    this.locks.delete(this.options.sessionId);
  }

  /** 统一出口：所有压缩事件都绑定 taskId 与内部可见性，避免事件散落 */
  private append(
    type: AgentEventType,
    payload: Readonly<Record<string, unknown>>,
    visibility: EventVisibility = 'internal',
  ): void {
    this.options.journal.append({ taskId: this.options.taskId, type, payload, visibility });
  }

  /**
   * 崩溃对账（spec/12 §8.5 恢复规则 1–4）：
   * 有 started 无终态 → 释放锁并按摘要/replace 状态补齐终态，不重复压缩同一区间。
   */
  recover(): readonly RecoveryAction[] {
    this.locks.clear();
    this.handles.clear();
    const events = this.options.journal.replay(this.options.taskId);
    const actions: RecoveryAction[] = [];
    for (const started of events.filter((event) => event.type === 'context.compaction_started')) {
      const transactionId = payloadString(started.payload, 'transactionId');
      if (transactionId === null) {
        continue;
      }
      const related = events.filter(
        (event) => payloadString(event.payload, 'transactionId') === transactionId,
      );
      if (
        related.some(
          (event) =>
            event.type === 'context.compaction_aborted' ||
            event.type === 'context.compaction_finished',
        )
      ) {
        continue;
      }
      const action = this.reconcile(transactionId, related);
      if (action !== null) {
        actions.push(action);
      }
    }
    return actions;
  }

  private reconcile(transactionId: string, related: readonly AgentEvent[]): RecoveryAction | null {
    const replaceEvent = related.find((event) => event.type === 'context.replace');
    if (replaceEvent === undefined) {
      const reason = related.some((event) => event.type === 'context.compaction_summary')
        ? 'summary_not_applied'
        : 'crashed';
      this.appendAborted(transactionId, reason);
      return { transactionId, action: 'aborted', reason };
    }
    const payload = toReplacePayload(replaceEvent.payload);
    if (payload === null || payload.endSeq > this.options.history.maxSeq) {
      this.appendAborted(transactionId, 'range_mismatch');
      return { transactionId, action: 'aborted', reason: 'range_mismatch' };
    }
    if (!this.options.history.hasReplacement(transactionId)) {
      const summaryEvent = related.find((event) => event.type === 'context.compaction_summary');
      const summary = summaryEvent === undefined ? undefined : summaryEvent.payload['summary'];
      if (!isConversationSummary(summary)) {
        this.appendAborted(transactionId, 'summary_corrupt');
        return { transactionId, action: 'aborted', reason: 'summary_corrupt' };
      }
      this.options.history.recordSummary({
        transactionId,
        summaryRef: payload.summaryRef,
        summary,
        startSeq: payload.startSeq,
        endSeq: payload.endSeq,
      });
      this.options.history.applyReplace(payload);
    }
    const toTokens = estimateHistoryTokens(this.options.history.activeMessages());
    this.append('context.compaction_finished', {
      transactionId,
      toTokens,
      shadowedSeqs: payload.shadowedSeqs,
      droppedCount: payload.shadowedSeqs.length,
    });
    return { transactionId, action: 'finished', reason: 'filled_missing_finish' };
  }

  private appendAborted(transactionId: string, reason: string): void {
    this.append('context.compaction_aborted', { transactionId, reason });
  }
}

function payloadString(payload: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = payload[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function toReplacePayload(payload: Readonly<Record<string, unknown>>): ReplacePayload | null {
  const transactionId = payloadString(payload, 'transactionId');
  const summaryRef = payloadString(payload, 'summaryRef');
  const startSeq = payload['startSeq'];
  const endSeq = payload['endSeq'];
  const shadowedSeqs = payload['shadowedSeqs'];
  if (
    transactionId === null ||
    summaryRef === null ||
    typeof startSeq !== 'number' ||
    typeof endSeq !== 'number' ||
    !Array.isArray(shadowedSeqs) ||
    !shadowedSeqs.every((seq) => typeof seq === 'number')
  ) {
    return null;
  }
  return { transactionId, summaryRef, startSeq, endSeq, shadowedSeqs: shadowedSeqs as number[] };
}

/** 依据预算选择压缩区间；返回 null 表示无需压缩 */
export function planCompaction(
  history: ConversationHistory,
  budget: TokenBudget,
  keepRecent = 8,
): CompactionRange | null {
  const messages = history.activeMessages();
  return selectCompactionRange({
    messages,
    currentTokens: estimateHistoryTokens(messages),
    targetTokens: budget.targetTokens,
    keepRecent,
    tokensOf: estimateMessageTokens,
  });
}
