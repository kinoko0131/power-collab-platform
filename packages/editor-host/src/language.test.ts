/**
 * 语言识别测试。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { languageForPath } from './language.js';

describe('languageForPath', () => {
  it('常见扩展名映射到 Monaco languageId', () => {
    expect(languageForPath('src/a.ts')).toBe('typescript');
    expect(languageForPath('src/a.tsx')).toBe('typescript');
    expect(languageForPath('src/a.js')).toBe('javascript');
    expect(languageForPath('config.json')).toBe('json');
    expect(languageForPath('README.md')).toBe('markdown');
    expect(languageForPath('style.scss')).toBe('scss');
    expect(languageForPath('main.py')).toBe('python');
    expect(languageForPath('main.rs')).toBe('rust');
    expect(languageForPath('main.go')).toBe('go');
  });

  it('大小写不敏感且优先识别 .d.ts', () => {
    expect(languageForPath('A.TS')).toBe('typescript');
    expect(languageForPath('types/index.d.ts')).toBe('typescript');
  });

  it('特殊文件名映射', () => {
    expect(languageForPath('Dockerfile')).toBe('dockerfile');
    expect(languageForPath('Makefile')).toBe('make');
    expect(languageForPath('.gitignore')).toBe('plaintext');
  });

  it('未知或缺失扩展名回退 plaintext', () => {
    expect(languageForPath('a.unknown')).toBe('plaintext');
    expect(languageForPath('LICENSE')).toBe('plaintext');
  });
});
