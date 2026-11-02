/**
 * 文件读取与编码探测（PBC-WKS-06/07）。
 *
 * 降级策略：
 * - UTF-8 严格解码成功 → 可编辑；
 * - UTF-8 失败但 GBK 解码无乱码 → 以 GBK 打开，但标记只读（Node 无 GBK 编码器，保存会损坏原文）；
 * - GBK 也失败 → 编码未知，按 UTF-8 尽力显示、只读并提示；
 * - 二进制或超过阈值 → 只读 + 提示，避免把大文件/二进制写入编辑器。
 *
 * 作者：Sam（@sam）
 */
import { open, readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { err, mapNodeError, ok, type FsResult } from './errors.js';
import { resolveInsideRoot, type WorkspaceRoot } from './path-guard.js';

/** 单文件可编辑上限；超过后仅提供预览（与 spec 的大文件阈值保持一致方向） */
export const DEFAULT_MAX_EDITABLE_BYTES = 5 * 1024 * 1024;
/** 降级预览最多读取的字节数 */
export const PREVIEW_BYTES = 64 * 1024;

export type TextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'gbk' | 'unknown';

export type ReadOnlyReason =
  | 'too-large'
  | 'binary'
  | 'encoding-unknown'
  | 'save-unsupported-encoding';

export type TextWarning =
  | 'encoding-detected-gbk'
  | 'encoding-detection-failed'
  | 'file-too-large'
  | 'binary-preview-skipped';

export interface EncodingDetection {
  readonly encoding: TextEncoding;
  readonly bom: boolean;
  /** 探测是否可靠；false 时调用方必须降级为只读 */
  readonly confident: boolean;
}

export interface OpenedTextFile {
  readonly path: string;
  readonly encoding: TextEncoding;
  readonly content: string;
  readonly sizeBytes: number;
  /** 原始字节的 sha256，作为保存冲突检测的基线 */
  readonly sha256: string;
  readonly readOnly: boolean;
  readonly readOnlyReasons: readonly ReadOnlyReason[];
  readonly warnings: readonly TextWarning[];
  /** 内容被截断（超大文件预览） */
  readonly truncated: boolean;
}

/** UTF-8 与 UTF-16 的 BOM 只用于识别，解码时剥离 */
const BOMS: ReadonlyArray<{ bytes: readonly number[]; encoding: TextEncoding }> = [
  { bytes: [0xef, 0xbb, 0xbf], encoding: 'utf-8' },
  { bytes: [0xff, 0xfe], encoding: 'utf-16le' },
  { bytes: [0xfe, 0xff], encoding: 'utf-16be' },
];

function matchBom(buffer: Buffer): { encoding: TextEncoding; bom: boolean; offset: number } | null {
  for (const candidate of BOMS) {
    if (buffer.length < candidate.bytes.length) {
      continue;
    }
    if (candidate.bytes.every((value, index) => buffer[index] === value)) {
      return { encoding: candidate.encoding, bom: true, offset: candidate.bytes.length };
    }
  }
  return null;
}

/**
 * 二进制启发式：NUL 字节直接判定；控制字符占比过高也判定为二进制。
 * 必须在 BOM 检测之后调用，避免 UTF-16 的 NUL 误判。
 */
export function isLikelyBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  if (sample.length === 0) {
    return false;
  }
  let control = 0;
  for (const byte of sample) {
    if (byte === 0x00) {
      return true;
    }
    const allowedWhitespace = byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0c || byte === 0x08;
    if ((byte < 0x20 && !allowedWhitespace) || byte === 0x7f) {
      control += 1;
    }
  }
  return control / sample.length > 0.3;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8LenientDecoder = new TextDecoder('utf-8');
const gbkDecoder = new TextDecoder('gbk');

function decodeUtf8Strict(buffer: Buffer): string | null {
  try {
    return utf8Decoder.decode(buffer);
  } catch {
    return null;
  }
}

/** 至少包含一个 CJK 字符才把「无乱码」视为 GBK 的正面证据 */
function containsCjk(value: string): boolean {
  return /[\u3400-\u9fff]/u.test(value);
}

/**
 * 探测编码。优先级：BOM > 严格 UTF-8 > GBK > 未知。
 * 未知返回 confident=false，由调用方降级为只读。
 */
export function detectEncoding(buffer: Buffer): EncodingDetection {
  const bom = matchBom(buffer);
  if (bom !== null) {
    return { encoding: bom.encoding, bom: true, confident: true };
  }
  const utf8 = decodeUtf8Strict(buffer);
  if (utf8 !== null) {
    return { encoding: 'utf-8', bom: false, confident: true };
  }
  const gbk = gbkDecoder.decode(buffer);
  if (!gbk.includes('\uFFFD') && containsCjk(gbk)) {
    return { encoding: 'gbk', bom: false, confident: true };
  }
  return { encoding: 'unknown', bom: false, confident: false };
}

export function hashBytes(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function decodeForDisplay(buffer: Buffer, encoding: TextEncoding, bomOffset: number): string {
  const body = bomOffset > 0 ? buffer.subarray(bomOffset) : buffer;
  switch (encoding) {
    case 'utf-16le':
    case 'utf-16be':
    case 'gbk':
      return new TextDecoder(encoding).decode(body);
    case 'unknown':
      return utf8LenientDecoder.decode(body);
    default:
      return utf8LenientDecoder.decode(body);
  }
}

export interface ReadTextFileInput {
  readonly root: WorkspaceRoot;
  readonly relativePath: string;
  readonly maxEditableBytes?: number;
}

/**
 * 读取文本文件并给出编辑策略。
 *
 * 返回 ok 而不是错误：只读降级是正常业务状态，UI 需要展示提示而不是错误页。
 */
export async function readTextFile(
  input: ReadTextFileInput,
): Promise<FsResult<OpenedTextFile>> {
  const maxBytes = input.maxEditableBytes ?? DEFAULT_MAX_EDITABLE_BYTES;
  const resolved = await resolveInsideRoot(input.root, input.relativePath);
  if (!resolved.ok) {
    return resolved;
  }
  let sizeBytes: number;
  try {
    const info = await stat(resolved.value.absolutePath);
    if (!info.isFile()) {
      return err('ASTER-FS-INVALID-ARGS', { reason: 'not_a_file' });
    }
    sizeBytes = info.size;
  } catch (error) {
    return err(mapNodeError(error));
  }

  const tooLarge = sizeBytes > maxBytes;
  let buffer: Buffer;
  let sha256: string;
  try {
    if (tooLarge) {
      // 超大文件只读取预览窗口，同时用流式哈希保留冲突检测基线
      const handle = await open(resolved.value.absolutePath, 'r');
      try {
        const preview = Buffer.alloc(Math.min(PREVIEW_BYTES, sizeBytes));
        await handle.read(preview, 0, preview.length, 0);
        buffer = preview;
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
        sha256 = hash.digest('hex');
      } finally {
        await handle.close();
      }
    } else {
      buffer = await readFile(resolved.value.absolutePath);
      sha256 = hashBytes(buffer);
    }
  } catch (error) {
    return err(mapNodeError(error));
  }
  const bom = matchBom(buffer);
  const detection: EncodingDetection = bom !== null
    ? { encoding: bom.encoding, bom: true, confident: true }
    : detectEncoding(buffer);

  const readOnlyReasons: ReadOnlyReason[] = [];
  const warnings: TextWarning[] = [];

  if (tooLarge) {
    readOnlyReasons.push('too-large');
    warnings.push('file-too-large');
  } else if (bom === null && isLikelyBinary(buffer)) {
    return ok({
      path: resolved.value.relativePath,
      encoding: 'unknown',
      content: '',
      sizeBytes,
      sha256,
      readOnly: true,
      readOnlyReasons: ['binary'],
      warnings: ['binary-preview-skipped'],
      truncated: false,
    });
  }

  const displayBytes = tooLarge ? buffer.subarray(0, PREVIEW_BYTES) : buffer;
  const content = decodeForDisplay(displayBytes, detection.encoding, bom?.offset ?? 0);
  if (!detection.confident) {
    readOnlyReasons.push('encoding-unknown');
    warnings.push('encoding-detection-failed');
  } else if (detection.encoding !== 'utf-8') {
    // 目前只支持 UTF-8 写回；GBK/UTF-16 以只读打开，防止保存后编码损坏
    readOnlyReasons.push('save-unsupported-encoding');
    if (detection.encoding === 'gbk') {
      warnings.push('encoding-detected-gbk');
    }
  }

  return ok({
    path: resolved.value.relativePath,
    encoding: detection.encoding,
    content,
    sizeBytes,
    sha256,
    readOnly: readOnlyReasons.length > 0,
    readOnlyReasons,
    warnings,
    truncated: tooLarge,
  });
}
