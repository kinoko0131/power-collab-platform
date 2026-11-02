/**
 * 上下文分层渲染（spec/12 §8.2）。
 * 本文件只负责「把某一层裁剪成预算内文本」，预算分配与降级由 builder 决定。
 *
 * 作者：Sam（@sam）
 */
import { sha256Text } from '../fs/io.js';
import { groupConversation } from './pairing.js';
import { estimateMessageTokens, estimateTokens, sliceToTokens } from './tokens.js';
import {
  renderSummary,
  type ContentKind,
  type ContextLayerName,
  type ContextMessage,
  type ContextSection,
  type ConversationSummary,
  type ToolResultChunk,
} from './types.js';

export interface RuleEntry {
  readonly id: string;
  readonly text: string;
  /** 数值越小优先级越高 */
  readonly priority: number;
}

export interface ReferenceEntry {
  readonly ref: string;
  readonly text: string;
  readonly kind?: ContentKind;
}

export interface RetrievalChunk {
  readonly ref: string;
  readonly text: string;
  readonly score: number;
  readonly kind?: ContentKind;
}

const RECENT_FULL_RESULTS = 3;
const KEEP_RECENT_MESSAGES = 8;
const SUMMARY_SNIPPET_CHARS = 200;

function section(
  layer: ContextLayerName,
  text: string,
  tokens: number,
  truncated = false,
  dropped = 0,
): ContextSection {
  return { layer, text, tokens, truncated, dropped };
}

function tokensOfText(text: string, kind: ContentKind = 'text'): number {
  return estimateTokens(text, kind);
}

export function buildInstructionSection(input: {
  readonly instruction: string;
  readonly references?: readonly ReferenceEntry[];
}): ContextSection {
  const references = (input.references ?? [])
    .map((entry) => `@${entry.ref}\n${entry.text}`)
    .join('\n\n');
  const text = references.length > 0 ? `${input.instruction}\n\n${references}` : input.instruction;
  return section('instruction', text, tokensOfText(text));
}

export function buildSystemSection(text: string, cap: number): ContextSection {
  const clipped = sliceToTokens(text, cap);
  return section('system', clipped, tokensOfText(clipped), clipped.length < text.length);
}

export function buildRulesSection(rules: readonly RuleEntry[], cap: number): ContextSection {
  const sorted = [...rules].sort(
    (left, right) => left.priority - right.priority || left.id.localeCompare(right.id),
  );
  const lines: string[] = [];
  let tokens = 0;
  for (const rule of sorted) {
    const line = `[${rule.id}] ${rule.text}`;
    const cost = tokensOfText(line);
    if (tokens + cost > cap && lines.length > 0) {
      break;
    }
    lines.push(line);
    tokens += cost;
    if (tokens >= cap) {
      break;
    }
  }
  return section(
    'rules',
    lines.join('\n'),
    tokens,
    lines.length < sorted.length,
    sorted.length - lines.length,
  );
}

export function buildSelectionSection(selection: string | undefined, cap: number): ContextSection {
  if (selection === undefined || selection.length === 0) {
    return section('selection', '', 0);
  }
  const clipped = sliceToTokens(selection, cap);
  return section('selection', clipped, tokensOfText(clipped), clipped.length < selection.length);
}

function dedupeByHash<T extends { readonly score: number; readonly text: string }>(
  chunks: readonly T[],
): { readonly kept: readonly T[]; readonly dropped: number } {
  const best = new Map<string, T>();
  for (const chunk of chunks) {
    const hash = sha256Text(chunk.text);
    const previous = best.get(hash);
    if (previous === undefined || previous.score < chunk.score) {
      best.set(hash, chunk);
    }
  }
  const kept = [...best.values()].sort((left, right) => right.score - left.score);
  return { kept, dropped: chunks.length - kept.length };
}

export function buildRetrievalSection(
  chunks: readonly RetrievalChunk[],
  cap: number,
): ContextSection {
  if (cap <= 0 || chunks.length === 0) {
    return section('retrieval', '', 0);
  }
  const { kept, dropped } = dedupeByHash(chunks);
  const parts: string[] = [];
  let tokens = 0;
  for (const chunk of kept) {
    const text = `--- ${chunk.ref}\n${chunk.text}`;
    const cost = tokensOfText(text, chunk.kind ?? 'text');
    if (tokens + cost > cap && parts.length > 0) {
      break;
    }
    parts.push(text);
    tokens += cost;
    if (tokens >= cap) {
      break;
    }
  }
  return section(
    'retrieval',
    parts.join('\n\n'),
    tokens,
    parts.length < kept.length,
    dropped + kept.length - parts.length,
  );
}

export function buildRepoMapSection(repoMap: string | undefined, cap: number): ContextSection {
  if (repoMap === undefined || repoMap.length === 0) {
    return section('repoMap', '', 0);
  }
  const clipped = sliceToTokens(repoMap, cap);
  return section('repoMap', clipped, tokensOfText(clipped), clipped.length < repoMap.length);
}

function selectConversation(
  messages: readonly ContextMessage[],
  summary: ConversationSummary | undefined,
  cap: number,
): {
  readonly chosen: readonly ContextMessage[];
  readonly summaryText: string;
  readonly dropped: number;
} {
  const groups = groupConversation(messages);
  const tailSeqs = new Set(
    messages.slice(Math.max(0, messages.length - KEEP_RECENT_MESSAGES)).map((m) => m.seq),
  );
  const summaryText = summary === undefined ? '' : renderSummary(summary);
  let tokens = summaryText.length > 0 ? tokensOfText(summaryText) : 0;
  const chosenSeqs = new Set<number>();
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group === undefined) {
      continue;
    }
    const mandatory =
      group.messages.some((message) => message.pinned === true) ||
      group.messages.some((message) => tailSeqs.has(message.seq));
    const cost = group.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
    // 从最新消息向旧回溯：一旦预算不足即停止，避免跳跃式选中旧消息
    if (!mandatory && tokens + cost > cap) {
      break;
    }
    tokens += cost;
    for (const message of group.messages) {
      chosenSeqs.add(message.seq);
    }
  }
  const chosen = messages.filter((message) => chosenSeqs.has(message.seq));
  return { chosen, summaryText, dropped: messages.length - chosen.length };
}

export function buildConversationSection(
  messages: readonly ContextMessage[],
  summary: ConversationSummary | undefined,
  cap: number,
): ContextSection {
  const selected = selectConversation(messages, summary, cap);
  const tokens =
    selected.chosen.reduce((sum, message) => sum + estimateMessageTokens(message), 0) +
    (selected.summaryText.length > 0 ? tokensOfText(selected.summaryText) : 0);
  return {
    layer: 'conversation',
    text: selected.summaryText,
    messages: selected.chosen,
    tokens,
    truncated: selected.dropped > 0,
    dropped: selected.dropped,
  };
}

function compactResult(result: ToolResultChunk): string {
  const summary = result.summary ?? result.content.slice(0, SUMMARY_SNIPPET_CHARS);
  const artifact = result.artifactRef === undefined ? '' : ` (artifact: ${result.artifactRef})`;
  return `[${result.tool}] ${result.status}: ${summary}${artifact}`;
}

export function buildToolResultsSection(
  results: readonly ToolResultChunk[],
  retainedCallIds: ReadonlySet<string>,
  cap: number,
): ContextSection {
  // 只为「仍在上下文中的调用」保留结果，避免制造孤儿 result
  const eligible = results.filter((result) => retainedCallIds.has(result.callId));
  const deduped = new Map<string, ToolResultChunk>();
  for (const result of eligible) {
    const hash = result.contentHash ?? sha256Text(result.content);
    const previous = deduped.get(hash);
    if (previous === undefined || previous.seq < result.seq) {
      deduped.set(hash, result);
    }
  }
  const ordered = [...deduped.values()].sort((left, right) => right.seq - left.seq);
  const parts: string[] = [];
  let tokens = 0;
  for (let index = 0; index < ordered.length; index += 1) {
    const result = ordered[index];
    if (result === undefined) {
      continue;
    }
    const text =
      index < RECENT_FULL_RESULTS
        ? `[${result.callId}] ${result.tool}\n${result.content}`
        : compactResult(result);
    const cost = tokensOfText(text);
    if (tokens + cost > cap && parts.length > 0) {
      break;
    }
    parts.push(text);
    tokens += cost;
    if (tokens >= cap) {
      break;
    }
  }
  return section(
    'toolResults',
    parts.join('\n\n'),
    tokens,
    parts.length < ordered.length,
    eligible.length - deduped.size + ordered.length - parts.length,
  );
}
