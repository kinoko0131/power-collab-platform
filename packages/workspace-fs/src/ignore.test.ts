/**
 * 忽略规则测试：语法、优先级、内置短路与嵌套 `.gitignore`。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  builtinIgnoreRules,
  createIgnoreMatcher,
  globToRegexSource,
  loadIgnoreMatcher,
  parseIgnoreContent,
  parseIgnoreLine,
} from './ignore.js';

let root = '';

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'pc-wks-ignore-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('glob', () => {
  it('把常用通配符转为正则片段', () => {
    expect(globToRegexSource('*.log')).toBe('[^/]*\\.log');
    expect(globToRegexSource('a/**/b')).toBe('a/(?:[^/]*/)*b');
    expect(globToRegexSource('?.ts')).toBe('[^/]\\.ts');
  });
});

describe('parseIgnoreLine', () => {
  it('忽略空行与注释', () => {
    expect(parseIgnoreLine('', '')).toBeNull();
    expect(parseIgnoreLine('   ', '')).toBeNull();
    expect(parseIgnoreLine('# comment', '')).toBeNull();
  });

  it('识别否定、目录限定与锚定', () => {
    const negated = parseIgnoreLine('!keep.log', '');
    expect(negated?.negated).toBe(true);
    const dirOnly = parseIgnoreLine('build/', '');
    expect(dirOnly?.dirOnly).toBe(true);
    const anchored = parseIgnoreLine('/root-only.txt', '');
    expect(anchored?.pattern).toBe('root-only.txt');
  });

  it('支持转义行首的 # 与 !', () => {
    const hash = parseIgnoreLine('\\#literal', '');
    expect(hash?.pattern).toBe('#literal');
    const bang = parseIgnoreLine('\\!literal', '');
    expect(bang?.negated).toBe(false);
  });
});

describe('createIgnoreMatcher', () => {
  const matcherFor = (content: string, baseDir = '') =>
    createIgnoreMatcher(parseIgnoreContent(content, baseDir), builtinIgnoreRules());

  it('通配模式匹配任意层级', () => {
    const matcher = matcherFor('*.log');
    expect(matcher.isIgnored('a.log', false)).toBe(true);
    expect(matcher.isIgnored('src/deep/a.log', false)).toBe(true);
    expect(matcher.isIgnored('a.log.md', false)).toBe(false);
  });

  it('后出现的规则覆盖先出现的规则', () => {
    const matcher = matcherFor('*.log\n!keep.log');
    expect(matcher.isIgnored('debug.log', false)).toBe(true);
    expect(matcher.isIgnored('keep.log', false)).toBe(false);
  });

  it('目录规则不匹配同名文件', () => {
    const matcher = matcherFor('build/');
    expect(matcher.isIgnored('build', true)).toBe(true);
    expect(matcher.isIgnored('build', false)).toBe(false);
  });

  it('含斜杠的模式相对规则目录锚定', () => {
    const matcher = matcherFor('/generated/*.ts', '');
    expect(matcher.isIgnored('generated/a.ts', false)).toBe(true);
    expect(matcher.isIgnored('src/generated/a.ts', false)).toBe(false);
  });

  it('内置规则不可被反选', () => {
    const matcher = matcherFor('.git/\n!.git/');
    expect(matcher.isIgnored('.git', true)).toBe(true);
    expect(matcher.isIgnored('.git/config', false)).toBe(true);
    expect(matcher.isIgnored('src/.git/objects/x', false)).toBe(true);
  });

  it('自定义规则优先于 gitignore', () => {
    const gitignore = parseIgnoreContent('*.md', '', 'gitignore');
    const custom = parseIgnoreLine('!README.md', '', 'custom');
    const matcher = createIgnoreMatcher(
      [...gitignore, ...(custom ? [custom] : [])],
      builtinIgnoreRules(),
    );
    expect(matcher.isIgnored('README.md', false)).toBe(false);
    expect(matcher.isIgnored('notes.md', false)).toBe(true);
  });
});

describe('loadIgnoreMatcher', () => {
  it('叠加根目录与子目录 .gitignore', async () => {
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, '.gitignore'), 'dist/\n');
    await writeFile(path.join(root, 'src', '.gitignore'), '*.snap\n');
    const rootMatcher = await loadIgnoreMatcher(root, '');
    expect(rootMatcher.isIgnored('dist', true)).toBe(true);
    expect(rootMatcher.isIgnored('src/a.snap', false)).toBe(false);
    const srcMatcher = await loadIgnoreMatcher(root, 'src');
    expect(srcMatcher.isIgnored('src/a.snap', false)).toBe(true);
    expect(srcMatcher.isIgnored('a.snap', false)).toBe(true);
  });
});
