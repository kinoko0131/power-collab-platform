/**
 * 更新包下载：Range 续传 + 边下边算 sha256 + 大小校验（spec/29 §11.8）。
 *
 * 断点续传：本地有 .part 时带 `Range`；服务端返回 200 则视为不支持续传，
 * 清空后重下；返回 206 则追加。校验失败立即删除 .part，避免"半个坏包"复用。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { UpdaterError } from './updater-error.js';

export interface DownloadInput {
  readonly url: string;
  readonly partPath: string;
  readonly artifactPath: string;
  readonly expectedSize: number;
  readonly expectedSha256: string;
  readonly headers: Record<string, string>;
  readonly fetchImpl?: typeof fetch;
  readonly idleTimeoutMs?: number;
  readonly onProgress?: (received: number, total: number) => void;
}

function partSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

async function verifyFile(
  path: string,
  expectedSize: number,
  expectedSha256: string,
  handle: FileHandle,
): Promise<void> {
  await handle.close();
  if (partSize(path) !== expectedSize) {
    unlinkSync(path);
    throw new UpdaterError('ASTER-UPD-INTEGRITY', '更新包大小与清单不一致');
  }
  const hash = createHash('sha256');
  const content = await (await open(path, 'r')).readFile();
  hash.update(content);
  if (hash.digest('hex') !== expectedSha256) {
    unlinkSync(path);
    throw new UpdaterError('ASTER-UPD-INTEGRITY', '更新包 sha256 与清单不一致');
  }
}

/** 下载并校验；成功后返回最终包路径 */
export async function downloadArtifact(input: DownloadInput): Promise<string> {
  mkdirSync(dirname(input.partPath), { recursive: true });
  const fetchImpl = input.fetchImpl ?? fetch;
  const existing = partSize(input.partPath);
  const headers: Record<string, string> = { ...input.headers };
  if (existing > 0) {
    headers['Range'] = `bytes=${existing}-`;
  }

  const controller = new AbortController();
  const idleTimeoutMs = input.idleTimeoutMs ?? 60_000;
  let idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
  const touch = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
  };

  let response: Response;
  try {
    response = await fetchImpl(input.url, { headers, signal: controller.signal });
  } catch {
    clearTimeout(idleTimer);
    throw new UpdaterError('ASTER-UPD-NETWORK', '更新包下载失败，请检查网络', true);
  }

  if (response.status === 416 && existing === input.expectedSize) {
    clearTimeout(idleTimer);
    const handle = await open(input.partPath, 'a');
    await verifyFile(input.partPath, input.expectedSize, input.expectedSha256, handle);
    renameSync(input.partPath, input.artifactPath);
    return input.artifactPath;
  }
  if (!response.ok || response.body === null) {
    clearTimeout(idleTimer);
    throw new UpdaterError(
      'ASTER-UPD-NETWORK',
      `更新源返回 ${response.status}，无法下载更新包`,
      true,
    );
  }

  // 服务端不支持续传时返回 200：清空半包重下，避免把新旧字节拼接
  const resumable = response.status === 206 && existing > 0;
  if (existing > 0 && !resumable) {
    unlinkSync(input.partPath);
  }
  let received = resumable ? existing : 0;
  const handle = await open(input.partPath, resumable ? 'a' : 'w');
  const hash = createHash('sha256');
  if (resumable) {
    hash.update(await (await open(input.partPath, 'r')).readFile());
  }
  touch();
  input.onProgress?.(received, input.expectedSize);

  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      await handle.write(chunk);
      hash.update(chunk);
      received += chunk.byteLength;
      touch();
      input.onProgress?.(received, input.expectedSize);
    }
  } catch {
    // 中断时保留 .part，下次用 Range 续传
    await handle.close();
    clearTimeout(idleTimer);
    throw new UpdaterError('ASTER-UPD-NETWORK', '下载中断，可稍后继续', true);
  }
  clearTimeout(idleTimer);

  // 连接被提前关闭：保留 .part 供下次 Range 续传，而不是删除重下
  if (received < input.expectedSize) {
    await handle.close();
    throw new UpdaterError('ASTER-UPD-NETWORK', '下载中断，可稍后继续', true);
  }
  if (received !== input.expectedSize || hash.digest('hex') !== input.expectedSha256) {
    await handle.close();
    if (existsSync(input.partPath)) {
      unlinkSync(input.partPath);
    }
    throw new UpdaterError('ASTER-UPD-INTEGRITY', '更新包校验失败，已删除');
  }
  await handle.close();
  renameSync(input.partPath, input.artifactPath);
  return input.artifactPath;
}
