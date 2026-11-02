/**
 * 工作区打开/创建测试：ID 稳定性、只读探测、信任门禁、多根与 `.git` 保护。
 *
 * 作者：Sam（@sam）
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  canWriteWorkspace,
  createWorkspace,
  isValidWorkspaceName,
  openWorkspace,
  resolveWorkspacePath,
  setWorkspaceTrust,
} from './workspace.js';

let base = '';

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'pc-wks-open-'));
  await mkdir(path.join(base, 'project'));
  await writeFile(path.join(base, 'project', 'readme.md'), '# hi');
  await mkdir(path.join(base, 'project', '.git'));
});

afterEach(async () => {
  await chmod(base, 0o755).catch(() => undefined);
  await rm(base, { recursive: true, force: true });
});

describe('openWorkspace', () => {
  it('打开目录并生成稳定 32 位 ID', async () => {
    const first = await openWorkspace({ path: path.join(base, 'project'), now: () => 100 });
    const second = await openWorkspace({ path: path.join(base, 'project'), now: () => 200 });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.value.workspaceId).toMatch(/^[0-9a-f]{32}$/);
      expect(first.value.workspaceId).toBe(second.value.workspaceId);
      expect(first.value.hasGitDir).toBe(true);
      expect(first.value.readOnly).toBe(false);
      expect(first.value.trustState).toBe('restricted');
      expect(first.value.openedAt).toBe(100);
      expect(second.value.openedAt).toBe(200);
    }
  });

  it('路径不存在返回 NOT-FOUND，文件路径返回 NOT-A-DIRECTORY', async () => {
    const missing = await openWorkspace({ path: path.join(base, 'nope') });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe('ASTER-FS-NOT-FOUND');
    }
    const file = await openWorkspace({ path: path.join(base, 'project', 'readme.md') });
    expect(file.ok).toBe(false);
    if (!file.ok) {
      expect(file.error.code).toBe('ASTER-FS-NOT-A-DIRECTORY');
    }
  });

  it('只读目录仍允许打开但标记 readOnly', async () => {
    const readonlyDir = path.join(base, 'readonly');
    await mkdir(readonlyDir);
    await chmod(readonlyDir, 0o555);
    const result = await openWorkspace({ path: readonlyDir });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.readOnly).toBe(true);
    }
  });

  it('多根工作区每根都必须有效', async () => {
    const extra = path.join(base, 'extra');
    await mkdir(extra);
    const result = await openWorkspace({ path: path.join(base, 'project'), extraRoots: [extra] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.roots).toHaveLength(2);
    }
    const bad = await openWorkspace({
      path: path.join(base, 'project'),
      extraRoots: [path.join(base, 'missing-extra')],
    });
    expect(bad.ok).toBe(false);
  });
});

describe('createWorkspace', () => {
  it('创建新目录并返回描述符', async () => {
    const result = await createWorkspace({ parentPath: base, name: 'new-project', now: () => 1 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.rootPath.endsWith('new-project')).toBe(true);
      expect(result.value.hasGitDir).toBe(false);
    }
  });

  it('已存在目录不静默复用', async () => {
    const result = await createWorkspace({ parentPath: base, name: 'project' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-INVALID-ARGS');
      expect(result.error.details?.['reason']).toBe('already_exists');
    }
  });

  it('拒绝非法名称', async () => {
    for (const name of ['', '..', 'a/b', 'a\\b', 'a:b', `${'x'.repeat(65)}`]) {
      expect(isValidWorkspaceName(name)).toBe(false);
    }
    expect(isValidWorkspaceName('my-project')).toBe(true);
    const result = await createWorkspace({ parentPath: base, name: '../escape' });
    expect(result.ok).toBe(false);
  });
});

describe('信任与写门禁', () => {
  it('默认受限信任不可写，信任后放行；撤销后再次拒绝', async () => {
    const opened = await openWorkspace({ path: path.join(base, 'project') });
    expect(opened.ok).toBe(true);
    if (!opened.ok) {
      return;
    }
    expect(canWriteWorkspace(opened.value)).toBe(false);
    const blocked = await resolveWorkspacePath(opened.value, 'readme.md', true);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.details?.['reason']).toBe('trust_required');
    }

    const trusted = setWorkspaceTrust(opened.value, 'trusted');
    expect(canWriteWorkspace(trusted)).toBe(true);
    const allowed = await resolveWorkspacePath(trusted, 'readme.md', true);
    expect(allowed.ok).toBe(true);

    const revoked = setWorkspaceTrust(trusted, 'restricted');
    expect(canWriteWorkspace(revoked)).toBe(false);
  });

  it('即使已信任也拒绝写 .git 内部路径', async () => {
    const opened = await openWorkspace({ path: path.join(base, 'project') });
    expect(opened.ok).toBe(true);
    if (!opened.ok) {
      return;
    }
    const result = await resolveWorkspacePath(
      setWorkspaceTrust(opened.value, 'trusted'),
      '.git/config',
      true,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-FS-READ-ONLY');
    }
  });
});
