/**
 * 压缩事务用例（spec/12 §8.4–§8.6）：事务顺序、锁、失败不落盘、崩溃对账、单点提交。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import { createMemoryEventSink, EventJournal, type EventSink } from '../events/journal.js';
import { CompactionEngine } from './compaction.js';
import { ConversationHistory } from './history.js';
import type { ContextMessage, ConversationSummary } from './types.js';

const SUMMARY: ConversationSummary = {
  goals: ['完成 M2'],
  decisions: ['按批次执行'],
  openQuestions: [],
  filesTouched: ['packages/agent-runtime/src/context/compaction.ts'],
  errors: [],
};

function messagesOf(count: number): ContextMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    seq: index + 1,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `消息 ${index}`,
  }));
}

/** 带配对的消息：seq1 的 tool_call 与 seq2 的 tool_result 必须同进同出 */
function pairedMessages(): ContextMessage[] {
  return [
    {
      seq: 1,
      role: 'assistant',
      content: '',
      toolCalls: [{ callId: 'call_1', tool: 'fs.read_file' }],
    },
    { seq: 2, role: 'tool', content: '文件内容', toolCallId: 'call_1' },
    { seq: 3, role: 'assistant', content: '完成' },
    { seq: 4, role: 'user', content: '继续' },
    { seq: 5, role: 'assistant', content: '好的' },
    { seq: 6, role: 'user', content: '收尾' },
  ];
}

function engineOf(
  history: ConversationHistory,
  generator = async () => SUMMARY,
  timeoutMs = 1_000,
  sink: EventSink = createMemoryEventSink(),
) {
  const journal = new EventJournal(sink, () => 1000);
  const engine = new CompactionEngine({
    journal,
    taskId: 'task_1',
    sessionId: 'session_1',
    history,
    generateSummary: generator,
    now: () => 1000,
    summaryTimeoutMs: timeoutMs,
  });
  return { engine, journal };
}

function appendEvent(
  journal: EventJournal,
  type: Parameters<EventJournal['append']>[0]['type'],
  payload: Readonly<Record<string, unknown>>,
  visibility: 'ui' | 'internal' = 'internal',
): void {
  journal.append({ taskId: 'task_1', type, payload, visibility });
}

function runtimeErrorOf(fn: () => unknown): AgentRuntimeError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AgentRuntimeError) {
      return error;
    }
    throw error;
  }
  throw new Error('预期抛出 AgentRuntimeError');
}

async function rejectionOf(promise: Promise<unknown>): Promise<AgentRuntimeError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AgentRuntimeError) {
      return error;
    }
    throw error;
  }
  throw new Error('预期拒绝');
}

describe('压缩事务', () => {
  it('事务顺序固定，单次 replace，历史单点提交', () => {
    const history = new ConversationHistory(messagesOf(6));
    const { engine, journal } = engineOf(history);
    const handle = engine.begin({ fromSeq: 1, toSeq: 4, reason: 'budget' });
    const commit = engine.commit(handle, SUMMARY);
    expect(journal.replay('task_1').map((event) => event.type)).toEqual([
      'context.compaction_started',
      'context.compaction_summary',
      'context.replace',
      'context.compaction_finished',
    ]);
    expect(commit.droppedCount).toBe(4);
    expect(history.activeMessages().map((message) => message.seq)).toEqual([1, 5, 6]);
    expect(history.activeMessages()[0]?.content).toContain('压缩摘要');
    expect(
      journal.replay('task_1').filter((event) => event.type === 'context.replace'),
    ).toHaveLength(1);
  });

  it('同会话锁互斥，abort 不产生 replace', () => {
    const history = new ConversationHistory(messagesOf(4));
    const { engine, journal } = engineOf(history);
    const handle = engine.begin({ fromSeq: 1, toSeq: 2, reason: 'budget' });
    expect(
      runtimeErrorOf(() => engine.begin({ fromSeq: 1, toSeq: 2, reason: 'again' })).details[
        'reason'
      ],
    ).toBe('compaction_locked');
    engine.abort(handle, 'user_cancelled');
    expect(journal.replay('task_1').map((event) => event.type)).toEqual([
      'context.compaction_started',
      'context.compaction_aborted',
    ]);
    expect(history.activeMessages()).toHaveLength(4);
  });

  it('摘要非法或超时：失败不落盘（C-05）', async () => {
    const invalidHistory = new ConversationHistory(messagesOf(4));
    const invalid = engineOf(invalidHistory, async () => ({ goals: 'bad' }) as never);
    const error = await rejectionOf(
      invalid.engine.compact({ fromSeq: 1, toSeq: 2, reason: 'budget' }),
    );
    expect(error.code).toBe('ASTER-MODEL-CONTEXT');
    expect(invalid.journal.replay('task_1').some((event) => event.type === 'context.replace')).toBe(
      false,
    );
    expect(
      invalid.journal.replay('task_1').some((event) => event.type === 'context.compaction_aborted'),
    ).toBe(true);

    const slowHistory = new ConversationHistory(messagesOf(4));
    const slow = engineOf(slowHistory, () => new Promise<ConversationSummary>(() => undefined), 20);
    const timeout = await rejectionOf(
      slow.engine.compact({ fromSeq: 1, toSeq: 2, reason: 'budget' }),
    );
    expect(timeout.details['reason']).toBe('summary_timeout');
    expect(slowHistory.activeMessages()).toHaveLength(4);
  });

  it('崩溃恢复：无终态回滚、摘要不生效、replace 补终态、区间不匹配放弃', () => {
    const crashed = new ConversationHistory(messagesOf(4));
    const crashedEngine = engineOf(crashed).engine;
    crashedEngine.begin({ fromSeq: 1, toSeq: 2, reason: 'budget' });
    expect(crashedEngine.recover()).toEqual([
      { transactionId: expect.any(String), action: 'aborted', reason: 'crashed' },
    ]);

    const summaryOnly = new ConversationHistory(messagesOf(4));
    const summaryEnv = engineOf(summaryOnly);
    const summaryHandle = summaryEnv.engine.begin({ fromSeq: 1, toSeq: 2, reason: 'budget' });
    appendEvent(summaryEnv.journal, 'context.compaction_summary', {
      transactionId: summaryHandle.transactionId,
      summaryRef: `summary_${summaryHandle.transactionId}`,
      summary: SUMMARY,
    });
    const summaryActions = summaryEnv.engine.recover();
    expect(summaryActions[0]).toMatchObject({ action: 'aborted', reason: 'summary_not_applied' });
    expect(summaryOnly.activeMessages()).toHaveLength(4);

    const history = new ConversationHistory(messagesOf(5));
    const { engine, journal } = engineOf(history);
    const handle = engine.begin({ fromSeq: 1, toSeq: 2, reason: 'budget' });
    appendEvent(journal, 'context.compaction_summary', {
      transactionId: handle.transactionId,
      summaryRef: `summary_${handle.transactionId}`,
      summary: SUMMARY,
    });
    appendEvent(
      journal,
      'context.replace',
      {
        transactionId: handle.transactionId,
        startSeq: 1,
        endSeq: 2,
        shadowedSeqs: [1, 2],
        summaryRef: `summary_${handle.transactionId}`,
      },
      'ui',
    );
    const actions = engine.recover();
    expect(actions[0]?.action).toBe('finished');
    expect(history.activeMessages().map((message) => message.seq)).toEqual([1, 3, 4, 5]);
    expect(journal.replay('task_1').at(-1)?.type).toBe('context.compaction_finished');

    const mismatchHistory = new ConversationHistory(messagesOf(3));
    const mismatch = engineOf(mismatchHistory);
    const mismatchHandle = mismatch.engine.begin({ fromSeq: 1, toSeq: 3, reason: 'budget' });
    appendEvent(mismatch.journal, 'context.compaction_summary', {
      transactionId: mismatchHandle.transactionId,
      summaryRef: `summary_${mismatchHandle.transactionId}`,
      summary: SUMMARY,
    });
    appendEvent(
      mismatch.journal,
      'context.replace',
      {
        transactionId: mismatchHandle.transactionId,
        startSeq: 1,
        endSeq: 99,
        shadowedSeqs: [1, 2, 3],
        summaryRef: `summary_${mismatchHandle.transactionId}`,
      },
      'ui',
    );
    expect(mismatch.engine.recover()[0]).toMatchObject({
      action: 'aborted',
      reason: 'range_mismatch',
    });
  });

  it('单点提交校验：重复 replace 与 shadowedSeqs 不一致都失败', () => {
    const history = new ConversationHistory(messagesOf(4));
    const record = {
      transactionId: 'cmp_1',
      summaryRef: 'summary_cmp_1',
      summary: SUMMARY,
      startSeq: 1,
      endSeq: 2,
    };
    history.recordSummary(record);
    const payload = {
      transactionId: 'cmp_1',
      summaryRef: 'summary_cmp_1',
      startSeq: 1,
      endSeq: 2,
      shadowedSeqs: [1, 2],
    };
    history.applyReplace(payload);
    expect(runtimeErrorOf(() => history.applyReplace(payload)).details['reason']).toBe(
      'replace_duplicated',
    );
    const fresh = new ConversationHistory(messagesOf(4));
    fresh.recordSummary({ ...record, transactionId: 'cmp_2', summaryRef: 'summary_cmp_2' });
    expect(
      runtimeErrorOf(() =>
        fresh.applyReplace({
          transactionId: 'cmp_2',
          summaryRef: 'summary_cmp_2',
          startSeq: 1,
          endSeq: 2,
          shadowedSeqs: [1],
        }),
      ).details['reason'],
    ).toBe('shadowed_mismatch');
  });
});

describe('压缩事务（BI-02 回归）', () => {
  it('compact(1..1) 不能把 tool_call 与其结果拆到区间外，且不写任何事件', async () => {
    const history = new ConversationHistory(pairedMessages());
    const { engine, journal } = engineOf(history);
    const beginError = runtimeErrorOf(() =>
      engine.begin({ fromSeq: 1, toSeq: 1, reason: 'budget' }),
    );
    expect(beginError.code).toBe('ASTER-MODEL-CONTEXT');
    expect(beginError.details['reason']).toBe('compaction_splits_pairing');
    expect(journal.replay('task_1')).toHaveLength(0);

    const compactError = await rejectionOf(
      engine.compact({ fromSeq: 1, toSeq: 1, reason: 'budget' }),
    );
    expect(compactError.details['reason']).toBe('compaction_splits_pairing');
    expect(journal.replay('task_1')).toHaveLength(0);
    expect(history.activeMessages()).toHaveLength(6);
  });

  it('重叠区间二次压缩先校验后提交：只保留第一个 replace，内存不变', async () => {
    const history = new ConversationHistory(messagesOf(6));
    const { engine, journal } = engineOf(history);
    await engine.compact({ fromSeq: 1, toSeq: 4, reason: 'budget' });
    expect(
      journal.replay('task_1').filter((event) => event.type === 'context.replace'),
    ).toHaveLength(1);
    // 第二次区间覆盖已遮蔽的 1..2：applyReplace 校验失败，磁盘不得出现第二个 replace
    const error = await rejectionOf(engine.compact({ fromSeq: 1, toSeq: 2, reason: 'again' }));
    expect(error.details['reason']).toBe('shadowed_mismatch');
    expect(
      journal.replay('task_1').filter((event) => event.type === 'context.replace'),
    ).toHaveLength(1);
    expect(history.activeMessages().map((message) => message.seq)).toEqual([1, 5, 6]);
    expect(
      journal.replay('task_1').filter((event) => event.type === 'context.compaction_aborted'),
    ).toHaveLength(1);
  });

  it('context.replace 写入失败时回滚内存且磁盘不留 replace（失败不落盘）', async () => {
    const base = createMemoryEventSink();
    const failing: EventSink = {
      lastSeq: (taskId) => base.lastSeq(taskId),
      append: (event) => {
        if (event.type === 'context.replace') {
          throw new Error('disk_full');
        }
        base.append(event);
      },
      listByTask: (taskId, afterSeq) => base.listByTask(taskId, afterSeq),
    };
    const history = new ConversationHistory(messagesOf(4));
    const { engine, journal } = engineOf(history, async () => SUMMARY, 1_000, failing);
    await expect(engine.compact({ fromSeq: 1, toSeq: 2, reason: 'budget' })).rejects.toThrow(
      'disk_full',
    );
    expect(history.activeMessages().map((message) => message.seq)).toEqual([1, 2, 3, 4]);
    expect(journal.replay('task_1').map((event) => event.type)).toEqual([
      'context.compaction_started',
      'context.compaction_summary',
      'context.compaction_aborted',
    ]);
  });
});
