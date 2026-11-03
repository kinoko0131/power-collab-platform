/**
 * 宿主生命周期回归：dispose 必须回收沙箱 worker 子进程，且幂等、可重入。
 *
 * 判据：dispose 前每个 worker 的 IPC 通道仍连接（这正是让宿主进程退不掉的句柄），
 * dispose 后子进程 exit 且 IPC 断开——等价于"进程句柄全部释放"，可自动判定。
 *
 * 作者：Sam（@sam）
 */
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { EXTENSION_HOST_ERROR, ExtensionHost } from './host.js';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-worker.cjs');

const MANIFEST = {
  schemaVersion: 1,
  packageId: 'pc.plugin.dispose',
  name: 'Dispose Probe',
  version: '1.0.0',
  publisher: 'PowerCollab',
  summary: '回归专用：dispose 回收沙箱进程',
  entry: 'main.js',
  commands: [{ id: 'noop', title: 'noop', inputSchema: { type: 'object', properties: {} } }],
};

let root = '';

afterAll(async () => {
  if (root !== '') await rm(root, { recursive: true, force: true });
});

/** 读取池内子进程（private 字段仅用于生命周期断言，不改变产品接口） */
function workerChildren(host: ExtensionHost): ChildProcess[] {
  const workers = (host as unknown as { workers: Map<string, { child: ChildProcess }> }).workers;
  return [...workers.values()].map((worker) => worker.child);
}

describe('ExtensionHost.dispose', () => {
  it('回收 worker 子进程与 IPC 句柄，重复 dispose 不抛，回收后拒绝再启动', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'pc-dispose-test-'));
    const installRoot = path.join(root, 'plugins');
    const versionDir = path.join(installRoot, MANIFEST.packageId, MANIFEST.version);
    await mkdir(versionDir, { recursive: true });
    await writeFile(
      path.join(versionDir, 'main.js'),
      'module.exports = async () => ({ ok: true });\n',
    );
    await writeFile(
      path.join(installRoot, 'installed.json'),
      JSON.stringify({
        schemaVersion: 1,
        installed: [
          {
            packageId: MANIFEST.packageId,
            version: MANIFEST.version,
            installedAt: new Date(0).toISOString(),
            digest: 'sha256:test',
            keyId: 'test',
            manifest: MANIFEST,
          },
        ],
      }),
    );

    const host = new ExtensionHost({
      installRoot,
      allowedFileRoots: [root],
      trustedKeys: {},
      sandboxWorkerPath: WORKER_PATH,
      dataDirRoot: path.join(root, 'plugin-data'),
      invokeTimeoutMs: 1_200,
    });

    const result = await host.invoke({ packageId: MANIFEST.packageId, commandId: 'noop' });
    expect(result.result).toEqual({ ok: true });

    // 先证明 worker 常驻且 IPC 通道打开（否则"已回收"的断言没有意义）
    const children = workerChildren(host);
    expect(children.length).toBeGreaterThan(0);
    expect(children.every((child) => child.connected)).toBe(true);

    await host.dispose();
    await vi.waitFor(
      () => {
        for (const child of children) {
          expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
          expect(child.connected).toBe(false);
        }
      },
      { timeout: 1_000 },
    );

    await expect(host.dispose()).resolves.toBeUndefined();
    await expect(
      host.invoke({ packageId: MANIFEST.packageId, commandId: 'noop' }),
    ).rejects.toMatchObject({ code: EXTENSION_HOST_ERROR.HOST_START_REJECTED });
  });
});
