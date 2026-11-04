/**
 * 独立复验 H-3（市场信任锚打包态收口）与 H-4（远端目录响应校验与 bytes 上限）。
 */
// dev-only 独立复验探针：stdout 即证据输出，不属于产品代码，不进任何构建产物。
/* eslint-disable no-console */
import {
  resolveMarketTrustAnchor,
  resolveMarketInstallSource,
} from '/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/market/market-trust.ts';
import {
  parseMarketCatalogBody,
  MARKET_ARTIFACT_MAX_BYTES,
} from '/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/market/remote-catalog.ts';

const P = (l: string, v: unknown) => console.log(l, '=>', JSON.stringify(v));

// ---- H-4：敌意 catalog 响应 ----
const item = (over: Record<string, unknown> = {}) => ({
  id: 'ok.plugin', name: 'n', version: '1.0.0', summary: 's',
  ...over,
});
const probes: Array<[string, unknown]> = [
  ['bytes=1e15', { items: [item({ artifact: { url: '/a', sha256: 'a'.repeat(64), bytes: 1e15 } })] }],
  ['bytes=64MiB+1', { items: [item({ artifact: { url: '/a', sha256: 'a'.repeat(64), bytes: MARKET_ARTIFACT_MAX_BYTES + 1 } })] }],
  ['bytes=64MiB', { items: [item({ artifact: { url: '/a', sha256: 'a'.repeat(64), bytes: MARKET_ARTIFACT_MAX_BYTES } })] }],
  ['unknown field', { items: [item({ evilField: 'x' })] }],
  ['unknown top field', { items: [], extra: 1 }],
  ['wrong type name=123', { items: [item({ name: 123 })] }],
  ['id path traversal', { items: [item({ id: '../evil' })] }],
  ['items not array', { items: 'nope' }],
  ['items missing', { total: 1 }],
  ['501 items', { items: Array.from({ length: 501 }, () => item()) }],
  ['valid minimal', { items: [item()] }],
  ['requiredLicense null ok', { items: [item({ requiredLicense: null })] }],
];
for (const [label, body] of probes) {
  try {
    const out = parseMarketCatalogBody(body, 'plugin', 'tr-v');
    P('catalog[' + label + ']', { ACCEPTED: out.length });
  } catch (e) {
    const err = e as { code?: string; details?: { issues?: string } };
    P('catalog[' + label + ']', { DENIED: err.code, issues: err.details?.issues });
  }
}

// ---- H-3：信任锚 ----
let fixtureReadCalls = 0;
const spyRead = () => { fixtureReadCalls += 1; return 'PUBKEY'; };
P('packaged/no-keyring', resolveMarketTrustAnchor({
  packaged: true, env: {}, configDir: null,
  fixtureKeyPath: '/repo/examples/m1-market/keys/m1-test-key.pub',
  readFixtureKey: spyRead, fileExists: () => true, readKeyring: () => [],
}));
P('packaged/fixtures-never-read', fixtureReadCalls === 0 ? 'fixture reader NOT called' : 'LEAK: called ' + fixtureReadCalls);

fixtureReadCalls = 0;
P('packaged/keyring-missing', resolveMarketTrustAnchor({
  packaged: true, env: { ASTER_MARKET_KEYRING_PATH: '/etc/pc/market-keyring.json' }, configDir: '/app/config',
  fixtureKeyPath: '/repo/x.pub', readFixtureKey: spyRead, fileExists: () => false, readKeyring: () => [],
}));
P('packaged/keyring-empty', resolveMarketTrustAnchor({
  packaged: true, env: { ASTER_MARKET_KEYRING_PATH: '/etc/pc/market-keyring.json' }, configDir: null,
  fixtureKeyPath: '/repo/x.pub', readFixtureKey: spyRead, fileExists: () => true, readKeyring: () => [],
}));
P('packaged/keyring-ok', (() => { const r = resolveMarketTrustAnchor({
  packaged: true, env: { ASTER_MARKET_KEYRING_PATH: '/etc/pc/market-keyring.json' }, configDir: null,
  fixtureKeyPath: '/repo/x.pub', readFixtureKey: spyRead, fileExists: () => true,
  readKeyring: () => [{ keyId: 'corp-2026', publicKeyPem: 'PEM' }],
}); return { ok: r.ok, source: r.source, keyIds: r.ok ? r.keyIds : undefined }; })());
P('packaged: fixture reader still untouched', fixtureReadCalls === 0 ? 'YES' : 'NO');
P('dev/fixture-missing', (() => { const r = resolveMarketTrustAnchor({ packaged: false, env: {}, configDir: null, fixtureKeyPath: '/repo/x.pub', readFixtureKey: () => null }); return { ok: r.ok, reason: !r.ok && r.reason }; })());
P('dev/fixture-ok', (() => { const r = resolveMarketTrustAnchor({ packaged: false, env: {}, configDir: null, fixtureKeyPath: '/repo/x.pub', readFixtureKey: () => 'PUB' }); return { ok: r.ok, source: r.source, keyIds: r.ok ? r.keyIds : undefined }; })());
P('install-source packaged unconfigured', resolveMarketInstallSource({ packaged: true, env: {}, fixtureCatalogDir: '/repo/examples' }));
P('install-source packaged configured-missing', resolveMarketInstallSource({ packaged: true, env: { ASTER_MARKET_CATALOG_DIR: '/srv/catalog' }, fixtureCatalogDir: '/repo/examples', fileExists: () => false }));
