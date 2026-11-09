/**
 * 主进程回合上下文流水线（spec/54 §10）。
 *
 * 由会话存储组装「系统提示 + 历史 + 本轮目标」，超预算先按配对边界压缩；
 * 模型请求仍由 model-host 做最后一道预算闸，压缩后仍超硬上限才失败。
 *
 * 作者：Sam（@sam）
 */
import type { ModelChatRequest } from './model-host.js';
import {
  AgentRuntimeError,
  buildContext,
  buildSkillInjection,
  CompactionEngine,
  ConversationHistory,
  createMemoryEventSink,
  estimateHistoryTokens,
  EventJournal,
  planCompaction,
  type ContextMessage,
  type ContextWarning,
  type ConversationSummary,
  type InjectedSkillRecord,
  type SkillInjectionFailure,
  type SkillPromptLoader,
  type SummaryGeneratorInput,
} from '@aster/agent-runtime';
import type { AgentStateStore } from './agent-state-store.js';

/** 缺省窗口：端点未声明时按 32k 估算；实际请求仍由 model-host 的端点预算闸兜底 */
export const DEFAULT_WINDOW_TOKENS = 32_000;

/** 系统提示来源：本阶段为内置常量；接入仓库地图后由 layers 的系统层承载 */
export const SYSTEM_PROMPT = [
  '你是本地编码代理。改动必须是完整文件内容或可定位的补丁，不得省略。',
  '仅在工作区根内操作；越界、破坏性命令、读取密钥都视为违规。',
].join('\n');

export interface TurnContextInput {
  readonly store: AgentStateStore;
  readonly sessionId: string;
  readonly instruction: string;
  readonly windowTokens: number;
  /** 目标文件：写入仓库地图层，帮助模型定位 */
  readonly target?: string;
  /**
   * skill 注入开关与用户级选择。
   * - `enabled === false`：整段关闭，即使会话有选择也不注入；
   * - 会话记录里的 `skillPackageIds` 优先于 `packageIds`（空数组表示该会话显式不注入）；
   * - 缺省 `load`：不注入，行为与未接入时完全一致。
   */
  readonly skillInjection?: {
    readonly enabled?: boolean;
    readonly packageIds?: readonly string[];
    readonly load?: SkillPromptLoader;
  };
}

export interface TurnContextResult {
  readonly messages: ModelChatRequest['messages'];
  readonly estimatedTokens: number;
  readonly compacted: boolean;
  readonly dropped: number;
  readonly warnings: readonly ContextWarning[];
  /** 本次实际注入的 skill 元数据（不含正文），用于回合级追溯 */
  readonly injectedSkills: readonly InjectedSkillRecord[];
  /** 加载失败但未阻断回合的 skill */
  readonly skillFailures: readonly SkillInjectionFailure[];
}

/** 确定性摘要：不额外调用模型，避免压缩自身引发预算与延迟问题 */
function createDeterministicSummary(files: readonly string[]) {
  return async (input: SummaryGeneratorInput): Promise<ConversationSummary> => ({
    goals: input.messages
      .filter((message) => message.role === 'user')
      .map((message) => message.content.replace(/\s+/g, ' ').slice(0, 120))
      .slice(-3),
    decisions: input.messages
      .filter((message) => message.role === 'assistant')
      .map((message) => message.content.replace(/\s+/g, ' ').slice(0, 120))
      .slice(-3),
    openQuestions: [],
    filesTouched: [...files],
    errors: [],
  });
}

/** 读取会话可见历史：按任务记录取消息，跳过空文本与当前指令的重复项 */
async function loadHistory(
  store: AgentStateStore,
  sessionId: string,
  instruction: string,
): Promise<{ history: ContextMessage[]; skillPackageIds?: readonly string[] }> {
  const session = (await store.readSessions()).find((item) => item.id === sessionId);
  if (session === undefined) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'session_not_found',
      sessionId,
    });
  }
  const task = await store.readTask(session.taskId);
  if (task === null) {
    throw new AgentRuntimeError('ASTER-TASK-STATE-INVALID', {
      reason: 'task_not_found',
      sessionId,
    });
  }
  const messages = task.view.messages.filter(
    (message) => message.text.trim() !== '' && message.role !== 'system',
  );
  // 当前指令已作为 instruction 层单独注入，历史里同一条不再重复
  const last = messages.at(-1);
  const history =
    last !== undefined && last.role === 'user' && last.text === instruction
      ? messages.slice(0, -1)
      : messages;
  return {
    history: history.map((message, index) => ({
      seq: index + 1,
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: message.text,
    })),
    ...(session.skillPackageIds === undefined ? {} : { skillPackageIds: session.skillPackageIds }),
  };
}

/** 组装并压缩：先按 triggerTokens 压缩原始历史，再构建分层上下文 */
export async function buildTurnContext(input: TurnContextInput): Promise<TurnContextResult> {
  const loaded = await loadHistory(input.store, input.sessionId, input.instruction);
  const history = new ConversationHistory(loaded.history);

  // skill 注入：会话选择优先，其次用户级默认；显式关闭或未接加载端口时不注入
  const selection =
    input.skillInjection?.enabled === false
      ? []
      : (loaded.skillPackageIds ?? input.skillInjection?.packageIds ?? []);
  const injection =
    selection.length === 0 || input.skillInjection?.load === undefined
      ? {
          section: '',
          injected: [] as InjectedSkillRecord[],
          failures: [] as SkillInjectionFailure[],
        }
      : await buildSkillInjection({ packageIds: selection, load: input.skillInjection.load });
  const systemSafety =
    injection.section === '' ? SYSTEM_PROMPT : `${SYSTEM_PROMPT}\n\n${injection.section}`;
  const budgetWindow = input.windowTokens > 0 ? input.windowTokens : DEFAULT_WINDOW_TOKENS;
  let compacted = false;
  let dropped = 0;

  // 压缩触发点：原始历史超过 triggerTokens（输入上限的 0.6 倍，见 createTokenBudget）
  if (
    estimateHistoryTokens(history.activeMessages()) >
    buildContext({
      windowTokens: budgetWindow,
      systemSafety,
      rules: [],
      instruction: input.instruction,
      conversation: history.activeMessages(),
    }).budget.triggerTokens
  ) {
    const engine = new CompactionEngine({
      journal: new EventJournal(createMemoryEventSink()),
      taskId: `ctx_${input.sessionId}`,
      sessionId: input.sessionId,
      history,
      generateSummary: createDeterministicSummary(input.target === undefined ? [] : [input.target]),
    });
    const probe = buildContext({
      windowTokens: budgetWindow,
      systemSafety,
      rules: [],
      instruction: input.instruction,
      conversation: history.activeMessages(),
    });
    // 目标对齐对话层预算：否则压缩后的历史仍会被分层截断再次丢弃，摘要也保不住
    const range = planCompaction(history, {
      ...probe.budget,
      targetTokens: probe.budget.layers.conversation,
    });
    if (range !== null) {
      const commit = await engine.compact({
        fromSeq: range.fromSeq,
        toSeq: range.toSeq,
        reason: 'over_trigger',
      });
      compacted = true;
      dropped = commit.droppedCount;
    }
  }

  const built = buildContext({
    windowTokens: budgetWindow,
    systemSafety,
    rules: [],
    instruction: input.instruction,
    conversation: history.activeMessages(),
    ...(input.target === undefined ? {} : { repoMap: `目标文件：${input.target}` }),
  });
  if (built.overLimit) {
    // 硬上限失败路径：压缩后仍超限，明确失败而不是静默截断
    throw new AgentRuntimeError('ASTER-MODEL-CONTEXT', {
      reason: 'context_over_hard_limit',
      estimatedTokens: built.estimatedTokens,
      inputLimit: built.budget.inputLimit,
      windowTokens: budgetWindow,
    });
  }

  const conversation = built.sections
    .filter((section) => section.layer === 'conversation')
    .map((section) => {
      // 对话层是消息结构而不是文本：按 role: content 渲染，摘要消息同理
      const lines =
        section.messages === undefined || section.messages.length === 0
          ? section.text
          : section.messages.map((message) => `${message.role}: ${message.content}`).join('\n');
      return `conversation:\n${lines}`;
    })
    .join('\n\n');
  const systemText =
    built.sections.find((section) => section.layer === 'system')?.text ?? systemSafety;
  return {
    messages: [
      { role: 'system', content: [{ type: 'text', text: systemText }] },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `${conversation}\n\ninstruction:\n${input.instruction}`,
          },
        ],
      },
    ],
    estimatedTokens: built.estimatedTokens,
    compacted,
    dropped,
    warnings: built.warnings,
    injectedSkills: injection.injected,
    skillFailures: injection.failures,
  };
}
