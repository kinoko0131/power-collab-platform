/**
 * 预览控制台脱敏与限容用例（P7 二期）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createPreviewConsoleBuffer, redactPreviewConsoleText } from './preview-console.js';

describe('redactPreviewConsoleText', () => {
  it('抹掉 token/key/cookie/authorization 的值，保留键名', () => {
    expect(
      redactPreviewConsoleText(
        'token=abc123 api_key=sk-xyz Cookie: sid=1; theme=dark Authorization: Bearer eyJhbGciOi',
      ),
    ).toBe(
      'token=<redacted> api_key=<redacted> Cookie=<redacted>; theme=dark Authorization=<redacted>',
    );
  });

  it('普通文本原样保留', () => {
    expect(redactPreviewConsoleText('hello preview')).toBe('hello preview');
  });

  it('Bearer 单独出现也会被替换', () => {
    expect(redactPreviewConsoleText('Bearer abc.def')).toBe('Bearer <redacted>');
  });
});

describe('createPreviewConsoleBuffer', () => {
  it('超过条数上限只保留最近条目并标注截断', () => {
    const buffer = createPreviewConsoleBuffer({
      maxEntries: 3,
      maxBytes: 1_024,
      maxEntryBytes: 512,
    });
    for (let index = 0; index < 5; index += 1) {
      buffer.append('info', `line-${String(index)}`, index);
    }
    const read = buffer.read();
    expect(read.entries.map((entry) => entry.seq)).toEqual([3, 4, 5]);
    expect(read.truncated).toBe(true);
    expect(read.dropped).toBe(2);
  });

  it('limit 只返回最近 N 条，seq 保持真实序号', () => {
    const buffer = createPreviewConsoleBuffer({
      maxEntries: 10,
      maxBytes: 1_024,
      maxEntryBytes: 512,
    });
    buffer.append('info', 'a', 1);
    buffer.append('warning', 'b', 2);
    const read = buffer.read(1);
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]?.seq).toBe(2);
    expect(read.entries[0]?.level).toBe('warning');
  });

  it('单条超长按字节裁剪并追加截断标记', () => {
    const buffer = createPreviewConsoleBuffer({
      maxEntries: 10,
      maxBytes: 1_024,
      maxEntryBytes: 8,
    });
    buffer.append('info', 'abcdefghijklmnop', 1);
    const entry = buffer.read().entries[0];
    expect(entry?.text.endsWith('…[truncated]')).toBe(true);
    expect(Buffer.byteLength(entry?.text ?? '', 'utf8')).toBeLessThanOrEqual(
      8 + '…[truncated]'.length + 4,
    );
  });
});
