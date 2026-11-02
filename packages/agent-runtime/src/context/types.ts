/**
 * 上下文层类型（spec/12 §8）。
 * 上下文只描述「模型可见历史」的结构，不负责持久化；持久化由事件日志承担。
 *
 * 作者：Sam（@sam）
 */

export type ContextRole = 'system' | 'user' | 'assistant' | 'tool';

export type ContentKind = 'text' | 'code';

export interface ContextToolCall {
  readonly callId: string;
  readonly tool: string;
}

/** 模型可见历史中的一条消息；seq 与事件流一致，用于压缩区间的可复盘性（C-03） */
export interface ContextMessage {
  readonly seq: number;
  readonly role: ContextRole;
  readonly content: string;
  readonly kind?: ContentKind;
  readonly toolCalls?: readonly ContextToolCall[];
  readonly toolCallId?: string;
  /** 用户约束、硬规则等永不被压缩的内容 */
  readonly pinned?: boolean;
}

/** 压缩后生成的结构化摘要（spec/12 §8.4-3） */
export interface ConversationSummary {
  readonly goals: readonly string[];
  readonly decisions: readonly string[];
  readonly openQuestions: readonly string[];
  readonly filesTouched: readonly string[];
  readonly errors: readonly string[];
}

export interface SummaryRecord {
  readonly transactionId: string;
  readonly summaryRef: string;
  readonly summary: ConversationSummary;
  readonly startSeq: number;
  readonly endSeq: number;
}

/** `context.replace` 的唯一载荷：单点提交，禁止逐条删除（C-02） */
export interface ReplacePayload {
  readonly transactionId: string;
  readonly startSeq: number;
  readonly endSeq: number;
  readonly shadowedSeqs: readonly number[];
  readonly summaryRef: string;
}

export interface ToolResultChunk {
  readonly callId: string;
  readonly tool: string;
  readonly status: string;
  readonly content: string;
  readonly seq: number;
  readonly summary?: string;
  readonly artifactRef?: string;
  readonly contentHash?: string;
}

export type ContextLayerName =
  | 'system'
  | 'rules'
  | 'repoMap'
  | 'retrieval'
  | 'conversation'
  | 'toolResults'
  | 'instruction'
  | 'selection';

export interface ContextSection {
  readonly layer: ContextLayerName;
  /** 文本层直接拼接；消息层保留结构供模型适配器渲染 */
  readonly text: string;
  readonly messages?: readonly ContextMessage[];
  readonly tokens: number;
  readonly truncated: boolean;
  readonly dropped: number;
}

export interface TokenBudget {
  readonly windowTokens: number;
  readonly outputReserve: number;
  /** 输入上限：input + reserve ≤ 0.9 × window（FF-06） */
  readonly inputLimit: number;
  readonly triggerTokens: number;
  readonly targetTokens: number;
  readonly layers: Readonly<Record<Exclude<ContextLayerName, 'instruction' | 'selection'>, number>>;
}

export interface ContextWarning {
  readonly code: 'truncated' | 'degraded' | 'over_limit' | 'pairing_broken' | 'deduped';
  readonly layer: ContextLayerName;
  readonly detail: string;
}

export function emptySummary(): ConversationSummary {
  return { goals: [], decisions: [], openQuestions: [], filesTouched: [], errors: [] };
}

export const SUMMARY_FIELDS = [
  'goals',
  'decisions',
  'openQuestions',
  'filesTouched',
  'errors',
] as const;

/** 摘要 schema 校验：只允许五个数组字段且元素为字符串 */
export function isConversationSummary(value: unknown): value is ConversationSummary {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  return SUMMARY_FIELDS.every((field) => {
    const items = record[field];
    return Array.isArray(items) && items.every((item) => typeof item === 'string');
  });
}

export function renderSummary(summary: ConversationSummary): string {
  return [
    `目标：${summary.goals.join('；')}`,
    `决策：${summary.decisions.join('；')}`,
    `待决问题：${summary.openQuestions.join('；')}`,
    `涉及文件：${summary.filesTouched.join('；')}`,
    `错误：${summary.errors.join('；')}`,
  ].join('\n');
}
