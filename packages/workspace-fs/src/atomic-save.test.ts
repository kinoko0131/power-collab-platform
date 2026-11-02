/**
 * 原子保存测试：临时文件清理、冲突检测、覆盖回滚与权限保留。
 *
 * 作者：Sam（@sam）
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkExternalChange, hashText, saveTextFile } from './atomic-save.js';
import type { WorkspaceRoot } from './path-guard.js';

let root = '';
let workspaceRoot: WorkspaceRoot;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'pc-wks-save-'));
  workspaceRoot = { rootPath: root, realRootPath: await realpath(root) };
});

afterEach(async () => {
  await chmod(root, 0o755).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

async function tempFiles(): Promise<string[]> {
  return (await readdir(root)).filter((name) => name.includes('.aster-tmp-'));
}

describe('saveTextFile', () => {
  it('新建文件并返回哈希', async () => {
    const result = await saveTextFile({
      root: workspaceRoot,
      relativePath: 'a.txt',
      content: 'hello',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.created).toBe(true);
      expect(result.value.sha256).toBe(hashText('hello'));
      expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('hello');
    }
    expect(await tempFiles()).toEqual([]);
  });

  it('基线一致时覆盖成功', async () => {
    await writeFile(path.join(root, 'a.txt'), 'v1');
    const result = await saveTextFile({
      root: workspaceRoot,
      relativePath: 'a.txt',
      content: 'v2',
      expectedSha256: hashText('v1'),
    });
    expect(result.ok).toBe(true);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('v2');
  });

  it('基线不一致时返回 CHANGED 且原文件不变', async () => {
    await writeFile(path.join(root, 'a.txt'), 'external');
    const result = await saveTextFile({
      root: workspaceRoot,
      relativePath: 'a.txt',
      content: 'mine',
      expectedSha256: hashText('opened'),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-CHANGED');
    }
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('external');
    expect(await tempFiles()).toEqual([]);
  });

  it('文件被外部删除也视为冲突', async () => {
    const result = await saveTextFile({
      root: workspaceRoot,
      relativePath: 'gone.txt',
      content: 'mine',
      expectedSha256: hashText('opened'),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-CHANGED');
      expect(result.error.details?.['disk']).toBe('missing');
    }
  });

  it('用户确认覆盖后跳过基线校验', async () => {
    await writeFile(path.join(root, 'a.txt'), 'external');
    const result = await saveTextFile({
      root: workspaceRoot,
      relativePath: 'a.txt',
      content: 'mine',
      expectedSha256: hashText('opened'),
      overwrite: true,
    });
    expect(result.ok).toBe(true);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('mine');
  });

  it('保留既有文件权限', async () => {
    await writeFile(path.join(root, 'mode.txt'), 'v1');
    await chmod(path.join(root, 'mode.txt'), 0o640);
    const result = await saveTextFile({
      root: workspaceRoot,
      relativePath: 'mode.txt',
      content: 'v2',
      expectedSha256: hashText('v1'),
    });
    expect(result.ok).toBe(true);
    const info = await stat(path.join(root, 'mode.txt'));
    expect(info.mode & 0o777).toBe(0o640);
  });

  it('拒绝写 .git 内部路径与越界路径', async () => {
    await mkdir(path.join(root, '.git'));
    const git = await saveTextFile({
      root: workspaceRoot,
      relativePath: '.git/config',
      content: 'x',
    });
    expect(git.ok).toBe(false);
    if (!git.ok) {
      expect(git.error.code).toBe('ASTER-FS-READ-ONLY');
    }
    const escape = await saveTextFile({
      root: workspaceRoot,
      relativePath: '../escape.txt',
      content: 'x',
    });
    expect(escape.ok).toBe(false);
    if (!escape.ok) {
      expect(escape.error.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
  });

  it('目录不可写时失败且原目录无临时残留', async () => {
    const locked = path.join(root, 'locked');
    await mkdir(locked);
    await chmod(locked, 0o555);
    const result = await saveTextFile({
      root: workspaceRoot,
      relativePath: 'locked/a.txt',
      content: 'x',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-PERMISSION');
    }
    expect((await readdir(locked)).filter((name) => name.includes('.aster-tmp-'))).toEqual([]);
  });

  it('仅支持 utf-8 写回', async () => {
    const result = await saveTextFile({
      root: workspaceRoot as WorkspaceRoot,
      relativePath: 'a.txt',
      content: 'x',
      // @ts-expect-error 故意传入不支持的编码验证守卫
      encoding: 'gbk',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-ENCODING');
    }
  });
});

describe('checkExternalChange', () => {
  it('区分未变化、内容变化与文件消失', async () => {
    await writeFile(path.join(root, 'a.txt'), 'v1');
    const same = await checkExternalChange({
      root: workspaceRoot,
      relativePath: 'a.txt',
      expectedSha256: hashText('v1'),
    });
    expect(same.ok).toBe(true);
    if (same.ok) {
      expect(same.value.changed).toBe(false);
      expect(same.value.exists).toBe(true);
    }
    await writeFile(path.join(root, 'a.txt'), 'v2');
    const changed = await checkExternalChange({
      root: workspaceRoot,
      relativePath: 'a.txt',
      expectedSha256: hashText('v1'),
    });
    expect(changed.ok).toBe(true);
    if (changed.ok) {
      expect(changed.value.changed).toBe(true);
      expect(changed.value.diskSha256).toBe(hashText('v2'));
    }
    const missing = await checkExternalChange({
      root: workspaceRoot,
      relativePath: 'nope.txt',
      expectedSha256: hashText('v1'),
    });
    expect(missing.ok).toBe(true);
    if (missing.ok) {
      expect(missing.value.exists).toBe(false);
      expect(missing.value.changed).toBe(true);
      expect(missing.value.diskSha256).toBeNull();
    }
  });
});
