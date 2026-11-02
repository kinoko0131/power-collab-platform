/**
 * 分层上下文构建（spec/12 §8.1、§8.2）。
 *
 * 原则：
 * - 当前指令与硬规则先占位，永不为检索让路；
 * - 检索按相关性丢弃，仓库地图最后降级；
 * - 对话与工具结果只在「配对组」边界裁剪，绝不拆散 tool_calls / tool_result；
 * - 输入 + 输出预留不得超过 0.9 × 窗口；仍超限时由调用方暂停任务（ASTER-MODEL-CONTEXT）。
 *
 * 作者：Sam（@sam）
 */
import { pairingReport } from './pairing.js';
import {
  buildConversationSection,
  buildInstructionSection,
  buildRepoMapSection,
  buildRetrievalSection,
  buildRulesSection,
  buildSelectionSection,
  buildSystemSection,
  buildToolResultsSection,
  type ReferenceEntry,
  type RetrievalChunk,
  type RuleEntry,
} from './layers.js';
import { createTokenBudget } from './tokens.js';
import type {
  ContextMessage,
  ContextSection,
  ContextWarning,
  ConversationSummary,
  TokenBudget,
  ToolResultChunk,
} from './types.js';

export type { ReferenceEntry, RetrievalChunk, RuleEntry } from './layers.js';

export interface ContextBuildInput {
  readonly windowTokens: number;
  readonly systemSafety: string;
  readonly rules: readonly RuleEntry[];
  /** 当前用户指令，永不裁剪 */
  readonly instruction: string;
  readonly references?: readonly ReferenceEntry[];
  readonly selection?: string;
  readonly retrieval?: readonly RetrievalChunk[];
  readonly repoMap?: string;
  readonly summary?: ConversationSummary;
  readonly conversation: readonly ContextMessage[];
  readonly toolResults?: readonly ToolResultChunk[];
}

export interface ContextBuildResult {
  readonly sections: readonly ContextSection[];
  readonly estimatedTokens: number;
  readonly budget: TokenBudget;
  readonly needsCompaction: boolean;
  readonly overLimit: boolean;
  readonly warnings: readonly ContextWarning[];
  readonly retainedCallIds: readonly string[];
}

interface Caps {
  readonly retrieval: number;
  readonly repoMap: number;
}

function pushTruncated(warnings: ContextWarning[], section: ContextSection, detail: string): void {
  if (section.dropped > 0 || section.truncated) {
    warnings.push({ code: 'truncated', layer: section.layer, detail });
  }
}

function buildAttempt(
  input: ContextBuildInput,
  budget: TokenBudget,
  caps: Caps,
): { readonly sections: readonly ContextSection[]; readonly warnings: readonly ContextWarning[] } {
  const warnings: ContextWarning[] = [];
  const instruction = buildInstructionSection(input);
  const system = buildSystemSection(input.systemSafety, budget.layers.system);
  pushTruncated(warnings, system, '系统与安全层超出预算');
  const rules = buildRulesSection(input.rules, budget.layers.rules);
  pushTruncated(warnings, rules, `规则超出预算，丢弃 ${rules.dropped} 条`);
  const selection = buildSelectionSection(input.selection, caps.retrieval);
  const retrieval = buildRetrievalSection(
    input.retrieval ?? [],
    Math.max(0, caps.retrieval - selection.tokens),
  );
  pushTruncated(warnings, retrieval, `检索片段丢弃 ${retrieval.dropped} 条`);
  const repoMap = buildRepoMapSection(input.repoMap, caps.repoMap);
  pushTruncated(warnings, repoMap, '仓库地图被截断');
  const conversation = buildConversationSection(
    input.conversation,
    input.summary,
    budget.layers.conversation,
  );
  pushTruncated(warnings, conversation, `历史消息丢弃 ${conversation.dropped} 条`);
  const retainedCalls = new Set(
    conversation.messages?.flatMap(
      (message) => message.toolCalls?.map((call) => call.callId) ?? [],
    ) ?? [],
  );
  if (!pairingReport(input.conversation, input.toolResults ?? []).intact) {
    warnings.push({ code: 'pairing_broken', layer: 'toolResults', detail: '工具调用与结果未闭合' });
  }
  const toolResults = buildToolResultsSection(
    input.toolResults ?? [],
    retainedCalls,
    budget.layers.toolResults,
  );
  if (toolResults.dropped > 0) {
    warnings.push({
      code: 'deduped',
      layer: 'toolResults',
      detail: `工具结果折叠 ${toolResults.dropped} 条`,
    });
  }
  if (instruction.tokens > budget.inputLimit) {
    warnings.push({ code: 'over_limit', layer: 'instruction', detail: '当前指令本身超出输入上限' });
  }
  const sections = [
    instruction,
    system,
    rules,
    selection,
    retrieval,
    repoMap,
    conversation,
    toolResults,
  ];
  return { sections, warnings };
}

function totalTokens(sections: readonly ContextSection[]): number {
  return sections.reduce((sum, current) => sum + current.tokens, 0);
}

/** 分层构建上下文；返回首批可行预算方案，必要时逐级降级检索与仓库地图 */
export function buildContext(input: ContextBuildInput): ContextBuildResult {
  const budget = createTokenBudget(input.windowTokens);
  const attempts: readonly Caps[] = [
    { retrieval: budget.layers.retrieval, repoMap: budget.layers.repoMap },
    {
      retrieval: Math.floor(input.windowTokens * 0.2),
      repoMap: Math.floor(input.windowTokens * 0.05),
    },
    {
      retrieval: Math.floor(input.windowTokens * 0.1),
      repoMap: Math.floor(input.windowTokens * 0.05),
    },
  ];
  let selected = buildAttempt(input, budget, attempts[0] as Caps);
  let overLimit = totalTokens(selected.sections) > budget.inputLimit;
  const degradedWarnings: ContextWarning[] = [];
  for (let index = 1; index < attempts.length && overLimit; index += 1) {
    const caps = attempts[index] as Caps;
    selected = buildAttempt(input, budget, caps);
    overLimit = totalTokens(selected.sections) > budget.inputLimit;
    // 降级只在确实超限时记录，避免正常构建产生噪声
    degradedWarnings.push({
      code: 'degraded',
      layer: 'retrieval',
      detail: `降级到 retrieval=${caps.retrieval}`,
    });
  }
  const estimatedTokens = totalTokens(selected.sections);
  const warnings = [
    ...selected.warnings,
    ...degradedWarnings,
    ...(overLimit
      ? [
          {
            code: 'over_limit' as const,
            layer: 'conversation' as const,
            detail: '压缩后仍超出输入上限',
          },
        ]
      : []),
  ];
  const retainedCallIds =
    selected.sections
      .find((current) => current.layer === 'conversation')
      ?.messages?.flatMap((message) => message.toolCalls?.map((call) => call.callId) ?? []) ?? [];
  return {
    sections: selected.sections,
    estimatedTokens,
    budget,
    needsCompaction: estimatedTokens > budget.triggerTokens,
    overLimit,
    warnings,
    retainedCallIds,
  };
}
