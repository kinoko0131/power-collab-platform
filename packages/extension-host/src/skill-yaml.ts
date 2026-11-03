/**
 * `skill.yaml` 最小解析器（spec/24 §2.3 / §2.5.2）。
 *
 * 仓库没有 YAML 依赖，且本任务禁止联网安装；这里只实现规范用到的 YAML 子集：
 * 缩进映射、`-` 序列、序列内映射、行内标量与单双引号。
 * 未知的复杂结构（锚点、多行块、流式映射）不参与校验，但仍能被跳过。
 * 优先按 JSON 解析：JSON 是 YAML 1.2 的子集，便于夹具与工具链复用。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { SKILL_ID_PATTERN } from './manifest.js';

type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue };

interface YamlLine {
  indent: number;
  text: string;
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const LocalizedTextSchema = z.object({
  'zh-CN': z.string().min(1),
  'en-US': z.string().min(1).optional(),
});

const SkillConfigSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
    type: z.enum(['string', 'number', 'boolean', 'enum', 'secret']),
    default: z.unknown().optional(),
    desc: z.string().min(1),
    needsBusinessConfirmation: z.boolean(),
  })
  .passthrough();

/** 安装校验只需这组字段；其余（inputs/limits 等）透传忽略 */
export const SkillYamlSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    id: z.string().regex(SKILL_ID_PATTERN),
    version: z.string().regex(SEMVER),
    name: LocalizedTextSchema,
    summary: LocalizedTextSchema.optional(),
    whenToUse: z.array(z.string().min(1)).default([]),
    whenNotToUse: z.array(z.string().min(1)).default([]),
    scope: z.array(z.enum(['user', 'project', 'org', 'market'])).default(['user']),
    classification: z.enum(['L1', 'L2', 'L3', 'L4']).optional(),
    config: z.array(SkillConfigSchema).default([]),
  })
  .passthrough();

export type SkillYaml = z.infer<typeof SkillYamlSchema>;

export function parseSkillYaml(text: string): SkillYaml {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (trimmed.startsWith('{')) {
    return SkillYamlSchema.parse(JSON.parse(trimmed));
  }
  return SkillYamlSchema.parse(parseYamlSubset(trimmed));
}

function parseYamlSubset(text: string): YamlValue {
  const lines: YamlLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '' || raw.trimStart().startsWith('#')) continue;
    const leading = raw.slice(0, raw.length - raw.trimStart().length);
    if (leading.includes('\t')) throw new Error('YAML 缩进不允许使用 Tab');
    lines.push({ indent: leading.length, text: stripInlineComment(raw.trim()) });
  }
  if (lines.length === 0) return {};
  const [value, consumed] = parseNode(lines, 0, lines[0]?.indent ?? 0);
  if (consumed !== lines.length) throw new Error('YAML 存在无法归属的行');
  return value;
}

function parseNode(lines: readonly YamlLine[], start: number, indent: number): [YamlValue, number] {
  const first = lines[start];
  if (first === undefined) return [{}, start];
  return first.text.startsWith('- ') || first.text === '-'
    ? parseSequence(lines, start, indent)
    : parseMapping(lines, start, indent);
}

function parseMapping(
  lines: readonly YamlLine[],
  start: number,
  indent: number,
): [Record<string, YamlValue>, number] {
  const result: Record<string, YamlValue> = {};
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined || line.indent !== indent || line.text.startsWith('- ')) break;
    const pair = splitKeyValue(line.text);
    if (pair === undefined) throw new Error(`无法解析 YAML 映射行：${line.text}`);
    index += 1;
    if (pair.value !== '') {
      result[pair.key] = parseScalar(pair.value);
      continue;
    }
    const next = lines[index];
    if (next !== undefined && next.indent > indent) {
      const [child, nextIndex] = parseNode(lines, index, next.indent);
      result[pair.key] = child;
      index = nextIndex;
    } else {
      result[pair.key] = null;
    }
  }
  return [result, index];
}

function parseSequence(
  lines: readonly YamlLine[],
  start: number,
  indent: number,
): [YamlValue[], number] {
  const result: YamlValue[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined || line.indent !== indent) break;
    if (!(line.text.startsWith('- ') || line.text === '-')) break;
    const rest = line.text === '-' ? '' : line.text.slice(2).trim();
    index += 1;
    if (rest === '') {
      const next = lines[index];
      if (next !== undefined && next.indent > indent) {
        const [child, nextIndex] = parseNode(lines, index, next.indent);
        result.push(child);
        index = nextIndex;
      } else {
        result.push(null);
      }
      continue;
    }
    const pair = splitKeyValue(rest);
    if (pair === undefined) {
      result.push(parseScalar(rest));
      continue;
    }
    // 序列项是映射：首行 `- key: value` 与后续更深缩进行合并
    const item: Record<string, YamlValue> = {};
    if (pair.value !== '') {
      item[pair.key] = parseScalar(pair.value);
    } else {
      const next = lines[index];
      if (next !== undefined && next.indent > indent) {
        const [child, nextIndex] = parseNode(lines, index, next.indent);
        item[pair.key] = child;
        index = nextIndex;
      } else {
        item[pair.key] = null;
      }
    }
    const next = lines[index];
    if (next !== undefined && next.indent > indent) {
      const [more, nextIndex] = parseMapping(lines, index, next.indent);
      Object.assign(item, more);
      index = nextIndex;
    }
    result.push(item);
  }
  return [result, index];
}

function splitKeyValue(text: string): { key: string; value: string } | undefined {
  const match = /^([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/.exec(text);
  if (match === null) return undefined;
  return { key: match[1] ?? '', value: (match[2] ?? '').trim() };
}

function stripInlineComment(text: string): string {
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    if (char === '#' && index > 0 && /\s/.test(text[index - 1] ?? '')) {
      return text.slice(0, index).trimEnd();
    }
  }
  return text;
}

function parseScalar(text: string): YamlValue {
  const value = text.trim();
  if (value === '' || value === '~' || value === 'null') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (value === '[]') return [];
  if (value.startsWith('[') && value.endsWith(']')) {
    return value
      .slice(1, -1)
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map(parseScalar);
  }
  return value;
}
