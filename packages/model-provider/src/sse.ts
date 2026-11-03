/**
 * SSE 分帧器（spec/14 §4.3、spec/30 §3.3 EQ-03）。
 *
 * 逐字节解码（`TextDecoder(stream:true)`），因此能正确处理：
 * - 跨 chunk 的半包；
 * - 多字节字符被切成两段；
 * - CRLF 与 LF；
 * - 注释行与多行 `data:` 拼接。
 *
 * 判定口径：每帧以空行结束；`data: [DONE]` 由调用方识别为流终止。
 *
 * 作者：Sam（@sam）
 */
export interface SseFrame {
  data: string;
  event?: string;
}

export async function* parseSse(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let dataLines: string[] = [];
  let eventName: string | null = null;

  function consumeLine(line: string): SseFrame | null {
    if (line === '') {
      if (dataLines.length === 0) {
        eventName = null;
        return null;
      }
      const frame: SseFrame = { data: dataLines.join('\n') };
      if (eventName !== null) frame.event = eventName;
      dataLines = [];
      eventName = null;
      return frame;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    // id/retry 字段当前不参与归一化，按规范丢弃
    return null;
  }

  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      let line = buffer.slice(0, newline);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      buffer = buffer.slice(newline + 1);
      const frame = consumeLine(line);
      if (frame !== null) yield frame;
      newline = buffer.indexOf('\n');
    }
  }

  buffer += decoder.decode();
  if (buffer !== '') {
    const frame = consumeLine(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer);
    if (frame !== null) yield frame;
  }
  if (dataLines.length > 0) {
    const frame: SseFrame = { data: dataLines.join('\n') };
    if (eventName !== null) frame.event = eventName;
    yield frame;
  }
}
