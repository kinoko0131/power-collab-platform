/**
 * 验收方独立验证：流式归一化（cassette / timed transport 回放）。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createDeepSeekAdapter } from '../packages/model-provider/src/adapter/deepseek.js';
import { createTimedTransport } from '../packages/model-provider/src/transport/cassette.js';
import { VirtualClock } from '../packages/model-provider/src/clock.js';
import type { DiagnosticEvent, GatewayEvent } from '../packages/model-provider/src/types.js';
import {
  contextOf,
  doneFrame,
  endpointOf,
  frameOf,
  requestOf,
} from '../packages/model-provider/test/support.js';
import { harnessOf } from '../apps/desktop/src/main/services/model-gateway/test-support.js';
import { streamChat } from '../apps/desktop/src/main/services/model-gateway/gateway.js';

function textChunk(content: string, finish: string | null = null): string {
  return frameOf({
    id: 'c1',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  });
}

async function replay(chunks: string[], timing = { firstByteDelayMs: 40, interChunkMs: 10 }) {
  const clock = new VirtualClock(0);
  const transport = createTimedTransport({ chunks, timing, clock });
  const adapter = createDeepSeekAdapter(transport);
  const request = adapter.buildRequest(requestOf(), endpointOf());
  const response = await transport.open(request, new AbortController().signal);
  if (response.body === null) throw new Error('无响应体');
  const { ctx, state } = contextOf(0);
  // 关键：解析上下文必须与传输层共用同一虚拟时钟，首包延迟才有意义
  ctx.clock = clock;
  const diagnostics: DiagnosticEvent[] = [];
  ctx.onDiagnostic = (event) => diagnostics.push(event);
  const events: GatewayEvent[] = [];
  for await (const event of adapter.parseStream(response.body, ctx)) events.push(event);
  return { events, state, ctx, diagnostics };
}

describe('M3 流式归一化（验收方独立）', () => {
  it('data: [DONE] 终止，其后的分片被忽略', async () => {
    const { events } = await replay([textChunk('甲'), doneFrame(), textChunk('乙')]);
    const text = events.filter((e) => e.type === 'gateway.text_delta').map((e) => (e as any).delta);
    expect(text).toEqual(['甲']);
    expect(events.at(-1)?.type).toBe('gateway.done');
  });

  it('分片顺序与事件顺序严格保序', async () => {
    const { events } = await replay([
      frameOf({ choices: [{ index: 0, delta: { reasoning_content: '想' } }] }),
      textChunk('一'),
      textChunk('二'),
      frameOf({
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
      }),
      doneFrame(),
    ]);
    const kinds = events.map((e) => e.type);
    expect(kinds).toEqual([
      'gateway.reasoning_delta',
      'gateway.text_delta',
      'gateway.text_delta',
      'gateway.usage',
      'gateway.done',
    ]);
    expect((events[0] as any).delta).toBe('想');
    expect((events[1] as any).delta).toBe('一');
    expect((events[2] as any).delta).toBe('二');
    expect(events[3]).toMatchObject({ inputTokens: 12, outputTokens: 3 });
    expect((events[4] as any).finishReason).toBe('stop');
  });

  it('finish_reason 映射：length 原样、unknown 归为 stop 且带诊断', async () => {
    const length = await replay([textChunk('x', 'length'), doneFrame()]);
    expect((length.events.at(-1) as any).finishReason).toBe('length');

    const unknown = await replay([textChunk('x', 'weird_reason'), doneFrame()]);
    expect((unknown.events.at(-1) as any).finishReason).toBe('stop');
    expect(unknown.diagnostics.some((d) => d.code === 'MODEL-FINISH-UNKNOWN')).toBe(true);
  });

  it('content_filter：已有增量时保留该原因；零增量时抛专用错误', async () => {
    const filtered = await replay([textChunk('已输出', 'content_filter'), doneFrame()]);
    expect((filtered.events.at(-1) as any).finishReason).toBe('content_filter');

    await expect(replay([textChunk('', 'content_filter'), doneFrame()])).rejects.toMatchObject({
      code: 'ASTER-MODEL-CONTENT-FILTER',
    });
  });

  it('缺少 [DONE] 且无 finish_reason → length + 诊断（不静默按 stop）', async () => {
    const { events, diagnostics } = await replay([textChunk('片段')]);
    expect((events.at(-1) as any).finishReason).toBe('length');
    expect(diagnostics.some((d) => d.code === 'MODEL-DONE-MISSING')).toBe(true);
  });

  it('首包延迟取自 timing 数据，而非硬编码', async () => {
    const a = await replay([textChunk('x', 'stop')], { firstByteDelayMs: 1234, interChunkMs: 7 });
    expect(a.state.firstTokenAt).toBe(1234);
    const b = await replay([textChunk('x', 'stop')], { firstByteDelayMs: 9, interChunkMs: 7 });
    expect(b.state.firstTokenAt).toBe(9);
  });

  it('usage 缺失：不产出 gateway.usage 事件（而不是产出 0）', async () => {
    const { events } = await replay([
      textChunk('hi'),
      frameOf({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      doneFrame(),
    ]);
    expect(events.some((e) => e.type === 'gateway.usage')).toBe(false);
    expect(events.some((e) => e.type === 'gateway.usage' && (e as any).inputTokens === 0)).toBe(false);
  });

  it('usage 缺失时网关用量记录标为 estimated，不用 0 冒充 provider 数据', async () => {
    const bodyText = [
      textChunk('hi'),
      frameOf({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      doneFrame(),
    ].join('');
    const h = harnessOf({ transport: { status: 200, bodyText } });
    const deps = { ...h.deps, adapters: { create: () => createDeepSeekAdapter(h.deps.transport) as never } };
    const events: any[] = [];
    for await (const e of streamChat(deps as never, {
      requestId: 'req-1',
      endpointId: 'dep.deepseek',
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
      maxOutputTokens: 256,
      metadata: { traceId: 'trace-1', sessionId: 'sess-1', purpose: 'chat' },
    } as never, new AbortController().signal)) events.push(e);
    expect(events.some((e) => e.type === 'gateway.usage')).toBe(false);
    expect(h.usage[0]?.source).toBe('estimated');
  });
});
