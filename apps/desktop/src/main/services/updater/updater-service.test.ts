/**
 * 更新服务集成用例：真 HTTP mock 源、真计时器、真文件系统。
 *
 * 覆盖用户要求自证的 8 条行为 + A–I 约束。夹具包仅数 KB，
 * 用于验证机制，不冒充真实 98MB/249MB 产物体积。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateEvent, UpdateStatus } from '@aster/contracts';
import { rolloutBucket } from './channel.js';
import { acquireLock, releaseLock, saveUpdaterState } from './state-store.js';
import { UpdateService, type UpdateServiceDeps } from './update-service.js';

const REPO_ROOT = new URL('../../../../../../', import.meta.url);
const KEY_DIR = new URL('fixtures/mock/updater/keys/', REPO_ROOT);
const PUBLIC_KEY = readFileSync(new URL('test-ed25519.pub.pem', KEY_DIR), 'utf8');
const TRUSTED = [{ keyId: 'test-2026-a', publicKeyPem: PUBLIC_KEY }];

type MockServer = {
  url: string;
  port: number;
  close: () => Promise<void>;
};

const cleanup: Array<() => Promise<void> | void> = [];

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

interface ServiceOptions extends Partial<UpdateServiceDeps> {
  readonly channel?: string;
  readonly currentVersion?: string;
  readonly currentBuild?: number;
}

function makeService(server: MockServer, options: ServiceOptions = {}) {
  const workDir = options.workDir ?? mkdtempSync(join(tmpdir(), 'updater-int-'));
  if (options.workDir === undefined) {
    cleanup.push(() => rmSync(workDir, { recursive: true, force: true }));
  }
  const events: UpdateEvent[] = [];
  const service = new UpdateService({
    baseUrl: server.url,
    channel: 'stable',
    currentVersion: '0.1.0',
    currentBuild: 10,
    appPath: '/Applications/PowerCollab.app',
    workDir,
    deviceId: 'device-int-001',
    platform: 'darwin',
    arch: 'arm64',
    trustedKeys: TRUSTED,
    codesign: async () => ({ ok: false, output: 'code object is not signed at all' }),
    isWritable: () => true,
    emit: (event) => events.push(event),
    ...options,
  });
  return { service, workDir, events };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lastErrorCode(status: UpdateStatus): string | null {
  return status.lastError?.code ?? null;
}

/** 统计主动提示次数，用于断言去重语义 */
function availableCount(events: readonly UpdateEvent[]): number {
  return events.filter((event) => event.name === 'update.available').length;
}

describe('K8 行为 1：正常链路', () => {
  it('检查→下载→校验→安装（handoff）→新版本启动为最新', async () => {
    const server = await startServer('stable-normal');
    const { service, workDir, events } = makeService(server);

    const status = await service.check();
    expect(status.state).toBe('available');
    expect(status.update?.version).toBe('0.2.0');
    expect(events.some((event) => event.name === 'update.available')).toBe(true);

    await service.download();
    const artifact = join(workDir, 'PowerCollab-0.2.0-arm64.zip');
    expect(existsSync(artifact)).toBe(true);
    const digest = createHash('sha256').update(readFileSync(artifact)).digest('hex');
    expect(digest).toBe(status.update?.sha256);
    expect(events.some((event) => event.name === 'update.downloaded')).toBe(true);

    const installed = await service.install();
    expect(installed.action).toBe('handoff');
    expect(installed.status.installMode).toBe('unsigned-handoff');
    expect(installed.packagePath).toBe(artifact);
    expect(events.some((event) => event.name === 'update.restart-required')).toBe(true);

    // 模拟重启后已是最新版本
    const next = makeService(server, { currentVersion: '0.2.0', currentBuild: 12 });
    const afterRestart = await next.service.check();
    expect(afterRestart.state).toBe('up-to-date');
    expect(afterRestart.update).toBeNull();
  });
});

describe('K8 行为 2：签名错误', () => {
  it('签名被改一个字节即拒绝，错误码明确且不写盘', async () => {
    const server = await startServer('stable-bad-signature');
    const { service, workDir } = makeService(server);
    const status = await service.check();
    expect(status.state).toBe('failed');
    expect(lastErrorCode(status)).toBe('ASTER-UPD-SIGNATURE-INVALID');
    expect(readdirSync(workDir)).toEqual([]);
    await expect(service.download()).rejects.toMatchObject({ code: 'ASTER-UPD-NOT-READY' });
  });
});

describe('K8 行为 3：降级攻击', () => {
  it('当前 0.2.0，源上给 0.1.0 → 拒绝并给出可读理由', async () => {
    const server = await startServer('stable-downgrade');
    const { service } = makeService(server, { currentVersion: '0.2.0', currentBuild: 12 });
    const status = await service.check();
    expect(status.state).toBe('failed');
    expect(lastErrorCode(status)).toBe('ASTER-UPD-DOWNGRADE-BLOCKED');
    expect(status.lastError?.message).toContain('拒绝降级');
  });
});

describe('K8 行为 4：灰度', () => {
  it('10% 灰度：桶外不下发，桶内下发', async () => {
    const server = await startServer('stable-rollout');
    let inside = '';
    let outside = '';
    for (let index = 0; index < 200 && (inside === '' || outside === ''); index += 1) {
      const id = `rollout-device-${index}`;
      if (rolloutBucket(id, '0.2.0') < 10) inside = id;
      else outside = id;
    }
    expect(inside).not.toBe('');
    expect(outside).not.toBe('');

    const skipped = makeService(server, { deviceId: outside });
    const skippedStatus = await skipped.service.check();
    expect(skippedStatus.state).toBe('up-to-date');
    expect(skippedStatus.update).toBeNull();
    expect(skipped.events.some((event) => event.name === 'update.available')).toBe(false);

    const included = makeService(server, { deviceId: inside });
    const includedStatus = await included.service.check();
    expect(includedStatus.state).toBe('available');
    expect(includedStatus.update?.version).toBe('0.2.0');
  });
});

describe('K8 行为 5：强制更新', () => {
  it('minimumVersion 高于当前 → required', async () => {
    const server = await startServer('stable-required');
    const { service } = makeService(server, { currentVersion: '0.2.0', currentBuild: 12 });
    const status = await service.check();
    expect(status.state).toBe('required');
    expect(status.required).toBe(true);
    expect(status.update?.minimumVersion).toBe('0.3.0');
  });
});

describe('K8 行为 6：启动不阻塞（真实计时器）', () => {
  it('首次检查延迟 30s±20%，start() 立即返回', async () => {
    const server = await startServer('stable-normal');
    const calls: number[] = [];
    const countingFetch: typeof fetch = (input, init) => {
      calls.push(Date.now());
      return fetch(input, init);
    };
    const { service } = makeService(server, {
      fetchImpl: countingFetch,
      timing: {
        initialDelayMs: 200,
        jitterRatio: 0.2,
        intervalMs: 60_000,
        backoffMs: [60_000],
      },
      random: () => 0.5,
    });
    const startedAt = Date.now();
    const started = service.start();
    await started;
    expect(Date.now() - startedAt).toBeLessThan(150);

    await wait(120);
    expect(calls).toHaveLength(0);
    await wait(160);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    service.stop();
  });
});

describe('K8 行为 7：崩溃回滚计数', () => {
  it('连续启动失败 2 次（第 3 次启动）标记上一版本可用', async () => {
    const server = await startServer('stable-normal');
    const workDir = mkdtempSync(join(tmpdir(), 'updater-int-'));
    cleanup.push(() => rmSync(workDir, { recursive: true, force: true }));
    saveUpdaterState(join(workDir, 'updater-state.json'), {
      lastSequenceByChannel: {},
      etagByChannel: {},
      pendingInstall: {
        fromVersion: '0.1.0',
        toVersion: '0.2.0',
        toBuild: 12,
        packagePath: join(workDir, 'PowerCollab-0.2.0-arm64.zip'),
      },
      bootAttempts: 2,
      rollbackAvailable: false,
    });
    const { service, events } = makeService(server, { workDir });
    await service.start();
    service.stop();
    expect(service.getStatus().rollbackAvailable).toBe(true);
    const failure = events.find(
      (event) => event.name === 'update.failed' && event.code === 'ASTER-UPD-ROLLBACK-SUGGESTED',
    );
    expect(failure).toBeDefined();

    service.recordStartupSuccess();
    expect(service.getStatus().rollbackAvailable).toBe(false);
  });
});

describe('K8 行为 8：通道隔离', () => {
  it('stable 客户端看不到 beta 包；beta 客户端可见', async () => {
    const betaServer = await startServer('beta-normal');
    const stable = makeService(betaServer, { channel: 'stable' });
    const stableStatus = await stable.service.check();
    expect(stableStatus.state).toBe('failed');
    expect(lastErrorCode(stableStatus)).toBe('ASTER-UPD-NETWORK');

    const beta = makeService(betaServer, { channel: 'beta' });
    const betaStatus = await beta.service.check();
    expect(betaStatus.state).toBe('available');
    expect(betaStatus.update?.version).toBe('0.3.0-beta.1');
  });
});

describe('A：两种安装模式', () => {
  it('signed-managed 调用安装器并断言源/目标/退出策略', async () => {
    const server = await startServer('stable-normal');
    const installer = vi.fn(async () => undefined);
    const { service, workDir } = makeService(server, {
      codesign: async () => ({
        ok: true,
        output: 'Authority=Developer ID Application: PowerCollab',
      }),
      isWritable: () => true,
      installer: { apply: installer },
    });
    await service.start();
    service.stop();
    await service.check();
    await service.download();
    const source = join(workDir, 'PowerCollab-0.2.0-arm64.zip');
    const result = await service.install({ confirmQuit: true });
    expect(result.action).toBe('replace');
    expect(result.status.installMode).toBe('signed-managed');
    expect(installer).toHaveBeenCalledWith({
      sourcePath: source,
      targetPath: '/Applications/PowerCollab.app',
      quitStrategy: 'relaunch',
    });
  });

  it('signed-managed 未确认退出时 blocked，不触发安装器', async () => {
    const server = await startServer('stable-normal');
    const installer = vi.fn(async () => undefined);
    const { service } = makeService(server, {
      codesign: async () => ({
        ok: true,
        output: 'Authority=Developer ID Application: PowerCollab',
      }),
      isWritable: () => true,
      installer: { apply: installer },
    });
    await service.start();
    service.stop();
    await service.check();
    await service.download();
    const result = await service.install({});
    expect(result.action).toBe('blocked');
    expect(installer).not.toHaveBeenCalled();
  });

  it('unsigned-handoff 不调用安装器、不替换任何文件', async () => {
    const server = await startServer('stable-normal');
    const installer = vi.fn(async () => undefined);
    const { service, workDir } = makeService(server, {
      codesign: async () => ({ ok: true, output: 'Signature=adhoc' }),
      installer: { apply: installer },
    });
    await service.check();
    await service.download();
    const before = readdirSync(workDir).sort();
    const result = await service.install();
    expect(result.action).toBe('handoff');
    expect(installer).not.toHaveBeenCalled();
    expect(readdirSync(workDir).sort()).toEqual(before);
  });
});

describe('B：MDM/managed 与只读目录', () => {
  it('managed 设备只检查、下载被拒', async () => {
    const server = await startServer('stable-normal');
    const { service } = makeService(server, { managed: true });
    await service.start();
    service.stop();
    const status = await service.check();
    expect(status.state).toBe('managed');
    expect(status.installMode).toBe('managed');
    await expect(service.download()).rejects.toMatchObject({ code: 'ASTER-UPD-INSTALL-DENIED' });
  });

  it('只读安装目录在 status 中如实降级并给出可读原因', async () => {
    const server = await startServer('stable-normal');
    const { service } = makeService(server, {
      codesign: async () => ({
        ok: true,
        output: 'Authority=Developer ID Application: PowerCollab',
      }),
      isWritable: () => false,
    });
    await service.start();
    service.stop();
    const status = service.getStatus();
    expect(status.installMode).toBe('unsigned-handoff');
    expect(status.installModeReason).toContain('ASTER-UPD-INSTALL-READONLY');
  });
});

describe('C：更新后密钥可用性自检', () => {
  it('密文读取失败立即告警，不静默要求重登', async () => {
    const server = await startServer('stable-normal');
    const { service, events } = makeService(server, {
      secretsProbe: async () => false,
      timing: {
        initialDelayMs: 600_000,
        jitterRatio: 0,
        intervalMs: 600_000,
        backoffMs: [600_000],
      },
    });
    await service.start();
    service.stop();
    expect(service.getStatus().secretCheckOk).toBe(false);
    const alert = events.find(
      (event) => event.name === 'update.failed' && event.code === 'ASTER-UPD-SECRET-CHECK',
    );
    expect(alert).toBeDefined();
  });
});

describe('D：sequence 防重放与 ETag', () => {
  it('已见 sequence 的清单被拒绝（重放攻击）', async () => {
    const server = await startServer('stable-normal');
    const workDir = mkdtempSync(join(tmpdir(), 'updater-int-'));
    cleanup.push(() => rmSync(workDir, { recursive: true, force: true }));
    saveUpdaterState(join(workDir, 'updater-state.json'), {
      lastSequenceByChannel: { stable: 13 },
      etagByChannel: {},
      pendingInstall: null,
      bootAttempts: 0,
      rollbackAvailable: false,
    });
    const { service } = makeService(server, { workDir });
    const status = await service.check();
    expect(lastErrorCode(status)).toBe('ASTER-UPD-MANIFEST-STALE');
    expect(status.lastError?.message).toContain('拒绝重放');
  });

  it('ETag 命中 304 视为成功，不算失败', async () => {
    const server = await startServer('stable-normal');
    const { service } = makeService(server);
    await service.check();
    const second = await service.check();
    expect(second.state).toBe('available');
    expect(second.lastError).toBeNull();
  });
});

describe('D2：提示去重语义', () => {
  it('同一 sequence 未安装：本次启动只提示一次，下次启动再次提示', async () => {
    const server = await startServer('stable-normal');
    const workDir = mkdtempSync(join(tmpdir(), 'updater-dedupe-'));
    cleanup.push(() => rmSync(workDir, { recursive: true, force: true }));

    const first = makeService(server, { workDir });
    await first.service.check();
    expect(availableCount(first.events)).toBe(1);
    // 同一启动内周期复查：不重复弹层
    await first.service.check();
    expect(availableCount(first.events)).toBe(1);

    // 新进程（重启后）仍然拿到同一 sequence：未安装就必须再次提示
    const second = makeService(server, { workDir });
    const status = await second.service.check();
    expect(status.state).toBe('available');
    expect(status.update?.sequence).toBe(12);
    expect(availableCount(second.events)).toBe(1);
  });

  it('同一 sequence 已下载待重启：不再提示', async () => {
    const server = await startServer('stable-normal');
    const { service, events } = makeService(server);
    await service.check();
    expect(availableCount(events)).toBe(1);

    await service.download();
    await service.install();
    const status = await service.check();
    expect(status.state).toBe('restart-required');
    expect(availableCount(events)).toBe(1);
  });
});

describe('F：不打断正在进行的工作', () => {
  it('W-RUN 时不弹提示；回到空闲态才提示', async () => {
    const server = await startServer('stable-normal');
    let work = { state: 'W-RUN', dirty: false };
    const { service, events } = makeService(server, { getWorkState: () => work });
    const status = await service.check();
    expect(status.pendingPrompt).toBe(true);
    expect(events.some((event) => event.name === 'update.available')).toBe(false);

    work = { state: 'W-SETTLED', dirty: false };
    service.notifyWorkState();
    expect(events.some((event) => event.name === 'update.available')).toBe(true);
    expect(service.getStatus().pendingPrompt).toBe(false);
  });

  it('存在未应用 diff 时同样不提示', async () => {
    const server = await startServer('stable-normal');
    const { service, events } = makeService(server, {
      getWorkState: () => ({ state: 'W-SETTLED', dirty: true }),
    });
    const status = await service.check();
    expect(status.pendingPrompt).toBe(true);
    expect(events.some((event) => event.name === 'update.available')).toBe(false);
  });
});

describe('G：磁盘预检、互斥与 Range 续传', () => {
  it('磁盘不足在下载前失败，且不产生半包', async () => {
    const server = await startServer('stable-disk-full');
    const { service, workDir } = makeService(server, { freeBytes: async () => 1024 });
    await service.check();
    await expect(service.download()).rejects.toMatchObject({ code: 'ASTER-UPD-DISK-FULL' });
    expect(existsSync(join(workDir, 'PowerCollab-0.2.0-arm64.zip.part'))).toBe(false);
  });

  it('2.5× 预检以签名清单 size 为准：差 1 字节拒绝，刚好够放行', async () => {
    const server = await startServer('stable-normal');
    const probe = makeService(server);
    const checked = await probe.service.check();
    const size = checked.update?.sizeBytes ?? 0;
    expect(size).toBe(506);
    const required = Math.ceil(size * 2.5);

    const tight = makeService(server, { freeBytes: async () => required - 1 });
    await tight.service.check();
    await expect(tight.service.download()).rejects.toMatchObject({ code: 'ASTER-UPD-DISK-FULL' });
    expect(existsSync(join(tight.workDir, 'PowerCollab-0.2.0-arm64.zip.part'))).toBe(false);

    const enough = makeService(server, { freeBytes: async () => required });
    await enough.service.check();
    await expect(enough.service.download()).resolves.toBeDefined();
  });

  it('同一时刻只有一个下载生效，第二个返回 BUSY', async () => {
    const server = await startServer('stable-slow');
    const { service, workDir } = makeService(server);
    await service.check();
    // 直接占用互斥锁，模拟另一个实例正在下载
    const lockPath = join(workDir, 'updater.lock');
    const held = acquireLock(lockPath);
    expect(held).not.toBeNull();
    await expect(service.download()).rejects.toMatchObject({ code: 'ASTER-UPD-BUSY' });
    releaseLock(lockPath, held);
  });

  it('中断后保留半包，再次下载完成后 sha256 与清单一致', async () => {
    const server = await startServer('stable-interrupted');
    const { service, workDir } = makeService(server);
    const status = await service.check();
    await expect(service.download()).rejects.toMatchObject({ code: 'ASTER-UPD-NETWORK' });
    const part = join(workDir, 'PowerCollab-0.2.0-arm64.zip.part');
    // 断流时已写入磁盘的字节数取决于网络时序，这里只断言"半包被保留"（续传的前提）
    expect(existsSync(part)).toBe(true);

    await service.download();
    const artifact = join(workDir, 'PowerCollab-0.2.0-arm64.zip');
    expect(existsSync(artifact)).toBe(true);
    expect(createHash('sha256').update(readFileSync(artifact)).digest('hex')).toBe(
      status.update?.sha256,
    );
  });

  it('已有半包时发出 Range 请求，续传后 sha256 仍与清单一致', async () => {
    const server = await startServer('stable-normal');
    let rangeHeader: string | undefined;
    const spyFetch: typeof fetch = (input, init) => {
      rangeHeader = (init?.headers as Record<string, string>)['Range'];
      return fetch(input, init);
    };
    const { service, workDir } = makeService(server, { fetchImpl: spyFetch });
    const status = await service.check();

    // 用夹具包前 128 字节预置半包，模拟"上次下载到一半"，避免依赖断流时序
    const fixture = new URL(
      'fixtures/mock/updater/stable-normal/packages/PowerCollab-0.2.0-arm64.zip',
      REPO_ROOT,
    );
    const bytes = readFileSync(fixture);
    writeFileSync(join(workDir, 'PowerCollab-0.2.0-arm64.zip.part'), bytes.subarray(0, 128));

    await service.download();
    expect(rangeHeader).toBe('bytes=128-');
    const artifact = join(workDir, 'PowerCollab-0.2.0-arm64.zip');
    expect(createHash('sha256').update(readFileSync(artifact)).digest('hex')).toBe(
      status.update?.sha256,
    );
  });
});

describe('I：退避与隐私请求头', () => {
  it('检查失败按退避自动重试，不需要用户操作', async () => {
    const server = await startServer('stable-not-found');
    let calls = 0;
    const countingFetch: typeof fetch = (input, init) => {
      calls += 1;
      return fetch(input, init);
    };
    const { service } = makeService(server, {
      fetchImpl: countingFetch,
      timing: { initialDelayMs: 600_000, jitterRatio: 0, intervalMs: 600_000, backoffMs: [50] },
    });
    const first = await service.check();
    expect(lastErrorCode(first)).toBe('ASTER-UPD-NETWORK');
    expect(calls).toBe(1);
    await wait(90);
    expect(calls).toBeGreaterThanOrEqual(2);
    service.stop();
  });

  it('检查请求只带版本/通道/设备哈希前缀，不带身份与路径', async () => {
    const server = await startServer('stable-normal');
    let captured: Record<string, string> = {};
    const spyFetch: typeof fetch = (input, init) => {
      captured = (init?.headers ?? {}) as Record<string, string>;
      return fetch(input, init);
    };
    const { service } = makeService(server, { fetchImpl: spyFetch });
    await service.check();
    expect(captured['X-Aster-Version']).toBe('0.1.0');
    expect(captured['X-Aster-Channel']).toBe('stable');
    expect(captured['X-Aster-Device']).toMatch(/^[0-9a-f]{8}$/);
    const joined = Object.keys(captured).join(',');
    expect(joined).not.toMatch(/authorization|user|email|path|token/i);
  });
});

describe('服务端更新通道端点', () => {
  it('命中 /updates/<platform>/<arch>/<channel>/manifest.json', async () => {
    const server = await startServer('stable-normal');
    let calledUrl = '';
    const spyFetch: typeof fetch = (input) => {
      calledUrl = String(input);
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const { service } = makeService(server, {
      fetchImpl: spyFetch,
      manifestPath: ({ platform, arch, channel }) =>
        `updates/${platform}/${arch}/${channel}/manifest.json`,
      timing: {
        initialDelayMs: 600_000,
        jitterRatio: 0,
        intervalMs: 600_000,
        backoffMs: [600_000],
      },
    });
    await service.check({ manual: true });
    expect(calledUrl.endsWith('/updates/darwin/arm64/stable/manifest.json')).toBe(true);
    service.stop();
  });

  it('204 表示无更新：不是失败，并清掉已提示的旧清单（下架后回到 up-to-date）', async () => {
    const server = await startServer('stable-normal');
    let calls = 0;
    const firstThenNoContent: typeof fetch = (input, init) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(new Response(null, { status: 204 }));
      return fetch(input, init);
    };
    const { service } = makeService(server, {
      fetchImpl: firstThenNoContent,
      timing: {
        initialDelayMs: 600_000,
        jitterRatio: 0,
        intervalMs: 600_000,
        backoffMs: [600_000],
      },
    });

    const available = await service.check({ manual: true });
    expect(available.state).toBe('available');
    expect(available.update?.version).toBe('0.2.0');

    const yanked = await service.check({ manual: true });
    expect(yanked.state).toBe('up-to-date');
    expect(yanked.update).toBeNull();
    expect(yanked.required).toBe(false);
    expect(yanked.lastError).toBeNull();
    service.stop();
  });
});
