/**
 * 忽略规则（PBC-WKS-04）。
 *
 * 语义取舍（与 git 保持一致的常用子集）：
 * - 内置规则（`.git`、`node_modules` 等）最高优先级，不允许被 `!` 反选；
 * - `.gitignore` 按目录层级叠加，同一文件内后出现的规则覆盖先出现的规则；
 * - 用户自定义规则优先于 `.gitignore`；
 * - 以 `/` 结尾的规则只匹配目录；含 `/` 的模式相对该 `.gitignore` 所在目录锚定；
 * - 不含 `/` 的模式匹配任意层级的同名条目。
 *
 * 作者：Sam（@sam）
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type IgnoreSource = 'builtin' | 'gitignore' | 'custom';

export interface IgnoreRule {
  readonly source: IgnoreSource;
  readonly baseDir: string;
  readonly pattern: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly regex: RegExp;
}

export interface IgnoreMatcher {
  /** relPath 使用正斜杠、相对工作区根 */
  isIgnored(relPath: string, isDirectory: boolean): boolean;
}

/** 内置规则：版本库与依赖目录永远不进文件树，避免 10 万级噪音目录 */
export const BUILTIN_IGNORE_PATTERNS: readonly string[] = [
  '.git/',
  'node_modules/',
  '.DS_Store',
  '__pycache__/',
  '.pnpm-store/',
  // 原子保存的临时文件：正常流程由 rename 消费，残留时也不应进入文件树
  '.*.aster-tmp-*',
];

function escapeRegexChar(char: string): string {
  return /[.+^${}()|\\]/.test(char) ? `\\${char}` : char;
}

/**
 * glob → 正则片段。支持 `*`、`?`、`**` 与简单字符类；其余字符按字面量转义。
 */
export function globToRegexSource(glob: string): string {
  let output = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] as string;
    if (char === '*') {
      const next = glob[index + 1];
      if (next === '*') {
        const after = glob[index + 2];
        if (after === '/') {
          // `a/**/b` 中的 `**/` 可以匹配零层或多层目录
          output += '(?:[^/]*/)*';
          index += 2;
        } else {
          output += '.*';
          index += 1;
        }
        continue;
      }
      output += '[^/]*';
      continue;
    }
    if (char === '?') {
      output += '[^/]';
      continue;
    }
    if (char === '[') {
      const end = glob.indexOf(']', index + 1);
      if (end > index + 1) {
        const raw = glob.slice(index + 1, end).replace(/\\/g, '\\\\');
        output += `[${raw.startsWith('!') ? `^${raw.slice(1)}` : raw}]`;
        index = end;
        continue;
      }
    }
    output += escapeRegexChar(char);
  }
  return output;
}

/**
 * 把一行 `.gitignore` 文本解析为规则。
 * baseDir 是规则文件所在目录相对工作区根的路径（根目录为空字符串）。
 */
export function parseIgnoreLine(
  line: string,
  baseDir: string,
  source: IgnoreSource = 'gitignore',
): IgnoreRule | null {
  let pattern = line.trimEnd();
  if (pattern === '' || pattern.startsWith('#')) {
    return null;
  }
  // 允许用反斜杠转义行首的 # 或 !（转义后不再当作注释/否定）
  let escaped = false;
  if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) {
    pattern = pattern.slice(1);
    escaped = true;
  }
  let negated = false;
  if (!escaped && pattern.startsWith('!')) {
    negated = true;
    pattern = pattern.slice(1);
  }
  if (pattern === '') {
    return null;
  }
  const dirOnly = pattern.endsWith('/');
  if (dirOnly) {
    pattern = pattern.slice(0, -1);
  }
  const anchored = pattern.startsWith('/') || pattern.includes('/');
  if (pattern.startsWith('/')) {
    pattern = pattern.slice(1);
  }

  if (source === 'builtin') {
    // 内置规则同时匹配目录本身与其内部路径，且未锚定时可匹配任意层级
    const body = `${globToRegexSource(pattern)}(?:/.*)?`;
    const basePrefix = baseDir === '' ? '' : `${globToRegexSource(baseDir)}/`;
    return {
      source,
      baseDir,
      pattern,
      negated,
      dirOnly,
      regex: anchored
        ? new RegExp(`^${basePrefix}${body}$`)
        : new RegExp(`(?:^|/)${body}$`),
    };
  }

  const basePrefix = baseDir === '' ? '' : `${globToRegexSource(baseDir)}/`;
  const body = globToRegexSource(pattern);
  // 含 `/` 的模式从规则文件所在目录起锚定；无 `/` 的模式匹配任意层级的条目
  const regex = anchored
    ? new RegExp(`^${basePrefix}${body}${dirOnly ? '' : '(?:/.*)?'}$`)
    : new RegExp(`(?:^|/)${body}${dirOnly ? '' : '$'}`);
  return { source, baseDir, pattern, negated, dirOnly, regex };
}

export function parseIgnoreContent(
  content: string,
  baseDir: string,
  source: IgnoreSource = 'gitignore',
): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/u)) {
    const rule = parseIgnoreLine(rawLine, baseDir, source);
    if (rule !== null) {
      rules.push(rule);
    }
  }
  return rules;
}

/** 判定单条规则是否命中；非内置的目录专用规则不匹配文件 */
function ruleMatches(rule: IgnoreRule, relPath: string, isDirectory: boolean, isBuiltin: boolean): boolean {
  if (!isBuiltin && rule.dirOnly && !isDirectory) {
    return false;
  }
  // 内置规则的正则已包含「目录及其内部路径」两种形态
  rule.regex.lastIndex = 0;
  return rule.regex.test(relPath);
}

/**
 * 编译匹配器。内置规则先短路；其余规则按「最后命中者胜出」计算。
 */
export function createIgnoreMatcher(
  rules: readonly IgnoreRule[],
  builtin: readonly IgnoreRule[] = [],
): IgnoreMatcher {
  return {
    isIgnored(relPath: string, isDirectory: boolean): boolean {
      const normalized = relPath.replace(/^\/+|\/+$/g, '');
      for (const rule of builtin) {
        if (ruleMatches(rule, normalized, isDirectory, true)) {
          return true;
        }
      }
      let ignored = false;
      for (const rule of rules) {
        if (ruleMatches(rule, normalized, isDirectory, false)) {
          ignored = !rule.negated;
        }
      }
      return ignored;
    },
  };
}

export function builtinIgnoreRules(): IgnoreRule[] {
  return BUILTIN_IGNORE_PATTERNS.map((pattern) => parseIgnoreLine(pattern, '', 'builtin')).filter(
    (rule): rule is IgnoreRule => rule !== null,
  );
}

/**
 * 读取单个目录的 `.gitignore` 规则；缺失或不可读时返回空数组。
 */
export async function readIgnoreRulesForDir(
  realRoot: string,
  relativeDir: string,
): Promise<IgnoreRule[]> {
  const ignoreFile = path.join(realRoot, relativeDir, '.gitignore');
  try {
    const content = await readFile(ignoreFile, 'utf8');
    return parseIgnoreContent(content, relativeDir, 'gitignore');
  } catch {
    return [];
  }
}

/** 把自定义模式解析为规则（优先级高于 .gitignore） */
export function parseCustomIgnoreRules(customPatterns: readonly string[]): IgnoreRule[] {
  return customPatterns
    .map((pattern) => parseIgnoreLine(pattern, '', 'custom'))
    .filter((rule): rule is IgnoreRule => rule !== null);
}

/**
 * 加载从工作区根到目标目录链路上的全部 `.gitignore`。
 * 读取失败按「尽力而为」跳过，不阻塞文件树；权限错误会由目录读取本身暴露。
 */
export async function loadIgnoreMatcher(
  realRoot: string,
  relativeDir: string,
  customPatterns: readonly string[] = [],
): Promise<IgnoreMatcher> {
  const segments = relativeDir.split('/').filter((segment) => segment.length > 0);
  const rules: IgnoreRule[] = [];
  for (let depth = 0; depth <= segments.length; depth += 1) {
    const dir = segments.slice(0, depth).join('/');
    rules.push(...(await readIgnoreRulesForDir(realRoot, dir)));
  }
  rules.push(...parseCustomIgnoreRules(customPatterns));
  return createIgnoreMatcher(rules, builtinIgnoreRules());
}
