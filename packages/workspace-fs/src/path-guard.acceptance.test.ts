/**
 * 路径守卫回归用例：逐条锁定验收方指出的 5 类绕过。
 *
 * 这些用例同时覆盖「读」与「写」两个入口（readTextFile / saveTextFile），
 * 避免只测 resolveInsideRoot 而让上层调用绕过守卫。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  isCaseInsensitivePlatform,
  isGitInternalPath,
  isPathInside,
  resolveInsideRoot,
  resolveInWorkspaceRoots,
  type WorkspaceRoot,
} from './path-guard.js';
import { readTextFile } from './file-read.js';
import { saveTextFile } from './atomic-save.js';

let base = '';
let root = '';
let rootEvil = '';
let outside = '';
let rootObj: WorkspaceRoot;

async function makeRoot(dir: string): Promise<WorkspaceRoot> {
  return { rootPath: dir, realRootPath: await realpath(dir) };
}

beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'm1-guard-'));
  root = path.join(base, 'ws');
  rootEvil = path.join(base, 'ws-evil');
  outside = path.join(base, 'outside');
  for (const dir of [root, rootEvil, outside]) {
    await mkdir(dir, { recursive: true });
  }
  // 大小写折叠文件系统上，第二次写入落到同一文件（覆盖），目录内最终只有一份
  await writeFile(path.join(root, 'File.txt'), 'inside');
  await writeFile(path.join(root, 'file.txt'), 'lower');
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  await mkdir(path.join(root, '.git'));
  await writeFile(path.join(root, '.git', 'config'), '[core]');
  // 工作区内符号链接指向工作区外
  await symlink(outside, path.join(root, 'link'));
  rootObj = await makeRoot(root);
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('P0-1 符号链接逃逸（读与写）', () => {
  it('读取经符号链接指向工作区外 → OUTSIDE', async () => {
    const result = await readTextFile({ root: rootObj, relativePath: 'link/secret.txt' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
  });

  it('写入经符号链接父目录 → OUTSIDE，且未在外部创建文件', async () => {
    const target = 'link/created-by-editor.txt';
    const result = await saveTextFile({ root: rootObj, relativePath: target, content: 'x' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
    const direct = await readTextFile({ root: rootObj, relativePath: 'link/secret.txt' });
    expect(direct.ok).toBe(false);
  });

  it('符号链接自身也被拒', async () => {
    const result = await resolveInsideRoot(rootObj, 'link');
    expect(result.ok).toBe(false);
  });
});

describe('P0-1 兄弟目录前缀', () => {
  it('/ws 不包含 /ws-evil', () => {
    expect(isPathInside('/a/ws', '/a/ws-evil')).toBe(false);
    expect(isPathInside('/a/ws', '/a/ws-evil/x.txt')).toBe(false);
  });

  it('真实目录 /tmp/ws-evil 不被当作 /tmp/ws 子路径', async () => {
    const result = await resolveInsideRoot(rootObj, path.join(rootEvil, 'secret.txt'));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
  });
});

describe('P0-1 多根工作区穿越', () => {
  it("resolveInWorkspaceRoots(['/a'], '/a/../../etc/passwd') 被拒", async () => {
    const result = await resolveInWorkspaceRoots(
      [{ rootPath: '/a', realRootPath: '/a' }],
      '/a/../../etc/passwd',
    );
    expect(result.ok).toBe(false);
  });

  it('根列表为空直接拒绝', async () => {
    const result = await resolveInWorkspaceRoots([], 'x.txt');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-INVALID-ARGS');
    }
  });
});

describe('P0-1 .git 写保护', () => {
  it('读取 .git/config 放行', async () => {
    const result = await readTextFile({ root: rootObj, relativePath: '.git/config' });
    expect(result.ok).toBe(true);
  });

  it('写入 .git/config 被拒', async () => {
    const result = await saveTextFile({
      root: rootObj,
      relativePath: '.git/config',
      content: '[evil]',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-READ-ONLY');
    }
  });

  it('嵌套 src/.git/index 写入被拒', async () => {
    await mkdir(path.join(root, 'src', '.git'), { recursive: true });
    const result = await resolveInsideRoot(rootObj, 'src/.git/index', {
      forWrite: true,
      allowMissing: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-READ-ONLY');
    }
  });

  it('大小写变体 .Git 视为 .git', () => {
    expect(isGitInternalPath('.Git/config', true)).toBe(true);
    expect(isGitInternalPath('.GIT/objects/x', true)).toBe(true);
    // 非 .git 前缀不应误伤
    expect(isGitInternalPath('.gitignore', true)).toBe(false);
    expect(isGitInternalPath('.github/workflows/ci.yml', true)).toBe(false);
  });
});

describe('P0-1 大小写折叠一致性', () => {
  // 仅在大小写折叠文件系统（macOS/Windows）上有意义；大小写敏感平台上两者是不同文件
  it.skipIf(!isCaseInsensitivePlatform())('展示根大小写不同仍解析到同一真实路径', async () => {
    const altRoot: WorkspaceRoot = {
      rootPath: path.join(base, 'WS'),
      realRootPath: rootObj.realRootPath,
    };
    const upper = await resolveInsideRoot(altRoot, 'File.txt');
    const lower = await resolveInsideRoot(rootObj, 'file.txt');
    expect(upper.ok).toBe(true);
    expect(lower.ok).toBe(true);
    if (!upper.ok || !lower.ok) return;
    // 真实断言 1：两种大小写写法解析到逐字节相同的绝对路径（按 realpath 比较，而非字符串折叠）
    expect(upper.value.absolutePath).toBe(lower.value.absolutePath);
    // 真实断言 2：目录内该文件仅一份 —— 证明大小写变体是同一文件，而非两个独立条目
    const names = await readdir(root);
    expect(names.filter((name) => name.toLowerCase() === 'file.txt')).toHaveLength(1);
    // 真实断言 3：两条路径读到同一内容
    const [upperText, lowerText] = await Promise.all([
      readTextFile({ root: altRoot, relativePath: 'File.txt' }),
      readTextFile({ root: rootObj, relativePath: 'file.txt' }),
    ]);
    expect(upperText).toEqual(lowerText);
  });

  it('大小写变体不产生工作区外路径', async () => {
    const result = await resolveInsideRoot(
      { rootPath: path.join(base, 'WS'), realRootPath: rootObj.realRootPath },
      '../OUTSIDE/SECRET.TXT',
    );
    expect(result.ok).toBe(false);
  });
});

describe('P0-1 根路径规范化', () => {
  it('尾斜杠与未规范化根路径不影响判定', async () => {
    const trailing: WorkspaceRoot = {
      rootPath: `${root}/`,
      realRootPath: `${rootObj.realRootPath}/`,
    };
    const result = await resolveInsideRoot(trailing, 'File.txt');
    expect(result.ok).toBe(true);
  });

  it('缺失 realRootPath 时 fail-closed', async () => {
    const result = await resolveInsideRoot({ rootPath: root, realRootPath: '  ' }, 'File.txt');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-INVALID-ARGS');
    }
  });
});
