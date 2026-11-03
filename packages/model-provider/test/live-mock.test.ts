/**
 * HTTP 层 live mock 契约（C-MDL-04/05/06 等）：真实 socket + 真实适配器，
 * 不使用 cassette；mock 服务按 fixtures profile 输出 SSE 与控制面。
 *
 * 作者：Sam（@sam）
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createDeepSeekAdapter, createPrivateOpenAiAdapter } from '../src/index.js';
import { createHttpTransport } from '../src/transport/http.js';
import { hashProviderRequest, parseCassette } from '../src/transport/cassette.js';
import { classifyThrown } from '../src/errors.js';
import { startModelMockServer } from './mock-server.js';
import type { ModelMockHandle } from './mock-server.js';
import { endpointOf, requestOf, contextOf } from './support.js';
import type { ChatRequest, GatewayEvent, ModelEndpoint, ParseContext } from '../src/types.js';

const DEEPSEEK_DIR = new URL('../../../fixtures/mock/model.deepseek-v1/', import.meta.url);
const PRIVATE_DIR = new URL('../../../fixtures/mock/model.private-v1/', import.meta.url);

interface Live {
  server: ModelMockHandle;
  endpoint: ModelEndpoint;
  request: ChatRequest;
  ctx: ParseContext;
}

function liveEndpoint(
  server: ModelMockHandle,
  overrides: Partial<ModelEndpoint> = {},
): ModelEndpoint {
  return endpointOf({
    baseUrl: `${server.url}/v1`,
    ...overrides,
  });
}

async function inject(
  server: ModelMockHandle,
  type: string,
  params: Record<string, unknown> = {},
  count = 1,
): Promise<Response> {
  return fetch(`${server.url}/__mock/control/fault`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: 'model.deepseek', type, count, params }),
  });
}

async function collect(events: AsyncIterable<GatewayEvent>): Promise<GatewayEvent[]> {
  const output: GatewayEvent[] = [];
  for await (const event of events) output.push(event);
  return output;
}

/** 完整链路：适配器构造请求 → HTTP 传输 → 解析流 */
async function runLive(live: Live): Promise<GatewayEvent[]> {
  const adapter = createDeepSeekAdapter(createHttpTransport());
  const providerRequest = adapter.buildRequest(live.request, live.endpoint);
  const response = await createHttpTransport().open(providerRequest, new AbortController().signal);
  if (response.body === null) throw new Error('响应无 body');
  return collect(adapter.parseStream(response.body, live.ctx));
}

describe('模型 live mock：DeepSeek', () => {
  let server: ModelMockHandle;
  let endpoint: ModelEndpoint;
  let request: ChatRequest;

  beforeAll(async () => {
    server = await startModelMockServer(DEEPSEEK_DIR.pathname);
    endpoint = liveEndpoint(server);
    request = requestOf({ endpointId: 'dep.deepseek' });
  });
  afterAll(async () => {
    await server.close();
  });

  it('C-MDL-04：429 两次后恢复，Retry-After 与可重试标记正确', async () => {
    await inject(server, 'rate_limit', { retryAfterSec: 2 }, 2);
    const adapter = createDeepSeekAdapter(createHttpTransport());
    const url = `${server.url}/v1/chat/completions`;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer live-key' },
        body: JSON.stringify(adapter.buildRequest(request, endpoint).body),
      });
      const body: unknown = await response.json();
      const headers = Object.fromEntries(response.headers);
      const error = adapter.classifyError({ body, headers }, response.status, undefined);
      expect(error.code).toBe('ASTER-MODEL-RATE-LIMIT');
      expect(error.retryableHint).toBe(true);
      expect(error.retryAfterMs).toBe(2000);
    }
    const events = await runLive({ server, endpoint, request, ctx: contextOf().ctx });
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
  });

  it('C-MDL-05：slow_first_byte 触发首字节超时映射', async () => {
    await inject(server, 'slow_first_byte', { delayMs: 500 });
    const adapter = createDeepSeekAdapter(createHttpTransport());
    const providerRequest = adapter.buildRequest(request, endpoint);
    const started = Date.now();
    let error: unknown;
    try {
      await createHttpTransport().open(providerRequest, AbortSignal.timeout(200));
    } catch (caught) {
      error = caught;
    }
    const mapped = classifyThrown(error);
    expect(mapped.code).toBe('ASTER-MODEL-TIMEOUT');
    expect(mapped.retryableHint).toBe(true);
    // 延迟来源是故障参数（默认取 timing.slowFirstByteMs），但必须在 200ms 后仍未首字节
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('C-MDL-06：断流不发 [DONE] → STREAM-STALLED，partial 与增量数一致', async () => {
    await inject(server, 'disconnect', { afterFrames: 2 });
    const diagnostics: string[] = [];
    const ctx: ParseContext = { ...contextOf().ctx, onDiagnostic: (e) => diagnostics.push(e.code) };
    const events: GatewayEvent[] = [];
    let thrown: unknown = null;
    try {
      for await (const event of await runWithEvents({ server, endpoint, request, ctx })) {
        events.push(event);
      }
    } catch (error) {
      thrown = error;
    }
    // 已收的两段文本必须保留在事件流里（供 UI 展示），错误再携带 partial 语义
    expect(events.filter((event) => event.type === 'gateway.text_delta')).toHaveLength(2);
    expect(thrown).toMatchObject({
      code: 'ASTER-MODEL-STREAM-STALLED',
      errorClass: 'timeout',
      partial: true,
      receivedDeltas: 2,
    });
    expect(ctx.state.receivedDeltas).toBe(2);
    // 不再以 finishReason='length' 伪装正常收尾，也不再上报 MODEL-DONE-MISSING
    expect(events.some((event) => event.type === 'gateway.done')).toBe(false);
    expect(diagnostics).not.toContain('MODEL-DONE-MISSING');
  });

  it('畸形分片产生明确错误事件，且不污染后续回合', async () => {
    await inject(server, 'malformed_chunk', { afterFrames: 1 });
    await expect(
      collect(await runWithEvents({ server, endpoint, request, ctx: contextOf().ctx })),
    ).rejects.toMatchObject({ code: 'ASTER-MODEL-STREAM-MALFORMED' });
    // 故障按次消费：下一回合恢复正常
    const events = await runLive({ server, endpoint, request, ctx: contextOf().ctx });
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
  });

  it('slow_first_byte 未给 delayMs 时按 timing.json 注入', async () => {
    await fetch(`${server.url}/__mock/control/reset`, { method: 'POST' });
    await inject(server, 'slow_first_byte');
    const adapter = createDeepSeekAdapter(createHttpTransport());
    const providerRequest = adapter.buildRequest(request, endpoint);
    await expect(
      createHttpTransport().open(providerRequest, AbortSignal.timeout(100)),
    ).rejects.toBeTruthy();
    const state = (await (await fetch(`${server.url}/__mock/state`)).json()) as {
      lastDelayMs: number;
    };
    // 默认值来自 fixtures timing.json，而非代码里写死
    expect(state.lastDelayMs).toBe(30000);
  });

  it('控制面拒绝非白名单 target，且不进入队列', async () => {
    const response = await fetch(`${server.url}/__mock/control/fault`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'model.private', type: 'rate_limit' }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('MOCK-CONTROL-TARGET');
    const state = (await (await fetch(`${server.url}/__mock/state`)).json()) as {
      faults: unknown[];
    };
    expect(state.faults).toHaveLength(0);
  });
});

describe('模型 live mock：OpenAI 兼容私有端点', () => {
  let server: ModelMockHandle;
  let endpoint: ModelEndpoint;
  let request: ChatRequest;

  beforeAll(async () => {
    server = await startModelMockServer(PRIVATE_DIR.pathname);
    endpoint = liveEndpoint(server, {
      id: 'dep.private',
      provider: 'openai-compatible',
      model: 'qwen-32b',
      maxTokensField: 'max_completion_tokens',
      capabilities: { ...endpointOf().capabilities, usageInStream: false },
    });
    request = requestOf({ endpointId: 'dep.private', model: 'qwen-32b' });
  });
  afterAll(async () => {
    await server.close();
  });

  it('完整流：data: [DONE] 终止且无 usage 事件（能力声明 usageInStream=false）', async () => {
    const adapter = createPrivateOpenAiAdapter(createHttpTransport());
    const providerRequest = adapter.buildRequest(request, endpoint);
    const response = await createHttpTransport().open(
      providerRequest,
      new AbortController().signal,
    );
    if (response.body === null) throw new Error('响应无 body');
    const events = await collect(adapter.parseStream(response.body, contextOf().ctx));
    expect(events.some((event) => event.type === 'gateway.usage')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
  });
});

/** 独立包装：让异常路径也能在 expect 中断言 */
async function runWithEvents(live: Live): Promise<AsyncIterable<GatewayEvent>> {
  const adapter = createDeepSeekAdapter(createHttpTransport());
  const providerRequest = adapter.buildRequest(live.request, live.endpoint);
  const response = await createHttpTransport().open(providerRequest, new AbortController().signal);
  if (response.body === null) throw new Error('响应无 body');
  return adapter.parseStream(response.body, live.ctx);
}

describe('cassette 五件套与适配器请求一致', () => {
  it('两个 profile 的 requestHash 均由真实 buildRequest 计算得出', () => {
    const deepseek = createDeepSeekAdapter(createHttpTransport());
    const privateAdapter = createPrivateOpenAiAdapter(createHttpTransport());
    const expectedDeepSeek = hashProviderRequest(deepseek.buildRequest(requestOf(), endpointOf()));
    const expectedPrivate = hashProviderRequest(
      privateAdapter.buildRequest(
        requestOf({ endpointId: 'dep.private', model: 'qwen-32b' }),
        endpointOf({
          id: 'dep.private',
          provider: 'openai-compatible',
          baseUrl: 'https://llm.corp.example/v1',
          model: 'qwen-32b',
          maxTokensField: 'max_completion_tokens',
          capabilities: { ...endpointOf().capabilities, usageInStream: false },
        }),
      ),
    );
    for (const [dir, expected] of [
      [DEEPSEEK_DIR, expectedDeepSeek],
      [PRIVATE_DIR, expectedPrivate],
    ] as const) {
      const records = parseCassette(readFileSync(new URL('cassette.jsonl', dir), 'utf8'));
      expect(records.length).toBeGreaterThan(0);
      for (const record of records) expect(record.requestHash).toBe(expected);
    }
  });
});
