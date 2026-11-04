#!/usr/bin/env node
/**
 * tests-lock 退出码回归（作者：Sam / @sam）
 *
 * 背景：g0 只看第 9 段 tests-lock 的退出码。若 drift 非空却退出 0，
 * 后面的 secrets / hook-audit(strict) 会被"假绿"放行。
 * 本用例证明：drift 为空 → 0；drift 非空 → 非零（退出码与 JSON.ok 一致）。
 *
 * 注意：本文件名后缀为 .mjs，而 tests-lock 的 TEST_FILE_SUFFIX 只匹配
 * .js/.jsx/.ts/.tsx/.mts/.cts，因此本用例自身不会进入 tests.lock。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const GATE_SCRIPT = 'scripts/gates/tests-lock.mjs';

/** 在临时目录建最小仓库夹具，并复制门禁脚本（脚本 ROOT 由自身路径推导） */
function makeFixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tests-lock-exit-'));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')} 失败：${result.stderr}`);
  };
  const gate = (args, cwd = dir) =>
    spawnSync(process.execPath, [path.join(cwd, GATE_SCRIPT), ...args], {
      cwd,
      encoding: 'utf8',
    });

  git('init', '-q');
  git('config', 'user.email', 'fixture@example.com');
  git('config', 'user.name', 'fixture');
  for (const folder of ['test', 'apps', 'scripts/gates']) {
    mkdirSync(path.join(dir, folder), { recursive: true });
  }
  writeFileSync(path.join(dir, 'test', 'fixture.txt'), 'fixture\n');
  writeFileSync(path.join(dir, 'apps', 'demo.test.ts'), "it('demo', () => {});\n");
  cpSync(path.join(REPO_ROOT, GATE_SCRIPT), path.join(dir, GATE_SCRIPT));
  git('add', '-A');

  return { dir, gate, git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('tests-lock：drift 为空退出 0，drift 非空退出非零', () => {
  const fixture = makeFixture();
  try {
    // 先生成锁：update 必须带 ticket，退出码应为 0
    const update = fixture.gate(['--update', '--ticket', 'REGRESSION-FIXTURE']);
    assert.equal(update.status, 0, update.stderr);
    assert.equal(JSON.parse(update.stdout).ok, true);

    // 空漂移：verify 退出 0，ok:true
    const clean = fixture.gate(['--verify']);
    assert.equal(clean.status, 0, '无 drift 时 tests-lock 必须退出 0');
    assert.equal(JSON.parse(clean.stdout).ok, true);

    // 新增一个已登记索引但未入锁的测试文件 → drift 非空
    writeFileSync(path.join(fixture.dir, 'apps', 'new.test.ts'), "it('new', () => {});\n");
    fixture.git('add', 'apps/new.test.ts');
    const drift = fixture.gate(['--verify']);
    const payload = JSON.parse(drift.stdout);
    assert.equal(payload.ok, false, 'drift 存在时 JSON.ok 必须为 false');
    assert.equal(payload.drift.length, 1);
    assert.equal(payload.drift[0].path, 'apps/new.test.ts');
    assert.equal(payload.drift[0].reason, 'new');
    // 关键断言：退出码不能是 0，否则 g0 后续段会被假绿放行
    assert.notEqual(drift.status, 0, 'drift 非空时 tests-lock 必须以非零退出');
  } finally {
    fixture.cleanup();
  }
});
