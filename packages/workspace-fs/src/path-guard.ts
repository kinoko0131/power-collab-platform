/**
 * 工作区路径守卫（spec/12 §7.4）。
 *
 * 三条不可妥协规则：
 * 1) 先 realpath，再做「父目录 + 分隔符」包含判定，禁止字符串 startsWith 裸比较；
 * 2) 符号链接解析后仍必须在工作区根内，越界即路径逃逸；
 * 3) 写操作额外拦截 `.git` 内部路径，避免绕过版本库保护。
 *
 * 作者：Sam（@sam）
 */
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { err, mapNodeError, ok, type FsResult } from './errors.js';

export interface WorkspaceRoot {
  /** 用户选择的展示路径（保留原始大小写） */
  readonly rootPath: string;
  /** 规范化后的真实路径，所有包含判定以此为准 */
  readonly realRootPath: string;
}

export interface ResolvedWorkspacePath {
  /** 供文件系统调用使用的绝对路径（已解析符号链接） */
  readonly absolutePath: string;
  /** 相对工作区根、统一使用正斜杠 */
  readonly relativePath: string;
}

export interface ResolveOptions {
  /** 目标可以不存在（用于新建文件）；此时解析最近已存在的父目录 */
  readonly allowMissing?: boolean;
  /** 写操作：拦截 `.git` 内部路径 */
  readonly forWrite?: boolean;
}

/** 大小写不敏感平台：macOS/Windows 的文件系统默认不区分大小写 */
export function isCaseInsensitivePlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}

/**
 * 判定 child 是否位于 parent 内。
 * 使用 path.relative 而不是字符串前缀，天然处理分隔符与 `..`。
 */
export function isPathInside(
  parent: string,
  child: string,
  caseInsensitive = isCaseInsensitivePlatform(),
): boolean {
  const left = caseInsensitive ? parent.toLowerCase() : parent;
  const right = caseInsensitive ? child.toLowerCase() : child;
  const relative = path.relative(left, right);
  if (relative === '') {
    return true;
  }
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** 把真实路径规范化为可比较形态；根路径统一去掉末尾分隔符 */
export function normalizeRealPath(value: string): string {
  const resolved = path.resolve(value);
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved;
}

/** 统一成工作区相对路径（正斜杠）；根目录返回空字符串 */
export function toWorkspaceRelative(root: string, absolutePath: string): string {
  const relative = path.relative(root, absolutePath);
  return relative === '' ? '' : relative.split(path.sep).join('/');
}

/**
 * 拦截 `.git` 目录及其内部对象路径。
 *
 * 用户的 git 命令在终端里执行，编辑器/Agent 写入不得直接改版本库内部文件。
 * 大小写不敏感平台（APFS/NTFS）必须按折叠后的段名比较，否则 `.Git/config`
 * 这类大小写变体会绕过保护。
 */
export function isGitInternalPath(
  relativePath: string,
  caseInsensitive = isCaseInsensitivePlatform(),
): boolean {
  return relativePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .some((segment) => (caseInsensitive ? segment.toLowerCase() : segment) === '.git');
}

function isAbsoluteLike(target: string): boolean {
  return path.isAbsolute(target);
}

function withTrailingGuard(relativePath: string): string {
  return relativePath === '' ? '.' : relativePath;
}

/**
 * 在工作区根内解析目标路径。
 *
 * 解析顺序：词法包含判定（快速拒绝 `../`）→ realpath（跟随符号链接）→
 * 真实路径包含判定（拒绝符号链接逃逸）→ 写路径 `.git` 拦截。
 */
export async function resolveInsideRoot(
  root: WorkspaceRoot,
  target: string,
  options: ResolveOptions = {},
): Promise<FsResult<ResolvedWorkspacePath>> {
  if (typeof target !== 'string' || target.includes('\0')) {
    return err('ASTER-FS-INVALID-ARGS');
  }
  if (root.realRootPath.trim() === '') {
    return err('ASTER-FS-INVALID-ARGS', { reason: 'missing_real_root' });
  }
  const caseInsensitive = isCaseInsensitivePlatform();
  // 两个根路径必须先规范化：调用方可能传入带尾斜杠或未解析的展示路径
  const displayRoot = normalizeRealPath(root.rootPath);
  const realRoot = normalizeRealPath(root.realRootPath);
  const lexical = isAbsoluteLike(target) ? path.resolve(target) : path.resolve(displayRoot, target);
  if (!isPathInside(displayRoot, lexical, caseInsensitive)) {
    return err('ASTER-FS-OUTSIDE-WORKSPACE');
  }

  let realTarget: string;
  try {
    realTarget = normalizeRealPath(await realpath(lexical));
  } catch (error) {
    const mapped = mapNodeError(error);
    if (mapped !== 'ASTER-FS-NOT-FOUND' || options.allowMissing !== true) {
      return err(mapped);
    }
    // 新建文件时目标尚不存在：解析父目录的真实路径，再拼回文件名
    const parent = path.dirname(lexical);
    try {
      const realParent = normalizeRealPath(await realpath(parent));
      if (!isPathInside(realRoot, realParent, caseInsensitive)) {
        return err('ASTER-FS-OUTSIDE-WORKSPACE');
      }
      realTarget = path.join(realParent, path.basename(lexical));
    } catch (parentError) {
      return err(mapNodeError(parentError));
    }
  }

  // 真实路径（而非字符串前缀）判定，符号链接与中间目录逃逸都在这里被拦下
  if (!isPathInside(realRoot, realTarget, caseInsensitive)) {
    return err('ASTER-FS-OUTSIDE-WORKSPACE');
  }

  const relativePath = toWorkspaceRelative(realRoot, realTarget);
  if (options.forWrite === true && isGitInternalPath(relativePath, caseInsensitive)) {
    return err('ASTER-FS-READ-ONLY', { path: withTrailingGuard(relativePath) });
  }

  return ok({ absolutePath: realTarget, relativePath });
}

/**
 * 多根工作区的最小解析：按根顺序查找第一个包含该路径的根。
 * 用于 F-WKS-02 的「多根工作区最小支持」；不做跨根复制/移动。
 */
export async function resolveInWorkspaceRoots(
  roots: readonly WorkspaceRoot[],
  target: string,
  options: ResolveOptions = {},
): Promise<FsResult<ResolvedWorkspacePath & { readonly rootIndex: number }>> {
  if (roots.length === 0) {
    return err('ASTER-FS-INVALID-ARGS');
  }
  let lastError: FsResult<never> | undefined;
  for (const [index, root] of roots.entries()) {
    const resolved = await resolveInsideRoot(root, target, options);
    if (resolved.ok) {
      const relativeToRoot =
        resolved.value.relativePath === ''
          ? ''
          : `${toWorkspaceRelative(root.realRootPath, resolved.value.absolutePath)}`;
      // 多根下展示路径带根序号前缀，避免不同根的同名文件互相覆盖
      return ok({ ...resolved.value, rootIndex: index, relativePath: relativeToRoot });
    }
    lastError = resolved;
  }
  return lastError ?? err('ASTER-FS-NOT-FOUND');
}

/** 读取路径信息；路径不存在或权限不足时返回可判定错误码 */
export async function readPathInfo(
  absolutePath: string,
): Promise<
  FsResult<{
    readonly kind: 'file' | 'dir' | 'symlink';
    readonly size: number;
    readonly mtimeMs: number;
  }>
> {
  try {
    const linkInfo = await lstat(absolutePath);
    // 符号链接只作为「指向」；类型判定以解析后的真实目标为准
    const info = linkInfo.isSymbolicLink() ? await stat(absolutePath) : linkInfo;
    const kind = info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'symlink';
    return ok({ kind, size: info.size, mtimeMs: info.mtimeMs });
  } catch (error) {
    return err(mapNodeError(error));
  }
}
