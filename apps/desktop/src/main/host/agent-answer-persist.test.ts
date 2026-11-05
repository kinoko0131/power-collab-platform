/**
 * E2 复测暴露的产品级缺陷的回归取证（真实装配根 + 真实 JSON 落盘 + 真实 SSE 流）：
 *
 * 1. 流式回答必须落库：`model.chat` 正常收尾后，助手文本要进会话记录，
 *    否则重新加载会话就只剩用户消息（实测 `落库助手消息字符数=[]`）。
 * 2. 文本回答步骤不得在流开始之前被判死：`agent.runStep` 一定先于 `model.chat` 出队，
 *    在 T0 快照上"没有可见产出"就失败，会产生一条早于任何 text.delta 的
 *    turn.done(failed) + lastErrorCode=ASTER-NOT-EXECUTED，渲染层立刻退出 busy，
 *    停止按钮永远不出现（实测终态时间戳早于传输层收到模型请求的时间戳）。
 * 3. 未接线（装配根没有回合等待窗口）时保持原有"无产出即失败"判定，不拖成超时。
 * 4. 可见产出判据必须按回合取证，不能按会话取历史：第一回合的落库文本会满足
 *    第二回合的"已有产出"，于是第二回合在自己的首个 text.delta 之前就被判完成，
 *    busy 立刻清空、"停止"按钮同样永不渲染（E2 v5 A⑤ 实测：历史里
 *    assistant 1434c/truncated:false 在先，终态 seq=5 finishReason=stop 在后）。
 *
 * 作者：Sam（@sam）
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_EVENTS_CHANNEL, type AgentPushEvent } from '@aster/contracts';
import type { Transport } from '@aster/model-provider';
import { AgentEventHub, type IpcEventSender } from '../agent/event-hub.js';
import { createAgentStateStore, type AgentStateStore } from './agent-state-store.js';
import { createHostAdapters, type HostAdapters } from './index.js';
import type { ModelSettingsPort, ModelSettingsRecordView } from './model-host.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'sk-test-0123456789abcdef';
const SIGNAL = new AbortController().signal;
const GOAL = '介绍一下这个仓库的结构';
/** 回合等待上限：用例只需要覆盖"流比 runStep 晚到"这一事实，取小值避免用例变慢 */
const ANSWER_WAIT_MS = 5_000;

function settingsStub(): ModelSettingsPort {
  const record: ModelSettingsRecordView = {
    endpointId: 'deepseek',
    label: 'DeepSeek',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyRef: 'model.deepseek.api_key',
    contextWindowLimit: 64_000,
    maxOutputTokens: 512,
    enabled: true,
  };
  return {
    list: () => [record],
    resolveSecret: async () => KEY,
    getPreferences: async () => ({ modelId: null }),
  };
}

function sse(content: string, finishReason: string | null): Uint8Array {
  return new TextEncoder().encode(
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta: { content }, finish_reason: finishReason }],
    })}\n\n`,
  );
}

interface Stream {
  readonly chunks: readonly string[];
  /** 首块之后的门控：只有真的被中断才会停在这里 */
  readonly gate?: Promise<void>;
}

/**
 * 按调用次序取流的分块传输：与真实 SSE 同帧结构，只替换传输层。
 * 多回合用例需要区分"第一回合的落库文本"和"第二回合自己的产出"，
 * 所以每个回合必须是互不相同的一截流；分块节奏只来自这里的分帧，不用 sleep 造流。
 */
function scriptedTransport(streams: readonly Stream[]): Transport {
  let call = 0;
  return {
    async open(_request, signal) {
      const stream = streams[call] ?? streams.at(-1) ?? { chunks: [''] };
      call += 1;
      const { chunks, gate } = stream;
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: (async function* (): AsyncGenerator<Uint8Array> {
          let index = 0;
          for (const chunk of chunks) {
            yield sse(chunk, null);
            index += 1;
            // 首块之后交给用例门控：只有真的被中断才会停在这里，
            // 否则该流仍然是"完整回答"，用例不能靠 sleep 造半截
            if (index === 1 && gate !== undefined) {
              await Promise.race([
                gate,
                new Promise<never>((_, reject) => {
                  signal.addEventListener(
                    'abort',
                    () => {
                      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                    },
                    { once: true },
                  );
                }),
              ]);
            }
          }
          yield sse('', 'stop');
        })(),
        text: async () => '',
      };
    },
  };
}

interface Fixture {
  readonly root: string;
  readonly store: AgentStateStore;
  readonly host: HostAdapters;
  readonly events: AgentPushEvent[];
}

const fixtures: Fixture[] = [];

async function makeFixture(options: {
  readonly waitMs?: number;
  readonly streams: readonly Stream[];
}): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), 'aster-answer-persist-'));
  const store = createAgentStateStore(join(root, 'agent-state'));
  const hub = new AgentEventHub({});
  const events: AgentPushEvent[] = [];
  const sender: IpcEventSender = {
    send: (channel, payload) => {
      if (channel === AGENT_EVENTS_CHANNEL) events.push(payload as AgentPushEvent);
    },
    isDestroyed: () => false,
  };
  hub.subscribe(sender);
  const host = createHostAdapters({
    recentStorePath: join(root, 'recent-projects.json'),
    agentStore: store,
    checkpointRoot: join(root, 'checkpoints'),
    events: hub,
    model: {
      settings: settingsStub(),
      transport: scriptedTransport(options.streams),
      emit: (input) => hub.publish(input),
    },
    ...(options.waitMs === undefined ? {} : { turnAnswerWaitMs: options.waitMs }),
  });
  const fixture: Fixture = { root, store, host, events };
  fixtures.push(fixture);
  return fixture;
}

afterEach(() => {
  const fixture = fixtures.shift();
  if (fixture !== undefined) rmSync(fixture.root, { recursive: true, force: true });
});

function chatRequest(fixture: Fixture, sessionId: string, turnId: string, text: string = GOAL) {
  return {
    traceId: TRACE_ID,
    sessionId,
    turnId,
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text }] }],
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待条件超时');
}

/**
 * 步骤是否仍保持等待。探针只观察步骤的 resolve 时机，不参与流的节奏
 * （分块节奏来自 scriptedTransport 的分帧，不是 sleep 造流）。
 */
async function stillPending(promise: Promise<unknown>, probeMs: number): Promise<boolean> {
  const pending = Symbol('pending');
  const raced = await Promise.race([
    promise.then(
      () => 'resolved' as const,
      () => 'rejected' as const,
    ),
    new Promise<typeof pending>((resolve) => {
      setTimeout(() => resolve(pending), probeMs);
    }),
  ]);
  return raced === pending;
}

describe('流式回答的落库与回合终态', () => {
  it('runStep 等到模型收尾：文本落库、回合 completed、turn.done 只在流后出现一次', async () => {
    const fixture = await makeFixture({
      waitMs: ANSWER_WAIT_MS,
      streams: [{ chunks: ['电力', '协作平台', '是一个桌面 IDE'] }],
    });
    const created = await fixture.host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    const sessionId = created.sessionId;
    const sent = await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId, content: GOAL },
      SIGNAL,
    );
    const mark = fixture.events.length;

    // 渲染层的真实顺序：runStep 先出队，model.chat 随后才起流
    const running = fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    );
    const chat = await fixture.host.model.chat(
      chatRequest(fixture, sessionId, sent.turnId),
      SIGNAL,
    );

    // 先读盘：正常收尾的文本必须由回合端口落库，否则重载会话只剩用户消息
    const record = await fixture.store.readTask(sessionId);
    const assistant = (record?.view.messages ?? []).filter(
      (message) => message.role === 'assistant',
    );
    expect(assistant.map((message) => message.text)).toEqual([chat.text]);
    expect(assistant[0]?.streaming).toBe(false);
    expect(assistant[0]?.truncated).toBeUndefined();

    const outcome = await running;
    expect(outcome.kind).toBe('done');

    const types = fixture.events.slice(mark).map((event) => event.type);
    const doneAt = types.indexOf('turn.done');
    const firstDeltaAt = types.indexOf('text.delta');
    expect(firstDeltaAt).toBeGreaterThanOrEqual(0);
    expect(doneAt).toBeGreaterThan(firstDeltaAt);
    expect(types.filter((type) => type === 'turn.done')).toHaveLength(1);
    const done = fixture.events.slice(mark).find((event) => event.type === 'turn.done');
    expect(done?.payload['finishReason']).toBe('stop');

    const settled = await fixture.store.readTask(sessionId);
    expect(settled?.view.runtimeStatus).toBe('completed');
    expect(settled?.view.lastErrorCode).toBeUndefined();
  }, 15_000);

  it('等待中的步骤遇用户中断：如实回失败停点，不复活已取消的回合', async () => {
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const fixture = await makeFixture({
      waitMs: ANSWER_WAIT_MS,
      streams: [{ chunks: ['第一段', '不应出现'], gate }],
    });
    const created = await fixture.host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    const sessionId = created.sessionId;
    const sent = await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId, content: GOAL },
      SIGNAL,
    );
    const mark = fixture.events.length;
    const running = fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    );
    const chat = fixture.host.model.chat(chatRequest(fixture, sessionId, sent.turnId), SIGNAL).then(
      () => ({ ok: true as const }),
      () => ({ ok: false as const }),
    );
    await waitFor(() => fixture.events.slice(mark).some((event) => event.type === 'text.delta'));

    const cancelled = await fixture.host.turns.cancel(
      { traceId: TRACE_ID, sessionId, turnId: sent.turnId },
      SIGNAL,
    );
    releaseGate();
    expect(cancelled.cancelled).toBe(true);
    const outcome = await running;
    expect(await chat).toEqual({ ok: false });

    // 取消优先：步骤只能如实报告中断，不能把回合改回 executing/completed
    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.error.code).toBe('ASTER-MODEL-CANCELLED');
    }
    const record = await fixture.store.readTask(sessionId);
    expect(record?.view.runtimeStatus).toBe('cancelled');
    expect(record?.view.cancelledAt ?? null).not.toBeNull();
    const assistant = (record?.view.messages ?? []).filter((m) => m.role === 'assistant');
    expect(assistant.length).toBeGreaterThan(0);
    expect(assistant.at(-1)?.truncated).toBe(true);
    const types = fixture.events.slice(mark).map((event) => event.type);
    expect(types.filter((type) => type === 'turn.done')).toHaveLength(1);
    expect(fixture.events.slice(mark).at(-1)?.payload['finishReason']).toBe('cancelled');
  }, 15_000);

  it('装配根未开启回合等待：保持立即判定 ASTER-NOT-EXECUTED，不把调用方拖成超时', async () => {
    const fixture = await makeFixture({ streams: [{ chunks: ['不该被消费'] }] });
    const created = await fixture.host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId: created.sessionId, content: GOAL },
      SIGNAL,
    );
    const started = Date.now();
    const outcome = await fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: created.sessionId, stepId: 'step_01' },
      SIGNAL,
    );
    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') expect(outcome.error.code).toBe('ASTER-NOT-EXECUTED');
    expect(Date.now() - started).toBeLessThan(1_000);
  }, 15_000);

  it('第二回合不得由第一回合的落库文本判死：本回合收尾前步骤保持等待', async () => {
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const SECOND_GOAL = '再说一遍，这次短一点';
    const fixture = await makeFixture({
      waitMs: ANSWER_WAIT_MS,
      // 两回合各是一截互不相同的流：断言才能分辨落库的是"本回合的回答"还是"上一回合的历史"
      streams: [{ chunks: ['第一回合', '的完整回答'] }, { chunks: ['第二回合', '的后半段'], gate }],
    });
    const created = await fixture.host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
    const sessionId = created.sessionId;

    const first = await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId, content: GOAL },
      SIGNAL,
    );
    const firstRunning = fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    );
    const firstChat = await fixture.host.model.chat(
      chatRequest(fixture, sessionId, first.turnId),
      SIGNAL,
    );
    expect((await firstRunning).kind).toBe('done');

    // 历史里已经躺着第一回合的落库文本——这正是缺陷的触发条件
    const beforeSecond = await fixture.store.readTask(sessionId);
    expect(
      (beforeSecond?.view.messages ?? []).filter((message) => message.role === 'assistant'),
    ).toHaveLength(1);

    const mark = fixture.events.length;
    const second = await fixture.host.turns.send(
      { traceId: TRACE_ID, sessionId, content: SECOND_GOAL },
      SIGNAL,
    );
    const secondRunning = fixture.host.turns.runStep(
      { traceId: TRACE_ID, taskId: sessionId, stepId: 'step_01' },
      SIGNAL,
    );
    const secondChat = fixture.host.model.chat(
      chatRequest(fixture, sessionId, second.turnId, SECOND_GOAL),
      SIGNAL,
    );
    await waitFor(() => fixture.events.slice(mark).some((event) => event.type === 'text.delta'));

    // 本回合的流还没收尾：步骤不得 resolve，也不得发终态——否则渲染层退出 busy，
    // "停止"按钮在真实 UI 里就永远渲染不出来（E2 v5 A⑤ 的同一条时间线）
    expect(await stillPending(secondRunning, 150)).toBe(true);
    expect(fixture.events.slice(mark).filter((event) => event.type === 'turn.done')).toHaveLength(
      0,
    );

    releaseGate();
    const secondText = (await secondChat).text;
    expect((await secondRunning).kind).toBe('done');

    const record = await fixture.store.readTask(sessionId);
    const assistant = (record?.view.messages ?? []).filter((m) => m.role === 'assistant');
    expect(assistant.map((message) => message.text)).toEqual([firstChat.text, secondText]);
    const types = fixture.events.slice(mark).map((event) => event.type);
    expect(types.filter((type) => type === 'turn.done')).toHaveLength(1);
    expect(types.indexOf('turn.done')).toBeGreaterThan(types.indexOf('text.delta'));
    expect(record?.view.runtimeStatus).toBe('completed');
  }, 15_000);
});
