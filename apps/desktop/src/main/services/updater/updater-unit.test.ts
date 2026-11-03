/**
 * 更新服务纯逻辑用例：版本、通道/灰度、清单信任链、安装模式、状态存储、台账。
 *
 * 作者：Sam（@sam）
 */
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  channelAllowsVersion,
  deviceHashPrefix,
  isInRollout,
  normalizeChannel,
  rolloutBucket,
} from './channel.js';
import { loadTrustedKeys, loadUpdaterConfig } from './config-loader.js';
import { resolveDeviceId } from './device.js';
import { detectInstallMode, isManagedDevice } from './install-mode.js';
import {
  canonicalJson,
  evaluateManifest,
  manifestSigningPayload,
  parseManifest,
  verifyKeyring,
} from './manifest.js';
import {
  applyReleaseTransition,
  assertImmutableArtifact,
  type ReleaseRecord,
} from './release-ledger.js';
import { backoffDelay, initialDelay, DEFAULT_UPDATER_TIMING } from './scheduler.js';
import { acquireLock, loadUpdaterState, releaseLock, saveUpdaterState } from './state-store.js';
import { compareRelease, compareVersions, isPrerelease, parseVersion } from './version.js';

const KEY_DIR = new URL('../../../../../../fixtures/mock/updater/keys/', import.meta.url);
const privateKey = createPrivateKey(readFileSync(new URL('test-ed25519.pem', KEY_DIR), 'utf8'));
const publicKeyPem = readFileSync(new URL('test-ed25519.pub.pem', KEY_DIR), 'utf8');
const trustedKeys = [{ keyId: 'test-2026-a', publicKeyPem }];
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'updater-unit-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    schemaVersion: 1,
    sequence: 12,
    keyId: 'test-2026-a',
    channel: 'stable',
    platform: 'darwin',
    arch: 'arm64',
    version: '0.2.0',
    build: 12,
    sha256: 'a'.repeat(64),
    size: 4096,
    minimumVersion: '0.1.0',
    rollout: { percent: 100 },
    notes: '测试清单',
    artifactName: 'PowerCollab-0.2.0-arm64.zip',
    ...overrides,
  };
  const signature = sign(null, Buffer.from(canonicalJson(payload), 'utf8'), privateKey).toString(
    'base64',
  );
  return { ...payload, signature };
}

describe('version', () => {
  it('解析合法版本并拒绝非法版本', () => {
    expect(parseVersion('1.2.3-beta.2')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', '2'],
    });
    expect(parseVersion('v1.2.3')).toBeNull();
    expect(parseVersion('1.2')).toBeNull();
    expect(isPrerelease('0.2.0')).toBe(false);
    expect(isPrerelease('0.2.0-rc.1')).toBe(true);
  });

  it('按语义化规则比较，预发布低于正式版', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('0.2.0-beta.2', '0.2.0-beta.10')).toBe(-1);
    expect(compareVersions('0.2.0', '0.2.0-beta.1')).toBe(1);
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.a')).toBe(-1);
    expect(() => compareVersions('bad', '1.0.0')).toThrow('非法版本号');
  });

  it('同版本用构建号决定升级方向', () => {
    expect(compareRelease({ version: '0.2.0', build: 12 }, { version: '0.2.0', build: 12 })).toBe(
      'same',
    );
    expect(compareRelease({ version: '0.2.0', build: 12 }, { version: '0.2.0', build: 13 })).toBe(
      'newer',
    );
    expect(compareRelease({ version: '0.2.0', build: 12 }, { version: '0.1.0', build: 99 })).toBe(
      'older',
    );
  });
});

describe('channel 与灰度', () => {
  it('通道闭集校验', () => {
    expect(normalizeChannel('stable')).toBe('stable');
    expect(normalizeChannel('beta')).toBe('beta');
    expect(() => normalizeChannel('nightly')).toThrow('非法更新通道');
    expect(() => normalizeChannel(undefined)).toThrow('非法更新通道');
    expect(channelAllowsVersion('stable', '0.2.0')).toBe(true);
    expect(channelAllowsVersion('stable', '0.2.0-beta.1')).toBe(false);
    expect(channelAllowsVersion('beta', '0.2.0-beta.1')).toBe(true);
  });

  it('同一 deviceId 连查 10 次灰度结果完全一致', () => {
    const device = 'device-stability-001';
    const buckets = Array.from({ length: 10 }, () => rolloutBucket(device, '0.2.0'));
    expect(new Set(buckets).size).toBe(1);
    const decisions = Array.from({ length: 10 }, () =>
      isInRollout(device, '0.2.0', { percent: 10 }),
    );
    expect(new Set(decisions).size).toBe(1);
  });

  it('1000 个 deviceId 在 10% 灰度下命中数量落在 80–120', () => {
    const hits = Array.from({ length: 1000 }, (_, index) =>
      isInRollout(`device-${index}`, '0.2.0', { percent: 10 }),
    ).filter(Boolean).length;
    expect(hits).toBeGreaterThanOrEqual(80);
    expect(hits).toBeLessThanOrEqual(120);
  });

  it('部门与设备前缀维度取交集', () => {
    const device = 'device-dept-001';
    const bucket = rolloutBucket(device, '0.2.0');
    const rule = { percent: bucket + 1, departments: ['dept-a'] };
    expect(isInRollout(device, '0.2.0', rule, { departmentId: 'dept-a' })).toBe(true);
    expect(isInRollout(device, '0.2.0', rule, { departmentId: 'dept-b' })).toBe(false);
    expect(isInRollout(device, '0.2.0', rule)).toBe(false);
    const prefix = deviceHashPrefix(device);
    expect(
      isInRollout(device, '0.2.0', { percent: bucket + 1, devicePrefixes: [prefix] }, {}),
    ).toBe(true);
    expect(
      isInRollout(device, '0.2.0', { percent: bucket + 1, devicePrefixes: ['deadbeef'] }),
    ).toBe(false);
    expect(isInRollout(device, '0.2.0', { percent: 0 })).toBe(false);
    expect(isInRollout(device, '0.2.0', { percent: 101 })).toBe(false);
  });
});

describe('scheduler', () => {
  it('首次延迟 30s ±20% 抖动', () => {
    expect(initialDelay(DEFAULT_UPDATER_TIMING, () => 0.5)).toBe(30_000);
    expect(initialDelay(DEFAULT_UPDATER_TIMING, () => 0)).toBe(24_000);
    expect(initialDelay(DEFAULT_UPDATER_TIMING, () => 1)).toBe(36_000);
    expect(initialDelay({ ...DEFAULT_UPDATER_TIMING, initialDelayMs: 200 }, () => 0)).toBe(160);
  });

  it('失败按 1h/2h/4h/8h/24h 退避并封顶', () => {
    expect(backoffDelay(0, DEFAULT_UPDATER_TIMING)).toBe(4 * 60 * 60 * 1000);
    expect(backoffDelay(1, DEFAULT_UPDATER_TIMING)).toBe(60 * 60 * 1000);
    expect(backoffDelay(2, DEFAULT_UPDATER_TIMING)).toBe(2 * 60 * 60 * 1000);
    expect(backoffDelay(3, DEFAULT_UPDATER_TIMING)).toBe(4 * 60 * 60 * 1000);
    expect(backoffDelay(4, DEFAULT_UPDATER_TIMING)).toBe(8 * 60 * 60 * 1000);
    expect(backoffDelay(9, DEFAULT_UPDATER_TIMING)).toBe(24 * 60 * 60 * 1000);
    expect(backoffDelay(1, { ...DEFAULT_UPDATER_TIMING, backoffMs: [] })).toBe(4 * 60 * 60 * 1000);
  });
});

describe('state-store', () => {
  it('保存/读取往返，损坏文件回退并告警', () => {
    const dir = tempDir();
    const path = join(dir, 'nested', 'state.json');
    const state = loadUpdaterState(path);
    expect(state.bootAttempts).toBe(0);
    saveUpdaterState(path, {
      lastSequenceByChannel: { stable: 12, beta: 3 },
      etagByChannel: { stable: 'W/"x"' },
      pendingInstall: {
        fromVersion: '0.1.0',
        toVersion: '0.2.0',
        toBuild: 12,
        packagePath: '/tmp/a.zip',
      },
      bootAttempts: 1,
      rollbackAvailable: true,
    });
    const loaded = loadUpdaterState(path);
    expect(loaded.lastSequenceByChannel['stable']).toBe(12);
    expect(loaded.etagByChannel['beta']).toBeUndefined();
    expect(loaded.pendingInstall?.toVersion).toBe('0.2.0');
    expect(loaded.rollbackAvailable).toBe(true);

    writeFileSync(path, '{broken', 'utf8');
    const warnings: string[] = [];
    expect(loadUpdaterState(path, (message) => warnings.push(message)).bootAttempts).toBe(0);
    expect(warnings).toHaveLength(1);
  });

  it('互斥锁第二次获取失败，释放后可重新获取', () => {
    const dir = tempDir();
    const lockPath = join(dir, 'updater.lock');
    const first = acquireLock(lockPath);
    expect(first).not.toBeNull();
    expect(acquireLock(lockPath)).toBeNull();
    releaseLock(lockPath, first);
    const again = acquireLock(lockPath);
    expect(again).not.toBeNull();
    releaseLock(lockPath, again);
    releaseLock(lockPath, null);
  });
});

describe('config-loader / device', () => {
  it('读取 updater 条目与公钥环，缺失/损坏返回空', () => {
    const dir = tempDir();
    const path = join(dir, 'external.json');
    writeFileSync(
      path,
      JSON.stringify({
        deps: [
          {
            depId: 'updater',
            kind: 'update-feed',
            adapterRef: '@aster/desktop/updater',
            modes: { development: 'mock', test: 'mock', production: 'real', default: 'real' },
            baseUrl: 'http://127.0.0.1:4319',
            channel: 'stable',
            keyring: 'keys.json',
          },
        ],
      }),
    );
    expect(loadUpdaterConfig(path)).toMatchObject({
      baseUrl: 'http://127.0.0.1:4319',
      channel: 'stable',
    });
    expect(loadUpdaterConfig(join(dir, 'missing.json'))).toBeNull();
    writeFileSync(path, '{oops');
    expect(loadUpdaterConfig(path)).toBeNull();
    writeFileSync(
      path,
      JSON.stringify({ deps: [{ depId: 'updater', kind: 'model-endpoint', baseUrl: 'x' }] }),
    );
    expect(loadUpdaterConfig(path)).toBeNull();

    // v0.2：adapterRef 只认 @aster/desktop/updater；modes 四键齐全且 production/default 必须 real
    const base = {
      depId: 'updater',
      kind: 'update-feed',
      adapterRef: '@aster/desktop/updater',
      baseUrl: 'http://127.0.0.1:4319',
      channel: 'stable',
    };
    writeFileSync(path, JSON.stringify({ deps: [{ ...base, adapterRef: '@aster/desktop/auth' }] }));
    expect(loadUpdaterConfig(path)).toBeNull();

    writeFileSync(
      path,
      JSON.stringify({
        deps: [
          {
            ...base,
            modes: { development: 'mock', test: 'mock', production: 'mock', default: 'real' },
          },
        ],
      }),
    );
    expect(() => loadUpdaterConfig(path)).toThrow(/ASTER-DEP-MODE-ILLEGAL/);

    writeFileSync(
      path,
      JSON.stringify({ deps: [{ ...base, modes: { development: 'mock', test: 'mock' } }] }),
    );
    expect(() => loadUpdaterConfig(path)).toThrow(/ASTER-DEP-MODE-ILLEGAL/);

    writeFileSync(
      path,
      JSON.stringify({
        deps: [
          {
            ...base,
            modes: { development: 'mock', test: 'mock', production: 'real', default: 'real' },
          },
        ],
      }),
    );
    expect(
      loadUpdaterConfig(path, 'production', { baseUrlEnv: 'https://updates.corp.example' })?.mode,
    ).toBe('real');
    expect(loadUpdaterConfig(path, 'development')?.mode).toBe('mock');

    // D3：real 模式只认构建期注入的 URL；缺失即禁用更新（fail-closed），禁止回落到清单值
    expect(loadUpdaterConfig(path, 'production')).toBeNull();
    expect(
      loadUpdaterConfig(path, 'production', { baseUrlEnv: 'https://updates.corp.example' })
        ?.baseUrl,
    ).toBe('https://updates.corp.example');
    // mock 模式（development）才使用清单里的本地 mock 源
    expect(loadUpdaterConfig(path, 'development')?.baseUrl).toBe('http://127.0.0.1:4319');

    const keyPath = join(dir, 'keys.json');
    writeFileSync(keyPath, JSON.stringify({ keys: [{ keyId: 'k1', publicKeyPem }, { keyId: 2 }] }));
    expect(loadTrustedKeys(keyPath)).toEqual([{ keyId: 'k1', publicKeyPem }]);
    expect(loadTrustedKeys(null)).toEqual([]);
    writeFileSync(keyPath, '[]');
    expect(loadTrustedKeys(keyPath)).toEqual([]);
    writeFileSync(keyPath, '{bad');
    expect(loadTrustedKeys(keyPath)).toEqual([]);
  });

  it('deviceId 首次生成并持久化，损坏后重建', () => {
    const dir = tempDir();
    const first = resolveDeviceId(dir);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveDeviceId(dir)).toBe(first);
    writeFileSync(join(dir, 'device-id'), 'not-a-uuid\n');
    const rebuilt = resolveDeviceId(dir);
    expect(rebuilt).not.toBe('not-a-uuid');
    expect(rebuilt).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('install-mode', () => {
  it('Developer ID 签名且目录可写才允许 signed-managed', async () => {
    const signed = await detectInstallMode({
      platform: 'darwin',
      appPath: '/Applications/PowerCollab.app',
      managed: false,
      codesign: async () => ({
        ok: true,
        output: 'Authority=Developer ID Application: X\nAuthority=Apple',
      }),
      isWritable: () => true,
    });
    expect(signed.mode).toBe('signed-managed');
    expect(signed.reason).toContain('重启');
  });

  it('未签名/ad-hoc 包只能 handoff，绝不原地替换', async () => {
    const unsigned = await detectInstallMode({
      platform: 'darwin',
      appPath: '/Applications/PowerCollab.app',
      managed: false,
      codesign: async () => ({ ok: false, output: 'code object is not signed at all' }),
      isWritable: () => true,
    });
    expect(unsigned.mode).toBe('unsigned-handoff');
    expect(unsigned.reason).toContain('未使用 Developer ID 签名');
    const adhoc = await detectInstallMode({
      platform: 'darwin',
      appPath: '/Applications/PowerCollab.app',
      managed: false,
      codesign: async () => ({ ok: true, output: 'Signature=adhoc' }),
      isWritable: () => true,
    });
    expect(adhoc.mode).toBe('unsigned-handoff');
  });

  it('只读安装目录降级 handoff 并给出可读原因', async () => {
    const readonly = await detectInstallMode({
      platform: 'darwin',
      appPath: '/Applications/PowerCollab.app',
      managed: false,
      codesign: async () => ({ ok: true, output: 'Authority=Developer ID Application: X' }),
      isWritable: () => false,
    });
    expect(readonly.mode).toBe('unsigned-handoff');
    expect(readonly.reason).toContain('ASTER-UPD-INSTALL-READONLY');
    expect(readonly.installDirWritable).toBe(false);
  });

  it('MDM 管理设备只检查；非 mac 标记未验证', async () => {
    expect(isManagedDevice({ policyValue: 'managed' })).toBe(true);
    expect(isManagedDevice({ mdmConfigExists: true })).toBe(true);
    expect(isManagedDevice({ policyValue: 'auto' })).toBe(false);
    const managed = await detectInstallMode({
      platform: 'darwin',
      appPath: '/Applications/PowerCollab.app',
      managed: true,
      codesign: async () => ({ ok: true, output: 'Authority=Developer ID Application: X' }),
      isWritable: () => true,
    });
    expect(managed.mode).toBe('managed');
    const windows = await detectInstallMode({
      platform: 'win32',
      appPath: 'C:/Program Files/PowerCollab',
      managed: false,
      isWritable: () => true,
    });
    expect(windows.mode).toBe('unverified');
  });

  it('默认探针在非签名路径上返回 handoff（真实 codesign 调用）', async () => {
    const dir = tempDir();
    const decision = await detectInstallMode({
      platform: 'darwin',
      appPath: dir,
      managed: false,
      isWritable: () => true,
    });
    expect(decision.mode).toBe('unsigned-handoff');
  });
});

describe('manifest 信任链', () => {
  it('规范化 JSON 键排序且无空白', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}],"b":1}');
    expect(canonicalJson(null)).toBe('null');
    const manifest = parseManifest(makeManifest());
    expect(manifestSigningPayload(manifest)).not.toContain('signature');
  });

  it('合法清单通过验签并返回升级方向与强制更新', () => {
    const evaluated = evaluateManifest(makeManifest(), trustedKeys, {
      expectedChannel: 'stable',
      platform: 'darwin',
      arch: 'arm64',
      currentVersion: '0.1.0',
      currentBuild: 10,
      lastSequence: 11,
    });
    expect(evaluated.direction).toBe('newer');
    expect(evaluated.required).toBe(false);
    const required = evaluateManifest(makeManifest({ minimumVersion: '0.3.0' }), trustedKeys, {
      expectedChannel: 'stable',
      platform: 'darwin',
      arch: 'arm64',
      currentVersion: '0.2.0',
      currentBuild: 12,
      lastSequence: 11,
    });
    expect(required.required).toBe(true);
  });

  it('签名被改一个字节即拒绝', () => {
    const manifest = makeManifest();
    const signature = String(manifest['signature']);
    manifest['signature'] =
      `${signature.slice(0, 5)}${signature[5] === 'A' ? 'B' : 'A'}${signature.slice(6)}`;
    expect(() =>
      evaluateManifest(manifest, trustedKeys, {
        expectedChannel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        currentVersion: '0.1.0',
        currentBuild: 10,
        lastSequence: 1,
      }),
    ).toThrow(/签名校验失败/);
  });

  it('未知密钥、重放、跨通道、跨平台全部拒绝', () => {
    const base = {
      expectedChannel: 'stable' as const,
      platform: 'darwin',
      arch: 'arm64',
      currentVersion: '0.1.0',
      currentBuild: 10,
      lastSequence: 1,
    };
    expect(() => evaluateManifest(makeManifest({ keyId: 'other' }), trustedKeys, base)).toThrow(
      /未受信任/,
    );
    expect(() => evaluateManifest(makeManifest({ sequence: 1 }), trustedKeys, base)).toThrow(
      /拒绝重放/,
    );
    expect(() => evaluateManifest(makeManifest({ channel: 'beta' }), trustedKeys, base)).toThrow(
      /通道/,
    );
    expect(() => evaluateManifest(makeManifest({ platform: 'win32' }), trustedKeys, base)).toThrow(
      /平台/,
    );
    expect(() =>
      evaluateManifest(makeManifest({ version: '0.3.0-beta.1' }), trustedKeys, base),
    ).toThrow(/预发布/);
  });

  it('降级被拒；显式签名回滚指令是唯一例外', () => {
    const before = { version: '0.2.0', build: 12 };
    const context = {
      expectedChannel: 'stable' as const,
      platform: 'darwin',
      arch: 'arm64',
      currentVersion: before.version,
      currentBuild: before.build,
      lastSequence: 20,
    };
    expect(() =>
      evaluateManifest(
        makeManifest({ version: '0.1.0', build: 10, sequence: 21 }),
        trustedKeys,
        context,
      ),
    ).toThrow(/拒绝降级/);
    const rollback = evaluateManifest(
      makeManifest({
        version: '0.1.0',
        build: 10,
        sequence: 21,
        rollback: { toVersion: '0.1.0', sequence: 22 },
      }),
      trustedKeys,
      context,
    );
    expect(rollback.rollbackDirective).toBe(true);
    expect(rollback.direction).toBe('older');
  });

  it('结构非法字段按不可信清单拒绝', () => {
    const invalid: unknown[] = [
      {},
      makeManifest({ schemaVersion: 2 }),
      makeManifest({ sha256: 'zz' }),
      makeManifest({ version: 'bad' }),
      makeManifest({ rollout: { percent: -1 } }),
      makeManifest({ artifactName: '../x' }),
    ];
    invalid.push({ ...makeManifest(), signature: 'short' });
    for (const item of invalid) {
      expect(() => parseManifest(item), JSON.stringify(item)).toThrow();
    }
    expect(() =>
      parseManifest(makeManifest({ rollback: { toVersion: 'bad', sequence: 1 } })),
    ).toThrow();
  });

  it('旧钥签新钥的链式轮换通过，无效签名失败', () => {
    const { privateKey: nextPrivate, publicKey: nextPublic } = generateKeyPairSync('ed25519');
    const nextPem = nextPublic.export({ type: 'spki', format: 'pem' }).toString();
    const payload = { keyId: 'test-2026-b', publicKeyPem: nextPem, sequence: 2 };
    const signature = sign(null, Buffer.from(canonicalJson(payload), 'utf8'), privateKey).toString(
      'base64',
    );
    const merged = verifyKeyring({ ...payload, signature }, trustedKeys);
    expect(merged.map((key) => key.keyId)).toContain('test-2026-b');
    expect(() => verifyKeyring({ ...payload, signature: 'A'.repeat(24) }, trustedKeys)).toThrow(
      /旧钥验签/,
    );
    expect(() => verifyKeyring({ keyId: 'x' }, trustedKeys)).toThrow();
    // 新钥签的字也无效：它不在信任环里
    const outsider = sign(null, Buffer.from(canonicalJson(payload), 'utf8'), nextPrivate).toString(
      'base64',
    );
    expect(() => verifyKeyring({ ...payload, signature: outsider }, trustedKeys)).toThrow(
      /旧钥验签/,
    );
  });
});

describe('release-ledger', () => {
  const base: ReleaseRecord = {
    releaseId: 'REL-001',
    channel: 'stable',
    version: '0.2.0',
    build: 12,
    sha256: 'b'.repeat(64),
    rolloutPercent: 10,
    submittedBy: '',
    approvedBy: null,
    state: 'draft',
    publishedAt: null,
    rolledBackAt: null,
  };

  it('双人复核、四状态迁移与审计', () => {
    const submitted = applyReleaseTransition(base, { action: 'submit', actor: 'sam', at: 1 });
    expect(() =>
      applyReleaseTransition(submitted, { action: 'approve', actor: 'sam', at: 2 }),
    ).toThrow(/同一人/);
    const approved = applyReleaseTransition(submitted, {
      action: 'approve',
      actor: 'reviewer',
      at: 2,
    });
    const published = applyReleaseTransition(approved, { action: 'publish', actor: 'sam', at: 3 });
    expect(published.state).toBe('published');
    expect(published.publishedAt).toBe(3);
    const rolledBack = applyReleaseTransition(published, {
      action: 'rollback',
      actor: 'reviewer',
      at: 4,
    });
    expect(rolledBack.state).toBe('rolled_back');
    expect(() => applyReleaseTransition(base, { action: 'publish', actor: 'x', at: 1 })).toThrow(
      /非法状态迁移/,
    );
  });

  it('制品哈希锁定，禁止覆盖同名包', () => {
    const existing: ReleaseRecord = { ...base, submittedBy: 'sam', state: 'published' };
    expect(() => assertImmutableArtifact(existing, 'c'.repeat(64))).toThrow(/不可变/);
    expect(() => assertImmutableArtifact(existing, existing.sha256)).not.toThrow();
  });
});
