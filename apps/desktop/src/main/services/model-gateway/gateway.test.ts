/**
 * 网关编排：白名单、密钥不出网关、用量落库、错误与取消（spec/14 §2、§7）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createDiagnosticsBundle, countPlaintextSecrets } from './diagnostics.js';
import { GatewayError } from './errors.js';
import { streamChat } from './gateway.js';
import { SECRET, captureThrow, collectEvents, endpointOf, harnessOf } from './test-support.js';
import type { AdapterEvent, GatewayChatRequest, ProviderRequestPort } from './types.js';

function requestOf(overrides: Partial<GatewayChatRequest> = {}): GatewayChatRequest {
  return {
    requestId: 'req-1',
    endpointId: 'dep.deepseek',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
    maxOutputTokens: 256,
    metadata: { traceId: 'trace-1', sessionId: 'sess-1', purpose: 'chat' },
    ...overrides,
  };
}

const usageEvent: AdapterEvent = {
  type: 'gateway.usage',
  requestId: 'req-1',
  inputTokens: 12,
  outputTokens: 3,
  cachedTokens: 4,
  source: 'provider',
};

const textEvent: AdapterEvent = {
  type: 'gateway.text_delta',
  requestId: 'req-1',
  delta: '你好',
  index: 0,
};
const doneEvent: AdapterEvent = {
  type: 'gateway.done',
  requestId: 'req-1',
  finishReason: 'stop',
  durationMs: 5,
  firstTokenMs: 5,
};

describe('模型网关', () => {
  it('未注册 endpointId 直接拒绝，且不发生任何出网调用', async () => {
    const { deps, transport, usage } = harnessOf({ adapter: { events: [] } });
    const error = await captureThrow(
      streamChat(deps, requestOf({ endpointId: 'dep.unknown' }), new AbortController().signal),
    );
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).code).toBe('ASTER-MODEL-ENDPOINT-UNKNOWN');
    expect(transport.calls).toHaveLength(0);
    expect(usage).toHaveLength(0);
  });

  it('端口不在白名单 / 公网 HTTP / endpointId 为 URL 均被拒绝', async () => {
    const outside = harnessOf({ endpoint: endpointOf({ baseUrl: 'https://evil.example/v1' }) });
    const outsideError = await captureThrow(
      streamChat(outside.deps, requestOf(), new AbortController().signal),
    );
    expect((outsideError as GatewayError).code).toBe('ASTER-MODEL-EGRESS-DENIED');

    const insecure = harnessOf({ endpoint: endpointOf({ baseUrl: 'http://api.deepseek.com/v1' }) });
    const insecureError = await captureThrow(
      streamChat(insecure.deps, requestOf(), new AbortController().signal),
    );
    expect((insecureError as GatewayError).code).toBe('ASTER-MODEL-EGRESS-DENIED');

    const direct = harnessOf({ endpoint: endpointOf({ id: 'https://api.deepseek.com/v1' }) });
    const directError = await captureThrow(
      streamChat(
        direct.deps,
        requestOf({ endpointId: 'https://api.deepseek.com/v1' }),
        new AbortController().signal,
      ),
    );
    expect((directError as GatewayError).code).toBe('ASTER-MODEL-EGRESS-DENIED');
    expect(direct.transport.calls).toHaveLength(0);
  });

  it('缺少密钥时拒绝请求并按 auth 错误归类', async () => {
    const { deps, transport, usage } = harnessOf({ secret: null });
    const error = await captureThrow(streamChat(deps, requestOf(), new AbortController().signal));
    expect((error as GatewayError).code).toBe('ASTER-DEP-CREDENTIAL-MISSING');
    expect(transport.calls).toHaveLength(0);
    expect(usage).toHaveLength(0);
  });

  it('正常流：事件顺序、Provider 用量落库、日志与诊断包 0 明文', async () => {
    const harness = harnessOf({ adapter: { events: [usageEvent, textEvent, doneEvent] } });
    const events = await collectEvents(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect(events.map((event) => event.type)).toEqual([
      'gateway.started',
      'gateway.usage',
      'gateway.text_delta',
      'gateway.done',
    ]);
    expect(harness.usage[0]).toMatchObject({
      requestId: 'req-1',
      endpointId: 'dep.deepseek',
      inputTokens: 12,
      outputTokens: 3,
      totalTokens: 15,
      cachedTokens: 4,
      source: 'provider',
      status: 'success',
      traceId: 'trace-1',
    });
    expect(JSON.stringify(harness.logs).includes(SECRET)).toBe(false);
    expect(harness.logs.some((event) => event.code === 'MODEL-REQUEST-START')).toBe(true);

    const bundle = createDiagnosticsBundle({
      generatedAt: 1,
      endpoints: [
        {
          id: 'dep.deepseek',
          provider: 'deepseek',
          model: 'deepseek-chat',
          host: 'api.deepseek.com',
          enabled: true,
        },
      ],
      usage: harness.usage,
      logs: harness.logs.map((log) => ({
        code: log.code,
        requestId: log.requestId,
        endpointId: log.endpointId,
        message: log.message,
      })),
      secretStorageMode: 'system-keychain',
    });
    expect(countPlaintextSecrets(bundle, [SECRET])).toBe(0);
  });

  it('Provider 未返回 usage 时按估算降级落库', async () => {
    const harness = harnessOf({ adapter: { events: [textEvent, doneEvent], tokensPerCall: 10 } });
    await collectEvents(streamChat(harness.deps, requestOf(), new AbortController().signal));
    expect(harness.usage[0]).toMatchObject({
      source: 'estimated',
      status: 'success',
      inputTokens: 10,
      outputTokens: 10,
    });
  });

  it('流中报错：保留 partial 状态与错误码', async () => {
    const harness = harnessOf({
      adapter: {
        events: [textEvent, doneEvent],
        throwAt: 1,
        thrown: new GatewayError({
          code: 'ASTER-MODEL-SERVER',
          errorClass: 'server',
          message: '上游中断',
          partial: true,
          receivedDeltas: 1,
        }),
      },
    });
    const error = await captureThrow(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect(error).toBeInstanceOf(GatewayError);
    expect(harness.usage[0]).toMatchObject({ status: 'partial', errorCode: 'ASTER-MODEL-SERVER' });
  });

  it('2xx 无响应体：抛 STREAM-MALFORMED 且一律不可重试，网关不自动重试', async () => {
    // spec/14 §4.4 + ADR-026：partial 与否都不可重试；recoverActions 的 retry 仅用户显式触发
    const harness = harnessOf({ adapter: { events: [] }, transport: { nullBody: true } });
    const error = await captureThrow(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect((error as GatewayError).code).toBe('ASTER-MODEL-STREAM-MALFORMED');
    expect((error as GatewayError).retryableHint).toBe(false);
    expect((error as GatewayError).partial).toBe(false);
    // 只出网一次：网关层没有对该码的自动重试循环
    expect(harness.transport.calls).toHaveLength(1);
    expect(harness.usage[0]).toMatchObject({
      status: 'error',
      errorCode: 'ASTER-MODEL-STREAM-MALFORMED',
    });
  });

  it('HTTP 401：按鉴权错误落库并保留 httpStatus', async () => {
    const harness = harnessOf({
      adapter: {
        events: [],
        classifyWith: (httpStatus) =>
          new GatewayError({
            code: 'ASTER-MODEL-AUTH',
            errorClass: 'auth',
            message: '上游鉴权失败',
            ...(httpStatus !== undefined ? { httpStatus } : {}),
          }),
      },
      transport: { status: 401, bodyText: '{"error":{"message":"invalid api key"}}' },
    });
    const error = await captureThrow(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect((error as GatewayError).code).toBe('ASTER-MODEL-AUTH');
    expect(harness.usage[0]).toMatchObject({
      status: 'error',
      httpStatus: 401,
      errorCode: 'ASTER-MODEL-AUTH',
    });
  });

  it('取消：传输层 AbortError → cancelled 状态且不抛未知错误', async () => {
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    const harness = harnessOf({
      adapter: {
        events: [],
        classifyWith: () =>
          new GatewayError({
            code: 'ASTER-MODEL-CANCELLED',
            errorClass: 'cancelled',
            message: '已取消',
          }),
      },
      transport: { fail: abort },
    });
    const error = await captureThrow(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect((error as GatewayError).errorClass).toBe('cancelled');
    expect(harness.usage[0]).toMatchObject({
      status: 'cancelled',
      errorCode: 'ASTER-MODEL-CANCELLED',
    });
  });

  // —— 流式计时器（spec/14 §7.3：首字节 30s / 空闲 60s；此处注入毫秒级阈值真跑） ——

  it('首字节守卫：阈值内无任何上游事件 → TIMEOUT，partial=false，并终止上游', async () => {
    const harness = harnessOf({
      adapter: { events: [textEvent, doneEvent], firstEventDelayMs: 200 },
      timers: { firstByteMs: 40, idleMs: 500 },
    });
    const error = await captureThrow(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).code).toBe('ASTER-MODEL-TIMEOUT');
    expect((error as GatewayError).retryableHint).toBe(true);
    // 未收到任何 delta：partial 必须为 false，运行时才允许重试
    expect((error as GatewayError).partial).toBe(false);
    expect((error as GatewayError).receivedDeltas).toBe(0);
    expect(harness.transport.aborted).toBe(true);
    expect(harness.usage[0]).toMatchObject({
      status: 'error',
      errorCode: 'ASTER-MODEL-TIMEOUT',
    });
  });

  it('首字节后停滞超过阈值 → STREAM-STALLED，partial 随已收 delta 为 true', async () => {
    const harness = harnessOf({
      adapter: { events: [textEvent, doneEvent], gapMs: 200 },
      timers: { firstByteMs: 500, idleMs: 50 },
    });
    const error = await captureThrow(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect((error as GatewayError).code).toBe('ASTER-MODEL-STREAM-STALLED');
    expect((error as GatewayError).errorClass).toBe('timeout');
    expect((error as GatewayError).retryableHint).toBe(true);
    expect((error as GatewayError).partial).toBe(true);
    expect((error as GatewayError).receivedDeltas).toBe(1);
    expect(harness.transport.aborted).toBe(true);
    // partial=true 时运行时不得自动重试；网关本身也不重发
    expect(harness.usage[0]).toMatchObject({
      status: 'partial',
      errorCode: 'ASTER-MODEL-STREAM-STALLED',
    });
    expect(harness.transport.calls).toHaveLength(1);
  });

  it('每收到一个新 chunk 重置空闲计时：间隔小于阈值时持续输出不触发', async () => {
    const deltas: AdapterEvent[] = Array.from({ length: 20 }, (_, index) => ({
      ...textEvent,
      delta: `片段${String(index)}`,
    }));
    const harness = harnessOf({
      adapter: { events: [...deltas, doneEvent], gapMs: 15 },
      timers: { firstByteMs: 500, idleMs: 120 },
    });
    const events = await collectEvents(
      streamChat(harness.deps, requestOf(), new AbortController().signal),
    );
    expect(events.filter((event) => event.type === 'gateway.text_delta')).toHaveLength(20);
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
    expect(harness.transport.aborted).toBe(false);
    expect(harness.usage[0]).toMatchObject({ status: 'success' });
  });

  // —— F-MDL-05：用量记录与实际发出模型一致（计量/成本/合规归因）——

  it('项目覆盖（请求模型 ≠ 端点默认）：用量与 started 事件都记实际发出模型', async () => {
    const harness = harnessOf({ adapter: { events: [usageEvent, textEvent, doneEvent] } });
    const events = await collectEvents(
      streamChat(
        harness.deps,
        requestOf({ model: 'deepseek-reasoner' }),
        new AbortController().signal,
      ),
    );
    const sentModel = harness.transport.calls[0]?.['body']?.['model'];
    // 实际发出的必须是覆盖值，而非端点声明的 deepseek-chat
    expect(sentModel).toBe('deepseek-reasoner');
    expect(harness.usage[0]?.['model']).toBe(sentModel);
    expect(events.find((event) => event.type === 'gateway.started')?.['model']).toBe(sentModel);
    expect(
      harness.logs.find((log) => log.code === 'MODEL-REQUEST-START')?.['fields']?.['model'],
    ).toBe(sentModel);
  });

  it('请求体模型为空串（非法）时回落端点默认，绝不把空值写进用量', async () => {
    // 真实适配器会做 `request.model === '' ? endpoint.model` 的回落；
    // 此处用假适配器直接发出空串，专门验证 resolveSentModel 的兜底：空串不得进入审计。
    const harness = harnessOf({ adapter: { events: [textEvent, doneEvent] } });
    await collectEvents(
      streamChat(harness.deps, requestOf({ model: '' }), new AbortController().signal),
    );
    expect(harness.transport.calls[0]?.['body']?.['model']).toBe('');
    expect(harness.usage[0]?.['model']).toBe('deepseek-chat');
  });

  it('失败路径同样记实际发出模型：覆盖值不得被端点默认覆盖', async () => {
    const harness = harnessOf({
      adapter: {
        events: [],
        classifyWith: () =>
          new GatewayError({
            code: 'ASTER-MODEL-AUTH',
            errorClass: 'auth',
            message: '上游鉴权失败',
          }),
      },
      transport: { status: 401, bodyText: '{"error":{"message":"invalid api key"}}' },
    });
    await captureThrow(
      streamChat(
        harness.deps,
        requestOf({ model: 'deepseek-reasoner' }),
        new AbortController().signal,
      ),
    );
    expect(harness.usage[0]).toMatchObject({
      model: 'deepseek-reasoner',
      status: 'error',
      errorCode: 'ASTER-MODEL-AUTH',
    });
  });

  it('请求体模型名非法（空/非字符串）时回落端点默认，绝不写入 undefined', async () => {
    // 适配器缺陷兜底：请求体 model 缺失合法字符串时，记录仍为端点默认（最低优先级）
    const brokenAdapter = {
      buildRequest(): ProviderRequestPort {
        return {
          url: 'https://api.deepseek.com/v1/chat/completions',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: { model: 123 },
        };
      },
      parseStream(): AsyncIterable<AdapterEvent> {
        return (async function* (): AsyncGenerator<AdapterEvent> {
          yield doneEvent;
        })();
      },
      classifyError: (): GatewayError =>
        new GatewayError({ code: 'ASTER-MODEL-UNKNOWN', errorClass: 'unknown', message: 'x' }),
      estimateTokens: (): number => 1,
    };
    const harness = harnessOf({ adapter: { events: [] } });
    harness.deps.adapters = { create: () => brokenAdapter };
    await collectEvents(streamChat(harness.deps, requestOf(), new AbortController().signal));
    expect(harness.usage[0]?.['model']).toBe('deepseek-chat');
  });
});
