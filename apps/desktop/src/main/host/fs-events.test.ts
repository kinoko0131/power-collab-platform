/**
 * 验收：fs.events 订阅推送（去抖 / 忽略目录 / 解绑不泄漏）。
 * 使用注入的假 watcher，避免依赖真实文件系统时序。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WatchFactory, WatchSource } from '@aster/workspace-fs';
import { createJsonRecentProjectStore } from './recent-store.js';
import { createWorkspaceHost, type WatchEventBatch } from './workspace-host.js';

const TRACE = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface FakeSource extends WatchSource {
  readonly rootPath: string;
  readonly closed: boolean;
  emit(type: string, filename: string): void;
}

function fakeWatchFactory(sources: FakeSource[]): WatchFactory {
  return (rootPath) => {
    let listener: (eventType: string, filename: string | Buffer | null) => void = () => {};
    let closed = false;
    const source = {
      rootPath,
      get closed() {
        return closed;
      },
      onAll(next: (eventType: string, filename: string | Buffer | null) => void) {
        listener = next;
      },
      close() {
        closed = true;
      },
      emit(type: string, filename: string) {
        if (!closed) listener(type, filename);
      },
    } satisfies FakeSource;
    sources.push(source);
    return source;
  };
}

describe('fs.events 推送', () => {
  it('外部改动经去抖推送，忽略 node_modules/.git/dist，解绑后不再推送', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aster-watch-'));
    const meta = await mkdtemp(path.join(tmpdir(), 'aster-meta-'));
    const sources: FakeSource[] = [];
    const batches: WatchEventBatch[] = [];
    const host = createWorkspaceHost({
      store: createJsonRecentProjectStore(path.join(meta, 'recent.json')),
      watchFactory: fakeWatchFactory(sources),
      fsDebounceMs: 250,
      onFsEvent: (batch) => batches.push(batch),
    });

    const opened = (await host.workspace.open({ traceId: TRACE, path: work })) as {
      workspaceId: string;
    };
    const sub = (await host.fs.subscribeEvents({
      traceId: TRACE,
      workspaceId: opened.workspaceId,
    })) as { subscriptionId: string };
    expect(sub.subscriptionId).not.toBe('');
    const source = sources[0];
    if (source === undefined) throw new Error('watcher 未创建');

    source.emit('change', 'a.txt');
    await wait(320);
    expect(batches).toHaveLength(1);
    const batch = batches[0];
    if (batch === undefined) throw new Error('首批事件未送达');
    expect(batch.workspaceId).toBe(opened.workspaceId);
    expect(batch.events).toContainEqual({ type: 'change', path: 'a.txt' });
    expect(batch.truncated).toBe(false);

    // 忽略目录：node_modules / .git / dist
    for (const ignored of ['node_modules/pkg/index.js', '.git/config', 'dist/out.js']) {
      source.emit('change', ignored);
    }
    await wait(320);
    expect(batches).toHaveLength(1);

    await host.fs.unsubscribeEvents({
      traceId: TRACE,
      subscriptionId: sub.subscriptionId,
    });
    expect(source.closed).toBe(true);
    source.emit('change', 'b.txt');
    await wait(320);
    expect(batches).toHaveLength(1);
    await host.dispose();
  });

  it('真实 fs.watch：外部追加内容后收到 change 推送', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aster-watch-real-'));
    const meta = await mkdtemp(path.join(tmpdir(), 'aster-meta-'));
    const target = path.join(work, 'live.txt');
    await writeFile(target, 'v1\n', 'utf8');
    const batches: WatchEventBatch[] = [];
    const host = createWorkspaceHost({
      store: createJsonRecentProjectStore(path.join(meta, 'recent.json')),
      onFsEvent: (batch) => batches.push(batch),
    });
    const opened = (await host.workspace.open({ traceId: TRACE, path: work })) as {
      workspaceId: string;
    };
    await host.fs.subscribeEvents({ traceId: TRACE, workspaceId: opened.workspaceId });

    // macOS FSEvents 建立监听有延迟，先等待再改动，避免丢首个事件
    await wait(300);
    await appendFile(target, 'echo line\n', 'utf8');
    const deadline = Date.now() + 4_000;
    const hit = (): boolean =>
      batches.some((batch) => batch.events.some((event) => event.path === 'live.txt'));
    while (!hit() && Date.now() < deadline) await wait(50);
    expect(hit()).toBe(true);
    // eslint-disable-next-line no-console -- 验收取证输出（真实 fs.watch 命中），不进入应用结构化日志
    console.log(`[验收·监听] real fs.watch 命中 live.txt batches=${batches.length}`);
    await host.dispose();
  }, 15_000);

  it('切换项目后旧项目 watcher 解绑，新项目独立推送', async () => {
    const first = await mkdtemp(path.join(tmpdir(), 'aster-watch-a-'));
    const second = await mkdtemp(path.join(tmpdir(), 'aster-watch-b-'));
    const meta = await mkdtemp(path.join(tmpdir(), 'aster-meta-'));
    const sources: FakeSource[] = [];
    const batches: WatchEventBatch[] = [];
    const host = createWorkspaceHost({
      store: createJsonRecentProjectStore(path.join(meta, 'recent.json')),
      watchFactory: fakeWatchFactory(sources),
      fsDebounceMs: 250,
      onFsEvent: (batch) => batches.push(batch),
    });

    const a = (await host.workspace.open({ traceId: TRACE, path: first })) as {
      workspaceId: string;
    };
    const subA = (await host.fs.subscribeEvents({
      traceId: TRACE,
      workspaceId: a.workspaceId,
    })) as { subscriptionId: string };

    const b = (await host.workspace.open({ traceId: TRACE, path: second })) as {
      workspaceId: string;
    };
    const subB = (await host.fs.subscribeEvents({
      traceId: TRACE,
      workspaceId: b.workspaceId,
    })) as { subscriptionId: string };

    // 切到 B：A 的订阅必须解绑
    await host.fs.unsubscribeEvents({
      traceId: TRACE,
      subscriptionId: subA.subscriptionId,
    });
    // watcher 收到的是 realRootPath（macOS 下 /var 会解析成 /private/var），按创建顺序取
    const sourceA = sources[0];
    const sourceB = sources[1];
    if (sourceA === undefined || sourceB === undefined) throw new Error('两个 watcher 未创建');
    expect(sourceA.closed).toBe(true);

    sourceA.emit('change', 'old.txt');
    sourceB.emit('change', 'new.txt');
    await wait(320);
    expect(batches).toHaveLength(1);
    const batch = batches[0];
    if (batch === undefined) throw new Error('切换后首批事件未送达');
    expect(batch.workspaceId).toBe(b.workspaceId);
    expect(batch.events).toContainEqual({ type: 'change', path: 'new.txt' });

    await host.fs.unsubscribeEvents({
      traceId: TRACE,
      subscriptionId: subB.subscriptionId,
    });
    await host.dispose();
  });
});
