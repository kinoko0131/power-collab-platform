/**
 * 预览控制台采集（P7 二期，spec/56）。
 *
 * 页面控制台属于不可信输入：既可能夹带 token/cookie，也可能无限刷屏。
 * 因此这里只做两件事，且都做成纯函数便于单测：
 * 1. 脱敏：常见凭据形态（key=value、Bearer、Cookie 头）一律替换为 `<redacted>`；
 * 2. 限容：按条数与字节数双上限淘汰最旧条目，并对超长单条裁剪并标注。
 *
 * 作者：Sam（@sam）
 */
import type { PreviewConsoleLevel } from '@aster/contracts';

export interface PreviewConsoleEntry {
  readonly seq: number;
  readonly level: PreviewConsoleLevel;
  readonly text: string;
  readonly at: number;
}

export interface PreviewConsoleLimits {
  readonly maxEntries: number;
  readonly maxBytes: number;
  /** 单条文本上限：超出部分裁掉并追加截断标记 */
  readonly maxEntryBytes: number;
}

export const DEFAULT_PREVIEW_CONSOLE_LIMITS: PreviewConsoleLimits = {
  maxEntries: 200,
  maxBytes: 64 * 1024,
  maxEntryBytes: 4 * 1024,
};

export interface PreviewConsoleRead {
  readonly entries: readonly PreviewConsoleEntry[];
  readonly truncated: boolean;
  readonly dropped: number;
}

const REDACTED = '<redacted>';
/** 常见凭据键：k=v 或 k: v，值截到空白/分隔符为止（避免把整行吞掉） */
const SECRET_PAIR_PATTERN =
  /(token|access_token|refresh_token|id_token|api[_-]?key|apikey|secret|client[_-]?secret|password|passwd|session[_-]?id|cookie|authorization)\s*[:=]\s*(?:bearer\s+)?[^\s,;&'"}\]]+/gi;
/** Bearer 之后的部分单独替换，覆盖 `Bearer xxx` 不带键名的形态 */
const BEARER_PATTERN = /(bearer)\s+[a-z0-9._~+/-]+=*/gi;

/** 脱敏后仍可读：只替换值，不删除键名，便于排障时知道被抹掉的是什么 */
export function redactPreviewConsoleText(raw: string): string {
  return raw
    .replace(BEARER_PATTERN, (match) => `${match.split(/\s+/)[0] ?? 'Bearer'} ${REDACTED}`)
    .replace(SECRET_PAIR_PATTERN, (match) => {
      const separator = match.search(/[:=]/);
      const key = match.slice(0, separator);
      return `${key}=${REDACTED}`;
    });
}

/** 按 UTF-8 字节裁剪，避免把多字节字符截半（宁可少留几个字符） */
function truncateToBytes(text: string, maxBytes: number): { text: string; clipped: boolean } {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.byteLength <= maxBytes) return { text, clipped: false };
  const sliced = buffer.subarray(0, maxBytes).toString('utf8');
  // toString 可能留下替换字符，去掉尾部残缺字节
  const clean = sliced.replace(/\uFFFD+$/u, '');
  return { text: `${clean}…[truncated]`, clipped: true };
}

export interface PreviewConsoleBuffer {
  append(level: PreviewConsoleLevel, rawText: string, at: number): void;
  read(limit?: number): PreviewConsoleRead;
  clear(): void;
}

/**
 * 环形容量缓冲：只保留最近条目。
 * `dropped` 统计因条数/字节超限被淘汰的条数（单条裁剪另计入，见 append 返回值语义）。
 */
export function createPreviewConsoleBuffer(
  limits: PreviewConsoleLimits = DEFAULT_PREVIEW_CONSOLE_LIMITS,
): PreviewConsoleBuffer {
  const entries: PreviewConsoleEntry[] = [];
  let bytes = 0;
  let truncatedByCapacity = false;
  let totalDropped = 0;
  let seq = 0;

  const evict = (): void => {
    while (entries.length > 0 && (entries.length > limits.maxEntries || bytes > limits.maxBytes)) {
      const removed = entries.shift();
      if (removed === undefined) break;
      bytes -= Buffer.byteLength(removed.text, 'utf8');
      truncatedByCapacity = true;
      totalDropped += 1;
    }
  };

  return {
    append(level, rawText, at) {
      const redacted = redactPreviewConsoleText(rawText);
      const { text, clipped } = truncateToBytes(redacted, limits.maxEntryBytes);
      if (clipped) totalDropped += 1;
      seq += 1;
      entries.push({ seq, level, text, at });
      bytes += Buffer.byteLength(text, 'utf8');
      evict();
    },
    read(limit) {
      const take = limit === undefined ? entries.length : Math.min(limit, entries.length);
      return {
        entries: entries.slice(entries.length - take),
        truncated: truncatedByCapacity,
        dropped: totalDropped,
      };
    },
    clear() {
      entries.length = 0;
      bytes = 0;
      truncatedByCapacity = false;
      totalDropped = 0;
      seq = 0;
    },
  };
}
