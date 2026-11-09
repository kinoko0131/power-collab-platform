// 临时取证脚本：证明发布替身在运行期对每个入口都 fail-closed（用完即删，不入库）
// 作者：Sam（@sam）
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const require = createRequire('/Users/samqiu/Downloads/LocalAgent/apps/desktop/package.json');
const esbuild = require('esbuild');

await esbuild.build({
  entryPoints: [
    '/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/services/auth/simulation-provider.release-stub.ts',
  ],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: '/tmp/sim-excl-evidence/stub.cjs',
  logLevel: 'warning',
});

const stub = require('/tmp/sim-excl-evidence/stub.cjs');
const profile = { manifest: { profileId: 'synthetic-profile' } };
const cases = [
  ['defaultFixturesRoot', () => stub.defaultFixturesRoot()],
  ['mockCredentials', () => stub.mockCredentials('p1')],
  ['loadSimulationProfile', () => stub.loadSimulationProfile('/x/y/profile')],
  ['createSimulationTransport', () => stub.createSimulationTransport(profile, { faultIds: ['t'] })],
  ['createMockBrowserOpener', () => stub.createMockBrowserOpener()],
];

const rows = [];
for (const [name, call] of cases) {
  let code = 'RETURNED_WITHOUT_THROW';
  let message = '';
  try {
    const value = call();
    if (value && typeof value.then === 'function') {
      await value;
    }
  } catch (error) {
    code = error?.code ?? 'THREW_WITHOUT_CODE';
    message = error?.cause instanceof String || typeof error?.cause === 'string'
      ? error.cause
      : error?.message ?? '';
  }
  const ok =
    code === 'ASTER-DEP-MODE-ILLEGAL' &&
    message.includes('simulation-excluded-from-release') &&
    !/(^|[\s(])\/[A-Za-z]/.test(message);
  rows.push({ entry: name, ok, code, message });
  console.log(`${ok ? 'PASS ' : 'FAIL '} ${name} -> ${code} | ${message}`);
}
const allOk = rows.every((row) => row.ok);
writeFileSync(
  '/tmp/sim-excl-evidence/stub-fail-closed.json',
  `${JSON.stringify({ ok: allOk, entries: rows }, null, 2)}\n`,
);
console.log(`fail_closed_all=${allOk}`);
process.exit(allOk ? 0 : 1);
