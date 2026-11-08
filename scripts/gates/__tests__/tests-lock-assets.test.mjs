/** M0-T15：真实CLI验证完整资产发现及哈希漂移。作者：Sam（@sam） */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('../tests-lock.mjs', import.meta.url));
const ASSETS = [
  'scripts/gates/example.test.mjs',
  'apps/a/check.spec.cjs',
  'packages/a/test/support/helper.ts',
  'apps/a/src/test-support.ts',
  'apps/a/src/checkpoint/test-support/checkpoint-crash-helper.mjs',
  'apps/a/__fixtures__/response.json',
  'apps/a/timing.json',
  'apps/a/vitest.config.ts',
  'vitest.unit.config.mts',
  'test/security/probe.txt',
  'fixtures/model/response.json',
  'perf/harness.json',
  'apps/a/src/legacy.test.ts',
  'apps/a/src/component.spec.tsx',
  'apps/a/src/legacy.test.mts',
  'apps/a/src/legacy.test.cts',
  'apps/a/src/legacy.test.js',
  'apps/a/src/legacy.test.jsx',
  'apps/a/src/__snapshots__/sample.snap',
  'packages/test-support/.gitkeep',
  'ops/gates/thresholds.yaml',
  'vitest.config.ts',
];

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function withFixture(check) {
  const root = mkdtempSync(path.join(tmpdir(), 'pc-assets-'));
  try {
    const files = [
      ...ASSETS,
      'apps/a/src/service.mjs',
      'docs/README.md',
      'scripts/gates/tests-lock.mjs',
      'apps/a/src/__snapshots__/note.txt',
      'apps/a/src/vitest.config.json',
    ];
    for (const name of files) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), '{}\n');
    }
    copyFileSync(SOURCE, path.join(root, 'scripts/gates/tests-lock.mjs'));
    writeFileSync(path.join(root, 'tests.lock.json'), '{}\n');
    git(root, ['init', '-q']);
    git(root, ['add', '.']);
    check(root);
  } finally {
    // 夹具拥有独立临时仓库；任何断言失败都只清理本测试创建的资源。
    rmSync(root, { recursive: true, force: true });
  }
}

function verify(root) {
  const run = spawnSync(process.execPath, ['scripts/gates/tests-lock.mjs', '--verify'], {
    cwd: root,
    encoding: 'utf8',
  });
  return { exitCode: run.status, result: JSON.parse(run.stdout) };
}

function establishFixtureLock(root) {
  const hashes = Object.fromEntries(
    ASSETS.map((name) => [
      name,
      createHash('sha256')
        .update(readFileSync(path.join(root, name)))
        .digest('hex'),
    ]),
  );
  // 仅人工建立受控夹具预期，不调用真实仓库的更新命令、票据或签署接口。
  writeFileSync(path.join(root, 'tests.lock.json'), JSON.stringify(hashes));
}

test('完整发现旧范围与新支持资产，非测试生产文件不被误收', () => {
  withFixture((root) => {
    const run = verify(root);
    assert.equal(run.exitCode, 1);
    assert.equal(run.result.checked, ASSETS.length);
    assert.equal(run.result.testFiles, 8);
    assert.deepEqual(run.result.drift.map((item) => item.path).sort(), [...ASSETS].sort());
    assert.ok(run.result.drift.every((item) => item.reason === 'new'));
    establishFixtureLock(root);
    const positive = verify(root);
    assert.equal(positive.exitCode, 0);
    assert.deepEqual(positive.result.drift, []);
  });
});

test('修改新纳管helper或删除旧范围资产必须真实漂移', () => {
  withFixture((root) => {
    establishFixtureLock(root);
    const helper = 'apps/a/src/checkpoint/test-support/checkpoint-crash-helper.mjs';
    writeFileSync(path.join(root, helper), '{"changed":true}\n');
    const changed = verify(root);
    assert.equal(changed.exitCode, 1);
    assert.deepEqual(changed.result.drift, [{ path: helper, reason: 'changed' }]);
    writeFileSync(path.join(root, helper), '{}\n');
    rmSync(path.join(root, 'test/security/probe.txt'));
    const missing = verify(root);
    assert.equal(missing.exitCode, 1);
    assert.deepEqual(missing.result.drift, [
      { path: 'test/security/probe.txt', reason: 'missing' },
    ]);
  });
});

test('保留产品自测中的断言、阈值、夹具与快照负例', () => {
  const run = spawnSync(process.execPath, [SOURCE, '--self-test'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.ok, true);
  assert.equal(result.positive.actual, 0);
  for (const name of ['negative', 'assertionChange', 'thresholdRegression', 'snapshotChange']) {
    assert.equal(result[name].actualExit ?? result[name].actual, 1, name);
  }
});
