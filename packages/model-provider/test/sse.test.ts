/**
 * SSE 分帧回归：半包、多字节截断、CRLF、多行 data、[DONE]（spec/14 §4.3）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { parseSse } from '../src/sse.js';
import { bytesOf, splitBytes } from './support.js';

async function collectFrames(
  chunks: Uint8Array[],
): Promise<Array<{ data: string; event?: string }>> {
  const output: Array<{ data: string; event?: string }> = [];
  for await (const frame of parseSse(
    (async function* (): AsyncGenerator<Uint8Array> {
      for (const chunk of chunks) yield chunk;
    })(),
  )) {
    output.push(frame);
  }
  return output;
}

describe('parseSse', () => {
  it('把相邻帧切分为独立帧，并保留 event 字段', async () => {
    const raw = 'event: message\ndata: {"a":1}\n\n: comment\ndata: {"b":2}\n\n';
    const frames = await collectFrames([bytesOf(raw)]);
    expect(frames).toEqual([{ event: 'message', data: '{"a":1}' }, { data: '{"b":2}' }]);
  });

  it('支持 CRLF 与多行 data 拼接', async () => {
    const raw = 'data: line1\r\ndata: line2\r\n\r\n';
    const frames = await collectFrames([bytesOf(raw)]);
    expect(frames).toEqual([{ data: 'line1\nline2' }]);
  });

  it('在 UTF-8 多字节字符中间切分也不产生乱码', async () => {
    const raw = 'data: {"text":"你好世界"}\n\n';
    // UTF-8 下"你"占 3 字节，切在 data 内容内部与字符中间
    const frames = await collectFrames(splitBytes(raw, [11, 13, 16]));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.data).toBe('{"text":"你好世界"}');
  });

  it('半帧跨 chunk 时只产出一帧', async () => {
    const raw = 'data: {"value":1}\n\ndata: [DONE]\n\n';
    const frames = await collectFrames(splitBytes(raw, [3, 9, 19]));
    expect(frames.map((frame) => frame.data)).toEqual(['{"value":1}', '[DONE]']);
  });

  it('流结束时冲刷未以空行结尾的帧', async () => {
    const frames = await collectFrames([bytesOf('data: [DONE]')]);
    expect(frames).toEqual([{ data: '[DONE]' }]);
  });

  it('忽略 id/retry 字段与注释行', async () => {
    const raw = ': keep-alive\nid: 7\nretry: 1000\ndata: {"x":1}\n\n';
    const frames = await collectFrames([bytesOf(raw)]);
    expect(frames).toEqual([{ data: '{"x":1}' }]);
  });
});
