/**
 * 市场装配收口用例（安全审查 H-3 的「如何证明」）。
 *
 * 断言的正是审计里缺失的那道判定：装配不再只看「文件在不在」，而先看运行形态。
 * 因此第一组用例刻意把原实现的放行条件全部满足（两个 env 配好、夹具文件都在），
 * 结论仍必须是不接线。
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { readSignature, verifyPackageSignature } from '@aster/extension-host';
import { buildMarketWiring, type MarketWiringInput } from './market-wiring.js';
import { MARKET_CATALOG_DIR_ENV, MARKET_KEYRING_ENV } from './market-trust.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const FIXTURE_KEY_PATH = path.join(REPO_ROOT, 'examples/m1-market/keys/m1-test-key.pub');
const FIXTURE_PACKAGE_DIR = path.join(REPO_ROOT, 'examples/m1-market/plugins/hello-world');
const PRODUCTION_KEYRING = '/etc/powercollab/market-keyring.json';
const PRODUCTION_CATALOG_DIR = '/var/powercollab/market/plugins/hello-world';

const GATEWAY_ENV = {
  ASTER_IDP_GATEWAY_BASE_URL: 'http://idp.intranet.example:8792',
  ASTER_ADMIN_BASE_URL: 'http://admin.intranet.example:8801',
};

function wiringInput(overrides: Partial<MarketWiringInput> = {}): MarketWiringInput {
  const readKeyring = overrides.readKeyring
    ? vi.fn(overrides.readKeyring)
    : vi.fn(() => [
        {
          keyId: 'pc-release-2026',
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nPEM\n-----END PUBLIC KEY-----',
        },
      ]);
  const readFixtureKey = overrides.readFixtureKey
    ? vi.fn(overrides.readFixtureKey)
    : vi.fn(() => readFileSync(FIXTURE_KEY_PATH, 'utf8'));
  return {
    packaged: true,
    env: { ...GATEWAY_ENV },
    configDir: '/app/config',
    fixtureKeyPath: FIXTURE_KEY_PATH,
    fixtureCatalogDir: FIXTURE_PACKAGE_DIR,
    installRoot: '/user-data/market/plugins',
    auditFile: '/user-data/market/audit/market.jsonl',
    appDocumentsDir: '/user/Documents',
    tokenProvider: () => 'session-token',
    // 仓库当前真实状态：夹具存在，外部密钥环与生产安装源都不存在
    fileExists: (target) => target === FIXTURE_KEY_PATH || target === FIXTURE_PACKAGE_DIR,
    ...overrides,
    readKeyring,
    readFixtureKey,
  };
}

describe('打包态：夹具条件全部满足也不接线', () => {
  it('两个 env 配好 + 夹具公钥与夹具目录都在 → market options 为空，且夹具公钥未被读取', () => {
    const input = wiringInput();
    const result = buildMarketWiring(input);
    expect(result.options).toBeUndefined();
    expect(input.readFixtureKey).not.toHaveBeenCalled();
    expect(result.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'warn',
          event: 'market.anchor_unavailable',
          fields: expect.objectContaining({
            source: 'production-keyring',
            reason: 'keyring-missing',
          }),
        }),
      ]),
    );
  });

  it('缺网关或缺后台地址时直接不接线（不产生半装配）', () => {
    for (const env of [{ ASTER_ADMIN_BASE_URL: 'x' }, { ASTER_IDP_GATEWAY_BASE_URL: 'x' }, {}]) {
      expect(buildMarketWiring(wiringInput({ env })).options).toBeUndefined();
    }
  });

  it('生产密钥环 + 显式安装源到位才接线，信任环里只有外部 keyId', async () => {
    const result = buildMarketWiring(
      wiringInput({
        fileExists: (target) => target === PRODUCTION_KEYRING || target === PRODUCTION_CATALOG_DIR,
        env: {
          ...GATEWAY_ENV,
          [MARKET_KEYRING_ENV]: PRODUCTION_KEYRING,
          [MARKET_CATALOG_DIR_ENV]: PRODUCTION_CATALOG_DIR,
        },
      }),
    );
    expect(result.options).toBeDefined();
    const options = result.options;
    if (options === undefined) throw new Error('应已装配');
    expect(Object.keys(options.trustedKeys)).toEqual(['pc-release-2026']);
    expect(options.catalogSourceDir).toBe(PRODUCTION_CATALOG_DIR);
    expect(result.logs).toEqual(
      expect.arrayContaining([expect.objectContaining({ level: 'info', event: 'market.anchor' })]),
    );
    // 夹具私钥签出的真实示例包在生产锚下验签失败 → 安装被 extension-host 拒绝
    const signature = await readSignature(FIXTURE_PACKAGE_DIR);
    expect(verifyPackageSignature(signature, options.trustedKeys)).toBe(false);
  });
});

describe('开发/联调态：夹具锚仍可用', () => {
  it('packaged=false 时按夹具锚装配，夹具包验签通过，授权根默认落到文稿目录', async () => {
    const result = buildMarketWiring(wiringInput({ packaged: false }));
    const options = result.options;
    if (options === undefined) throw new Error('dev 路径应装配市场');
    expect(Object.keys(options.trustedKeys)).toEqual(['m1-test-key']);
    expect(options.catalogSourceDir).toBe(FIXTURE_PACKAGE_DIR);
    expect(options.allowedFileRoots).toEqual(['/user/Documents']);
    const signature = await readSignature(FIXTURE_PACKAGE_DIR);
    expect(verifyPackageSignature(signature, options.trustedKeys)).toBe(true);
  });

  it('ASTER_MARKET_ALLOWED_FILE_ROOTS 配置优先于默认文稿目录', () => {
    const options = buildMarketWiring(
      wiringInput({
        packaged: false,
        env: { ...GATEWAY_ENV, ASTER_MARKET_ALLOWED_FILE_ROOTS: '/srv/a:/srv/b' },
      }),
    ).options;
    expect(options?.allowedFileRoots).toEqual(['/srv/a', '/srv/b']);
  });

  it('夹具公钥缺失时 dev 路径同样不接线', () => {
    const result = buildMarketWiring(
      wiringInput({ packaged: false, fileExists: () => false, readFixtureKey: () => null }),
    );
    expect(result.options).toBeUndefined();
  });
});
