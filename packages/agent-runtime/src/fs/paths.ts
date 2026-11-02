/**
 * 工作区路径护栏：拒绝绝对路径、`..` 越界与符号链接逃逸。
 * 词法检查先做（便宜），再做 realpath 检查（防 symlink 穿透）。
 *
 * 作者：Sam（@sam）
 */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, normalize, relative, resolve, sep } from 'node:path';
import { AgentRuntimeError } from '../errors.js';

export interface ResolvedPath {
  readonly absPath: string;
  readonly relPath: string;
}

/** 词法归一：只做路径运算，不触碰磁盘 */
export function toWorkspaceRelative(root: string, raw: string): ResolvedPath {
  if (raw.length === 0 || raw.includes('\u0000')) {
    throw new AgentRuntimeError('ASTER-FS-OUTSIDE-WORKSPACE', { reason: 'empty_path' });
  }
  if (isAbsolute(raw)) {
    throw new AgentRuntimeError('ASTER-FS-OUTSIDE-WORKSPACE', { reason: 'absolute_path' });
  }
  const absPath = resolve(root, normalize(raw));
  const relPath = relative(root, absPath);
  // 允许空相对路径（即工作区根目录 '.'），只拒绝真正越界的 `..`
  if (isAbsolute(relPath) || relPath === '..' || relPath.startsWith(`..${sep}`)) {
    throw new AgentRuntimeError('ASTER-FS-OUTSIDE-WORKSPACE', { reason: 'escapes_workspace' });
  }
  return { absPath, relPath: relPath === '' ? '.' : relPath.split(sep).join('/') };
}

/** 真实路径校验：父目录必须仍位于 realpath(root) 内（防 symlink 逃逸） */
export async function assertRealPathInside(root: string, absPath: string): Promise<void> {
  const realRoot = await realpath(root).catch(() => {
    throw new AgentRuntimeError('ASTER-FS-NOT-FOUND', { path: root });
  });
  let probe = absPath;
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = await realpath(probe);
      const rel = relative(realRoot, real);
      // 根目录自身（rel === ''）合法；realpath(root) 与 root 的差异（如 macOS 的 /private 前缀）不算逃逸
      if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
        throw new AgentRuntimeError('ASTER-FS-OUTSIDE-WORKSPACE', { reason: 'realpath_escape' });
      }
      return;
    } catch (error) {
      if (error instanceof AgentRuntimeError) {
        throw error;
      }
      const parent = probe.slice(0, Math.max(0, probe.lastIndexOf(sep)));
      if (parent === '' || parent === probe) {
        throw new AgentRuntimeError('ASTER-FS-OUTSIDE-WORKSPACE', {
          reason: 'no_existing_ancestor',
        });
      }
      probe = parent;
    }
  }
  throw new AgentRuntimeError('ASTER-FS-OUTSIDE-WORKSPACE', { reason: 'too_many_symlink_hops' });
}

export async function assertDirectory(absPath: string): Promise<void> {
  try {
    const info = await stat(absPath);
    if (!info.isDirectory()) {
      throw new AgentRuntimeError('ASTER-FS-NOT-A-DIRECTORY', { path: absPath });
    }
  } catch (error) {
    if (error instanceof AgentRuntimeError) {
      throw error;
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AgentRuntimeError('ASTER-FS-NOT-FOUND', { path: absPath });
    }
    throw new AgentRuntimeError('ASTER-FS-PERMISSION', { path: absPath });
  }
}

/** 参数读取器：类型不符一律拒绝，避免 undefined 穿透到 fs 调用 */
export function readString(args: Readonly<Record<string, unknown>>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'arg_invalid', key });
  }
  return value;
}

export function readOptionalString(
  args: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function readOptionalNumber(
  args: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function readOptionalBoolean(
  args: Readonly<Record<string, unknown>>,
  key: string,
): boolean | undefined {
  const value = args[key];
  return typeof value === 'boolean' ? value : undefined;
}
