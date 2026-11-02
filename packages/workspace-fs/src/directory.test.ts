/**
 * 文件树读取测试：忽略过滤、稳定排序、分页游标、大目录虚拟化与规模探测。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LARGE_DIRECTORY_THRESHOLD,
  MAX_PAGE_SIZE,
  readDirectory,
  scanWorkspaceSummary,
} from './directory.js';
import type { WorkspaceRoot } from './path-guard.js';

let base = '';
let root = '';
let workspaceRoot: WorkspaceRoot;
let outside = '';

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'pc-wks-dir-'));
  root = path.join(base, 'ws');
  outside = path.join(base, 'outside');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, '.git'), { recursive: true });
  await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(root, '.gitignore'), 'dist/\n');
  await writeFile(path.join(root, 'src', '.gitignore'), '*.snap\n');
  await writeFile(path.join(root, '.git', 'config'), 'x');
  await writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'x');
  await writeFile(path.join(root, 'dist', 'out.js'), 'x');
  await writeFile(path.join(root, '.hidden'), 'x');
  await writeFile(path.join(root, 'README.md'), '# readme');
  await writeFile(path.join(root, 'b.txt'), 'b');
  await writeFile(path.join(root, 'src', 'index.ts'), 'export {};');
  await writeFile(path.join(root, 'src', 'x.snap'), 'snap');
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  workspaceRoot = { rootPath: root, realRootPath: await realpath(root) };
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('readDirectory', () => {
  it('过滤内置目录与 .gitignore 命中项，并按目录优先排序', async () => {
    const page = await readDirectory({ root: workspaceRoot, relativePath: '' });
    expect(page.ok).toBe(true);
    if (page.ok) {
      expect(page.value.entries.map((entry) => entry.name)).toEqual([
        'src',
        '.gitignore',
        '.hidden',
        'b.txt',
        'README.md',
      ]);
      expect(page.value.total).toBe(5);
      expect(page.value.nextCursor).toBeNull();
      expect(page.value.virtualized).toBe(false);
    }
  });

  it('逐页读取不重不漏', async () => {
    const first = await readDirectory({ root: workspaceRoot, relativePath: '', limit: 2 });
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    expect(first.value.nextCursor).toBe('2');
    const second = await readDirectory({
      root: workspaceRoot,
      relativePath: '',
      limit: 2,
      ...(first.value.nextCursor === null ? {} : { cursor: first.value.nextCursor }),
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.entries.map((entry) => entry.name)).toEqual(['.hidden', 'b.txt']);
      expect(second.value.nextCursor).toBe('4');
    }
    const third = await readDirectory({
      root: workspaceRoot,
      relativePath: '',
      limit: 2,
      cursor: '4',
    });
    expect(third.ok).toBe(true);
    if (third.ok) {
      expect(third.value.entries.map((entry) => entry.name)).toEqual(['README.md']);
      expect(third.value.nextCursor).toBeNull();
    }
  });

  it('limit 超过上限时收敛到 MAX_PAGE_SIZE', async () => {
    const page = await readDirectory({
      root: workspaceRoot,
      relativePath: '',
      limit: MAX_PAGE_SIZE + 500,
    });
    expect(page.ok).toBe(true);
    if (page.ok) {
      expect(page.value.returned).toBeLessThanOrEqual(MAX_PAGE_SIZE);
    }
  });

  it('非法游标返回参数错误', async () => {
    const page = await readDirectory({ root: workspaceRoot, relativePath: '', cursor: 'abc' });
    expect(page.ok).toBe(false);
    if (!page.ok) {
      expect(page.error.code).toBe('ASTER-FS-INVALID-ARGS');
    }
  });

  it('子目录读取叠加子级 .gitignore', async () => {
    const page = await readDirectory({ root: workspaceRoot, relativePath: 'src' });
    expect(page.ok).toBe(true);
    if (page.ok) {
      expect(page.value.entries.map((entry) => entry.name)).toEqual(['.gitignore', 'index.ts']);
      expect(page.value.entries[1]?.path).toBe('src/index.ts');
    }
  });

  it('自定义忽略规则优先生效', async () => {
    const page = await readDirectory({
      root: workspaceRoot,
      relativePath: '',
      customIgnore: ['*.md'],
    });
    expect(page.ok).toBe(true);
    if (page.ok) {
      expect(page.value.entries.map((entry) => entry.name)).toEqual([
        'src',
        '.gitignore',
        '.hidden',
        'b.txt',
      ]);
    }
  });

  it('拒绝读取 .git 内部目录', async () => {
    const page = await readDirectory({ root: workspaceRoot, relativePath: '.git' });
    expect(page.ok).toBe(false);
    if (!page.ok) {
      expect(page.error.code).toBe('ASTER-FS-READ-ONLY');
    }
  });

  it('不存在的目录返回 NOT-FOUND', async () => {
    const page = await readDirectory({ root: workspaceRoot, relativePath: 'missing' });
    expect(page.ok).toBe(false);
    if (!page.ok) {
      expect(page.error.code).toBe('ASTER-FS-NOT-FOUND');
    }
  });

  it('符号链接作为叶子返回，不跟随进入工作区外', async () => {
    await symlink(outside, path.join(root, 'escape'));
    const page = await readDirectory({ root: workspaceRoot, relativePath: '' });
    expect(page.ok).toBe(true);
    if (page.ok) {
      const link = page.value.entries.find((entry) => entry.name === 'escape');
      expect(link?.kind).toBe('symlink');
      expect(page.value.entries.some((entry) => entry.name === 'secret.txt')).toBe(false);
    }
  });

  it('超过阈值标记为虚拟滚动目录', async () => {
    await Promise.all(
      Array.from({ length: LARGE_DIRECTORY_THRESHOLD + 1 }, (_, index) =>
        writeFile(path.join(root, `bulk-${index}.txt`), 'x'),
      ),
    );
    const page = await readDirectory({ root: workspaceRoot, relativePath: '', limit: 5 });
    expect(page.ok).toBe(true);
    if (page.ok) {
      expect(page.value.virtualized).toBe(true);
      expect(page.value.total).toBe(LARGE_DIRECTORY_THRESHOLD + 1 + 5);
    }
  }, 20_000);
});

describe('scanWorkspaceSummary', () => {
  it('统计条目并在达到上限时截断', async () => {
    const summary = await scanWorkspaceSummary(workspaceRoot, { maxEntries: 3 });
    expect(summary.ok).toBe(true);
    if (summary.ok) {
      expect(summary.value.truncated).toBe(true);
      expect(summary.value.largeRepo).toBe(true);
      expect(summary.value.files + summary.value.directories).toBe(3);
    }
  });

  it('未达上限时完整统计且不忽略子目录', async () => {
    const summary = await scanWorkspaceSummary(workspaceRoot, { maxEntries: 1000 });
    expect(summary.ok).toBe(true);
    if (summary.ok) {
      // .git / node_modules / dist 被忽略；src 未超深度；两个 .gitignore 本身可见
      expect(summary.value.files).toBe(6);
      expect(summary.value.directories).toBe(1);
      expect(summary.value.truncated).toBe(false);
      expect(summary.value.largeRepo).toBe(false);
    }
  });
});
