/**
 * search.text（R0，spec/13）：工作区文本检索。
 *
 * 本批未接入索引/ripgrep 二进制，采用本地扫描并在结果中标记 engine='fallback'；
 * 契约缺失项已登记在 contract-requests.md，绝不谎报为 ripgrep/index。
 *
 * 作者：Sam（@sam）
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentRuntimeError } from '../errors.js';
import { readTextFile } from '../fs/io.js';
import {
  assertRealPathInside,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  readString,
  toWorkspaceRelative,
} from '../fs/paths.js';
import type { ToolDescriptor, ToolExecution, ToolExecutor } from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';

const IGNORED = new Set(['.git', 'node_modules', '.aster', 'dist', 'build', '.turbo', 'coverage']);
const MAX_RESULTS = 200;
const MAX_FILES = 2000;
const MAX_DEPTH = 12;

export interface GrepMatch {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly text: string;
}

export const GREP_DESCRIPTOR: ToolDescriptor = {
  name: 'search.text',
  domain: 'search',
  version: '1.0.0',
  description: '按正则/字面量检索工作区文本',
  sideEffects: ['fs.read'],
  risk: 'R0',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 30_000,
  maxOutputBytes: 262_144,
  pathExposure: 'workspace',
  concurrency: 'parallel',
  idempotent: true,
  dryRunSupported: false,
};

function buildMatcher(
  pattern: string,
  options: { regex: boolean; ignoreCase: boolean },
): (line: string) => RegExpExecArray | number | null {
  if (!options.regex) {
    const needle = options.ignoreCase ? pattern.toLowerCase() : pattern;
    return (line) => {
      const haystack = options.ignoreCase ? line.toLowerCase() : line;
      const index = haystack.indexOf(needle);
      return index < 0 ? null : index;
    };
  }
  let expression: RegExp;
  try {
    expression = new RegExp(pattern, options.ignoreCase ? 'mi' : 'm');
  } catch {
    throw new AgentRuntimeError('ASTER-SEARCH-REGEX-INVALID', { pattern });
  }
  return (line) => expression.exec(line);
}

function globMatches(relPath: string, glob: string | undefined): boolean {
  if (glob === undefined) {
    return true;
  }
  if (glob.startsWith('*.')) {
    return relPath.endsWith(glob.slice(1));
  }
  return relPath === glob || relPath.endsWith(`/${glob}`);
}

async function collectFiles(
  absDir: string,
  relDir: string,
  depth: number,
  output: string[],
): Promise<void> {
  if (depth <= 0 || output.length >= MAX_FILES) {
    return;
  }
  const children = await readdir(absDir, { withFileTypes: true }).catch(() => []);
  for (const child of children) {
    if (output.length >= MAX_FILES) {
      return;
    }
    if (IGNORED.has(child.name) || child.isSymbolicLink()) {
      continue;
    }
    const relPath = `${relDir}/${child.name}`.replace(/^\/+/, '');
    if (child.isDirectory()) {
      await collectFiles(join(absDir, child.name), relPath, depth - 1, output);
    } else if (child.isFile()) {
      output.push(relPath);
    }
  }
}

export const grepTool: ToolExecutor<ToolContext> = {
  descriptor: GREP_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
    const pattern = readString(args, 'pattern');
    const scope = readOptionalString(args, 'path') ?? '.';
    const glob = readOptionalString(args, 'glob');
    const regex = readOptionalBoolean(args, 'regex') !== false;
    const ignoreCase = readOptionalBoolean(args, 'ignoreCase') === true;
    const limit = Math.min(
      MAX_RESULTS,
      Math.max(1, Math.floor(readOptionalNumber(args, 'maxResults') ?? 100)),
    );
    const { absPath, relPath } = toWorkspaceRelative(context.workspaceRoot, scope);
    await assertRealPathInside(context.workspaceRoot, absPath);
    const matcher = buildMatcher(pattern, { regex, ignoreCase });

    const files: string[] = [];
    await collectFiles(absPath, relPath === '.' ? '' : relPath, MAX_DEPTH, files);
    const matches: GrepMatch[] = [];
    let scanned = 0;
    for (const file of files) {
      if (matches.length >= limit) {
        break;
      }
      if (!globMatches(file, glob)) {
        continue;
      }
      const target = join(context.workspaceRoot, file);
      const text = await readTextFile(target).catch(() => null);
      if (text === null) {
        continue;
      }
      scanned += 1;
      const lines = text.text.split('\n');
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? '';
        const hit = matcher(line);
        if (hit === null) {
          continue;
        }
        const column = typeof hit === 'number' ? hit + 1 : hit.index + 1;
        matches.push({ path: file, line: index + 1, column, text: line.slice(0, 400) });
        if (matches.length >= limit) {
          break;
        }
      }
    }
    return {
      result: {
        pattern,
        matches,
        truncated: matches.length >= limit,
        filesScanned: scanned,
        engine: 'fallback',
      },
    };
  },
};

export function grepExecutor(): ToolExecutor<ToolContext> {
  return grepTool;
}
