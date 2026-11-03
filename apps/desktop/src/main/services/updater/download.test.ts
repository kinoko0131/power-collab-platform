/**
 * 下载层单测：校验失败必须删除半包、非 2xx 与超时归为 NETWORK、416 已完成契约。
 *
 * 全部走真 HTTP（本地 mock 更新源）与真文件系统，夹具包仅数 KB。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { downloadArtifact } from './download.js';

const REPO_ROOT = new URL('../../../../../../', import.meta.url);
const FIXTURE_DIR = new URL('fixtures/mock/updater/stable-normal/', REPO_ROOT);
const PACKAGE = new URL('packages/PowerCollab-0.2.0-arm64.zip', FIXTURE_DIR);
const PACKAGE_BYTES = readFileSync(PACKAGE);
const PACKAGE_SHA256 = createHash('sha256').update(PACKAGE_BYTES).digest('hex');
const ARTIFACT_NAME = 'PowerCollab-0.2.0-arm64.zip';

type MockServer = { url: string; close: () => Promise<void> };

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) {
    await fn();
  }
});

async function startServer(profile: string): Promise<MockServer> {
  const module = (await import(new URL('scripts/mock-update-server.mjs', REPO_ROOT).href)) as {
    startMockUpdateServer: (input: { profile: string; port: number }) => Promise<MockServer>;
  };
  const server = await module.startMockUpdateServer({ profile, port: 0 });
  cleanup.push(() => server.close());
  return server;
}

function makeWorkDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'updater-dl-'));
  cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseInput(server: MockServer, workDir: string) {
  return {
    url: `${server.url}/stable/${ARTIFACT_NAME}`,
    partPath: join(workDir, `${ARTIFACT_NAME}.part`),
    artifactPath: join(workDir, ARTIFACT_NAME),
    expectedSize: PACKAGE_BYTES.length,
    expectedSha256: PACKAGE_SHA256,
    headers: {},
  };
}

describe('downloadArtifact 校验与失败路径', () => {
  it('sha256 不符时判 INTEGRITY 并删除半包', async () => {
    const server = await startServer('stable-normal');
    const workDir = makeWorkDir();
    await expect(
      downloadArtifact({ ...baseInput(server, workDir), expectedSha256: '0'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'ASTER-UPD-INTEGRITY' });
    expect(existsSync(join(workDir, `${ARTIFACT_NAME}.part`))).toBe(false);
  });

  it('大小与清单不符时判 INTEGRITY 并删除半包', async () => {
    const server = await startServer('stable-normal');
    const workDir = makeWorkDir();
    await expect(
      downloadArtifact({ ...baseInput(server, workDir), expectedSize: 100 }),
    ).rejects.toMatchObject({ code: 'ASTER-UPD-INTEGRITY' });
    expect(existsSync(join(workDir, `${ARTIFACT_NAME}.part`))).toBe(false);
  });

  it('更新源 404 时判 NETWORK', async () => {
    const server = await startServer('stable-normal');
    const workDir = makeWorkDir();
    await expect(
      downloadArtifact({ ...baseInput(server, workDir), url: `${server.url}/stable/missing.zip` }),
    ).rejects.toMatchObject({ code: 'ASTER-UPD-NETWORK' });
  });

  it('空闲超时会中止请求并判 NETWORK', async () => {
    const server = await startServer('stable-slow');
    const workDir = makeWorkDir();
    await expect(
      downloadArtifact({ ...baseInput(server, workDir), idleTimeoutMs: 5 }),
    ).rejects.toMatchObject({ code: 'ASTER-UPD-NETWORK' });
  });

  it('半包已完整时用 416 完成校验而不是重下', async () => {
    const server = await startServer('stable-normal');
    const workDir = makeWorkDir();
    const partPath = join(workDir, `${ARTIFACT_NAME}.part`);
    writeFileSync(partPath, PACKAGE_BYTES);
    const result = await downloadArtifact(baseInput(server, workDir));
    expect(result).toBe(join(workDir, ARTIFACT_NAME));
    expect(existsSync(partPath)).toBe(false);
  });

  it('半包完整但内容被篡改时 416 路径判 INTEGRITY 并删除', async () => {
    const server = await startServer('stable-normal');
    const workDir = makeWorkDir();
    const partPath = join(workDir, `${ARTIFACT_NAME}.part`);
    writeFileSync(partPath, Buffer.alloc(PACKAGE_BYTES.length, 0xff));
    await expect(downloadArtifact(baseInput(server, workDir))).rejects.toMatchObject({
      code: 'ASTER-UPD-INTEGRITY',
    });
    expect(existsSync(partPath)).toBe(false);
  });
});
