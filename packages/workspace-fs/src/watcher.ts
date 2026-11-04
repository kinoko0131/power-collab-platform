/**
 * 增量文件监听（PBC-WKS-05）。
 *
 * 只对外发射 add/change/unlink 三类增量事件，并在短窗口内合并重复事件，
 * 避免保存链路（临时文件 + rename）把一次保存放大成三次刷新。
 *
 * 监听器、定时器、存在性检查均可注入，测试不依赖真实文件系统时序。
 *
 * 作者：Sam（@sam）
 */
import { watch as fsWatch } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { err, ok, type FsResult } from './errors.js';
import { loadIgnoreMatcher, type IgnoreMatcher } from './ignore.js';
import { isPathInside, type WorkspaceRoot } from './path-guard.js';

export type WorkspaceWatchEventType = 'add' | 'change' | 'unlink' | 'rename';

export interface WorkspaceWatchEvent {
  readonly type: WorkspaceWatchEventType;
  /** 工作区相对路径（正斜杠） */
  readonly path: string;
}

export interface WatchSource {
  onAll(listener: (eventType: string, filename: string | Buffer | null) => void): void;
  close(): void;
}

export type WatchFactory = (rootPath: string, recursive: boolean) => WatchSource;

export interface WatchScheduler {
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
}

export interface CreateWorkspaceWatcherInput {
  readonly root: WorkspaceRoot;
  readonly customIgnore?: readonly string[];
  readonly delayMs?: number;
  readonly onChange: (events: readonly WorkspaceWatchEvent[]) => void;
  readonly watchFactory?: WatchFactory;
  readonly scheduler?: WatchScheduler;
  /** rename 事件的二选一判定：文件存在视为 add，否则视为 unlink */
  readonly exists?: (absolutePath: string, relativePath: string) => Promise<boolean>;
}

export interface WorkspaceWatcher {
  /** 立即冲刷待发事件（关闭前也会自动冲刷） */
  flush(): Promise<void>;
  close(): Promise<void>;
}

const defaultScheduler: WatchScheduler = {
  schedule(callback, delayMs) {
    return setTimeout(callback, delayMs);
  },
  cancel(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

const defaultWatchFactory: WatchFactory = (rootPath, recursive) => {
  const watcher = fsWatch(rootPath, { recursive, persistent: true });
  return {
    onAll(listener) {
      // node:fs 的 FSWatcher 只有 change/rename/error，没有 chokidar 的 'all'；
      // 这里统一适配成 (eventType, filename)，否则默认监听永远不会触发。
      watcher.on('change', (eventType: 'rename' | 'change', filename: string | Buffer | null) => {
        listener(eventType, filename);
      });
      watcher.on('error', () => {
        // 监听错误不向上抛：UI 侧退化为手动刷新，避免主进程崩溃
      });
    },
    close() {
      watcher.close();
    },
  };
};

/**
 * 归一化平台原始事件：过滤空文件名、越界路径与绝对路径。
 */
export function normalizeWatchEvent(
  eventType: string,
  filename: string | Buffer | null,
  root: WorkspaceRoot,
): WorkspaceWatchEvent | null {
  if (filename === null) {
    return null;
  }
  const raw = Buffer.isBuffer(filename) ? filename.toString('utf8') : filename;
  if (raw === '' || raw.includes('\0')) {
    return null;
  }
  const relative = raw
    .split(path.sep)
    .join('/')
    .replace(/^\.\/+/u, '');
  if (relative.startsWith('../') || relative === '..' || path.posix.isAbsolute(relative)) {
    return null;
  }
  const absolute = path.resolve(root.realRootPath, relative);
  if (!isPathInside(root.realRootPath, absolute)) {
    return null;
  }
  if (
    eventType !== 'add' &&
    eventType !== 'change' &&
    eventType !== 'unlink' &&
    eventType !== 'rename'
  ) {
    return null;
  }
  return { type: eventType, path: relative };
}

/** 同一路径只保留最后一次事件，保持首次出现顺序 */
export function mergeWatchEvents(
  pending: ReadonlyMap<string, WorkspaceWatchEvent>,
  incoming: WorkspaceWatchEvent,
): Map<string, WorkspaceWatchEvent> {
  const next = new Map(pending);
  next.set(incoming.path, incoming);
  return next;
}

/** 判断路径本身或其任一祖先目录是否被忽略 */
export function isPathIgnored(matcher: IgnoreMatcher, relativePath: string): boolean {
  const segments = relativePath.split('/').filter((segment) => segment.length > 0);
  for (let depth = 1; depth < segments.length; depth += 1) {
    if (matcher.isIgnored(segments.slice(0, depth).join('/'), true)) {
      return true;
    }
  }
  return matcher.isIgnored(relativePath, false);
}

export async function createWorkspaceWatcher(
  input: CreateWorkspaceWatcherInput,
): Promise<FsResult<WorkspaceWatcher>> {
  const watchFactory = input.watchFactory ?? defaultWatchFactory;
  const scheduler = input.scheduler ?? defaultScheduler;
  const exists = input.exists ?? defaultExists;
  const delayMs = input.delayMs ?? 40;
  const matcher = await loadIgnoreMatcher(input.root.realRootPath, '', input.customIgnore ?? []);

  let pending = new Map<string, WorkspaceWatchEvent>();
  let timer: unknown;
  let closed = false;

  const flush = async (): Promise<void> => {
    timer = undefined;
    if (pending.size === 0) {
      return;
    }
    const batch = [...pending.values()];
    pending = new Map();
    const resolvedBatch: WorkspaceWatchEvent[] = [];
    for (const event of batch) {
      if (event.type !== 'rename') {
        resolvedBatch.push({ type: event.type, path: event.path });
        continue;
      }
      const present = await exists(path.resolve(input.root.realRootPath, event.path), event.path);
      resolvedBatch.push({ type: present ? 'add' : 'unlink', path: event.path });
    }
    if (!closed && resolvedBatch.length > 0) {
      input.onChange(resolvedBatch);
    }
  };

  const schedule = (): void => {
    if (timer !== undefined) {
      scheduler.cancel(timer);
    }
    timer = scheduler.schedule(() => {
      void flush();
    }, delayMs);
  };

  let source: WatchSource;
  try {
    source = watchFactory(input.root.realRootPath, true);
  } catch (error) {
    return err('ASTER-FS-INTERNAL', {
      reason: error instanceof Error ? error.name : 'watch_failed',
    });
  }

  source.onAll((eventType, filename) => {
    if (closed) {
      return;
    }
    const normalized = normalizeWatchEvent(eventType, filename, input.root);
    if (normalized === null || isPathIgnored(matcher, normalized.path)) {
      return;
    }
    pending = mergeWatchEvents(pending, normalized);
    schedule();
  });

  return ok({
    async flush() {
      if (timer !== undefined) {
        scheduler.cancel(timer);
      }
      await flush();
    },
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      if (timer !== undefined) {
        scheduler.cancel(timer);
        timer = undefined;
      }
      source.close();
      pending = new Map();
    },
  });
}

async function defaultExists(absolutePath: string): Promise<boolean> {
  try {
    await access(absolutePath);
    return true;
  } catch {
    return false;
  }
}
