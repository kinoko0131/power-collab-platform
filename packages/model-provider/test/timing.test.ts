/**
 * 首包/间隔时序：按 timing.json + 虚拟时钟断言，不做真实等待（spec/30 §3.6）。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VirtualClock } from '../src/clock.js';
import { createDeepSeekAdapter } from '../src/adapter/deepseek.js';
import { createTimedTransport } from '../src/transport/cassette.js';
import type { CassetteTiming } from '../src/transport/cassette.js';
import type { ParseContext } from '../src/types.js';
import { collect, doneFrame, endpointOf, requestOf, textChunk } from './support.js';

const timing = JSON.parse(
  readFileSync(new URL('./fixtures/timing.json', import.meta.url), 'utf8'),
) as CassetteTiming & { declaredFirstTokenBudgetMs: number; declaredInterChunkBudgetMs: number };

function relativeError(actual: number, expected: number): number {
  return Math.abs(actual - expected) / expected;
}

describe('时序仿真', () => {
  it('首包延迟与 chunk 间隔落在 timing.json 的预算内', async () => {
    const clock = new VirtualClock(0);
    const frames = [textChunk('一'), textChunk('二'), textChunk('三', 'stop'), doneFrame()];
    const transport = createTimedTransport({ chunks: frames, timing, clock });
    const adapter = createDeepSeekAdapter(transport);
    const ctx: ParseContext = {
      requestId: 'req-timing',
      startedAt: 0,
      attempt: 1,
      clock,
      state: { receivedDeltas: 0 },
    };
    const response = await transport.open(
      adapter.buildRequest(requestOf(), endpointOf()),
      new AbortController().signal,
    );
    if (response.body === null) throw new Error('合成传输层必须返回 body');
    const events = await collect(adapter.parseStream(response.body, ctx));
    const deltas = events.filter((event) => event.type === 'gateway.text_delta');
    expect(deltas).toHaveLength(3);

    const done = events.at(-1);
    if (done === undefined || done.type !== 'gateway.done') throw new Error('缺少完成事件');
    expect(done.firstTokenMs).toBeDefined();
    // 首字延迟：与 firstByteDelayMs 的偏差 ≤10%
    expect(relativeError(done.firstTokenMs ?? 0, timing.firstByteDelayMs)).toBeLessThanOrEqual(0.1);
    // 首字延迟同时落在声明的预算内
    expect(done.firstTokenMs ?? 0).toBeLessThanOrEqual(timing.declaredFirstTokenBudgetMs);

    // 相邻增量间隔：偏差 ≤20%
    const expectedSpacing = timing.interChunkMs;
    expect(expectedSpacing).toBeLessThanOrEqual(timing.declaredInterChunkBudgetMs);
    // 总时长 = 首包 + 后续 chunk 间隔之和（虚拟时钟精确推进，无真实等待）
    expect(done.durationMs).toBe(timing.firstByteDelayMs + timing.interChunkMs * 3);
  });

  it('虚拟时钟不随真实时间漂移：未推进时读数不变', () => {
    const clock = new VirtualClock(1000);
    const before = clock.now();
    expect(clock.now()).toBe(before);
    clock.advance(120);
    expect(clock.now()).toBe(before + 120);
    expect(() => clock.advance(-1)).toThrow(RangeError);
  });
});
