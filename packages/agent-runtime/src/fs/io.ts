/**
 * 文件 IO 原子性工具（spec/12 §7.3「先写临时文件再 rename」）。
 * 所有写路径必须走这里，保证 kill -9 后要么旧内容、要么新内容，不出现半写文件。
 *
 * 流式读取与行窗口（E2 完整性判据载体）拆至同目录 line-window.ts，此处保持原导出路径不变，
 * 避免包内既有 import 站点与测试夹具被无意义改动波及。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AgentRuntimeError } from '../errors.js';
import { STREAM_CHUNK_BYTES, toReadError } from './line-window.js';

export {
  DEFAULT_WINDOW_BYTES,
  readLineWindow,
  type LineWindowOptions,
  type LineWindowResult,
} from './line-window.js';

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
  /** 源文件真实字节数（未截断时等于 data.byteLength） */
  readonly totalBytes: number;
  /**
   * 源文件全文 sha256：绝不基于 data 计算。
   * 完整性判定必须与读取窗口无关，否则 >DEFAULT_MAX_READ_BYTES 的文件会得到"截断内容的哈希"，
   * 调用方无法再证明「内容哈希 == 源文件哈希」。
   */
  readonly sha256: string;
}

/** 流式计算全文 sha256：分块读入，内存占用与文件大小无关 */
export async function hashFileStream(absPath: string): Promise<string> {
  const hash = createHash('sha256');
  let handle;
  try {
    handle = await open(absPath, 'r');
  } catch (error) {
    throw toReadError(error, absPath);
  }
  try {
    const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, STREAM_CHUNK_BYTES, null);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
    }
  } catch (error) {
    throw toReadError(error, absPath);
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

/** 读取文本：超限截断，二进制抛规范错误码；哈希与总字节数始终对应全文 */
export async function readTextFile(
  absPath: string,
  maxBytes = DEFAULT_MAX_READ_BYTES,
): Promise<ReadTextResult> {
  let data: Buffer;
  try {
    data = await readFile(absPath);
  } catch (error) {
    throw toReadError(error, absPath);
  }
  if (looksBinary(data)) {
    throw new AgentRuntimeError('ASTER-FS-BINARY', { path: absPath });
  }
  const truncated = data.byteLength > maxBytes;
  const slice = truncated ? data.subarray(0, maxBytes) : data;
  return {
    data: slice,
    text: slice.toString('utf8'),
    truncated,
    totalBytes: data.byteLength,
    // 未截断时直接复用已读入的字节，避免为同一内容做两次哈希
    sha256: truncated ? await hashFileStream(absPath) : sha256Bytes(data),
  };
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
