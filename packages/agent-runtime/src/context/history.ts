/**
 * 模型可见历史的唯一变更入口（spec/12 §8.4 C-02/C-03）。
 * 压缩只能通过 applyReplace 一次性遮蔽一个连续区间，禁止逐条删除。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import { estimateMessageTokens } from './tokens.js';
import {
  renderSummary,
  type ContextMessage,
  type ReplacePayload,
  type SummaryRecord,
} from './types.js';

function sameSet(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const set = new Set(left);
  return right.every((value) => set.has(value));
}

export function estimateHistoryTokens(messages: readonly ContextMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
}

/** 内存状态快照：供压缩事务在写日志失败时回滚，防止「内存已压缩、磁盘无事件」 */
export interface HistorySnapshot {
  readonly shadowed: readonly number[];
  readonly records: readonly (readonly [string, SummaryRecord])[];
  readonly applied: readonly string[];
}

export class ConversationHistory {
  private readonly messages: readonly ContextMessage[];
  private readonly shadowed = new Set<number>();
  private readonly records = new Map<string, SummaryRecord>();
  private readonly applied = new Set<string>();

  constructor(messages: readonly ContextMessage[]) {
    this.messages = [...messages];
  }

  get maxSeq(): number {
    return this.messages.reduce((max, message) => Math.max(max, message.seq), 0);
  }

  /** 当前模型可见消息：摘要消息在前，被遮蔽消息不再出现 */
  activeMessages(): readonly ContextMessage[] {
    const summaries: ContextMessage[] = [...this.records.values()]
      .sort((left, right) => left.startSeq - right.startSeq)
      .map((record) => ({
        seq: record.startSeq,
        role: 'system',
        content: `【压缩摘要】\n${renderSummary(record.summary)}`,
        pinned: true,
      }));
    return [...summaries, ...this.messages.filter((message) => !this.shadowed.has(message.seq))];
  }

  hasReplacement(transactionId: string): boolean {
    return this.applied.has(transactionId);
  }

  snapshotState(): HistorySnapshot {
    return {
      shadowed: [...this.shadowed],
      records: [...this.records.entries()],
      applied: [...this.applied],
    };
  }

  restoreState(snapshot: HistorySnapshot): void {
    this.shadowed.clear();
    for (const seq of snapshot.shadowed) {
      this.shadowed.add(seq);
    }
    this.records.clear();
    for (const [transactionId, record] of snapshot.records) {
      this.records.set(transactionId, record);
    }
    this.applied.clear();
    for (const transactionId of snapshot.applied) {
      this.applied.add(transactionId);
    }
  }

  recordSummary(record: SummaryRecord): void {
    if (this.records.has(record.transactionId)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'summary_duplicated',
        transactionId: record.transactionId,
      });
    }
    this.records.set(record.transactionId, record);
  }

  /** 单点提交：校验 shadowedSeqs 与区间内活动消息完全一致（C-03） */
  applyReplace(payload: ReplacePayload): void {
    if (this.applied.has(payload.transactionId)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'replace_duplicated',
        transactionId: payload.transactionId,
      });
    }
    const record = this.records.get(payload.transactionId);
    if (record === undefined || record.summaryRef !== payload.summaryRef) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'summary_missing',
        transactionId: payload.transactionId,
      });
    }
    const expected = this.messages
      .filter((message) => message.seq >= payload.startSeq && message.seq <= payload.endSeq)
      .map((message) => message.seq);
    if (!sameSet(expected, payload.shadowedSeqs)) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'shadowed_mismatch',
        transactionId: payload.transactionId,
      });
    }
    for (const seq of payload.shadowedSeqs) {
      this.shadowed.add(seq);
    }
    this.applied.add(payload.transactionId);
  }
}
