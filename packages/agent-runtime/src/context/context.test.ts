/**
 * 上下文用例（spec/12 §8）：token 估算、分层构建、配对完整性、压缩区间选择。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { buildContext, type ContextBuildInput } from './builder.js';
import { ConversationHistory, estimateHistoryTokens } from './history.js';
import { planCompaction } from './compaction.js';
import { groupConversation, pairingReport, selectCompactionRange } from './pairing.js';
import {
  createTokenBudget,
  estimateMessageTokens,
  estimateTokens,
  reconcileUsage,
  shouldCompact,
  sliceToTokens,
} from './tokens.js';
import type { ContextMessage } from './types.js';

function messagesOf(count: number, content = 'x'): ContextMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    seq: index + 1,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `${content}${index}`,
  }));
}

function baseInput(overrides: Partial<ContextBuildInput> = {}): ContextBuildInput {
  return {
    windowTokens: 8_192,
    systemSafety: '安全边界：不得执行未审批写操作。',
    rules: [
      { id: 'R2', text: '低优先级规则', priority: 2 },
      { id: 'R1', text: '高优先级规则', priority: 1 },
    ],
    instruction: '修复 agent 状态机',
    conversation: messagesOf(4),
    ...overrides,
  };
}

describe('token 估算与预算', () => {
  it('ASCII、CJK、代码余量与截断', () => {
    expect(estimateTokens('abcdefgh')).toBe(3);
    expect(estimateTokens('中文')).toBe(3);
    expect(estimateTokens('abcdefgh', 'code')).toBe(4);
    expect(estimateTokens('')).toBe(0);
    expect(sliceToTokens('abcdefgh', 2)).toBe('abcd');
    expect(sliceToTokens('abcdefgh', 3)).toBe('abcdefgh');
    expect(
      estimateMessageTokens({
        seq: 1,
        role: 'assistant',
        content: 'x',
        toolCalls: [{ callId: 'c1', tool: 't' }],
      }),
    ).toBeGreaterThan(0);
  });

  it('预算比例、输出预留与触发阈值', () => {
    const budget = createTokenBudget(128_000);
    expect(budget.outputReserve).toBe(12_800);
    expect(budget.inputLimit).toBe(102_400);
    expect(budget.triggerTokens).toBe(92_160);
    expect(budget.targetTokens).toBe(69_120);
    expect(budget.layers.rules).toBe(8_960);
    expect(budget.layers.repoMap).toBe(12_800);
    expect(budget.layers.retrieval).toBe(44_800);
    expect(() => createTokenBudget(0)).toThrow(RangeError);
    expect(shouldCompact(budget.triggerTokens + 1, budget)).toBe(true);
    expect(shouldCompact(budget.triggerTokens, budget)).toBe(false);
    expect(reconcileUsage(100, 110)).toEqual({ tokens: 110, drift: false });
    expect(reconcileUsage(100, 130)).toEqual({ tokens: 130, drift: true });
    expect(reconcileUsage(100, undefined)).toEqual({ tokens: 100, drift: false });
  });
});

describe('配对完整性', () => {
  const conversation: ContextMessage[] = [
    { seq: 1, role: 'user', content: '执行' },
    {
      seq: 2,
      role: 'assistant',
      content: '',
      toolCalls: [
        { callId: 'c1', tool: 'fs.read_file' },
        { callId: 'c2', tool: 'fs.list_dir' },
      ],
    },
    { seq: 3, role: 'tool', content: 'a', toolCallId: 'c1' },
    { seq: 4, role: 'tool', content: 'b', toolCallId: 'c2' },
    { seq: 5, role: 'assistant', content: '完成' },
  ];

  it('按组切分并检测未闭合配对', () => {
    const groups = groupConversation(conversation);
    expect(groups.map((group) => group.callIds.length)).toEqual([0, 2, 0]);
    expect(groups[1]?.messages.map((message) => message.seq)).toEqual([2, 3, 4]);
    expect(
      pairingReport(conversation, [
        { callId: 'c1', tool: 'fs.read_file', status: 'ok', content: 'a', seq: 3 },
        { callId: 'c2', tool: 'fs.list_dir', status: 'ok', content: 'b', seq: 4 },
      ]).intact,
    ).toBe(true);
    const missing = pairingReport(conversation, [
      { callId: 'c1', tool: 'fs.read_file', status: 'ok', content: 'a', seq: 3 },
    ]);
    expect(missing.missingCalls).toEqual(['c2']);
    expect(missing.intact).toBe(false);
    const duplicate = pairingReport(conversation, [
      { callId: 'c1', tool: 'fs.read_file', status: 'ok', content: 'a', seq: 3 },
      { callId: 'c1', tool: 'fs.read_file', status: 'ok', content: 'a', seq: 4 },
      { callId: 'c2', tool: 'fs.list_dir', status: 'ok', content: 'b', seq: 5 },
    ]);
    expect(duplicate.duplicateResults).toEqual(['c1']);
  });

  it('压缩区间只按组切，pinned 与最近消息受保护', () => {
    const range = selectCompactionRange({
      messages: conversation,
      currentTokens: 100,
      targetTokens: 10,
      keepRecent: 1,
      tokensOf: () => 10,
    });
    expect(range?.shadowedSeqs).toEqual([1, 2, 3, 4]);
    expect(range?.toSeq).toBe(4);
    const pinned = conversation.map((message) =>
      message.seq === 4 ? { ...message, pinned: true } : message,
    );
    const guarded = selectCompactionRange({
      messages: pinned,
      currentTokens: 100,
      targetTokens: 10,
      keepRecent: 1,
      tokensOf: () => 10,
    });
    expect(guarded?.shadowedSeqs).toEqual([1]);
    expect(
      selectCompactionRange({
        messages: conversation,
        currentTokens: 10,
        targetTokens: 10,
        tokensOf: () => 10,
      }),
    ).toBeNull();
  });
});

describe('分层上下文构建', () => {
  it('按优先级组装，检索去重且高分在前', () => {
    const result = buildContext(
      baseInput({
        retrieval: [
          { ref: 'low.ts', text: 'same text', score: 0.2 },
          { ref: 'high.ts', text: 'same text', score: 0.9 },
          { ref: 'mid.ts', text: 'other text', score: 0.5 },
        ],
        repoMap: 'src/\n  a.ts',
        selection: 'const a = 1;',
        references: [{ ref: 'SPEC.md', text: '规范' }],
      }),
    );
    const order = result.sections.map((section) => section.layer);
    expect(order).toEqual([
      'instruction',
      'system',
      'rules',
      'selection',
      'retrieval',
      'repoMap',
      'conversation',
      'toolResults',
    ]);
    expect(result.sections[0]?.text).toContain('@SPEC.md');
    const rules = result.sections.find((section) => section.layer === 'rules');
    expect(rules?.text.split('\n')[0]).toContain('[R1]');
    const retrieval = result.sections.find((section) => section.layer === 'retrieval');
    expect(retrieval?.text.indexOf('high.ts')).toBeLessThan(retrieval?.text.indexOf('mid.ts') ?? 0);
    expect(retrieval?.dropped).toBe(1);
    expect(result.overLimit).toBe(false);
  });

  it('对话保留最近消息，工具结果只保留已保留调用的结果', () => {
    const conversation: ContextMessage[] = [
      ...messagesOf(6, '长消息'.repeat(200)),
      {
        seq: 7,
        role: 'assistant',
        content: '',
        toolCalls: [{ callId: 'c1', tool: 'fs.read_file' }],
      },
      { seq: 8, role: 'tool', content: '结果', toolCallId: 'c1' },
    ];
    const result = buildContext(
      baseInput({
        conversation,
        toolResults: [
          { callId: 'c1', tool: 'fs.read_file', status: 'ok', content: '结果', seq: 8 },
          { callId: 'c0', tool: 'fs.read_file', status: 'ok', content: '孤儿', seq: 2 },
        ],
      }),
    );
    const section = result.sections.find((current) => current.layer === 'conversation');
    expect((section?.messages ?? []).some((message) => message.seq === 8)).toBe(true);
    expect(result.retainedCallIds).toEqual(['c1']);
    expect(result.warnings.some((warning) => warning.code === 'pairing_broken')).toBe(true);
    const toolSection = result.sections.find((current) => current.layer === 'toolResults');
    expect(toolSection?.text).toContain('[c1]');
  });

  it('超限时逐级降级，仍超限则标记 overLimit', () => {
    const hugeRepoMap = 'repo\n'.repeat(4_000);
    const hugeRetrieval = Array.from({ length: 10 }, (_, index) => ({
      ref: `f${index}`,
      text: 'code\n'.repeat(2_000),
      score: index,
    }));
    const degraded = buildContext(baseInput({ repoMap: hugeRepoMap, retrieval: hugeRetrieval }));
    expect(degraded.warnings.some((warning) => warning.code === 'degraded')).toBe(true);
    const impossible = buildContext(baseInput({ instruction: 'z'.repeat(80_000) }));
    expect(impossible.overLimit).toBe(true);
    expect(impossible.warnings.some((warning) => warning.code === 'over_limit')).toBe(true);
  });
});

describe('压缩区间规划', () => {
  it('按预算选择区间，空历史返回 null', () => {
    const history = new ConversationHistory(messagesOf(30, '内容'.repeat(200)));
    const budget = createTokenBudget(8_192);
    expect(estimateHistoryTokens(history.activeMessages())).toBeGreaterThan(budget.targetTokens);
    const range = planCompaction(history, budget, 2);
    expect(range).not.toBeNull();
    expect(range?.fromSeq).toBe(1);
    expect(range?.shadowedSeqs.length ?? 0).toBeLessThan(29);
    expect(planCompaction(new ConversationHistory([]), budget)).toBeNull();
  });
});
