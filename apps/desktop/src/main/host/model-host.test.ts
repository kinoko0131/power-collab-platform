/**
 * 模型宿主真实链路用例（K1 接通 M3）。
 *
 * 覆盖：
 * 1. `model.list` 从设置记录派生并叠加内置 DeepSeek，永不返回 UNAVAILABLE；
 * 2. 缺密钥 / 未注入 K3 端口时 `model.chat` fail-closed（ASTER-SECRET-UNAVAILABLE）；
 * 3. 注入 mock 传输后经真实 `streamChat` 跑通聚合与流式投影；
 * 4. 网关错误码原样收敛到契约错误码（限流 / 服务端 / 首字节超时 / 流停滞）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { isAppError } from '@aster/contracts';
import { VirtualClock, createTimedTransport, type Transport } from '@aster/model-provider';
import { AgentEventHub, type IpcEventSender } from '../agent/event-hub.js';
import {
  createModelHost,
  type ModelSettingsPort,
  type ModelSettingsRecordView,
} from './model-host.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const KEY = 'sk-test-0123456789abcdef';

const MESSAGES = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }];

function recordOf(overrides: Partial<ModelSettingsRecordView> = {}): ModelSettingsRecordView {
  return {
    endpointId: 'discovered',
    label: '自建端点',
    provider: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyRef: 'model.discovered.api_key',
    contextWindowLimit: 64_000,
    maxOutputTokens: 512,
    enabled: true,
    ...overrides,
  };
}

/** K3 端口的测试替身：记录来自设置仓库，密钥可按端点返回或缺失 */
function settingsStub(input: {
  records?: readonly ModelSettingsRecordView[];
  keys?: Readonly<Record<string, string | null>>;
  preferred?: string | null;
  throwOnPreferences?: boolean;
}): ModelSettingsPort {
  return {
    list: () => input.records ?? [],
    resolveSecret: async (endpointId) => input.keys?.[endpointId] ?? null,
    getPreferences: async () => {
      if (input.throwOnPreferences === true) {
        throw new Error('preferences unavailable');
      }
      return { modelId: input.preferred ?? null };
    },
  };
}

const DEEPSEEK_SSE = [
  'data: {"choices":[{"index":0,"delta":{"reasoning_content":"先想"},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"content":"你好"},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"content":"，世界"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":4,"prompt_cache_hit_tokens":0}}\n\n',
  'data: [DONE]\n\n',
];

function successTransport(): Transport {
  return createTimedTransport({
    chunks: DEEPSEEK_SSE,
    timing: { firstByteDelayMs: 0, interChunkMs: 0 },
    clock: new VirtualClock(),
  });
}

/** 记录通过真实事件中心下发的事件（seq 由 hub 分配） */
function collectEvents(): {
  readonly sender: IpcEventSender;
  readonly events: Array<{ type: string; seq: number }>;
} {
  const events: Array<{ type: string; seq: number }> = [];
  return {
    sender: {
      send: (_channel, payload) => {
        const event = payload as { type: string; seq: number };
        events.push({ type: event.type, seq: event.seq });
      },
      isDestroyed: () => false,
    },
    events,
  };
}

describe('model.list：设置记录派生 + 内置 DeepSeek', () => {
  it('无设置端口时仍返回内置项且标记默认', async () => {
    const host = createModelHost();
    const listed = await host.list();
    expect(listed.models).toEqual([
      {
        id: 'deepseek',
        displayName: 'DeepSeek Chat',
        provider: 'deepseek',
        isDefault: true,
        model: 'deepseek-chat',
        source: 'preset',
      },
      {
        id: 'deepseek-reasoner',
        displayName: 'DeepSeek Reasoner',
        provider: 'deepseek',
        isDefault: false,
        model: 'deepseek-reasoner',
        source: 'preset',
      },
    ]);
  });

  it('合并启用记录；偏好项优先作为默认；禁用记录不出现', async () => {
    const host = createModelHost({
      settings: settingsStub({
        records: [
          recordOf({ endpointId: 'ep-a', label: '端点 A', provider: 'deepseek' }),
          recordOf({ endpointId: 'ep-b', label: '端点 B' }),
          recordOf({ endpointId: 'ep-off', label: '已禁用', enabled: false }),
        ],
        preferred: 'ep-b',
      }),
    });
    const listed = await host.list();
    expect(listed.models.map((model) => model.id)).toEqual([
      'deepseek',
      'deepseek-reasoner',
      'ep-a',
      'ep-b',
    ]);
    expect(listed.models.find((model) => model.id === 'ep-b')?.isDefault).toBe(true);
  });

  it('设置仓库不可读时退回内置项（打开应用不至于不可用）', async () => {
    const broken: ModelSettingsPort = {
      list: () => {
        throw new Error('store unavailable');
      },
      resolveSecret: async () => null,
      getPreferences: async () => {
        throw new Error('preferences unavailable');
      },
    };
    const listed = await createModelHost({ settings: broken }).list();
    expect(listed.models).toHaveLength(2);
    expect(listed.models[0]?.id).toBe('deepseek');
    expect(listed.models[0]?.isDefault).toBe(true);
  });
});

describe('model.chat：鉴权 fail-closed', () => {
  it('未注入 K3 端口时返回 ASTER-SECRET-UNAVAILABLE（不是 UNIMPLEMENTED）', async () => {
    const host = createModelHost();
    const error = await host
      .chat({ traceId: TRACE_ID, messages: MESSAGES }, new AbortController().signal)
      .catch((value: unknown) => value);
    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) expect(error.code).toBe('ASTER-SECRET-UNAVAILABLE');
  });

  it('端点存在但密钥为空同样 fail-closed', async () => {
    const host = createModelHost({
      settings: settingsStub({
        records: [recordOf({ endpointId: 'deepseek', provider: 'deepseek' })],
        keys: { deepseek: null },
      }),
    });
    const error = await host
      .chat({ traceId: TRACE_ID, messages: MESSAGES }, new AbortController().signal)
      .catch((value: unknown) => value);
    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) expect(error.code).toBe('ASTER-SECRET-UNAVAILABLE');
  });

  it('未知 modelId 返回 ASTER-MODEL-ENDPOINT-UNKNOWN', async () => {
    const host = createModelHost({ settings: settingsStub({ keys: { deepseek: KEY } }) });
    const error = await host
      .chat(
        { traceId: TRACE_ID, modelId: 'missing', messages: MESSAGES },
        new AbortController().signal,
      )
      .catch((value: unknown) => value);
    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) expect(error.code).toBe('ASTER-MODEL-ENDPOINT-UNKNOWN');
  });

  it('P0-2 超上下文预算：发请求前返回 ASTER-MODEL-CONTEXT，且不打开传输', async () => {
    let transportCalls = 0;
    const host = createModelHost({
      settings: settingsStub({
        records: [
          recordOf({ endpointId: 'small', contextWindowLimit: 8_192, maxOutputTokens: 512 }),
        ],
        keys: { small: KEY },
        preferred: 'small',
      }),
      transport: {
        open: () => {
          transportCalls += 1;
          throw new Error('预算超限时不得出网');
        },
      } as unknown as Transport,
    });

    const huge = 'x'.repeat(20_000);
    const error = await host
      .chat(
        {
          traceId: TRACE_ID,
          modelId: 'small',
          messages: [{ role: 'user', content: [{ type: 'text', text: huge }] }],
        },
        new AbortController().signal,
      )
      .catch((value: unknown) => value);

    expect(isAppError(error)).toBe(true);
    if (!isAppError(error)) return;
    expect(error.code).toBe('ASTER-MODEL-CONTEXT');
    expect(error.details?.['windowTokens']).toBe(8_192);
    expect(error.details?.['inputLimit']).toBe(3_276);
    expect(typeof error.details?.['estimatedInputTokens']).toBe('number');
    expect(transportCalls).toBe(0);
  });

  it('生产 profile 拒绝公网端点（ASTER-MODEL-EGRESS-DENIED）且不发起网络请求', async () => {
    let transportCalls = 0;
    const host = createModelHost({
      settings: settingsStub({
        records: [recordOf({ endpointId: 'cloud' })],
        keys: { cloud: KEY },
      }),
      profile: 'production',
      transport: {
        open: () => {
          transportCalls += 1;
          throw new Error('生产 profile 不得出网');
        },
      } as unknown as Transport,
    });
    const listed = await host.list();
    expect(listed.models).toEqual([]);
    const error = await host
      .chat(
        { traceId: TRACE_ID, modelId: 'cloud', messages: MESSAGES },
        new AbortController().signal,
      )
      .catch((value: unknown) => value);
    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) expect(error.code).toBe('ASTER-MODEL-EGRESS-DENIED');
    expect(transportCalls).toBe(0);
  });

  it('生产 profile 无私有端点时 fail-closed（ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED）', async () => {
    const host = createModelHost({ settings: settingsStub({}), profile: 'production' });
    const error = await host
      .chat({ traceId: TRACE_ID, messages: MESSAGES }, new AbortController().signal)
      .catch((value: unknown) => value);
    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) expect(error.code).toBe('ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED');
  });
});

describe('model.chat：真实 streamChat 聚合与流式投影', () => {
  it('注入 mock 传输后返回全文、用量与 modelId', async () => {
    const host = createModelHost({
      settings: settingsStub({ keys: { deepseek: KEY } }),
      transport: successTransport(),
    });
    const result = await host.chat(
      { traceId: TRACE_ID, messages: MESSAGES },
      new AbortController().signal,
    );
    expect(result).toEqual({
      text: '你好，世界',
      finishReason: 'stop',
      usage: { promptTokens: 12, completionTokens: 4 },
      modelId: 'deepseek',
    });
  });

  it('带 sessionId+turnId 时推送 text.delta，seq 严格递增并以 turn.done 收尾', async () => {
    const hub = new AgentEventHub({ now: () => 1_700_000_000_000 });
    const collected = collectEvents();
    hub.subscribe(collected.sender);
    const host = createModelHost({
      settings: settingsStub({ keys: { deepseek: KEY } }),
      transport: successTransport(),
      emit: (input) => {
        hub.publish(input);
      },
    });

    await host.chat(
      {
        traceId: TRACE_ID,
        sessionId: 's-1',
        turnId: 't-1',
        messages: MESSAGES,
      },
      new AbortController().signal,
    );
    await tick();

    const seqs = collected.events.map((event) => event.seq);
    expect(collected.events[0]?.type).toBe('text.delta');
    expect(collected.events.at(-1)?.type).toBe('turn.done');
    // text.delta 可能被事件中心按背压策略合并（seq 留最新值），因此只断言送达序列严格递增
    expect(new Set(seqs).size).toBe(seqs.length);
    for (let index = 1; index < seqs.length; index += 1) {
      expect(seqs[index]).toBeGreaterThan(seqs[index - 1] ?? 0);
    }
    expect(seqs[0]).toBeGreaterThanOrEqual(1);
  });

  it('不带 sessionId+turnId 时纯聚合、不产生任何推送', async () => {
    const emitted: string[] = [];
    const host = createModelHost({
      settings: settingsStub({ keys: { deepseek: KEY } }),
      transport: successTransport(),
      emit: (input) => {
        emitted.push(input.type);
      },
    });
    await host.chat({ traceId: TRACE_ID, messages: MESSAGES }, new AbortController().signal);
    expect(emitted).toEqual([]);
  });
});

describe('model.chat：网关错误码收敛', () => {
  async function expectCode(
    transport: Transport,
    code: string,
    streamTimers?: { firstByteMs: number; idleMs: number },
  ): Promise<void> {
    const host = createModelHost({
      settings: settingsStub({ keys: { deepseek: KEY } }),
      transport,
      // 可重试错误会被运行时重试到上限；单测跳过真实 1s/4s 退避
      retrySleep: async () => undefined,
      ...(streamTimers === undefined ? {} : { streamTimers }),
    });
    const error = await host
      .chat({ traceId: TRACE_ID, messages: MESSAGES }, new AbortController().signal)
      .catch((value: unknown) => value);
    expect(isAppError(error)).toBe(true);
    if (isAppError(error)) expect(error.code).toBe(code);
  }

  it('429 → ASTER-MODEL-RATE-LIMIT', async () => {
    await expectCode(
      createTimedTransport({
        chunks: [],
        timing: { firstByteDelayMs: 0, interChunkMs: 0 },
        clock: new VirtualClock(),
        status: 429,
        headers: { 'retry-after': '2' },
      }),
      'ASTER-MODEL-RATE-LIMIT',
    );
  });

  it('500 → ASTER-MODEL-SERVER', async () => {
    await expectCode(
      createTimedTransport({
        chunks: [],
        timing: { firstByteDelayMs: 0, interChunkMs: 0 },
        clock: new VirtualClock(),
        status: 500,
      }),
      'ASTER-MODEL-SERVER',
    );
  });

  it('首字节超时 → ASTER-MODEL-TIMEOUT（计时器由网关负责）', async () => {
    const hanging: Transport = {
      async open(_request, signal) {
        return {
          status: 200,
          headers: {},
          body: {
            // 永不产出，直到网关超时 abort：模拟真实传输对 signal 的响应
            [Symbol.asyncIterator]: () => ({
              next: () =>
                new Promise<IteratorResult<Uint8Array>>((_, reject) => {
                  signal.addEventListener('abort', () => {
                    reject(new Error('aborted'));
                  });
                }),
            }),
          },
          text: async () => '',
        };
      },
    };
    await expectCode(hanging, 'ASTER-MODEL-TIMEOUT', { firstByteMs: 10, idleMs: 60_000 });
  });

  it('首包后停流 → ASTER-MODEL-STREAM-STALLED', async () => {
    const stalling: Transport = {
      async open(_request, signal) {
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: (async function* (): AsyncGenerator<Uint8Array> {
            yield new TextEncoder().encode(
              'data: {"choices":[{"index":0,"delta":{"content":"a"},"finish_reason":null}]}\n\n',
            );
            await new Promise<never>((_, reject) => {
              signal.addEventListener('abort', () => {
                reject(new Error('aborted'));
              });
            });
          })(),
          text: async () => '',
        };
      },
    };
    await expectCode(stalling, 'ASTER-MODEL-STREAM-STALLED', {
      firstByteMs: 10,
      idleMs: 10,
    });
  });
});

function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
