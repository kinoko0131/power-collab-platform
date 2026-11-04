/**
 * 预览 guest 登记表（P7 二期，spec/56）。
 *
 * 一期只在 attach 时收紧参数，没有保存 guest 引用，因此 Agent 无法定位要操作的面板。
 * 这里维护「sessionId → guest WebContents」的活引用，并同时挂上控制台采集。
 *
 * 归属规则（按顺序）：
 * 1. sessionId 精确匹配；
 * 2. 恰好只有一个存活 guest 且它没有 sessionId（Electron 可能丢弃自定义属性）时回退到它；
 * 3. 其余情况视为「无面板」，由上层抛 ASTER-PREVIEW-NO-PANEL，不静默成功。
 *
 * 作者：Sam（@sam）
 */
import type { WebContents } from 'electron';
import type { PreviewConsoleLevel } from '@aster/contracts';
import {
  createPreviewConsoleBuffer,
  type PreviewConsoleBuffer,
  type PreviewConsoleLimits,
  type PreviewConsoleRead,
} from './preview-console.js';

interface GuestEntry {
  readonly contents: WebContents;
  readonly sessionId: string | null;
  readonly console: PreviewConsoleBuffer;
}

interface PreviewConsoleEmitter {
  on(event: 'console-message', listener: (...args: unknown[]) => void): void;
}

export interface PreviewGuestRegistry {
  register(contents: WebContents, sessionId: string | null): void;
  unregister(contentsId: number): void;
  resolve(sessionId: string): WebContents | null;
  readConsole(sessionId: string, limit?: number): PreviewConsoleRead | null;
  readonly size: number;
}

export interface PreviewGuestRegistryOptions {
  readonly limits?: PreviewConsoleLimits;
  readonly now?: () => number;
}

const LEVEL_BY_NUMBER: readonly PreviewConsoleLevel[] = ['debug', 'info', 'warning', 'error'];

function toLevel(value: unknown): PreviewConsoleLevel {
  if (typeof value === 'string') {
    return (LEVEL_BY_NUMBER as readonly string[]).includes(value)
      ? (value as PreviewConsoleLevel)
      : 'info';
  }
  if (typeof value === 'number') return LEVEL_BY_NUMBER[value] ?? 'info';
  return 'info';
}

/**
 * 兼容 Electron 两种 console-message 签名：
 * - 旧版 `(event, level, message, line, sourceId)`
 * - 新版 `(details)`，details 带 `{ level, message }`
 */
function parseConsoleArgs(args: readonly unknown[]): {
  level: PreviewConsoleLevel;
  message: string;
} {
  const first = args[0];
  if (first !== null && typeof first === 'object' && 'message' in first) {
    const details = first as { level?: unknown; message?: unknown };
    return { level: toLevel(details.level), message: String(details.message ?? '') };
  }
  // 旧版首参是事件对象，信息从第二个参数起
  return { level: toLevel(args[1]), message: String(args[2] ?? '') };
}

export function createPreviewGuestRegistry(
  options: PreviewGuestRegistryOptions = {},
): PreviewGuestRegistry {
  const now = options.now ?? Date.now;
  const guests = new Map<number, GuestEntry>();

  const resolveEntry = (sessionId: string): GuestEntry | null => {
    for (const entry of guests.values()) {
      if (entry.sessionId === sessionId) return entry;
    }
    if (guests.size === 1) {
      const only = guests.values().next().value as GuestEntry | undefined;
      if (only !== undefined && only.sessionId === null) return only;
    }
    return null;
  };

  return {
    register(contents, sessionId) {
      const emitter = contents as unknown as PreviewConsoleEmitter;
      const buffer = createPreviewConsoleBuffer(options.limits);
      const entry: GuestEntry = { contents, sessionId, console: buffer };
      guests.set(contents.id, entry);
      emitter.on('console-message', (...args: unknown[]) => {
        const { level, message } = parseConsoleArgs(args);
        buffer.append(level, message, now());
      });
      contents.once('destroyed', () => {
        guests.delete(contents.id);
      });
    },
    unregister(contentsId) {
      guests.delete(contentsId);
    },
    resolve(sessionId) {
      return resolveEntry(sessionId)?.contents ?? null;
    },
    readConsole(sessionId, limit) {
      const entry = resolveEntry(sessionId);
      return entry === null ? null : entry.console.read(limit);
    },
    get size() {
      return guests.size;
    },
  };
}
