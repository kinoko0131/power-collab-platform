/**
 * 增量监听测试：事件归一化、忽略过滤、重命名判定、合并与关闭。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkspaceRoot } from './path-guard.js';
import {
  createWorkspaceWatcher,
  mergeWatchEvents,
  normalizeWatchEvent,
  type WatchSource,
  type WorkspaceWatchEvent,
} from './watcher.js';

let root = '';
let workspaceRoot: WorkspaceRoot;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'pc-wks-watch-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, 'node_modules'), { recursive: true });
  await writeFile(path.join(root, '.gitignore'), 'dist/\n');
  workspaceRoot = { rootPath: root, realRootPath: await realpath(root) };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function createHarness(options: { exists?: (absolute: string) => Promise<boolean> } = {}) {
  const listeners: Array<(type: string, name: string | Buffer | null) => void> = [];
  const scheduled: Array<() => void> = [];
  let closed = false;
  const source: WatchSource = {
    onAll(listener) {
      listeners.push(listener);
    },
    close() {
      closed = true;
    },
  };
  const batches: WorkspaceWatchEvent[][] = [];
  const watcherPromise = createWorkspaceWatcher({
    root: workspaceRoot,
    onChange: (events) => batches.push([...events]),
    watchFactory: () => source,
    scheduler: {
      schedule(callback) {
        scheduled.push(callback);
        return callback;
      },
      cancel() {
        // 测试中不需要真正取消
      },
    },
    ...(options.exists ? { exists: options.exists } : {}),
  });
  return {
    watcherPromise,
    batches,
    isClosed: () => closed,
    emit(type: string, name: string | Buffer | null) {
      for (const listener of listeners) {
        listener(type, name);
      }
    },
    async runTimers() {
      const pending = scheduled.splice(0, scheduled.length);
      for (const callback of pending) {
        callback();
      }
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

describe('normalizeWatchEvent', () => {
  it('归一化相对路径并拒绝越界/绝对路径', () => {
    expect(normalizeWatchEvent('change', 'src/a.ts', workspaceRoot)).toEqual({
      type: 'change',
      path: 'src/a.ts',
    });
    expect(normalizeWatchEvent('change', Buffer.from('src/a.ts'), workspaceRoot)?.path).toBe(
      'src/a.ts',
    );
    expect(normalizeWatchEvent('change', '../evil.txt', workspaceRoot)).toBeNull();
    expect(normalizeWatchEvent('change', '/etc/passwd', workspaceRoot)).toBeNull();
    expect(normalizeWatchEvent('change', null, workspaceRoot)).toBeNull();
    expect(normalizeWatchEvent('unknown', 'a.ts', workspaceRoot)).toBeNull();
  });
});

describe('mergeWatchEvents', () => {
  it('同一路径保留最后一次事件', () => {
    const pending = new Map<string, WorkspaceWatchEvent>([['a.ts', { type: 'add', path: 'a.ts' }]]);
    const merged = mergeWatchEvents(pending, { type: 'change', path: 'a.ts' });
    expect(merged.get('a.ts')?.type).toBe('change');
    expect(merged.size).toBe(1);
  });
});

describe('createWorkspaceWatcher', () => {
  it('合并重复事件后只发一批', async () => {
    const harness = createHarness();
    const watcher = await harness.watcherPromise;
    expect(watcher.ok).toBe(true);
    harness.emit('change', 'src/a.ts');
    harness.emit('change', 'src/a.ts');
    harness.emit('add', 'src/b.ts');
    await harness.runTimers();
    expect(harness.batches).toEqual([
      [
        { type: 'change', path: 'src/a.ts' },
        { type: 'add', path: 'src/b.ts' },
      ],
    ]);
  });

  it('过滤内置忽略与 .gitignore 命中项', async () => {
    const harness = createHarness();
    const watcher = await harness.watcherPromise;
    expect(watcher.ok).toBe(true);
    harness.emit('change', 'node_modules/pkg/index.js');
    harness.emit('change', 'dist/out.js');
    harness.emit('change', '.git/config');
    await harness.runTimers();
    expect(harness.batches).toEqual([]);
  });

  it('rename 事件按文件是否存在判为 add/unlink', async () => {
    const harness = createHarness({ exists: async (absolute) => absolute.endsWith('present.ts') });
    const watcher = await harness.watcherPromise;
    expect(watcher.ok).toBe(true);
    harness.emit('rename', 'present.ts');
    harness.emit('rename', 'gone.ts');
    await harness.runTimers();
    expect(harness.batches[0]).toEqual([
      { type: 'add', path: 'present.ts' },
      { type: 'unlink', path: 'gone.ts' },
    ]);
  });

  it('flush 可立即冲刷待发事件', async () => {
    const harness = createHarness();
    const watcher = await harness.watcherPromise;
    expect(watcher.ok).toBe(true);
    if (!watcher.ok) {
      return;
    }
    harness.emit('add', 'src/c.ts');
    await watcher.value.flush();
    expect(harness.batches).toEqual([[{ type: 'add', path: 'src/c.ts' }]]);
  });

  it('关闭后不再发射事件并关闭底层监听', async () => {
    const harness = createHarness();
    const watcher = await harness.watcherPromise;
    expect(watcher.ok).toBe(true);
    if (!watcher.ok) {
      return;
    }
    await watcher.value.close();
    expect(harness.isClosed()).toBe(true);
    harness.emit('change', 'src/a.ts');
    await harness.runTimers();
    expect(harness.batches).toEqual([]);
  });
});
