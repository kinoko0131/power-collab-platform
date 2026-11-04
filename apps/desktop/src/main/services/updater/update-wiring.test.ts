/**
 * 验收用例（主进程侧）：更新通道真实装配与「仅提示」边界。
 *
 * 覆盖：
 * 1. `electron dist/main/index.js` 下 appPath 是 dist/main 时仍能解析清单；
 * 2. update.check 正常态（真 HTTP mock 源）；
 * 3. 版本相同 → up-to-date；
 * 4. 验签失败被拒绝；
 * 5. 网络失败可重试（恢复后回到 available）；
 * 6. 检查阶段不产生任何下载/安装（不静默安装）。
 *
 * 作者：Sam（@sam）
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UpdateEvent, UpdateStatus } from '@aster/contracts';
import { externalDepsCandidates } from './config-loader.js';
import { UpdateService, type UpdateServiceDeps } from './update-service.js';

const REPO_ROOT = process.cwd();
const PUBLIC_KEY = readFileSync(
  join(REPO_ROOT, 'fixtures/mock/updater/keys/test-ed25519.pub.pem'),
  'utf8',
);
const TRUSTED = [{ keyId: 'test-2026-a', publicKeyPem: PUBLIC_KEY }];

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) {
    await fn();
  }
});

async function startServer(profile: string): Promise<{ url: string; close: () => Promise<void> }> {
  const module = (await import(
    new URL('../../../../../../scripts/mock-update-server.mjs', import.meta.url).href
  )) as {
    startMockUpdateServer: (input: {
      profile: string;
      port: number;
    }) => Promise<{ url: string; close: () => Promise<void> }>;
  };
  const server = await module.startMockUpdateServer({ profile, port: 0 });
  cleanup.push(() => server.close());
  return server;
}

function makeService(
  baseUrl: string,
  options: Partial<UpdateServiceDeps> = {},
): { service: UpdateService; workDir: string; events: UpdateEvent[] } {
  const workDir = mkdtempSync(join(tmpdir(), 'updater-accept-'));
  cleanup.push(() => rmSync(workDir, { recursive: true, force: true }));
  const events: UpdateEvent[] = [];
  const service = new UpdateService({
    baseUrl,
    channel: 'stable',
    currentVersion: '0.1.0',
    currentBuild: 10,
    appPath: '/Applications/PowerCollab.app',
    workDir,
    deviceId: 'device-accept-001',
    platform: 'darwin',
    arch: 'arm64',
    trustedKeys: TRUSTED,
    codesign: async () => ({ ok: false, output: 'code object is not signed at all' }),
    isWritable: () => true,
    emit: (event) => events.push(event),
    ...options,
  });
  cleanup.push(() => service.stop());
  return { service, workDir, events };
}

describe('更新通道装配：清单路径', () => {
  it('electron dist/main/index.js 下 appPath 是 dist/main，仍能找到 app root 的 config', () => {
    // 自给自足：在临时目录造 app root，用仓库根清单作夹具内容；
    // 不依赖 build.mjs 生成的 gitignore 产物（干净 worktree 首跑必须可绿）。
    const appRoot = mkdtempSync(join(tmpdir(), 'updater-app-root-'));
    cleanup.push(() => rmSync(appRoot, { recursive: true, force: true }));
    const manifestPath = join(appRoot, 'config', 'external-deps.manifest.json');
    mkdirSync(join(appRoot, 'config'), { recursive: true });
    copyFileSync(join(REPO_ROOT, 'config', 'external-deps.manifest.json'), manifestPath);

    const candidates = externalDepsCandidates({
      resourcesPath: '/nonexistent/Resources',
      appPath: join(appRoot, 'dist', 'main'),
      cwd: '/tmp',
    });
    // 逐级上溯命中 app root，不能只查 dist/main/config
    expect(candidates).toContain(manifestPath);
    expect(existsSync(manifestPath)).toBe(true);
  });
});

describe('update.check 真实链路', () => {
  it('正常态：命中新版本返回 available，且检查阶段不产生任何下载/安装', async () => {
    const server = await startServer('stable-normal');
    const { service, workDir, events } = makeService(server.url);
    const status = await service.check();
    expect(status.state).toBe('available');
    expect(status.update?.version).toBe('0.2.0');
    expect(status.lastError).toBeNull();
    // 不静默安装：没有 downloaded/restart-required 事件，也没有落盘安装包
    expect(events.some((event) => event.name === 'update.downloaded')).toBe(false);
    expect(events.some((event) => event.name === 'update.restart-required')).toBe(false);
    expect(readdirSync(workDir).filter((name) => name.endsWith('.zip'))).toEqual([]);
  });

  it('版本相同：返回 up-to-date，且不再携带可更新版本', async () => {
    const server = await startServer('stable-normal');
    const { service } = makeService(server.url, { currentVersion: '0.2.0', currentBuild: 12 });
    const status: UpdateStatus = await service.check();
    expect(status.state).toBe('up-to-date');
    expect(status.update).toBeNull();
  });

  it('验签失败：拒绝清单并给出明确错误，不进入 available', async () => {
    const server = await startServer('stable-bad-signature');
    const { service } = makeService(server.url);
    const status = await service.check();
    expect(status.state).toBe('failed');
    expect(status.lastError?.code).toBe('ASTER-UPD-SIGNATURE-INVALID');
    expect(status.update).toBeNull();
  });

  it('网络失败：可重试；恢复后重新检查回到 available', async () => {
    const server = await startServer('stable-normal');
    let offline = true;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (offline) throw new TypeError('fetch failed');
      return fetch(input, init);
    };
    const { service } = makeService(server.url, { fetchImpl });

    const failed = await service.check();
    expect(failed.state).toBe('failed');
    expect(failed.lastError?.code).toBe('ASTER-UPD-NETWORK');
    expect(failed.lastError?.message).toContain('请检查网络后重试');

    offline = false;
    const recovered = await service.check();
    expect(recovered.state).toBe('available');
    expect(recovered.lastError).toBeNull();
  });
});
