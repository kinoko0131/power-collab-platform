/**
 * 预览截图产物用例（P7 二期）：真实落盘、sha256 可复算、归属校验拒绝路径穿越。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPreviewArtifactStore } from './preview-artifacts.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aster-preview-artifacts-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('createPreviewArtifactStore', () => {
  it('截图写成真文件，sha256 与磁盘字节一致', async () => {
    const store = createPreviewArtifactStore({ root, now: () => 1_700_000_000_000 });
    const png = Buffer.from('fake-png-bytes');
    const artifact = await store.capture({
      sessionId: 'session-1',
      png,
      width: 320,
      height: 200,
    });

    const onDisk = await readFile(artifact.path);
    expect(onDisk.equals(png)).toBe(true);
    expect(artifact.sha256).toBe(createHash('sha256').update(onDisk).digest('hex'));
    expect(artifact.bytes).toBe(png.byteLength);
    expect(artifact.artifactId).toMatch(/^preview-\d{6,}-[a-z0-9]{6}\.png$/);
  });

  it('resolve 只接受本会话产物，非法 id 与穿越路径返回 null', async () => {
    const store = createPreviewArtifactStore({ root, now: () => 1_700_000_000_000 });
    const artifact = await store.capture({
      sessionId: 'session-1',
      png: Buffer.from('x'),
      width: 1,
      height: 1,
    });

    expect(await store.resolve('session-1', artifact.artifactId)).toBe(
      await realpath(artifact.path),
    );
    expect(await store.resolve('session-1', '../session-1/secret.png')).toBeNull();
    expect(await store.resolve('session-1', '/etc/passwd')).toBeNull();
    expect(await store.resolve('session-2', artifact.artifactId)).toBeNull();
  });

  it('空截图与非法 sessionId 直接失败，不落盘', async () => {
    const store = createPreviewArtifactStore({ root });
    await expect(
      store.capture({ sessionId: 'session-1', png: Buffer.alloc(0), width: 1, height: 1 }),
    ).rejects.toThrow('empty_png');
    await expect(
      store.capture({ sessionId: '../x', png: Buffer.from('x'), width: 1, height: 1 }),
    ).rejects.toThrow('unsafe_session_id');
  });
});
