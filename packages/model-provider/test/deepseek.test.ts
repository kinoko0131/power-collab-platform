/**
 * DeepSeek 官方适配器（cassette 回放，不联网）：流式归一化、usage、工具参数拼接、错误分类。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createDeepSeekAdapter } from '../src/adapter/deepseek.js';
import { isGatewayError } from '../src/errors.js';
import { CassetteTransport, hashProviderRequest } from '../src/transport/cassette.js';
import type { Diagnostics } from './diagnostics.js';
import {
  collect,
  contextOf,
  doneFrame,
  endpointOf,
  frameOf,
  requestOf,
  textChunk,
} from './support.js';

function streamOf(frames: string[]): AsyncIterable<Uint8Array> {
  return (async function* (): AsyncGenerator<Uint8Array> {
    const encoder = new TextEncoder();
    for (const frame of frames) yield encoder.encode(frame);
  })();
}

function offlineTransport(): CassetteTransport {
  // 只为满足适配器构造入参；parseStream 测试不经过传输层
  return new CassetteTransport([]);
}

describe('DeepSeek 适配器', () => {
  it('把文本/推理增量、usage 与 finish_reason 归一化为统一事件', async () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const { ctx } = contextOf();
    const frames = [
      frameOf({
        choices: [{ index: 0, delta: { reasoning_content: '先思考' }, finish_reason: null }],
      }),
      textChunk('你'),
      textChunk('好'),
      frameOf({
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 3, prompt_cache_hit_tokens: 4 },
      }),
      doneFrame(),
    ];
    const events = await collect(adapter.parseStream(streamOf(frames), ctx));
    expect(events.map((event) => event.type)).toEqual([
      'gateway.reasoning_delta',
      'gateway.text_delta',
      'gateway.text_delta',
      'gateway.usage',
      'gateway.done',
    ]);
    const usage = events.find((event) => event.type === 'gateway.usage');
    expect(usage).toMatchObject({
      inputTokens: 12,
      outputTokens: 3,
      cachedTokens: 4,
      source: 'provider',
    });
    const done = events.find((event) => event.type === 'gateway.done');
    expect(done).toMatchObject({ finishReason: 'stop' });
  });

  it('跨分片拼接工具参数，只在完整后解析（不允许按分片 JSON.parse）', async () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const { ctx } = contextOf();
    const frames = [
      frameOf({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'read_file', arguments: '' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }),
      frameOf({
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"a' } }] },
            finish_reason: null,
          },
        ],
      }),
      frameOf({
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: '.txt"}' } }] },
            finish_reason: 'tool_calls',
          },
        ],
      }),
      doneFrame(),
    ];
    const events = await collect(adapter.parseStream(streamOf(frames), ctx));
    expect(events.filter((event) => event.type === 'gateway.tool_call_delta')).toHaveLength(3);
    const doneCall = events.find((event) => event.type === 'gateway.tool_call_done');
    expect(doneCall).toMatchObject({
      call: { id: 'call_1', name: 'read_file', arguments: { path: 'a.txt' } },
    });
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'tool_calls' });
  });

  it('缺失 [DONE] 但已有 finish_reason 时按已收到原因收尾', async () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const { ctx } = contextOf();
    const events = await collect(adapter.parseStream(streamOf([textChunk('hi', 'stop')]), ctx));
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
  });

  it('缺失 [DONE] 与 finish_reason 时按 length 收尾并上报诊断', async () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const diagnostics: Diagnostics = [];
    const { ctx } = contextOf();
    const events = await collect(
      adapter.parseStream(streamOf([textChunk('partial')]), {
        ...ctx,
        onDiagnostic: (event) => diagnostics.push(event),
      }),
    );
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'length' });
    expect(diagnostics.map((event) => event.code)).toContain('MODEL-DONE-MISSING');
  });

  it('上游未返回 usage 时不伪造用量事件（交由网关估算降级）', async () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const { ctx } = contextOf();
    const events = await collect(
      adapter.parseStream(streamOf([textChunk('hi', 'stop'), doneFrame()]), ctx),
    );
    expect(events.some((event) => event.type === 'gateway.usage')).toBe(false);
  });

  it('未知 finish_reason 归为 stop 并计数未知字段', async () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const diagnostics: Diagnostics = [];
    const { ctx } = contextOf();
    await collect(
      adapter.parseStream(
        streamOf([
          frameOf({
            choices: [
              { index: 0, delta: { content: 'x', future_field: 1 }, finish_reason: 'weird_stop' },
            ],
          }),
          doneFrame(),
        ]),
        { ...ctx, onDiagnostic: (event) => diagnostics.push(event) },
      ),
    );
    expect(diagnostics.some((event) => event.code === 'MODEL-FINISH-UNKNOWN')).toBe(true);
    expect(diagnostics.some((event) => (event.unknownFieldCount ?? 0) > 0)).toBe(true);
  });

  it('流中已产出增量后报错时标记 partial 并保留增量计数', async () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const { ctx } = contextOf();
    let caught: unknown;
    try {
      for await (const event of adapter.parseStream(
        streamOf([
          textChunk('半句'),
          frameOf({ error: { message: 'boom', type: 'server_error' } }),
        ]),
        ctx,
      )) {
        void event;
      }
    } catch (error) {
      caught = error;
    }
    expect(isGatewayError(caught)).toBe(true);
    if (isGatewayError(caught)) {
      expect(caught.partial).toBe(true);
      expect(caught.receivedDeltas).toBe(1);
    }
  });

  it('HTTP 状态映射符合 §7.5 分类表（5xx 全段可重试）', () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const cases: Array<[number, string, string, boolean]> = [
      [400, 'ASTER-MODEL-BAD-REQUEST', 'bad_request', false],
      [401, 'ASTER-MODEL-AUTH', 'auth', false],
      [402, 'ASTER-MODEL-QUOTA', 'quota', false],
      [429, 'ASTER-MODEL-RATE-LIMIT', 'rate_limit', true],
      [500, 'ASTER-MODEL-SERVER', 'server', true],
      [503, 'ASTER-MODEL-SERVER', 'server', true],
      // 非标准 5xx（CDN/WAF 常见）必须落在 server 且可重试
      [505, 'ASTER-MODEL-SERVER', 'server', true],
      [520, 'ASTER-MODEL-SERVER', 'server', true],
      [522, 'ASTER-MODEL-SERVER', 'server', true],
      [524, 'ASTER-MODEL-SERVER', 'server', true],
      [599, 'ASTER-MODEL-SERVER', 'server', true],
      [408, 'ASTER-MODEL-TIMEOUT', 'timeout', true],
    ];
    for (const [status, code, errorClass, retryable] of cases) {
      const error = adapter.classifyError({ body: { error: { message: 'x' } } }, status);
      expect(error.code).toBe(code);
      expect(error.errorClass).toBe(errorClass);
      expect(error.retryableHint).toBe(retryable);
      expect(error.httpStatus).toBe(status);
    }
    // 4xx 其余（含 404/410/418/451）一律不可重试，避免把客户端问题误当服务端抖动
    for (const status of [404, 410, 418, 451]) {
      const error = adapter.classifyError({ body: { error: { message: 'x' } } }, status);
      expect(error.code).toBe('ASTER-MODEL-BAD-REQUEST');
      expect(error.retryableHint).toBe(false);
    }
    const overflow = adapter.classifyError(
      { body: { error: { message: 'This model maximum context length is 4096 tokens' } } },
      422,
    );
    expect(overflow.errorClass).toBe('context_overflow');
    const rate = adapter.classifyError(
      { body: { error: { message: 'slow down' } }, headers: { 'retry-after': '2' } },
      429,
    );
    expect(rate.retryAfterMs).toBe(2000);
  });

  it('上游回显无前缀密钥时错误消息必须脱敏', () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const opaque = 'Zx9Qw8Er7Ty6Ui5Op4As3Df2';
    const error = adapter.classifyError(
      { body: { error: { message: `invalid key ${opaque}` } } },
      401,
    );
    expect(error.message).not.toContain(opaque);
    expect(error.message).toContain('[REDACTED]');
  });

  it('传输异常映射：取消、超时、网络', () => {
    const adapter = createDeepSeekAdapter(offlineTransport());
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(adapter.classifyError(abort).errorClass).toBe('cancelled');
    const timeout = new Error('t');
    timeout.name = 'TimeoutError';
    expect(adapter.classifyError(timeout).errorClass).toBe('timeout');
    const network = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    expect(adapter.classifyError(network).errorClass).toBe('network');
  });

  it('cassette 回放：请求哈希稳定，未命中时探测失败且不回落真实网络', async () => {
    const adapter = createDeepSeekAdapter(new CassetteTransport([]));
    const endpoint = endpointOf();
    const request = adapter.buildRequest(requestOf(), endpoint);
    const first = hashProviderRequest(request);
    const second = hashProviderRequest({ ...request, body: { ...request.body } });
    expect(first).toBe(second);
    const probe = await adapter.probe(endpoint, new AbortController().signal);
    expect(probe.status).toBe('failed');
  });
});
