/**
 * 原子保存链路（PBC-WKS-08）。
 *
 * 写入顺序：同目录临时文件 → fsync 文件 → rename 覆盖 → fsync 目录。
 * 任何一步失败都只清理临时文件，原文件保持原样；冲突检测使用原始字节 sha256，
 * 不做 mtime 启发式，避免「同秒修改」漏报。
 *
 * 作者：Sam（@sam）
 */
import { open, rename, stat, unlink } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { err, mapNodeError, ok, type FsResult } from './errors.js';
import { resolveInsideRoot, type WorkspaceRoot } from './path-guard.js';

export interface SaveTextFileInput {
  readonly root: WorkspaceRoot;
  readonly relativePath: string;
  readonly content: string;
  /** 仅支持 utf-8；非 utf-8 文件应在编辑器侧降级为只读 */
  readonly encoding?: 'utf-8';
  /** 打开时记录的 sha256；存在时作为冲突基线 */
  readonly expectedSha256?: string;
  /** 用户确认「覆盖外部改动」后置 true，跳过基线校验 */
  readonly overwrite?: boolean;
}

export interface SavedTextFile {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  /** 文件此前不存在（新建） */
  readonly created: boolean;
}

export interface ExternalChangeCheck {
  readonly exists: boolean;
  readonly changed: boolean;
  readonly diskSha256: string | null;
}

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function tempPathFor(target: string): string {
  // 临时文件必须与目标同目录，rename 才是同一文件系统内的原子操作
  return path.join(
    path.dirname(target),
    `.${path.basename(target)}.aster-tmp-${process.pid}-${randomBytes(6).toString('hex')}`,
  );
}

async function fsyncDirectory(directory: string): Promise<void> {
  try {
    const handle = await open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // 目录 fsync 在部分平台/文件系统不支持；失败不影响已完成的 rename 语义
  }
}

async function readDiskState(
  absolutePath: string,
): Promise<{ exists: boolean; sha256: string | null }> {
  try {
    const handle = await open(absolutePath, 'r');
    try {
      const info = await handle.stat();
      const hash = createHash('sha256');
      const chunk = Buffer.alloc(1024 * 1024);
      let position = 0;
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
        if (bytesRead === 0) {
          break;
        }
        hash.update(chunk.subarray(0, bytesRead));
        position += bytesRead;
      }
      return { exists: info.isFile(), sha256: hash.digest('hex') };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (mapNodeError(error) === 'ASTER-FS-NOT-FOUND') {
      return { exists: false, sha256: null };
    }
    throw error;
  }
}

/**
 * 保存前的冲突检测：磁盘内容与打开时基线不一致即视为外部改动。
 * 文件被删除也算冲突（用户需要决定重新创建还是重新加载）。
 */
export async function checkExternalChange(input: {
  readonly root: WorkspaceRoot;
  readonly relativePath: string;
  readonly expectedSha256: string;
}): Promise<FsResult<ExternalChangeCheck>> {
  const resolved = await resolveInsideRoot(input.root, input.relativePath, { allowMissing: true });
  if (!resolved.ok) {
    return resolved;
  }
  try {
    const disk = await readDiskState(resolved.value.absolutePath);
    return ok({
      exists: disk.exists,
      changed: !disk.exists || disk.sha256 !== input.expectedSha256,
      diskSha256: disk.sha256,
    });
  } catch (error) {
    return err(mapNodeError(error));
  }
}

/**
 * 原子保存文本文件。
 *
 * 失败语义：
 * - `ASTER-FS-CHANGED`：基线不一致（details.diskSha256 供 UI 展示差异入口）；
 * - `ASTER-FS-DISK-FULL`：磁盘满；
 * - 其他按 errno 映射，原文件不受影响。
 */
export async function saveTextFile(input: SaveTextFileInput): Promise<FsResult<SavedTextFile>> {
  if (input.encoding !== undefined && input.encoding !== 'utf-8') {
    return err('ASTER-FS-ENCODING', { reason: 'unsupported_save_encoding' });
  }
  const resolved = await resolveInsideRoot(input.root, input.relativePath, {
    forWrite: true,
    allowMissing: true,
  });
  if (!resolved.ok) {
    return resolved;
  }
  const target = resolved.value.absolutePath;

  let diskBefore: { exists: boolean; sha256: string | null };
  let mode = 0o644;
  try {
    const info = await stat(target);
    if (!info.isFile()) {
      return err('ASTER-FS-INVALID-ARGS', { reason: 'not_a_file' });
    }
    mode = info.mode & 0o777;
    diskBefore = await readDiskState(target);
  } catch (error) {
    if (mapNodeError(error) !== 'ASTER-FS-NOT-FOUND') {
      return err(mapNodeError(error));
    }
    diskBefore = { exists: false, sha256: null };
  }

  if (!input.overwrite && input.expectedSha256 !== undefined) {
    const unchanged = diskBefore.exists && diskBefore.sha256 === input.expectedSha256;
    if (!unchanged) {
      return err('ASTER-FS-CHANGED', {
        expected: input.expectedSha256,
        disk: diskBefore.sha256 ?? 'missing',
      });
    }
  }

  const payload = Buffer.from(input.content, 'utf8');
  const nextSha256 = createHash('sha256').update(payload).digest('hex');
  const tempPath = tempPathFor(target);
  let handle;
  try {
    handle = await open(tempPath, 'wx', mode);
    await handle.writeFile(payload);
  } catch (error) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    await unlink(tempPath).catch(() => undefined);
    return err(mapNodeError(error));
  }

  try {
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(tempPath).catch(() => undefined);
    return err(mapNodeError(error));
  }
  await handle.close();

  try {
    await rename(tempPath, target);
  } catch (error) {
    // rename 失败时原文件未被触碰，清理临时文件即可回滚
    await unlink(tempPath).catch(() => undefined);
    return err(mapNodeError(error));
  }
  await fsyncDirectory(path.dirname(target));

  return ok({
    path: resolved.value.relativePath,
    sha256: nextSha256,
    sizeBytes: payload.byteLength,
    created: !diskBefore.exists,
  });
}
