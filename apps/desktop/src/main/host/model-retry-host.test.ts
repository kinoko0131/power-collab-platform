/**
 * 运行时重试接线取证（spec/14 §7.6）。
 *
 * 覆盖：
 * 1. 可重试网络错误 + partial=false → 自动重试成功，事件含 turn.status(retrying) 且 text.delta 连续；
 * 2. 429 Retry-After 2s → 重试一次成功；40s → 不重试、直接失败并提示稍后重试；
 * 3. partial=true 断流 → 不重试且落一条 truncated/failed 半截消息；
 * 4. receivedDeltas=0 → 不落空消息，但仍记录失败态与错误码。
 *
 * 故障与时钟全部在测试内注入，不连公网、不写死真实密钥。
 * 作者：Sam（@sam）
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_EVENTS_CHANNEL, isAppError, type AgentPushEvent } from '@aster/contracts';
import type { Transport } from '@aster/model-provider';
import { AgentEventHub, type IpcEventSender } from '../agent/event-hub.js';
import { createAgentStateStore } from './agent-state-store.js';
import { createHostAdapters, type HostAdapters } from './index.js';
import type { ModelSettingsPort, ModelSettingsRecordView } from './model-host.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'sk-test-0123456789abcdef';
const SIGNAL = new AbortController().signal;
const encoder = new TextEncoder();

const MESSAGES = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }];

function recordOf(): ModelSettingsRecordView {
  return {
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
}

function settingsStub(): ModelSettingsPort {
  return {
    list: () => [recordOf()],
    resolveSecret: async () => KEY,
    getPreferences: async () => ({ modelId: null }),
  };
}

function sse(content: string, finish: string | null = null): Uint8Array {
  return encoder.encode(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`,
  );
}

const SSE_DONE = encoder.encode('data: [DONE]\n\n');

function collectEvents(): { readonly sender: IpcEventSender; readonly events: AgentPushEvent[] } {
  const events: AgentPushEvent[] = [];
  return {
    sender: {
      send: (channel, payload) => {
        if (channel === AGENT_EVENTS_CHANNEL) events.push(payload as AgentPushEvent);
      },
      isDestroyed: () => false,
    },
    events,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待条件超时');
}

interface Harness {
  readonly host: HostAdapters;
  readonly store: ReturnType<typeof createAgentStateStore>;
  readonly recorder: ReturnType<typeof collectEvents>;
  dispose(): void;
}

function createHarness(
  transport: Transport,
  modelOptions: { cancelTimeoutMs?: number } = {},
): Harness {
  const root = mkdtempSync(join(tmpdir(), 'aster-retry-host-'));
  const store = createAgentStateStore(join(root, 'agent-state'));
  const hub = new AgentEventHub({ now: () => 1_700_000_000_000 });
  const recorder = collectEvents();
  hub.subscribe(recorder.sender);

  const host = createHostAdapters({
    recentStorePath: join(root, 'recent-projects.json'),
    agentStore: store,
    checkpointRoot: join(root, 'checkpoints'),
    events: hub,
    model: {
      settings: settingsStub(),
      transport,
      emit: (input) => hub.publish(input),
      // 单测不承受真实 1s/4s 退避
      retrySleep: async () => undefined,
      retryRandom: () => 0.5,
      ...modelOptions,
    },
  });
  return {
    host,
    store,
    recorder,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function startTurn(host: HostAdapters): Promise<{ sessionId: string; turnId: string }> {
  const created = await host.sessions.create({ traceId: TRACE_ID }, SIGNAL);
  const sent = await host.turns.send(
    { traceId: TRACE_ID, sessionId: created.sessionId, content: 'hi' },
    SIGNAL,
  );
  return { sessionId: created.sessionId, turnId: sent.turnId };
}

/** 首次网络失败（未产帧），第二次成功；requestId 每次尝试必须变化 */
function flakyNetworkTransport(counter: { calls: number }): Transport {
  return {
    async open() {
      counter.calls += 1;
      const attempt = counter.calls;
      if (attempt === 1) {
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          // 连接建立后立即断开：没有任何帧，partial=false
          body: {
            [Symbol.asyncIterator]: () => ({
              next: () =>
                Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })),
            }),
          } as AsyncIterable<Uint8Array>,
          text: async () => '',
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: (async function* (): AsyncGenerator<Uint8Array> {
          yield sse('重');
          yield sse('试', 'stop');
          yield SSE_DONE;
        })(),
        text: async () => '',
      };
    },
  };
}

/** 429 一次后成功；retryAfter 秒数可配 */
function rateLimitedTransport(counter: { calls: number }, retryAfterSec: number): Transport {
  return {
    async open() {
      counter.calls += 1;
      if (counter.calls > 1 && retryAfterSec <= 30) {
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: (async function* (): AsyncGenerator<Uint8Array> {
            yield sse('好了', 'stop');
            yield SSE_DONE;
          })(),
          text: async () => '',
        };
      }
      return {
        status: 429,
        headers: { 'retry-after': String(retryAfterSec) },
        body: (async function* (): AsyncGenerator<Uint8Array> {})(),
        text: async () => 'rate limited',
      };
    },
  };
}

const activeHarnesses: Harness[] = [];

function tracked(harness: Harness): Harness {
  activeHarnesses.push(harness);
  return harness;
}

afterEach(() => {
  while (activeHarnesses.length > 0) activeHarnesses.pop()?.dispose();
});

describe('运行时重试接线', () => {
  it('网络错误 + partial=false：自动重试成功，事件含 retrying 且 text.delta 连续', async () => {
    const counter = { calls: 0 };
    const harness = tracked(createHarness(flakyNetworkTransport(counter)));
    const { sessionId, turnId } = await startTurn(harness.host);
    const before = harness.recorder.events.length;

    const chatFn = harness.host.model?.chat;
    if (chatFn === undefined) throw new Error('model.chat 未装配');
    const result = (await chatFn(
      { traceId: TRACE_ID, sessionId, turnId, messages: MESSAGES },
      SIGNAL,
    )) as { text: string };

    const slice = harness.recorder.events.slice(before);
    expect(slice.map((event) => event.type)).toEqual([
      'turn.status',
      'text.delta',
      'text.delta',
      'turn.done',
    ]);
    expect(slice[0]?.payload['status']).toBe('retrying');
    expect(slice[0]?.payload['attempt']).toBe(2);
    expect(typeof slice[0]?.payload['delayMs']).toBe('number');
    // 重试前没有增量，成功后拼出的文本不会错位/重复
    expect(result.text).toBe('重试');
    expect(
      slice
        .filter((event) => event.type === 'text.delta')
        .map((e) => e.payload['text'])
        .join(''),
    ).toBe('重试');
    expect(counter.calls).toBe(2);
  });

  it('429 Retry-After=2s：重试一次后成功', async () => {
    const counter = { calls: 0 };
    const harness = tracked(createHarness(rateLimitedTransport(counter, 2)));
    const { sessionId, turnId } = await startTurn(harness.host);
    const before = harness.recorder.events.length;

    const chatFn = harness.host.model?.chat;
    if (chatFn === undefined) throw new Error('model.chat 未装配');
    const result = (await chatFn(
      { traceId: TRACE_ID, sessionId, turnId, messages: MESSAGES },
      SIGNAL,
    )) as { text: string };

    const slice = harness.recorder.events.slice(before);
    const retrying = slice.find((event) => event.type === 'turn.status');
    expect(retrying?.payload['delayMs']).toBe(2_000);
    expect(slice.at(-1)?.type).toBe('turn.done');
    expect(result.text).toBe('好了');
    expect(counter.calls).toBe(2);
  });

  it('429 Retry-After=40s：不重试，直接失败并提示稍后重试', async () => {
    const counter = { calls: 0 };
    const harness = tracked(createHarness(rateLimitedTransport(counter, 40)));
    const { sessionId, turnId } = await startTurn(harness.host);
    const before = harness.recorder.events.length;

    const chatFn = harness.host.model?.chat;
    if (chatFn === undefined) throw new Error('model.chat 未装配');
    const error = await chatFn(
      { traceId: TRACE_ID, sessionId, turnId, messages: MESSAGES },
      SIGNAL,
    ).catch((value: unknown) => value);

    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) expect(error.code).toBe('ASTER-MODEL-RATE-LIMIT');
    expect(counter.calls).toBe(1);
    const slice = harness.recorder.events.slice(before);
    expect(slice.map((event) => event.type)).toEqual(['error']);
    expect(slice[0]?.payload['message']).toBe('请求被限流，请稍后重试');
  });

  it('partial=true 断流：不重试，并落库 truncated/failed 半截消息', async () => {
    const counter = { calls: 0 };
    const transport: Transport = {
      async open() {
        counter.calls += 1;
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: (async function* (): AsyncGenerator<Uint8Array> {
            yield sse('你');
            yield sse('好');
            throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          })(),
          text: async () => '',
        };
      },
    };
    const harness = tracked(createHarness(transport));
    const { sessionId, turnId } = await startTurn(harness.host);
    const before = harness.recorder.events.length;

    const chatFn = harness.host.model?.chat;
    if (chatFn === undefined) throw new Error('model.chat 未装配');
    const error = await chatFn(
      { traceId: TRACE_ID, sessionId, turnId, messages: MESSAGES },
      SIGNAL,
    ).catch((value: unknown) => value);

    expect(isAppError(error)).toBe(true);
    expect(counter.calls).toBe(1);
    const slice = harness.recorder.events.slice(before);
    expect(slice.some((event) => event.type === 'turn.status')).toBe(false);
    expect(slice.at(-1)?.type).toBe('error');

    const persisted = await harness.store.readTask(sessionId);
    if (persisted === null) throw new Error('任务记录丢失');
    expect(persisted.view.runtimeStatus).toBe('failed');
    expect(persisted.view.lastErrorCode).toBe('ASTER-MODEL-NETWORK');
    const assistant = persisted.view.messages.filter((message) => message.role === 'assistant');
    expect(assistant).toHaveLength(1);
    expect(assistant[0]?.text).toBe('你好');
    expect(assistant[0]?.truncated).toBe(true);
    expect(assistant[0]?.streaming).toBe(false);
  });

  it('receivedDeltas=0 失败：不落空消息，但记录失败态与错误码', async () => {
    const counter = { calls: 0 };
    const transport: Transport = {
      async open() {
        counter.calls += 1;
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          // 连接建立后立即断开：没有任何帧，partial=false
          body: {
            [Symbol.asyncIterator]: () => ({
              next: () =>
                Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })),
            }),
          } as AsyncIterable<Uint8Array>,
          text: async () => '',
        };
      },
    };
    const harness = tracked(createHarness(transport));
    const { sessionId, turnId } = await startTurn(harness.host);

    const chatFn = harness.host.model?.chat;
    if (chatFn === undefined) throw new Error('model.chat 未装配');
    await chatFn({ traceId: TRACE_ID, sessionId, turnId, messages: MESSAGES }, SIGNAL).catch(
      () => undefined,
    );

    // 网络错误 partial=false：重试到上限（3 次），但一个字都没出
    expect(counter.calls).toBe(3);
    const persisted = await harness.store.readTask(sessionId);
    if (persisted === null) throw new Error('任务记录丢失');
    expect(persisted.view.runtimeStatus).toBe('failed');
    expect(persisted.view.lastErrorCode).toBe('ASTER-MODEL-NETWORK');
    expect(persisted.view.messages.filter((message) => message.role === 'assistant')).toHaveLength(
      0,
    );
  });
});

describe('取消等待上限', () => {
  it('Transport 忽略 abort：5s 后返回 cancelled=true/forced=true，落库完成且登记项注销', async () => {
    const forever: Transport = {
      async open() {
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: (async function* (): AsyncGenerator<Uint8Array> {
            yield sse('第一段');
            // 永远不结束，也故意不监听 abort：模拟底层不配合的传输
            await new Promise<never>(() => undefined);
          })(),
          text: async () => '',
        };
      },
    };
    const harness = tracked(createHarness(forever));
    const { sessionId, turnId } = await startTurn(harness.host);
    const before = harness.recorder.events.length;

    const chatFn = harness.host.model?.chat;
    if (chatFn === undefined) throw new Error('model.chat 未装配');
    const chat = chatFn({ traceId: TRACE_ID, sessionId, turnId, messages: MESSAGES }, SIGNAL).catch(
      () => undefined,
    );

    await waitFor(() =>
      harness.recorder.events.slice(before).some((event) => event.type === 'text.delta'),
    );

    // 先保留真实定时器：cancel 内部读盘是异步 I/O，需要等它把 5s 计时器排上
    const realSetTimeout = globalThis.setTimeout.bind(globalThis);
    vi.useFakeTimers();
    const cancelPromise = harness.host.turns.cancel(
      { traceId: TRACE_ID, sessionId, turnId },
      SIGNAL,
    );
    await new Promise<void>((resolve) => realSetTimeout(resolve, 20));
    // 推进 5s 触发等待上限
    await vi.advanceTimersByTimeAsync(5_000);
    const cancelled = await cancelPromise;
    vi.useRealTimers();

    expect(cancelled.cancelled).toBe(true);
    const done = harness.recorder.events.filter((event) => event.type === 'turn.done').at(-1);
    expect(done?.payload['finishReason']).toBe('cancelled');
    expect(done?.payload['forced']).toBe(true);

    const persisted = await harness.store.readTask(sessionId);
    if (persisted === null) throw new Error('任务记录丢失');
    expect(persisted.view.runtimeStatus).toBe('cancelled');
    expect(typeof persisted.view.cancelledAt).toBe('number');
    const assistant = persisted.view.messages.filter((message) => message.role === 'assistant');
    expect(assistant[0]?.text).toBe('第一段');
    expect(assistant[0]?.truncated).toBe(true);

    // 强制注销后登记项已不存在：第二次取消立即返回 false，不会再次挂 5s
    const second = await harness.host.turns.cancel(
      { traceId: TRACE_ID, sessionId, turnId },
      SIGNAL,
    );
    expect(second.cancelled).toBe(false);

    // 收尾：底层流仍悬挂，本用例只验证宿主不再等待它
    await Promise.race([chat, new Promise((resolve) => setTimeout(resolve, 10))]);
  });
});
