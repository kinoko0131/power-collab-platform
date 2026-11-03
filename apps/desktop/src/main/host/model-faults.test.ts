/**
 * C-3：模型链路断流 / 限流 / 超时的端到端取证。
 *
 * 故障全部在测试内注入（自定义 Transport / 既有 createTimedTransport），
 * 不连公网、不依赖真实密钥；断言覆盖：
 * 1. 契约错误码与 partial/receivedDeltas；
 * 2. UI 侧事件序列（text.delta* → error，且绝不出现 turn.done）；
 * 3. 重试边界的判定依据（网关自身不重试，运行时按 decideRetry 执行）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { isAppError } from '@aster/contracts';
import { VirtualClock, createTimedTransport, type Transport } from '@aster/model-provider';
import { AgentEventHub, type IpcEventSender } from '../agent/event-hub.js';
import { decideRetry } from './model-retry.js';
import {
  createModelHost,
  type ModelSettingsPort,
  type ModelSettingsRecordView,
} from './model-host.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'sk-test-0123456789abcdef';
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

interface Captured {
  readonly sender: IpcEventSender;
  readonly events: Array<{ type: string; seq: number; payload: Record<string, unknown> }>;
}

function collectEvents(): Captured {
  const events: Captured['events'] = [];
  return {
    sender: {
      send: (_channel, payload) => {
        const event = payload as { type: string; seq: number; payload: Record<string, unknown> };
        events.push({ type: event.type, seq: event.seq, payload: event.payload });
      },
      isDestroyed: () => false,
    },
    events,
  };
}

function sse(content: string): Uint8Array {
  return new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
  );
}

/** 断流：两段内容后连接被重置（ECONNRESET），既无 [DONE] 也无 finish_reason */
function resetTransport(): Transport {
  return {
    async open() {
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
}

/** 空闲超时：一段内容后不再产帧，直到网关 abort */
function stallTransport(): Transport {
  return {
    async open(_request, signal) {
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: (async function* (): AsyncGenerator<Uint8Array> {
          yield sse('你');
          await new Promise<never>((_, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
          });
        })(),
        text: async () => '',
      };
    },
  };
}

/** 首字节超时：永不产帧 */
function hangTransport(): Transport {
  return {
    async open(_request, signal) {
      return {
        status: 200,
        headers: {},
        body: {
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise<IteratorResult<Uint8Array>>((_, reject) => {
                signal.addEventListener('abort', () => reject(new Error('aborted')));
              }),
          }),
        },
        text: async () => '',
      };
    },
  };
}

/** 统计真实发起次数：证明网关自身没有偷偷重试 */
function counting(inner: Transport, counter: { calls: number }): Transport {
  return {
    open: (request, signal) => {
      counter.calls += 1;
      return inner.open(request, signal);
    },
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function textOf(captured: Captured): string {
  return captured.events
    .filter((event) => event.type === 'text.delta')
    .map((event) => (typeof event.payload['text'] === 'string' ? event.payload['text'] : ''))
    .join('');
}

describe('C-3 断流：中途连接重置', () => {
  it('报 ASTER-MODEL-NETWORK 且 partial=true，UI 只收到 error 不收到 turn.done', async () => {
    const hub = new AgentEventHub({ now: () => 1_700_000_000_000 });
    const captured = collectEvents();
    hub.subscribe(captured.sender);
    const host = createModelHost({
      settings: settingsStub(),
      transport: resetTransport(),
      emit: (input) => hub.publish(input),
    });

    const error = await host
      .chat(
        { traceId: TRACE_ID, sessionId: 's-1', turnId: 't-1', messages: MESSAGES },
        new AbortController().signal,
      )
      .then(
        (result) => ({ unexpected: result }),
        (value: unknown) => value,
      );
    await tick();

    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) {
      expect(error.code).toBe('ASTER-MODEL-NETWORK');
      expect(error.details?.['partial']).toBe(true);
      expect(error.details?.['receivedDeltas']).toBe(2);
      expect(error.details?.['attempt']).toBe(1);
    }
    // 完整结果没有被返回：半截内容不能伪装成成功
    expect(error).not.toHaveProperty('text');

    const types = captured.events.map((event) => event.type);
    expect(types[0]).toBe('text.delta');
    expect(types.at(-1)).toBe('error');
    expect(types).not.toContain('turn.done');
    expect(textOf(captured)).toBe('你好');
    const errorEvent = captured.events.at(-1);
    expect(errorEvent?.payload['code']).toBe('ASTER-MODEL-NETWORK');
    expect(errorEvent?.payload['partial']).toBe(true);
    expect(errorEvent?.payload['receivedDeltas']).toBe(2);

    // 已收内容 → 部分输出，运行时不得自动重试
    const decision = decideRetry({
      errorClass: 'network',
      retryableHint: true,
      partial: true,
      attempt: 1,
    });
    expect(decision).toEqual({ retry: false, reason: 'partial_output' });
  });
});

describe('C-3 限流：HTTP 429 映射与重试边界', () => {
  it('报 ASTER-MODEL-RATE-LIMIT 并透出 retry-after；运行时最多 3 次尝试', async () => {
    const hub = new AgentEventHub({ now: () => 1_700_000_000_000 });
    const captured = collectEvents();
    hub.subscribe(captured.sender);
    const counter = { calls: 0 };
    const host = createModelHost({
      settings: settingsStub(),
      transport: counting(
        createTimedTransport({
          chunks: [],
          timing: { firstByteDelayMs: 0, interChunkMs: 0 },
          clock: new VirtualClock(),
          status: 429,
          headers: { 'retry-after': '2' },
        }),
        counter,
      ),
      emit: (input) => hub.publish(input),
      // 单测跳过真实退避，只验证结构与次数
      retrySleep: async () => undefined,
      retryRandom: () => 0.5,
    });

    const error = await host
      .chat(
        { traceId: TRACE_ID, sessionId: 's-1', turnId: 't-1', messages: MESSAGES },
        new AbortController().signal,
      )
      .catch((value: unknown) => value);
    await tick();

    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) {
      expect(error.code).toBe('ASTER-MODEL-RATE-LIMIT');
      expect(error.details?.['retryableHint']).toBe(true);
      expect(error.details?.['retryAfterMs']).toBe(2_000);
      expect(error.details?.['partial']).toBe(false);
      expect(error.details?.['attempt']).toBe(3);
    }
    // 可重试错误 + partial=false：宿主自动重试到上限（总尝试 3 次）
    expect(counter.calls).toBe(3);
    expect(captured.events.map((event) => event.type)).toEqual([
      'turn.status',
      'turn.status',
      'error',
    ]);
    expect(captured.events[0]?.payload['status']).toBe('retrying');
    expect(captured.events[2]?.payload['code']).toBe('ASTER-MODEL-RATE-LIMIT');
    expect(captured.events[2]?.payload['retryAfterMs']).toBe(2_000);

    // 运行时重试边界：第 1→2 次服从 Retry-After，第 3 次必须停止
    expect(
      decideRetry({
        errorClass: 'rate_limit',
        retryableHint: true,
        partial: false,
        attempt: 1,
        retryAfterMs: 2_000,
        random: () => 0.5,
      }),
    ).toEqual({ retry: true, nextAttempt: 2, delayMs: 2_000 });
    expect(
      decideRetry({
        errorClass: 'rate_limit',
        retryableHint: true,
        partial: false,
        attempt: 3,
        retryAfterMs: 2_000,
      }),
    ).toEqual({ retry: false, reason: 'attempts_exhausted' });
  });
});

describe('C-3 超时：首字节与空闲两种停点', () => {
  it('首字节超时 → ASTER-MODEL-TIMEOUT，partial=false 且无任何 text.delta', async () => {
    const hub = new AgentEventHub({ now: () => 1_700_000_000_000 });
    const captured = collectEvents();
    hub.subscribe(captured.sender);
    const counter = { calls: 0 };
    const host = createModelHost({
      settings: settingsStub(),
      transport: counting(hangTransport(), counter),
      streamTimers: { firstByteMs: 10, idleMs: 60_000 },
      emit: (input) => hub.publish(input),
      // partial=false 属可重试超时：用零等待验证重试计数，避免 5s 测试耗时
      retrySleep: async () => undefined,
      retryRandom: () => 0.5,
    });

    const error = await host
      .chat(
        { traceId: TRACE_ID, sessionId: 's-1', turnId: 't-1', messages: MESSAGES },
        new AbortController().signal,
      )
      .catch((value: unknown) => value);
    await tick();

    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) {
      expect(error.code).toBe('ASTER-MODEL-TIMEOUT');
      expect(error.details?.['partial']).toBe(false);
      expect(error.details?.['receivedDeltas']).toBe(0);
      expect(error.details?.['attempt']).toBe(3);
    }
    expect(counter.calls).toBe(3);
    expect(captured.events.map((event) => event.type)).toEqual([
      'turn.status',
      'turn.status',
      'error',
    ]);
    expect(captured.events[2]?.payload['code']).toBe('ASTER-MODEL-TIMEOUT');
    expect(captured.events[2]?.payload['partial']).toBe(false);
  });

  it('空闲超时 → ASTER-MODEL-STREAM-STALLED，已收增量保留并标记 partial', async () => {
    const hub = new AgentEventHub({ now: () => 1_700_000_000_000 });
    const captured = collectEvents();
    hub.subscribe(captured.sender);
    const host = createModelHost({
      settings: settingsStub(),
      transport: stallTransport(),
      streamTimers: { firstByteMs: 10, idleMs: 10 },
      emit: (input) => hub.publish(input),
    });

    const error = await host
      .chat(
        { traceId: TRACE_ID, sessionId: 's-1', turnId: 't-1', messages: MESSAGES },
        new AbortController().signal,
      )
      .catch((value: unknown) => value);
    await tick();

    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) {
      expect(error.code).toBe('ASTER-MODEL-STREAM-STALLED');
      expect(error.details?.['partial']).toBe(true);
      expect(error.details?.['receivedDeltas']).toBe(1);
    }
    const types = captured.events.map((event) => event.type);
    expect(types[0]).toBe('text.delta');
    expect(types.at(-1)).toBe('error');
    expect(types).not.toContain('turn.done');
    expect(textOf(captured)).toBe('你');

    // 空闲超时属于 timeout 分类；已有部分输出时不可自动重试
    expect(
      decideRetry({ errorClass: 'timeout', retryableHint: true, partial: true, attempt: 1 }),
    ).toEqual({ retry: false, reason: 'partial_output' });
  });
});
