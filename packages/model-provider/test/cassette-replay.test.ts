/**
 * 适配器级 cassette 回放：用录制的上游流帧驱动 `parseStream`，证明
 * 两个 Provider（DeepSeek 官方、OpenAI 兼容私有端点）的流式归一化与
 * usage 缺失降级都能脱离真实网络复现（spec/30 §3.5、§3.4 timing）。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VirtualClock } from '../src/clock.js';
import { createDeepSeekAdapter } from '../src/adapter/deepseek.js';
import { createPrivateOpenAiAdapter } from '../src/adapter/private-openai.js';
import { CassetteTransport, hashProviderRequest } from '../src/transport/cassette.js';
import type { CassetteRecord } from '../src/transport/cassette.js';
import type { ChatRequest, ModelEndpoint, ParseContext, ParseState } from '../src/types.js';
import { collect, doneFrame, endpointOf, frameOf, requestOf, textChunk } from './support.js';

interface Timing {
  firstByteDelayMs: number;
  interChunkMs: number;
}

/** timing.json 是唯一时序来源，测试直接读取，不在用例里写死数值 */
const TIMING: Timing = JSON.parse(
  readFileSync(new URL('./fixtures/timing.json', import.meta.url), 'utf8'),
) as Timing;

interface ReplayInput {
  adapter: ReturnType<typeof createDeepSeekAdapter>;
  endpoint: ModelEndpoint;
  request: ChatRequest;
  frames: string[];
}

/** 把「请求 → 录制帧」组装成 cassette 记录，再走真实回放路径解析 */
async function replay(input: ReplayInput) {
  const clock = new VirtualClock(0);
  const providerRequest = input.adapter.buildRequest(input.request, input.endpoint);
  const record: CassetteRecord = {
    id: 'replay-1',
    requestHash: hashProviderRequest(providerRequest),
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    frames: input.frames,
    timing: TIMING,
  };
  const transport = new CassetteTransport([record], { clock });
  const response = await transport.open(providerRequest, new AbortController().signal);
  const state: ParseState = { receivedDeltas: 0 };
  const ctx: ParseContext = {
    requestId: input.request.requestId,
    startedAt: 0,
    attempt: 1,
    clock,
    state,
  };
  const events = await collect(input.adapter.parseStream(response.body, ctx));
  return { events, clock };
}

describe('cassette 回放：DeepSeek 官方', () => {
  it('完整流：推理/文本增量、finish_reason 与 usage 归一化', async () => {
    const adapter = createDeepSeekAdapter(new CassetteTransport([]));
    const { events } = await replay({
      adapter,
      endpoint: endpointOf(),
      request: requestOf(),
      frames: [
        frameOf({
          choices: [{ index: 0, delta: { reasoning_content: '思考' }, finish_reason: null }],
        }),
        textChunk('答案'),
        // provider 在最后一帧给出 finish_reason 与 usage（DeepSeek 官方行为）
        frameOf({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 5, prompt_cache_hit_tokens: 8 },
        }),
        doneFrame(),
      ],
    });

    expect(events.map((event) => event.type)).toEqual([
      'gateway.reasoning_delta',
      'gateway.text_delta',
      'gateway.usage',
      'gateway.done',
    ]);
    expect(events.find((event) => event.type === 'gateway.usage')).toMatchObject({
      inputTokens: 20,
      outputTokens: 5,
      cachedTokens: 8,
      source: 'provider',
    });
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
  });

  it('usage 缺失时不出用量事件，按 finish_reason=length 收尾交由网关估算', async () => {
    const adapter = createDeepSeekAdapter(new CassetteTransport([]));
    const { events } = await replay({
      adapter,
      endpoint: endpointOf(),
      request: requestOf(),
      frames: [textChunk('半截', 'length'), doneFrame()],
    });

    expect(events.some((event) => event.type === 'gateway.usage')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'length' });
  });
});

describe('cassette 回放：OpenAI 兼容私有端点', () => {
  it('完整流：data: [DONE] 终止、无 usage 时只产出 done', async () => {
    const adapter = createPrivateOpenAiAdapter(new CassetteTransport([]));
    const { events } = await replay({
      adapter,
      endpoint: endpointOf({
        id: 'dep.private',
        provider: 'openai-compatible',
        baseUrl: 'https://llm.corp.example/v1',
        model: 'qwen-32b',
        maxTokensField: 'max_completion_tokens',
        capabilities: { ...endpointOf().capabilities, toolChoice: 'auto', usageInStream: false },
      }),
      request: requestOf({ endpointId: 'dep.private' }),
      frames: [textChunk('答案', 'stop'), doneFrame()],
    });

    expect(events.map((event) => event.type)).toEqual(['gateway.text_delta', 'gateway.done']);
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
    // 首包延迟仍按 timing.json 生效：首帧即首个文本增量
    expect(events.at(-1)).toMatchObject({ firstTokenMs: TIMING.firstByteDelayMs });
  });

  it('缺少 [DONE] 时仍按已记录的 finish_reason 收尾（不误判截断）', async () => {
    const adapter = createPrivateOpenAiAdapter(new CassetteTransport([]));
    const { events } = await replay({
      adapter,
      endpoint: endpointOf({
        id: 'dep.private',
        provider: 'openai-compatible',
        baseUrl: 'https://llm.corp.example/v1',
        model: 'qwen-32b',
        maxTokensField: 'max_completion_tokens',
        capabilities: { ...endpointOf().capabilities, toolChoice: 'auto', usageInStream: false },
      }),
      request: requestOf({ endpointId: 'dep.private' }),
      frames: [textChunk('答案', 'stop')],
    });

    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
  });
});
