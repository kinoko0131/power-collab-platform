/**
 * 市场包体下载与解包（spec/47 §6.4 / spec/57）。
 *
 * 纪律：
 * - 只接受 http/https，且调用方必须先校验域名属于服务端目录（本模块不做白名单判断）；
 * - 流式落盘，边写边算 sha256，不在内存里拼整包；
 * - 摘要不一致立即删除临时文件并报 ASTER-MKT-INTEGRITY-MISMATCH，绝不进入验签/安装；
 * - 解包只允许相对路径且禁止 `..`，防止包体路径逃逸。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { Readable } from 'node:stream';
import { createAppError } from '@aster/contracts';

export interface DownloadArtifactInput {
  readonly url: string;
  readonly expectedSha256: string;
  /** 落盘的临时文件绝对路径 */
  readonly targetFile: string;
  readonly signal: AbortSignal;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
}

export interface DownloadArtifactResult {
  readonly sha256: string;
  readonly bytes: number;
}

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

/** 流式下载并按块累计摘要；任何失败都清掉半截文件 */
export async function downloadArtifact(
  input: DownloadArtifactInput,
): Promise<DownloadArtifactResult> {
  // 宿主天花板先于调用方声明生效：`maxBytes` 只允许把上限压低，不允许抬高（安全审查 H-4）。
  // 否则被攻陷的市场端点只需自报 bytes=1e15，就能把「按声明截断」变成「无上限落盘」。
  const maxBytes = Math.min(input.maxBytes ?? DEFAULT_MAX_BYTES, DEFAULT_MAX_BYTES);
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);

  const response = await fetch(input.url, { signal, redirect: 'error' });
  if (!response.ok || response.body === null) {
    throw createAppError('ASTER-MKT-INSTALL-FAILED', 'market-download');
  }

  const declaredLength = Number(response.headers.get('content-length') ?? 'NaN');
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body.cancel().catch(() => undefined);
    throw createAppError('ASTER-MKT-INSTALL-FAILED', 'market-download');
  }

  const hash = createHash('sha256');
  let bytes = 0;
  const sink = createWriteStream(input.targetFile, { flags: 'w' });
  try {
    for await (const chunk of Readable.fromWeb(
      response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>,
    )) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      bytes += buffer.byteLength;
      if (bytes > maxBytes) {
        throw createAppError('ASTER-MKT-INSTALL-FAILED', 'market-download');
      }
      hash.update(buffer);
      // 背压：写满则等待 drain，避免大包把内存顶满
      if (!sink.write(buffer)) {
        await new Promise<void>((resolve, reject) => {
          sink.once('drain', resolve);
          sink.once('error', reject);
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      sink.end(() => resolve());
      sink.once('error', reject);
    });
  } catch (error: unknown) {
    sink.destroy();
    await new Promise<void>((resolve) => sink.once('close', () => resolve()));
    await rm(input.targetFile, { force: true });
    throw error instanceof Error && 'code' in error
      ? error
      : createAppError('ASTER-MKT-INSTALL-FAILED', 'market-download');
  }

  const sha256 = hash.digest('hex');
  if (sha256 !== input.expectedSha256) {
    await rm(input.targetFile, { force: true });
    throw createAppError('ASTER-MKT-INTEGRITY-MISMATCH', 'market-download');
  }
  return { sha256, bytes };
}

/**
 * 包体格式（`*.astpack`，JSON）：
 * { schemaVersion: 1, files: { "manifest.json": "<base64>", ... } }
 * 只写文件内容，不保留可执行位；验签与原子替换由 extension-host 负责。
 */
export async function unpackBundle(bundleFile: string, targetDir: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(bundleFile, 'utf8'));
  } catch {
    throw createAppError('ASTER-MKT-INTEGRITY-MISMATCH', 'market-download');
  }
  const files = (parsed as { files?: unknown }).files;
  if (typeof files !== 'object' || files === null || Array.isArray(files)) {
    throw createAppError('ASTER-MKT-INTEGRITY-MISMATCH', 'market-download');
  }
  for (const [relPath, encoded] of Object.entries(files as Record<string, unknown>)) {
    if (typeof encoded !== 'string') {
      throw createAppError('ASTER-MKT-INTEGRITY-MISMATCH', 'market-download');
    }
    assertSafeRelPath(relPath);
    const target = join(targetDir, ...relPath.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(encoded, 'base64'));
  }
}

function assertSafeRelPath(relPath: string): void {
  if (
    relPath.length === 0 ||
    relPath.startsWith('/') ||
    relPath.includes('\\') ||
    posix.normalize(relPath).startsWith('..') ||
    posix.isAbsolute(relPath)
  ) {
    throw createAppError('ASTER-MKT-INTEGRITY-MISMATCH', 'market-download');
  }
}
