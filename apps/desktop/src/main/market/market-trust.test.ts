/**
 * 市场信任锚装配用例（安全审查 H-3）。
 *
 * 判定口径只有一条：**打包态的信任锚不可能来自仓库内容**。
 * 因此用例同时证明三件事：
 * 1. packaged 运行不读夹具公钥（读夹具的函数一次都不被调用），缺外部密钥环即拒绝装配；
 * 2. 用夹具私钥签出的真实示例包，在生产密钥环（另一把 keyId）下验签失败 → 安装被拒；
 * 3. dev 路径仍然可用：夹具锚下同一个包验签通过。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { readSignature, verifyPackageSignature } from '@aster/extension-host';
import {
  MARKET_CATALOG_DIR_ENV,
  MARKET_FIXTURE_KEY_ID,
  MARKET_KEYRING_ENV,
  resolveMarketInstallSource,
  resolveMarketTrustAnchor,
} from './market-trust.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const FIXTURE_KEY_PATH = path.join(REPO_ROOT, 'examples/m1-market/keys/m1-test-key.pub');
const FIXTURE_PACKAGE_DIR = path.join(REPO_ROOT, 'examples/m1-market/plugins/hello-world');
const CONFIG_DIR = path.join(REPO_ROOT, 'apps/desktop/config');

/** 生产密钥环替身：与仓库夹具完全无关的一把 keyId（正文只在替身里，不进断言） */
const PRODUCTION_KEY_ID = 'pc-release-2026';

function trustInput(overrides?: Partial<Parameters<typeof resolveMarketTrustAnchor>[0]>) {
  const readKeyring = overrides?.readKeyring
    ? vi.fn(overrides.readKeyring)
    : vi.fn(() => [
        {
          keyId: PRODUCTION_KEY_ID,
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nPEM\n-----END PUBLIC KEY-----',
        },
      ]);
  const readFixtureKey = overrides?.readFixtureKey
    ? vi.fn(overrides.readFixtureKey)
    : vi.fn(() => readFileSync(FIXTURE_KEY_PATH, 'utf8'));
  const deps: Parameters<typeof resolveMarketTrustAnchor>[0] = {
    packaged: true,
    env: {},
    configDir: CONFIG_DIR,
    fixtureKeyPath: FIXTURE_KEY_PATH,
    // 默认「只有夹具存在、密钥环不存在」，与仓库当前实际状态一致
    fileExists: (p: string) => p === FIXTURE_KEY_PATH,
    ...overrides,
    readKeyring,
    readFixtureKey,
  };
  return { ...deps, readKeyring, readFixtureKey };
}

describe('打包态信任锚只认外部密钥环', () => {
  it('密钥环缺失即拒绝装配，并且从不读取仓库夹具公钥', () => {
    const input = trustInput();
    const resolution = resolveMarketTrustAnchor(input);
    expect(resolution.ok).toBe(false);
    if (resolution.ok) throw new Error('不该通过');
    expect(resolution.reason).toBe('keyring-missing');
    expect(resolution.source).toBe('production-keyring');
    // 夹具公钥在生产路径上根本不被读取：这是「信任锚不可由仓库内容推导」的可观测证据
    expect(input.readFixtureKey).not.toHaveBeenCalled();
  });

  it('既无 env 又无配置目录时拒绝（keyring-unconfigured）', () => {
    const resolution = resolveMarketTrustAnchor(trustInput({ configDir: null }));
    expect(resolution.ok).toBe(false);
    if (resolution.ok) throw new Error('不该通过');
    expect(resolution.reason).toBe('keyring-unconfigured');
  });

  it('空密钥环等同无信任锚（keyring-empty），不回落夹具', () => {
    const resolution = resolveMarketTrustAnchor(
      trustInput({ fileExists: () => true, readKeyring: () => [] }),
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) throw new Error('不该通过');
    expect(resolution.reason).toBe('keyring-empty');
  });

  it('外部密钥环到位时只信任其中的 keyId；夹具私钥签出的真实示例包被拒', async () => {
    const resolution = resolveMarketTrustAnchor(trustInput({ fileExists: () => true }));
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error('密钥环应可用');
    expect(resolution.source).toBe('production-keyring');
    expect(resolution.keyIds).toEqual([PRODUCTION_KEY_ID]);
    expect(MARKET_FIXTURE_KEY_ID in resolution.trustedKeys).toBe(false);
    // 真实夹具包（examples/m1-market/keys/m1-test-key.pem 签名）在生产锚下验签必须失败
    const signature = await readSignature(FIXTURE_PACKAGE_DIR);
    expect(signature.keyId).toBe(MARKET_FIXTURE_KEY_ID);
    expect(verifyPackageSignature(signature, resolution.trustedKeys)).toBe(false);
  });

  it('ASTER_MARKET_KEYRING_PATH 指定的绝对路径优先于随包默认落点', () => {
    const env = { [MARKET_KEYRING_ENV]: '/etc/powercollab/market-keyring.json' };
    const readKeyring = vi.fn(() => []);
    const resolution = resolveMarketTrustAnchor({
      packaged: true,
      env,
      configDir: CONFIG_DIR,
      fixtureKeyPath: FIXTURE_KEY_PATH,
      fileExists: (p) => p === '/etc/powercollab/market-keyring.json',
      readKeyring,
    });
    expect(resolution.ok).toBe(false);
    if (resolution.ok) throw new Error('不该通过');
    // 命中 env 路径（空环 → keyring-empty），说明解析用的是 env 而不是 configDir 默认文件
    expect(readKeyring).toHaveBeenCalledWith('/etc/powercollab/market-keyring.json');
  });
});

describe('dev/test 锚保留夹具并如实标注来源', () => {
  it('夹具锚生效：同一个夹具包验签通过（开发/联调路径不被整改打断）', async () => {
    const resolution = resolveMarketTrustAnchor(trustInput({ packaged: false }));
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error('夹具锚应可用');
    expect(resolution.source).toBe('dev-fixture');
    expect(resolution.keyIds).toEqual([MARKET_FIXTURE_KEY_ID]);
    const signature = await readSignature(FIXTURE_PACKAGE_DIR);
    expect(verifyPackageSignature(signature, resolution.trustedKeys)).toBe(true);
  });

  it('夹具公钥缺失时同样拒绝装配，不半装配', () => {
    const resolution = resolveMarketTrustAnchor(
      trustInput({ packaged: false, readFixtureKey: () => null }),
    );
    expect(resolution.ok).toBe(false);
    if (resolution.ok) throw new Error('不该通过');
    expect(resolution.reason).toBe('fixture-missing');
  });
});

describe('打包态安装源收口（夹具目录不进生产）', () => {
  it('打包态未配置 ASTER_MARKET_CATALOG_DIR 即拒绝', () => {
    expect(
      resolveMarketInstallSource({
        packaged: true,
        env: {},
        fixtureCatalogDir: FIXTURE_PACKAGE_DIR,
      }),
    ).toEqual({ ok: false, reason: 'catalog-unconfigured' });
  });

  it('打包态配置了存在的目录才放行；开发态仍用夹具目录', () => {
    const env = { [MARKET_CATALOG_DIR_ENV]: FIXTURE_PACKAGE_DIR };
    expect(resolveMarketInstallSource({ packaged: true, env, fixtureCatalogDir: '' })).toEqual({
      ok: true,
      dir: FIXTURE_PACKAGE_DIR,
    });
    expect(
      resolveMarketInstallSource({
        packaged: false,
        env: {},
        fixtureCatalogDir: FIXTURE_PACKAGE_DIR,
      }),
    ).toEqual({ ok: true, dir: FIXTURE_PACKAGE_DIR });
  });
});
