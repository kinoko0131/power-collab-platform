/**
 * 工作区打开/创建（F-WKS-01、F-WKS-02）。
 *
 * 打开流程只做「可判定校验」：存在性、目录类型、读写权限、符号链接规范化、
 * 多根合并。索引与信任策略由上层模块注入，本包不臆造索引状态。
 *
 * 作者：Sam（@sam）
 */
import { access, constants, mkdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { err, mapNodeError, ok, type FsResult, type WorkspaceFsError } from './errors.js';
import {
  normalizeRealPath,
  resolveInWorkspaceRoots,
  type ResolvedWorkspacePath,
  type WorkspaceRoot,
} from './path-guard.js';

export type WorkspaceTrustState = 'trusted' | 'restricted';

export interface WorkspaceDescriptor {
  /** 32 位十六进制稳定 ID，由真实根路径哈希得出；移动目录后信任失效需重新确认 */
  readonly workspaceId: string;
  readonly rootPath: string;
  readonly roots: readonly WorkspaceRoot[];
  /** 主根不可写时整工作区按只读打开（PBC-WKS-02） */
  readonly readOnly: boolean;
  readonly trustState: WorkspaceTrustState;
  readonly hasGitDir: boolean;
  readonly openedAt: number;
}

export interface OpenWorkspaceInput {
  readonly path: string;
  /** 多根工作区的最小支持：附加根只参与定位，不改变主根只读判定 */
  readonly extraRoots?: readonly string[];
  /** 注入时钟，便于测试稳定输出 */
  readonly now?: () => number;
}

const WORKSPACE_ID_LENGTH = 32;

/** 稳定 ID：同一真实路径始终得到同一 workspaceId，不随打开次数变化 */
export function createWorkspaceId(realRootPath: string): string {
  return createHash('sha256')
    .update(normalizeRealPath(realRootPath))
    .digest('hex')
    .slice(0, WORKSPACE_ID_LENGTH);
}

async function canWrite(absolutePath: string): Promise<boolean> {
  try {
    await access(absolutePath, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function hasGitDirectory(rootPath: string): Promise<boolean> {
  try {
    const info = await stat(path.join(rootPath, '.git'));
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function toWorkspaceRoot(inputPath: string): Promise<FsResult<WorkspaceRoot>> {
  if (typeof inputPath !== 'string' || inputPath.trim() === '' || inputPath.includes('\0')) {
    return err('ASTER-FS-INVALID-ARGS');
  }
  const absolute = path.resolve(inputPath);
  let info;
  try {
    info = await stat(absolute);
  } catch (error) {
    return err(mapNodeError(error));
  }
  if (!info.isDirectory()) {
    return err('ASTER-FS-NOT-A-DIRECTORY');
  }
  try {
    const realRoot = normalizeRealPath(await realpath(absolute));
    return ok({ rootPath: absolute, realRootPath: realRoot });
  } catch (error) {
    return err(mapNodeError(error));
  }
}

/**
 * 打开本地工作区。
 *
 * 失败语义与 PBC-WKS-02 对齐：不存在 / 无权限 / 非目录 / 只读（只读仍允许打开）。
 */
export async function openWorkspace(
  input: OpenWorkspaceInput,
): Promise<FsResult<WorkspaceDescriptor>> {
  const main = await toWorkspaceRoot(input.path);
  if (!main.ok) {
    return main;
  }
  const roots: WorkspaceRoot[] = [main.value];
  for (const extra of input.extraRoots ?? []) {
    const root = await toWorkspaceRoot(extra);
    if (!root.ok) {
      return root;
    }
    roots.push(root.value);
  }

  // 主根可读但在当前用户下不可写时，按只读打开而不是拒绝（只读目录允许浏览）
  const readOnly = !(await canWrite(main.value.realRootPath));
  const descriptor: WorkspaceDescriptor = {
    workspaceId: createWorkspaceId(main.value.realRootPath),
    rootPath: main.value.rootPath,
    roots,
    readOnly,
    // 默认受限信任：trust 决策必须由用户在弹窗中确认（PBC-WKS-03 fail-closed）
    trustState: 'restricted',
    hasGitDir: await hasGitDirectory(main.value.realRootPath),
    openedAt: (input.now ?? Date.now)(),
  };
  return ok(descriptor);
}

export interface CreateWorkspaceInput {
  readonly parentPath: string;
  readonly name: string;
  readonly now?: () => number;
}

/** 名称只允许单段目录名，禁止路径分隔符与保留名，避免创建到父目录之外 */
export function isValidWorkspaceName(name: string): boolean {
  if (name.trim() !== name || name.length === 0 || name.length > 64) {
    return false;
  }
  if (name === '.' || name === '..') {
    return false;
  }
  return !/[/\\:*?"<>|\0]/.test(name);
}

/** 新建工作区目录；目录已存在时明确拒绝，不静默复用 */
export async function createWorkspace(
  input: CreateWorkspaceInput,
): Promise<FsResult<WorkspaceDescriptor>> {
  if (!isValidWorkspaceName(input.name)) {
    return err('ASTER-FS-INVALID-ARGS', { reason: 'invalid_name' });
  }
  const parent = await toWorkspaceRoot(input.parentPath);
  if (!parent.ok) {
    return parent;
  }
  if (!(await canWrite(parent.value.realRootPath))) {
    return err('ASTER-FS-PERMISSION', { reason: 'parent_read_only' });
  }
  const target = path.join(parent.value.realRootPath, input.name);
  try {
    await mkdir(target, { recursive: false });
  } catch (error) {
    const mapped = mapNodeError(error);
    if (mapped === 'ASTER-FS-PERMISSION') {
      return err(mapped, { reason: 'parent_read_only' });
    }
    // EEXIST 归为参数非法：调用方应先询问用户是否打开已有目录
    return err(mapped === 'ASTER-FS-INTERNAL' ? 'ASTER-FS-INVALID-ARGS' : mapped, {
      reason: 'already_exists',
    });
  }
  return openWorkspace({ path: target, ...(input.now ? { now: input.now } : {}) });
}

/**
 * 更新信任状态（纯函数，返回新描述符）。
 * 撤销信任必须同时把 trustState 置回 restricted；不在此处写审计，
 * 审计由上层在获得用户决策后落库（PBC-WKS-03）。
 */
export function setWorkspaceTrust(
  descriptor: WorkspaceDescriptor,
  trustState: WorkspaceTrustState,
): WorkspaceDescriptor {
  return { ...descriptor, trustState };
}

/** 工作区是否允许写操作：只读或未信任都拒绝（fail-closed） */
export function canWriteWorkspace(descriptor: WorkspaceDescriptor): boolean {
  return !descriptor.readOnly && descriptor.trustState === 'trusted';
}

/** 跨多根解析路径；调用方只拿到根序号与真实路径，不接触原始字符串比较 */
export async function resolveWorkspacePath(
  descriptor: WorkspaceDescriptor,
  target: string,
  forWrite = false,
): Promise<FsResult<ResolvedWorkspacePath & { readonly rootIndex: number }>> {
  if (forWrite && !canWriteWorkspace(descriptor)) {
    return err('ASTER-FS-READ-ONLY', {
      reason: descriptor.readOnly ? 'read_only_workspace' : 'trust_required',
    });
  }
  return resolveInWorkspaceRoots(descriptor.roots, target, { forWrite, allowMissing: forWrite });
}

export type { WorkspaceFsError };
