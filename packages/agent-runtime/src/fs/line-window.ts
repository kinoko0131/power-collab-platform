/**
 * 流式读取与行窗口（E2 完整性判据的实现载体，自 fs/io.ts 拆出以满足单文件 ≤400 行）。
 *
 * 为什么与原子写同层但分文件：
 * - 「写」关心崩溃一致性（临时文件 + rename）；「读窗口」关心完整性元数据无界可得
 *   （全文哈希/行数/字节数与读取窗口无关）。两种纪律放一个文件里会互相稀释。
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { AgentRuntimeError } from '../errors.js';

/**
 * 流式扫描的分块大小：单次驻留内存只有一个分块，
 * 因此 >1MiB 的文件也能算出「全文哈希」而不把全文读进内存（E2 完整性判据的前提）。
 */
export const STREAM_CHUNK_BYTES = 64 * 1024;
/** 行窗口的字节上限：必须显著小于工具 maxOutputBytes，否则整窗会被 capOutput 降级成预览 */
export const DEFAULT_WINDOW_BYTES = 128_000;

/** 把 fs 异常翻译成规范错误码：所有读取入口共用，避免各处自行猜测 errno 语义 */
export function toReadError(error: unknown, absPath: string): AgentRuntimeError {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') {
    return new AgentRuntimeError('ASTER-FS-NOT-FOUND', { path: absPath });
  }
  if (code === 'EISDIR') {
    return new AgentRuntimeError('ASTER-FS-IS-DIRECTORY', { path: absPath });
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new AgentRuntimeError('ASTER-FS-PERMISSION', { path: absPath });
  }
  return new AgentRuntimeError('ASTER-INTERNAL', { reason: 'read_failed', path: absPath });
}

export interface LineWindowOptions {
  /** 起始行（1 起，与 String.split('\n') 的行序一致） */
  readonly startLine: number;
  /** 最多返回多少行；受 maxWindowBytes 二次约束 */
  readonly maxLines: number;
  readonly maxWindowBytes?: number;
}

export interface LineWindowResult {
  /** 窗口正文：行间以 \n 连接，末行不含换行符；与 lines.slice(start-1, end).join('\n') 等价 */
  readonly text: string;
  readonly startLine: number;
  /** 实际返回的最后一行（1 起，含） */
  readonly endLine: number;
  /** 全文行数：等价于 text.split('\n').length，空文件为 1 */
  readonly totalLines: number;
  readonly totalBytes: number;
  /** 全文 sha256（与窗口无关，永不截断） */
  readonly sha256: string;
  /** 本次窗口未覆盖到全文末尾 */
  readonly truncated: boolean;
  /** 窗口自身是否因字节上限被切掉（此时行区间不完整） */
  readonly windowTruncated: boolean;
  readonly windowBytes: number;
  /** 续读起点；已覆盖到最后一行为 null */
  readonly nextOffsetLines: number | null;
}

/** 判断 index 处的字节是否为 UTF-8 续字节（越界按"可裁剪"处理） */
function isUtf8Continuation(bytes: Buffer, index: number): boolean {
  if (index <= 0 || index >= bytes.byteLength) return false;
  return (bytes.readUInt8(index) & 0xc0) === 0x80;
}

/**
 * 行窗口构造器。
 *
 * 分页口径：优先「整行进窗、整行出窗」，只有当区间首行单独就超出字节预算时才在行内裁剪。
 * 投递方式是「按分片喂当前行的字节 + 行尾信号」，因此一行可以跨多个分片，
 * 600KB 单行文件也能得到正确的字节前缀，而不会被误当成多行。
 * 内存上界只有一个窗口预算加一个分片，与文件总大小无关。
 */
class LineWindowBuilder {
  private readonly parts: Buffer[] = [];
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private bytes = 0;
  private firstLine = 0;
  private lastLine = 0;
  /** 已入窗的整行数：parts 里每行还带一个分隔符条目，不能用 parts.length 计数 */
  private lineCount = 0;
  /** 区间首行就超预算时发生的行内裁剪：此时行区间不完整 */
  private cutInsideLine = false;
  private stopped = false;
  private begun = false;

  constructor(
    private readonly maxLines: number,
    private readonly maxWindowBytes: number,
  ) {}

  get startLine(): number {
    return this.firstLine;
  }

  get endLine(): number {
    return this.lastLine;
  }

  get windowBytes(): number {
    return this.bytes;
  }

  get partialLine(): boolean {
    return this.cutInsideLine;
  }

  /** 窗口是否已收满：调用方据此停止投递，只需继续数行与算哈希 */
  get done(): boolean {
    return this.stopped;
  }

  begin(): void {
    if (this.stopped) return;
    this.begun = true;
    this.pending = [];
    this.pendingBytes = 0;
  }

  /** 追加当前行的一个分片；装不下时收窗（首行则给 UTF-8 安全前缀） */
  add(fragment: Buffer, lineIndex: number): void {
    if (!this.begun || this.stopped) return;
    // 分块缓冲区会被下一次 read 覆写，跨分片保留同一行必须复制
    // （复制上界只有一个窗口预算，与文件大小无关）
    this.pending.push(Buffer.from(fragment));
    this.pendingBytes += fragment.byteLength;
    const first = this.lineCount === 0;
    if (this.bytes + (first ? 0 : 1) + this.pendingBytes <= this.maxWindowBytes) return;
    if (first) {
      // 区间首行单独就超预算：只保留能整字符收尾的前缀
      const buffered = Buffer.concat(this.pending);
      const room = this.safeCut(buffered, this.maxWindowBytes);
      this.parts.push(buffered.subarray(0, room));
      this.bytes = room;
      this.firstLine = lineIndex;
      this.lastLine = lineIndex;
      this.lineCount = 1;
      this.cutInsideLine = true;
    }
    // 已有整行入窗时在此收窗：剩余区间交给下一页，行边界不被破坏
    this.release();
    this.stopped = true;
  }

  /** 当前行到此结束（遇到 0x0A 或到达文件末尾） */
  end(lineIndex: number): void {
    if (!this.begun) return;
    if (this.stopped) {
      this.release();
      return;
    }
    const lineBytes =
      this.pendingBytes === 0 ? Buffer.alloc(0) : Buffer.concat(this.pending, this.pendingBytes);
    const first = this.lineCount === 0;
    if (!first) this.parts.push(Buffer.from('\n'));
    this.parts.push(lineBytes);
    this.bytes += (first ? 0 : 1) + lineBytes.byteLength;
    if (first) this.firstLine = lineIndex;
    this.lastLine = lineIndex;
    // 行号只随"整行入窗"前进，因此窗口正文与 lines.slice(start-1, end).join('\n') 严格等价
    this.lineCount += 1;
    this.release();
    if (this.lineCount >= this.maxLines) this.stopped = true;
  }

  private release(): void {
    this.pending = [];
    this.pendingBytes = 0;
    this.begun = false;
  }

  /** 退让到 UTF-8 字符起始处：0x80–0xBF 是续字节，不能作为裁剪点 */
  private safeCut(bytes: Buffer, room: number): number {
    let cut = Math.max(0, Math.min(room, bytes.byteLength));
    while (isUtf8Continuation(bytes, cut)) cut -= 1;
    return cut;
  }

  toText(): string {
    return Buffer.concat(this.parts).toString('utf8');
  }
}

/** 逐分块读取文件并回调；分块缓冲区可复用，回调不得跨调用保留它 */
async function scanFileChunks(
  absPath: string,
  onChunk: (chunk: Buffer, bytesRead: number) => void,
): Promise<void> {
  let handle;
  try {
    const info = await stat(absPath);
    if (info.isDirectory()) {
      throw new AgentRuntimeError('ASTER-FS-IS-DIRECTORY', { path: absPath });
    }
    handle = await open(absPath, 'r');
  } catch (error) {
    if (error instanceof AgentRuntimeError) throw error;
    throw toReadError(error, absPath);
  }
  const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  try {
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, STREAM_CHUNK_BYTES, null);
      if (bytesRead === 0) return;
      onChunk(chunk, bytesRead);
    }
  } catch (error) {
    throw toReadError(error, absPath);
  } finally {
    await handle.close();
  }
}

/**
 * 流式行窗口读取：一次遍历同时得到「全文哈希 / 全文行数」与「指定行区间正文」。
 *
 * 为什么必须流式：
 * - 全文读入再切片会让 >1MiB 的文件永远只能拿到前 1MiB，行区间无法续读到文件末尾；
 * - 上下文预算要求单次返回的正文有界，但完整性元数据（哈希/总字节/总行数）必须无界可得。
 * 换行以字节 0x0A 定位：UTF-8 多字节序列内不含 0x0A，按字节扫描是安全的。
 */
export async function readLineWindow(
  absPath: string,
  options: LineWindowOptions,
): Promise<LineWindowResult> {
  const startLine = Math.max(1, Math.floor(options.startLine));
  const maxLines = Math.max(1, Math.floor(options.maxLines));
  const maxWindowBytes = Math.max(1, Math.floor(options.maxWindowBytes ?? DEFAULT_WINDOW_BYTES));
  const rangeEnd = startLine + maxLines - 1;
  const builder = new LineWindowBuilder(maxLines, maxWindowBytes);
  const hash = createHash('sha256');
  let totalBytes = 0;
  let lineIndex = 1;
  let begun = false;
  await scanFileChunks(absPath, (chunk, bytesRead) => {
    totalBytes += bytesRead;
    hash.update(chunk.subarray(0, bytesRead));
    let cursor = 0;
    while (cursor < bytesRead) {
      if (!begun && !builder.done && lineIndex >= startLine && lineIndex <= rangeEnd) {
        builder.begin();
        begun = true;
      }
      const newline = chunk.indexOf(0x0a, cursor);
      const lineEnd = newline === -1 ? bytesRead : newline;
      if (begun) builder.add(chunk.subarray(cursor, lineEnd), lineIndex);
      if (newline === -1) return;
      if (begun) {
        builder.end(lineIndex);
        begun = false;
      }
      lineIndex += 1;
      cursor = newline + 1;
    }
  });
  // 末行可能没有换行符：它同样是一行，必须在扫描结束后收尾，否则行数与正文都会少一行
  if (begun) builder.end(lineIndex);
  else if (!builder.done && lineIndex >= startLine && lineIndex <= rangeEnd) {
    // 文件以换行收尾时最后还有一个空行（与 String.split('\n') 同口径），它也在区间内
    builder.begin();
    builder.end(lineIndex);
  }
  const text = builder.toText();
  if (text.includes('\0') || text.includes('\uFFFD')) {
    throw new AgentRuntimeError('ASTER-FS-BINARY', { path: absPath });
  }
  const totalLines = lineIndex;
  const endLine = builder.endLine === 0 ? Math.min(startLine, totalLines) : builder.endLine;
  return {
    text,
    startLine: builder.startLine === 0 ? Math.min(startLine, totalLines) : builder.startLine,
    endLine,
    totalLines,
    totalBytes,
    sha256: hash.digest('hex'),
    truncated: endLine < totalLines,
    windowTruncated: builder.partialLine,
    windowBytes: builder.windowBytes,
    nextOffsetLines: endLine < totalLines ? endLine + 1 : null,
  };
}
