/**
 * 验收：1 万节点目录的读取聚合 + 行模型 + 虚拟窗口耗时。
 * 放在 main 侧测试：渲染层禁止 import node 内置模块，这里是纯 fs + 模型测量。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import {
  openWorkspace,
  readDirectory,
  type WorkspaceEntry,
  type WorkspaceRoot,
} from '@aster/workspace-fs';
// eslint-disable-next-line no-restricted-imports -- 测试需直连 renderer 内部的纯行模型做 1 万节点测量；生产代码不受影响
import {
  buildFileTreeRows,
  computeVirtualWindow,
  createFileTreeState,
  reduceFileTree,
} from '../../renderer/features/files/file-tree-model.js';

const COUNT = 10_000;

it('1 万文件目录：分页聚合 + 行模型 + 虚拟窗口不阻塞', async () => {
  const work = await mkdtemp(path.join(tmpdir(), 'aster-10k-'));
  for (let offset = 0; offset < COUNT; offset += 500) {
    const batch: Promise<unknown>[] = [];
    for (let index = offset; index < Math.min(offset + 500, COUNT); index += 1) {
      batch.push(writeFile(path.join(work, `f${String(index).padStart(5, '0')}.txt`), 'x', 'utf8'));
    }
    await Promise.all(batch);
  }

  const opened = await openWorkspace({ path: work });
  expect(opened.ok).toBe(true);
  const root = (opened as { value: { roots: readonly WorkspaceRoot[] } }).value.roots[0];
  if (root === undefined) throw new Error('工作区根缺失');

  const readStart = performance.now();
  const entries: WorkspaceEntry[] = [];
  let cursor: string | undefined;
  let pages = 0;
  while (true) {
    const page = await readDirectory({
      root,
      relativePath: '',
      limit: 1000,
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!page.ok) throw new Error(page.error.code);
    entries.push(...page.value.entries);
    pages += 1;
    if (page.value.nextCursor === null || pages > 12) break;
    cursor = page.value.nextCursor;
  }
  const readMs = performance.now() - readStart;
  expect(entries).toHaveLength(COUNT);
  // 明确回归上限：一次打开 1 万节点必须远低于阻塞阈值
  expect(readMs).toBeLessThan(15_000);

  const modelStart = performance.now();
  const state = reduceFileTree(createFileTreeState(), {
    type: 'rootsLoaded',
    roots: entries.map((entry) => ({ path: entry.path, name: entry.name, kind: entry.kind })),
  });
  const rows = buildFileTreeRows(state);
  const viewport = computeVirtualWindow({
    total: rows.length,
    rowHeight: 22,
    viewportHeight: 660,
    scrollTop: 0,
  });
  const modelMs = performance.now() - modelStart;
  expect(rows).toHaveLength(COUNT);
  // 只渲染可视窗口，不把 1 万行塞进 DOM
  expect(viewport.end - viewport.start).toBeLessThan(80);
  // eslint-disable-next-line no-console -- 验收取证输出（1 万节点耗时基线），不进入应用结构化日志
  console.log(
    `[10k] pages=${pages} entries=${entries.length} readMs=${readMs.toFixed(1)} modelMs=${modelMs.toFixed(1)} visible=${viewport.end - viewport.start}`,
  );
}, 30_000);
