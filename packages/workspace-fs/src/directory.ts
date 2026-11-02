/**
 * 文件树读取（PBC-WKS-04）。
 *
 * 对外只暴露「分页 + 虚拟滚动」数据接口：一次最多返回 MAX_PAGE_SIZE 条，
 * 由 renderer 做窗口化渲染，避免大目录把主线程卡死。
 *
 * 作者：Sam（@sam）
 */
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { err, mapNodeError, ok, type FsResult } from './errors.js';
import {
  createIgnoreMatcher,
  builtinIgnoreRules,
  loadIgnoreMatcher,
  parseCustomIgnoreRules,
  readIgnoreRulesForDir,
  type IgnoreMatcher,
  type IgnoreRule,
} from './ignore.js';
import {
  normalizeRealPath,
  readPathInfo,
  resolveInsideRoot,
  type WorkspaceRoot,
} from './path-guard.js';

export const DEFAULT_PAGE_SIZE = 200;
export const MAX_PAGE_SIZE = 1000;
/** 超过该条目数的目录标记为虚拟滚动目录，UI 应只渲染可视窗口 */
export const LARGE_DIRECTORY_THRESHOLD = 1000;

export type WorkspaceEntryKind = 'file' | 'dir' | 'symlink';

export interface WorkspaceEntry {
  /** 工作区相对路径（正斜杠） */
  readonly path: string;
  readonly name: string;
  readonly kind: WorkspaceEntryKind;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

export interface DirectoryPage {
  readonly entries: readonly WorkspaceEntry[];
  readonly total: number;
  readonly returned: number;
  /** 下一页游标；没有更多时为 null */
  readonly nextCursor: string | null;
  /** 目录规模超过阈值，需要虚拟滚动 */
  readonly virtualized: boolean;
  /** 当前目录自身是否被忽略（用于 UI 提示） */
  readonly ignored: boolean;
}

export interface ReadDirectoryInput {
  readonly root: WorkspaceRoot;
  /** 相对工作区根的目录路径，根目录传空字符串 */
  readonly relativePath: string;
  readonly cursor?: string;
  readonly limit?: number;
  /** 用户自定义忽略规则，优先级高于 .gitignore */
  readonly customIgnore?: readonly string[];
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** 目录优先、再按自然序排序，保证多次分页结果稳定 */
export function compareEntries(left: WorkspaceEntry, right: WorkspaceEntry): number {
  const leftRank = left.kind === 'dir' ? 0 : 1;
  const rightRank = right.kind === 'dir' ? 0 : 1;
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  return collator.compare(left.name, right.name);
}

function parseCursor(cursor: string | undefined): number | null {
  if (cursor === undefined) {
    return 0;
  }
  if (!/^\d+$/u.test(cursor)) {
    return null;
  }
  return Number.parseInt(cursor, 10);
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(limit)));
}

async function toEntry(
  basePath: string,
  name: string,
  kind: WorkspaceEntryKind,
): Promise<FsResult<WorkspaceEntry>> {
  const entryPath = path.join(basePath, name);
  if (kind === 'symlink') {
    // 符号链接不跟随：只取链接自身元数据，避免泄漏工作区外目标信息
    try {
      const info = await lstat(entryPath);
      return ok({ path: name, name, kind, sizeBytes: info.size, mtimeMs: info.mtimeMs });
    } catch (error) {
      return err(mapNodeError(error));
    }
  }
  const info = await readPathInfo(entryPath);
  if (!info.ok) {
    return info;
  }
  return ok({
    path: name,
    name,
    kind,
    sizeBytes: info.value.kind === 'dir' ? 0 : info.value.size,
    mtimeMs: info.value.mtimeMs,
  });
}

/**
 * 读取单层目录（分页）。
 *
 * - `.gitignore` 沿目录链路叠加，内置规则不可被反选；
 * - 符号链接只作为叶子节点返回，不跟随展开（防止越界与环）；
 * - 返回的 `path` 是工作区相对路径，renderer 不需要自行拼接根路径。
 */
export async function readDirectory(input: ReadDirectoryInput): Promise<FsResult<DirectoryPage>> {
  const resolved = await resolveInsideRoot(input.root, input.relativePath);
  if (!resolved.ok) {
    return resolved;
  }
  if (
    resolved.value.relativePath !== '' &&
    resolved.value.relativePath.split('/').includes('.git')
  ) {
    return err('ASTER-FS-READ-ONLY', { reason: 'git_internal' });
  }
  const cursor = parseCursor(input.cursor);
  if (cursor === null) {
    return err('ASTER-FS-INVALID-ARGS', { reason: 'cursor' });
  }

  const relativeDir = resolved.value.relativePath;
  const matcher = await loadIgnoreMatcher(
    normalizeRealPath(input.root.realRootPath),
    relativeDir,
    input.customIgnore ?? [],
  );
  const ignored = relativeDir !== '' && matcher.isIgnored(relativeDir, true);

  let dirents;
  try {
    dirents = await readdir(resolved.value.absolutePath, { withFileTypes: true });
  } catch (error) {
    return err(mapNodeError(error));
  }

  const entries: WorkspaceEntry[] = [];
  for (const dirent of dirents) {
    const entryRelative = relativeDir === '' ? dirent.name : `${relativeDir}/${dirent.name}`;
    const kind: WorkspaceEntryKind = dirent.isDirectory()
      ? 'dir'
      : dirent.isSymbolicLink()
        ? 'symlink'
        : 'file';
    if (matcher.isIgnored(entryRelative, kind === 'dir')) {
      continue;
    }
    const entry = await toEntry(resolved.value.absolutePath, dirent.name, kind);
    if (!entry.ok) {
      // 单个条目失效（例如删除竞态）时跳过，不影响整页结果
      if (entry.error.code === 'ASTER-FS-NOT-FOUND') {
        continue;
      }
      return entry;
    }
    entries.push({ ...entry.value, path: entryRelative });
  }

  entries.sort(compareEntries);
  const page = entries.slice(cursor, cursor + normalizeLimit(input.limit));
  const nextIndex = cursor + page.length;
  return ok({
    entries: page,
    total: entries.length,
    returned: page.length,
    nextCursor: nextIndex < entries.length ? String(nextIndex) : null,
    virtualized: entries.length > LARGE_DIRECTORY_THRESHOLD,
    ignored,
  });
}

export interface WorkspaceScanSummary {
  readonly files: number;
  readonly directories: number;
  /** 达到条目上限或时间预算而提前停止 */
  readonly truncated: boolean;
  /** 规模超过阈值，打开时应提示并延迟全量索引 */
  readonly largeRepo: boolean;
}

export interface ScanOptions {
  readonly maxEntries?: number;
  readonly maxDepth?: number;
  readonly deadlineMs?: number;
  readonly customIgnore?: readonly string[];
  readonly now?: () => number;
}

/**
 * 轻量规模探测：按广度优先计数，到达上限即停止。
 * 目的是在打开仓库时快速给出「超大仓库」提示，而不是完整遍历。
 */
export async function scanWorkspaceSummary(
  root: WorkspaceRoot,
  options: ScanOptions = {},
): Promise<FsResult<WorkspaceScanSummary>> {
  const maxEntries = options.maxEntries ?? 10000;
  const maxDepth = options.maxDepth ?? 8;
  const deadline = (options.now ?? Date.now)() + (options.deadlineMs ?? 2_000);
  const now = options.now ?? Date.now;

  let files = 0;
  let directories = 0;
  let truncated = false;
  const queue: Array<{ relative: string; depth: number; rules: readonly IgnoreRule[] }> = [
    { relative: '', depth: 0, rules: [] },
  ];
  const customRules = parseCustomIgnoreRules(options.customIgnore ?? []);
  const builtin = builtinIgnoreRules();

  while (queue.length > 0) {
    if (files + directories >= maxEntries || now() > deadline) {
      truncated = true;
      break;
    }
    const next = queue.shift();
    if (next === undefined) {
      break;
    }
    // 子目录规则 = 父目录规则 + 本目录 .gitignore，避免逐目录重复回溯读取
    const rules = [
      ...next.rules,
      ...(await readIgnoreRulesForDir(root.realRootPath, next.relative)),
    ];
    const matcher: IgnoreMatcher = createIgnoreMatcher([...rules, ...customRules], builtin);
    let dirents;
    try {
      dirents = await readdir(path.join(root.realRootPath, next.relative), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      const entryRelative = next.relative === '' ? dirent.name : `${next.relative}/${dirent.name}`;
      const isDir = dirent.isDirectory();
      if (matcher.isIgnored(entryRelative, isDir)) {
        continue;
      }
      if (isDir) {
        directories += 1;
        if (next.depth + 1 <= maxDepth) {
          queue.push({ relative: entryRelative, depth: next.depth + 1, rules });
        }
      } else {
        files += 1;
      }
      if (files + directories >= maxEntries) {
        truncated = true;
        break;
      }
    }
  }

  return ok({
    files,
    directories,
    truncated,
    // 只有真正触达条目上限才算超大仓库；时间预算截断单独用 truncated 提示
    largeRepo: files + directories >= maxEntries,
  });
}
