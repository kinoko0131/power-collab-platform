/**
 * 文件 IO 原子性工具（spec/12 §7.3「先写临时文件再 rename」）。
 * 所有写路径必须走这里，保证 kill -9 后要么旧内容、要么新内容，不出现半写文件。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AgentRuntimeError } from '../errors.js';

export const DEFAULT_MAX_READ_BYTES = 1_048_576;
export const MAX_WRITE_BYTES = 8_388_608;

let tempCounter = 0;

export function sha256Bytes(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function sha256Text(text: string): string {
  return sha256Bytes(Buffer.from(text, 'utf8'));
}

/** 二进制判定：含 NUL 或不可解码即视为二进制（避免把图片当文本送模型） */
export function looksBinary(data: Buffer): boolean {
  if (data.includes(0)) {
    return true;
  }
  const sample = data.subarray(0, Math.min(data.length, 4096)).toString('utf8');
  return sample.includes('\uFFFD');
}

export async function fileExists(absPath: string): Promise<boolean> {
  try {
    await stat(absPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 原子写：同目录临时文件 → fsync → rename → fsync 目录。
 * rename 在 POSIX 上是原子的；任何中途崩溃最多留下一个 .tmp 文件。
 */
export async function atomicWriteFile(absPath: string, data: Buffer, mode = 0o644): Promise<void> {
  if (data.byteLength > MAX_WRITE_BYTES) {
    throw new AgentRuntimeError('ASTER-FS-TOO-LARGE', {
      bytes: data.byteLength,
      limit: MAX_WRITE_BYTES,
    });
  }
  tempCounter = (tempCounter + 1) % 1_000_000;
  const directoryPath = dirname(absPath);
  await mkdir(directoryPath, { recursive: true });
  const tempPath = join(directoryPath, `.aster-tmp-${process.pid}-${tempCounter}-${Date.now()}`);
  const handle = await open(tempPath, 'w', mode);
  try {
    await handle.writeFile(data);
    await handle.datasync();
  } finally {
    await handle.close();
  }
  try {
    await rename(tempPath, absPath);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    const code = (error as NodeJS.ErrnoException).code;
    throw new AgentRuntimeError(
      code === 'EACCES' || code === 'EPERM' ? 'ASTER-FS-PERMISSION' : 'ASTER-INTERNAL',
      { reason: 'rename_failed', path: absPath },
    );
  }
  // 目录 fsync 让 rename 落盘；失败不致命（部分平台不支持）
  try {
    const directory = await open(dirname(absPath), 'r');
    await directory.sync().catch(() => undefined);
    await directory.close();
  } catch {
    // 忽略：文件本体已 fsync
  }
}

export interface ReadTextResult {
  readonly data: Buffer;
  readonly text: string;
  readonly truncated: boolean;
}

/** 读取文本：超限截断，二进制抛规范错误码 */
export async function readTextFile(
  absPath: string,
  maxBytes = DEFAULT_MAX_READ_BYTES,
): Promise<ReadTextResult> {
  let data: Buffer;
  try {
    data = await readFile(absPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new AgentRuntimeError('ASTER-FS-NOT-FOUND', { path: absPath });
    }
    if (code === 'EISDIR') {
      throw new AgentRuntimeError('ASTER-FS-IS-DIRECTORY', { path: absPath });
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new AgentRuntimeError('ASTER-FS-PERMISSION', { path: absPath });
    }
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'read_failed', path: absPath });
  }
  if (looksBinary(data)) {
    throw new AgentRuntimeError('ASTER-FS-BINARY', { path: absPath });
  }
  const truncated = data.byteLength > maxBytes;
  const slice = truncated ? data.subarray(0, maxBytes) : data;
  return { data: slice, text: slice.toString('utf8'), truncated };
}

export async function removeIfExists(absPath: string): Promise<void> {
  await unlink(absPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw new AgentRuntimeError('ASTER-FS-PERMISSION', { path: absPath });
    }
  });
}

/** 计算文件 sha256；不存在返回 null（删除类变更需要） */
export async function hashFileOrNull(absPath: string): Promise<string | null> {
  try {
    const data = await readFile(absPath);
    return sha256Bytes(data);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw new AgentRuntimeError('ASTER-FS-PERMISSION', { path: absPath });
  }
}
