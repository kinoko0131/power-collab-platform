/**
 * fs.list_dir（R0）：受限深度/条目数的目录枚举，忽略 .git、node_modules 等噪音目录。
 *
 * 作者：Sam（@sam）
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertDirectory,
  assertRealPathInside,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  toWorkspaceRelative,
} from '../fs/paths.js';
import type { ToolDescriptor, ToolExecution, ToolExecutor } from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';

const IGNORED = new Set(['.git', 'node_modules', '.aster', 'dist', 'build', '.turbo', 'coverage']);
const MAX_DEPTH = 3;
const MAX_ENTRIES = 200;

export interface DirEntry {
  readonly path: string;
  readonly type: 'file' | 'directory' | 'symlink' | 'other';
  readonly size: number | null;
}

export const LIST_DIR_DESCRIPTOR: ToolDescriptor = {
  name: 'fs.list_dir',
  domain: 'fs',
  version: '1.0.0',
  description: '枚举工作区目录结构',
  sideEffects: ['fs.read'],
  risk: 'R0',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 10_000,
  maxOutputBytes: 131_072,
  pathExposure: 'workspace',
  concurrency: 'parallel',
  idempotent: true,
  dryRunSupported: false,
};

async function walk(
  baseAbs: string,
  baseRel: string,
  depth: number,
  includeHidden: boolean,
  entries: DirEntry[],
): Promise<void> {
  const children = await readdir(baseAbs, { withFileTypes: true });
  children.sort((left, right) => left.name.localeCompare(right.name));
  for (const child of children) {
    if (entries.length >= MAX_ENTRIES) {
      return;
    }
    if (!includeHidden && child.name.startsWith('.')) {
      continue;
    }
    if (IGNORED.has(child.name)) {
      continue;
    }
    const relPath = `${baseRel}/${child.name}`.replace(/^\/+/, '');
    if (child.isDirectory()) {
      entries.push({ path: relPath, type: 'directory', size: null });
      if (depth > 1) {
        await walk(join(baseAbs, child.name), relPath, depth - 1, includeHidden, entries);
      }
      continue;
    }
    const type = child.isSymbolicLink() ? 'symlink' : child.isFile() ? 'file' : 'other';
    let size: number | null = null;
    if (type === 'file') {
      const info = await stat(join(baseAbs, child.name)).catch(() => undefined);
      size = info?.size ?? null;
    }
    entries.push({ path: relPath, type, size });
  }
}

export const listDirTool: ToolExecutor<ToolContext> = {
  descriptor: LIST_DIR_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
    const rawPath = readOptionalString(args, 'path') ?? '.';
    const { absPath, relPath } = toWorkspaceRelative(context.workspaceRoot, rawPath);
    await assertDirectory(absPath);
    await assertRealPathInside(context.workspaceRoot, absPath);
    const depth = Math.min(
      MAX_DEPTH,
      Math.max(1, Math.floor(readOptionalNumber(args, 'depth') ?? 1)),
    );
    const includeHidden = readOptionalBoolean(args, 'includeHidden') === true;
    const entries: DirEntry[] = [];
    await walk(absPath, relPath === '.' ? '' : relPath, depth, includeHidden, entries);
    return {
      result: {
        path: relPath,
        entries,
        truncated: entries.length >= MAX_ENTRIES,
        depth,
      },
    };
  },
};

export function listDirExecutor(): ToolExecutor<ToolContext> {
  return listDirTool;
}
