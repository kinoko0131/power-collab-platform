/**
 * 验收：编辑器最小增强（行号 + 轻量语法高亮 + 失败降级）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  detectHighlightLanguage,
  highlightSource,
  lineNumbersFor,
} from '../files/syntax-highlight.js';

describe('行号与语法高亮', () => {
  it('按路径识别语言（复用 editor-host 的 language 映射）', () => {
    expect(detectHighlightLanguage('src/a.ts')).toBe('typescript');
    expect(detectHighlightLanguage('a.json')).toBe('json');
    expect(detectHighlightLanguage('a.unknown')).toBe('plaintext');
  });

  it('行号从 1 开始且覆盖每一行（含末尾空行）', () => {
    expect(lineNumbersFor('a\nb\nc')).toEqual([1, 2, 3]);
    expect(lineNumbersFor('a\n')).toEqual([1, 2]);
    expect(lineNumbersFor('')).toEqual([1]);
  });

  it('高亮不丢字符，且能标出关键字/字符串/注释', () => {
    const source = 'const answer = 42;\n// 注释\nconst name = "Sam";\n';
    const tokens = highlightSource(source, 'typescript');
    expect(tokens.map((token) => token.text).join('')).toBe(source);
    expect(tokens.some((token) => token.kind === 'keyword' && token.text === 'const')).toBe(true);
    expect(tokens.some((token) => token.kind === 'number' && token.text === '42')).toBe(true);
    expect(tokens.some((token) => token.kind === 'string' && token.text.includes('Sam'))).toBe(
      true,
    );
    expect(tokens.some((token) => token.kind === 'comment' && token.text.includes('注释'))).toBe(
      true,
    );
  });

  it('未知语言降级为纯文本而不是抛错', () => {
    const source = 'plain <text> & symbols\n';
    const tokens = highlightSource(source, 'plaintext');
    expect(tokens).toEqual([{ text: source, kind: 'plain' }]);
    expect(() => highlightSource('```\nunterminated', 'markdown')).not.toThrow();
    expect(() => highlightSource('', 'typescript')).not.toThrow();
  });
});
