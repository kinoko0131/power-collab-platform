/**
 * 路径守卫行为测试：包含判定、符号链接逃逸、`.git` 写拦截与缺失路径解析。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isGitInternalPath,
  isPathInside,
  resolveInWorkspaceRoots,
  resolveInsideRoot,
} from './path-guard.js';

let base = '';
let root = '';
let rootReal = '';
let outside = '';

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'pc-wks-guard-'));
  root = path.join(base, 'ws');
  outside = path.join(base, 'outside');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(root, 'a.txt'), 'hello');
  await writeFile(path.join(root, 'src', 'b.ts'), 'export const b = 1;');
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  // macOS 上 /tmp 本身是符号链接，必须用 realpath 结果作为包含判定基准
  rootReal = await realpath(root);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('isPathInside', () => {
  it('根与子路径均判定为内部', () => {
    expect(isPathInside('/a/b', '/a/b')).toBe(true);
    expect(isPathInside('/a/b', '/a/b/c/d')).toBe(true);
  });

  it('同前缀的兄弟目录不算内部', () => {
    expect(isPathInside('/a/b', '/a/bc')).toBe(false);
    expect(isPathInside('/a/b', '/a/b/../c')).toBe(false);
  });

  it('大小写不敏感平台按折叠比较', () => {
    expect(isPathInside('/a/b', '/A/B/c', true)).toBe(true);
    expect(isPathInside('/a/b', '/A/B/c', false)).toBe(false);
  });
});

describe('isGitInternalPath', () => {
  it('拦截 .git 目录及其内部路径', () => {
    expect(isGitInternalPath('.git/config')).toBe(true);
    expect(isGitInternalPath('src/.git/objects/ab')).toBe(true);
    expect(isGitInternalPath('.gitignore')).toBe(false);
    expect(isGitInternalPath('src/git/config.ts')).toBe(false);
  });
});

describe('resolveInsideRoot', () => {
  const guard = () => ({ rootPath: root, realRootPath: rootReal });

  it('解析工作区内文件并返回相对路径', async () => {
    const result = await resolveInsideRoot(guard(), 'src/b.ts');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.relativePath).toBe('src/b.ts');
      expect(result.value.absolutePath).toBe(path.join(rootReal, 'src/b.ts'));
    }
  });

  it('拒绝 ../ 越界', async () => {
    const result = await resolveInsideRoot(guard(), '../outside/secret.txt');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
  });

  it('拒绝符号链接逃逸工作区', async () => {
    await symlink(outside, path.join(root, 'escape'));
    const result = await resolveInsideRoot(guard(), 'escape/secret.txt');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
  });

  it('允许缺失路径但解析父目录', async () => {
    const result = await resolveInsideRoot(guard(), 'src/new.ts', { allowMissing: true });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.relativePath).toBe('src/new.ts');
    }
  });

  it('缺失路径且未声明 allowMissing 时返回 NOT-FOUND', async () => {
    const result = await resolveInsideRoot(guard(), 'missing.ts');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-NOT-FOUND');
    }
  });

  it('写操作拦截 .git 内部路径', async () => {
    await mkdir(path.join(root, '.git'), { recursive: true });
    await writeFile(path.join(root, '.git', 'config'), 'x');
    const result = await resolveInsideRoot(guard(), '.git/config', { forWrite: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-READ-ONLY');
    }
  });

  it('拒绝含空字节的路径', async () => {
    const result = await resolveInsideRoot(guard(), 'a\0b');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-INVALID-ARGS');
    }
  });
});

describe('resolveInWorkspaceRoots', () => {
  it('按根顺序定位并返回根序号', async () => {
    const secondRoot = path.join(base, 'ws2');
    await mkdir(secondRoot);
    await writeFile(path.join(secondRoot, 'only.txt'), 'x');
    const secondReal = await realpath(secondRoot);
    const result = await resolveInWorkspaceRoots(
      [
        { rootPath: root, realRootPath: rootReal },
        { rootPath: secondRoot, realRootPath: secondReal },
      ],
      'only.txt',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.rootIndex).toBe(1);
      expect(result.value.relativePath).toBe('only.txt');
    }
  });

  it('空根列表返回参数错误', async () => {
    const result = await resolveInWorkspaceRoots([], 'a.txt');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-INVALID-ARGS');
    }
  });
});
