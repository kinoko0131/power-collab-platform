/**
 * 轻量语法高亮（渲染层，无重型依赖）。
 *
 * 设计约束：
 * - 语言识别复用 `@aster/editor-host` 的 `languageForPath`，同一套映射不重复维护；
 * - 任何高亮异常都降级为「整段纯文本」，绝不抛错导致白屏；
 * - 超大文本（>120KB）直接纯文本，避免每次按键重建大量 DOM。
 *
 * 作者：Sam（@sam）
 */
import { languageForPath } from '@aster/editor-host';

export type HighlightKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type' | 'tag';

export interface HighlightToken {
  readonly text: string;
  readonly kind: HighlightKind;
}

const PLAIN: readonly HighlightToken[] = [];

/** 超过该长度不做逐 token 高亮，直接纯文本（性能护栏） */
const MAX_HIGHLIGHT_BYTES = 120_000;

interface Rule {
  readonly kind: HighlightKind;
  readonly pattern: string;
}

const COMMON_KEYWORDS = [
  'const',
  'let',
  'var',
  'function',
  'return',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'break',
  'continue',
  'class',
  'new',
  'extends',
  'implements',
  'interface',
  'type',
  'enum',
  'import',
  'export',
  'from',
  'as',
  'default',
  'async',
  'await',
  'try',
  'catch',
  'finally',
  'throw',
  'typeof',
  'instanceof',
  'in',
  'of',
  'void',
  'null',
  'undefined',
  'true',
  'false',
  'this',
  'super',
  'public',
  'private',
  'protected',
  'readonly',
  'static',
];

/** 用正则字面量取 source，避免多层字符串转义出错 */
const STRING_PATTERN = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/.source;
const NUMBER_PATTERN = /\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/.source;
const COMMENT_PATTERN = /\/\/[^\n]*|\/\*[\s\S]*?\*\//.source;

function keywordPattern(words: readonly string[]): string {
  return `\\b(?:${words.join('|')})\\b`;
}

function rulesFor(language: string): readonly Rule[] {
  switch (language) {
    case 'typescript':
    case 'javascript':
      return [
        { kind: 'comment', pattern: COMMENT_PATTERN },
        { kind: 'string', pattern: STRING_PATTERN },
        { kind: 'number', pattern: NUMBER_PATTERN },
        { kind: 'keyword', pattern: keywordPattern(COMMON_KEYWORDS) },
      ];
    case 'json':
      return [
        { kind: 'string', pattern: STRING_PATTERN },
        { kind: 'number', pattern: NUMBER_PATTERN },
        { kind: 'keyword', pattern: keywordPattern(['true', 'false', 'null']) },
      ];
    case 'css':
    case 'scss':
    case 'less':
      return [
        { kind: 'comment', pattern: /\/\*[\s\S]*?\*\//.source },
        { kind: 'string', pattern: STRING_PATTERN },
        { kind: 'number', pattern: /\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|ms|s)?\b/.source },
        { kind: 'keyword', pattern: '@[a-zA-Z-]+' },
      ];
    case 'html':
    case 'xml':
      return [
        { kind: 'comment', pattern: /<!--[\s\S]*?-->/.source },
        { kind: 'tag', pattern: /<\/?[A-Za-z][^>]*>/.source },
        { kind: 'string', pattern: STRING_PATTERN },
      ];
    case 'markdown':
      return [
        { kind: 'keyword', pattern: '^#{1,6}\\s+.*$' },
        { kind: 'string', pattern: '`[^`\\n]*`' },
        { kind: 'comment', pattern: '^>[^\\n]*' },
      ];
    case 'shell':
      return [
        { kind: 'comment', pattern: '#[^\\n]*' },
        { kind: 'string', pattern: STRING_PATTERN },
        { kind: 'number', pattern: NUMBER_PATTERN },
        {
          kind: 'keyword',
          pattern: keywordPattern([
            'if',
            'then',
            'else',
            'fi',
            'for',
            'in',
            'do',
            'done',
            'while',
            'function',
            'export',
            'local',
            'return',
            'echo',
          ]),
        },
      ];
    case 'python':
      return [
        { kind: 'comment', pattern: '#[^\\n]*' },
        { kind: 'string', pattern: STRING_PATTERN },
        { kind: 'number', pattern: NUMBER_PATTERN },
        {
          kind: 'keyword',
          pattern: keywordPattern([
            'def',
            'class',
            'import',
            'from',
            'return',
            'if',
            'elif',
            'else',
            'for',
            'while',
            'try',
            'except',
            'finally',
            'with',
            'as',
            'lambda',
            'True',
            'False',
            'None',
            'and',
            'or',
            'not',
          ]),
        },
      ];
    case 'yaml':
    case 'ini':
      return [
        { kind: 'comment', pattern: '#[^\\n]*' },
        { kind: 'string', pattern: STRING_PATTERN },
        { kind: 'keyword', pattern: '^\\s*[A-Za-z0-9_.-]+(?=\\s*[:=])' },
      ];
    case 'sql':
      return [
        { kind: 'comment', pattern: /--[^\n]*|\/\*[\s\S]*?\*\//.source },
        { kind: 'string', pattern: /'(?:[^'\n]|'')*'/.source },
        { kind: 'number', pattern: NUMBER_PATTERN },
        {
          kind: 'keyword',
          pattern: keywordPattern([
            'select',
            'from',
            'where',
            'insert',
            'into',
            'values',
            'update',
            'set',
            'delete',
            'create',
            'table',
            'index',
            'join',
            'left',
            'right',
            'inner',
            'on',
            'group',
            'by',
            'order',
            'limit',
            'and',
            'or',
            'as',
          ]),
        },
      ];
    default:
      return [];
  }
}

/** 语言识别：直接复用 editor-host 的扩展名映射 */
export function detectHighlightLanguage(filePath: string): string {
  return languageForPath(filePath);
}

/** 行号：1..N（末尾换行也算一行，与编辑器视觉一致） */
export function lineNumbersFor(source: string): readonly number[] {
  let lines = 1;
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) lines += 1;
  }
  return Array.from({ length: lines }, (_, index) => index + 1);
}

function buildPattern(rules: readonly Rule[]): RegExp | null {
  if (rules.length === 0) return null;
  const parts = rules.map((rule, index) => `(?<g${index}>${rule.pattern})`);
  try {
    return new RegExp(parts.join('|'), 'gmu');
  } catch {
    return null;
  }
}

/**
 * 把源码切成高亮 token；保证 `tokens.map(t => t.text).join('') === source`。
 * 任何异常都回退为单段纯文本，调用方无需再包 try/catch。
 */
export function highlightSource(source: string, language: string): readonly HighlightToken[] {
  if (source.length === 0) return PLAIN;
  const rules = rulesFor(language);
  const pattern = buildPattern(rules);
  if (pattern === null || source.length > MAX_HIGHLIGHT_BYTES) {
    return [{ text: source, kind: 'plain' }];
  }
  try {
    const tokens: HighlightToken[] = [];
    let cursor = 0;
    let match = pattern.exec(source);
    while (match !== null) {
      if (match.index > cursor) {
        tokens.push({ text: source.slice(cursor, match.index), kind: 'plain' });
      }
      const groups = match.groups ?? {};
      const hit = rules.findIndex((_, index) => groups[`g${index}`] !== undefined);
      // noUncheckedIndexedAccess 下 rules[hit] 仍可能为 undefined：越界一律降级为 plain，不做非空断言
      const rule = hit >= 0 ? rules[hit] : undefined;
      tokens.push({
        text: match[0],
        kind: rule === undefined ? 'plain' : rule.kind,
      });
      cursor = match.index + match[0].length;
      if (match[0].length === 0) pattern.lastIndex += 1;
      match = pattern.exec(source);
    }
    if (cursor < source.length) tokens.push({ text: source.slice(cursor), kind: 'plain' });
    return tokens;
  } catch {
    return [{ text: source, kind: 'plain' }];
  }
}
