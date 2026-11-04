/**
 * 验收：fs.events 到达渲染层后刷新文件树、打开文件出冲突条（不覆盖缓冲区）、切换项目解绑。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- 测试需直连 renderer 内部模型（同 config 中 test/** 的既有豁免口径）；生产代码不受影响
import { buildFileTreeRows } from '../../files/file-tree-model.js';
import { createWorkspaceFilesController } from '../workspace-files-controller.js';
import type { FsEventsBatch, WorkspaceFsGateway } from '../types.js';
import { FakeGateway } from './fixtures.js';

const WS1 = '0123456789abcdef0123456789abcdef';
const WS2 = 'fedcba9876543210fedcba9876543210';

class FsGateway extends FakeGateway {
  entries = [{ path: 'a.txt', name: 'a.txt', kind: 'file' as const, sizeBytes: 2, mtimeMs: 0 }];
  diskSha = 'aaa';
  unsubscribed = 0;
  readonly fsListeners = new Set<(batch: FsEventsBatch) => void>();

  readonly fs: WorkspaceFsGateway = {
    readDir: async () => ({
      ok: true,
      value: {
        entries: this.entries,
        total: this.entries.length,
        returned: this.entries.length,
        nextCursor: null,
        virtualized: false,
        ignored: false,
      },
    }),
    readFile: async (_workspaceId, path) => ({
      ok: true,
      value: {
        path,
        encoding: 'utf-8' as const,
        content: 'v1',
        sizeBytes: 2,
        sha256: this.diskSha,
        readOnly: false,
        readOnlyReasons: [],
        warnings: [],
        truncated: false,
      },
    }),
    saveFile: async (_workspaceId, path, content) => ({
      ok: true,
      value: { path, sha256: `sha-${content}`, sizeBytes: content.length, created: false },
    }),
    subscribeEvents: (_workspaceId, listener) => {
      this.fsListeners.add(listener);
      return () => {
        this.fsListeners.delete(listener);
        this.unsubscribed += 1;
      };
    },
  };

  emitFs(batch: FsEventsBatch): void {
    for (const listener of [...this.fsListeners]) listener(batch);
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('fs.events → 渲染层', () => {
  it('外部改动刷新文件树，打开文件进入冲突态且不覆盖缓冲区', async () => {
    const gateway = new FsGateway();
    const controller = createWorkspaceFilesController(gateway);
    await controller.attach({
      projectId: 'p1',
      path: '/w',
      workspaceId: WS1,
      trustState: 'trusted',
    });
    await controller.openFile('a.txt');
    expect(controller.getState().session?.phase).toBe('clean');

    gateway.entries = [
      ...gateway.entries,
      { path: 'b.txt', name: 'b.txt', kind: 'file', sizeBytes: 2, mtimeMs: 0 },
    ];
    gateway.diskSha = 'bbb';
    gateway.emitFs({
      workspaceId: WS1,
      events: [
        { type: 'change', path: 'a.txt' },
        { type: 'add', path: 'b.txt' },
      ],
      truncated: false,
    });
    await tick();

    const snapshot = controller.getState();
    expect(snapshot.session?.phase).toBe('conflict');
    expect(snapshot.session?.conflict?.diskSha256).toBe('bbb');
    // 冲突只提示，不覆盖用户缓冲区
    expect(snapshot.session?.content).toBe('v1');
    expect(buildFileTreeRows(snapshot.tree).some((row) => row.path === 'b.txt')).toBe(true);
  });

  it('切换项目解绑旧订阅，旧项目事件不再影响当前状态', async () => {
    const gateway = new FsGateway();
    const controller = createWorkspaceFilesController(gateway);
    await controller.attach({
      projectId: 'p1',
      path: '/w',
      workspaceId: WS1,
      trustState: 'trusted',
    });
    await controller.openFile('a.txt');

    await controller.attach({
      projectId: 'p2',
      path: '/w2',
      workspaceId: WS2,
      trustState: 'trusted',
    });
    expect(gateway.unsubscribed).toBe(1);

    gateway.emitFs({
      workspaceId: WS1,
      events: [{ type: 'change', path: 'a.txt' }],
      truncated: false,
    });
    await tick();
    expect(controller.getState().workspaceId).toBe(WS2);
    expect(controller.getState().session).toBeNull();
  });
});
