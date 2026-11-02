/**
 * 工具配对完整性（spec/12 §8.4 C-01）。
 * 一个 assistant 的 tool_calls 与其全部 tool_result 必须同进同出：
 * 压缩区间、上下文裁剪都只能在「组」的边界上切。
 *
 * 作者：Sam（@sam）
 */
import type { ContextMessage, ToolResultChunk } from './types.js';

export interface MessageGroup {
  messages: ContextMessage[];
  callIds: readonly string[];
  startSeq: number;
  endSeq: number;
}

/**
 * 将消息切成不可再分的配对组：
 * - 带 tool_calls 的 assistant 与其后续 tool 消息成组；
 * - 找不到调用方的 tool 消息自成一組（孤儿组，交由调用方判定是否异常）。
 */
export function groupConversation(messages: readonly ContextMessage[]): MessageGroup[] {
  const groups: MessageGroup[] = [];
  let openIndex = -1;
  for (const message of messages) {
    const callIds = message.toolCalls?.map((call) => call.callId) ?? [];
    const open = openIndex >= 0 ? groups[openIndex] : undefined;
    const belongsToOpen =
      open !== undefined &&
      message.role === 'tool' &&
      message.toolCallId !== undefined &&
      open.callIds.includes(message.toolCallId);
    if (belongsToOpen && open !== undefined) {
      open.messages.push(message);
      open.endSeq = message.seq;
      continue;
    }
    groups.push({ messages: [message], callIds, startSeq: message.seq, endSeq: message.seq });
    openIndex = callIds.length > 0 ? groups.length - 1 : -1;
  }
  return groups;
}

export interface PairingReport {
  readonly missingCalls: readonly string[];
  readonly orphanResults: readonly string[];
  readonly duplicateResults: readonly string[];
  readonly duplicateCalls: readonly string[];
  readonly intact: boolean;
}

/** 配对闭合检查：每个 tool_call 恰好一个 ToolResult，且不存在无主结果 */
export function pairingReport(
  messages: readonly ContextMessage[],
  results: readonly ToolResultChunk[],
): PairingReport {
  const calls = messages.flatMap((message) => message.toolCalls?.map((call) => call.callId) ?? []);
  const callSet = new Set(calls);
  const resultIds = results.map((result) => result.callId);
  const resultSet = new Set(resultIds);
  const missingCalls = [...callSet].filter((callId) => !resultSet.has(callId));
  const orphanResults = [...resultSet].filter((callId) => !callSet.has(callId));
  const duplicateResults = duplicatesOf(resultIds);
  const duplicateCalls = duplicatesOf(calls);
  return {
    missingCalls,
    orphanResults,
    duplicateResults,
    duplicateCalls,
    intact:
      missingCalls.length === 0 &&
      orphanResults.length === 0 &&
      duplicateResults.length === 0 &&
      duplicateCalls.length === 0,
  };
}

function duplicatesOf(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      duplicates.add(value);
    }
    seen.add(value);
  }
  return [...duplicates];
}

export interface CompactionRange {
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly shadowedSeqs: readonly number[];
  readonly freedTokens: number;
}

export interface RangeSelectionInput {
  readonly messages: readonly ContextMessage[];
  readonly currentTokens: number;
  readonly targetTokens: number;
  /** 最近 N 条消息永不被压缩（spec/12 §8.4-3 的最近 8 条） */
  readonly keepRecent?: number;
  readonly tokensOf: (message: ContextMessage) => number;
}

/**
 * 从最旧消息向后选压缩区间：
 * - 只按整组切，绝不把 tool_calls 与 tool_result 拆到区间内外；
 * - pinned 组与最近 N 条消息所在组受保护；
 * - 一旦遇到受保护组即停止，保证区间连续。
 */
export function selectCompactionRange(input: RangeSelectionInput): CompactionRange | null {
  const need = input.currentTokens - input.targetTokens;
  if (need <= 0) {
    return null;
  }
  const groups = groupConversation(input.messages);
  const keepRecent = input.keepRecent ?? 8;
  const tailSeqs = new Set(
    input.messages.slice(Math.max(0, input.messages.length - keepRecent)).map((m) => m.seq),
  );
  let fromSeq: number | null = null;
  let toSeq = 0;
  let freedTokens = 0;
  const shadowedSeqs: number[] = [];
  for (const group of groups) {
    const isProtected =
      group.messages.some((message) => message.pinned === true) ||
      group.messages.some((message) => tailSeqs.has(message.seq));
    if (isProtected) {
      break;
    }
    if (fromSeq === null) {
      fromSeq = group.startSeq;
    }
    toSeq = group.endSeq;
    for (const message of group.messages) {
      shadowedSeqs.push(message.seq);
      freedTokens += input.tokensOf(message);
    }
    if (freedTokens >= need) {
      break;
    }
  }
  if (fromSeq === null || shadowedSeqs.length === 0) {
    return null;
  }
  return { fromSeq, toSeq, shadowedSeqs, freedTokens };
}
