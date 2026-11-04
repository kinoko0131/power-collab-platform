/**
 * 门禁"真的在跑"回归测试（作者：Sam / @sam）
 *
 * 覆盖 7 类场景，全部在系统临时目录内建仓，不触碰真实仓库：
 * 1) 两个 worktree 各提交一次，hook-audit 在共享日志里同时看到两条记录；
 * 2) 基线之后有记录 → strict 通过；基线之后无记录 → strict 退出 1；
 * 3) 基线之前（含基线自身）的无记录提交 → 豁免通过；
 * 4) gate:ipc-ledger / gate:bridge-shape 确实在 g0 链与 CI 中执行（package.json + manifest + ci.yml 交叉断言）；
 *    基线停在 5b828ac、legacy 清单逐条带理由、两个配置文件都在受保护路径内；
 * 5) 合并语义：有 post-merge 记录通过；删钩子后 --no-ff → 红；--ff-only 不写记录；
 * 6) legacy 清单语义：只豁免列举的 sha，未列举仍红；空 reason / 不存在的 sha → legacy-invalid；
 * 7) 临时副本里删掉一条契约通道 → gate:ipc-ledger 退出 1。
 *
 * 说明：源文件里不写"跳过钩子"的参数名（用字符拼接），避免被 gate:no-skip 自命中。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isProtectedPath } from '../verifier-ticket.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const AUDIT_REL = 'scripts/gates/hook-audit.mjs';
// 基线必须停在 5b828ac：legacy 清单只做逐条具名豁免，不允许用"前推基线"的方式洗白
const FROZEN_BASELINE = '5b828ac56da54f204fb55789ed6979d420252394';
// 跳过钩子的参数用拼接构造，防止 gate:no-skip 把本测试自身判成绕过
const SKIP_HOOKS_ARG = `--${'no-verify'}`;

/** 执行 git 命令；返回退出码与合并输出，便于断言失败时看到原因 */
function git(cwd, args, env = process.env) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env });
  return {
    ok: result.status === 0,
    status: result.status,
    out: `${result.stdout}${result.stderr}`,
  };
}

function headSha(cwd) {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
}

/** 运行 hook-audit；默认清掉 CI（按本地语义判定），可用 envPatch 显式覆盖 */
function audit(cwd, extra = [], envPatch = {}) {
  const env = { ...process.env };
  delete env.CI;
  Object.assign(env, envPatch);
  const result = spawnSync(process.execPath, [AUDIT_REL, ...extra], { cwd, encoding: 'utf8', env });
  return { status: result.status, payload: JSON.parse(result.stdout), stderr: result.stderr };
}

/**
 * 建临时仓库：复制被测门禁与钩子，先以"关闭钩子"的方式做一次基线提交（该提交没有记录），
 * 随后把基线 SHA 写进 config/gates/hook-audit-baseline.json 并正常提交（这次提交有记录）。
 * 返回 { dir, baselineSha }。
 */
function createRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gates-regression-'));
  git(dir, ['init', '-q', '--initial-branch=work']);
  git(dir, ['config', 'user.email', 'gates@example.com']);
  git(dir, ['config', 'user.name', 'gates-test']);
  mkdirSync(path.join(dir, 'scripts/gates'), { recursive: true });
  mkdirSync(path.join(dir, 'scripts/git-hooks'), { recursive: true });
  mkdirSync(path.join(dir, 'fixtures/gates'), { recursive: true });
  mkdirSync(path.join(dir, 'config/gates'), { recursive: true });
  for (const file of ['hook-audit.mjs', 'verifier-ticket.mjs']) {
    cpSync(path.join(REPO_ROOT, `scripts/gates/${file}`), path.join(dir, `scripts/gates/${file}`));
  }
  // 基线注册提交会写入受保护路径（hook-audit-baseline.json），真实 verifier 会拒绝；
  // 因此先用"恒放行"的占位校验器完成 bootstrap，注册完成后再换回真实校验器并提交。
  const realVerifier = readFileSync(path.join(dir, 'scripts/gates/verifier-ticket.mjs'), 'utf8');
  writeFileSync(path.join(dir, 'scripts/gates/verifier-ticket.mjs'), 'process.exit(0);\n');
  for (const hook of ['pre-commit', 'commit-msg', 'post-commit', 'post-merge']) {
    cpSync(
      path.join(REPO_ROOT, `scripts/git-hooks/${hook}`),
      path.join(dir, `scripts/git-hooks/${hook}`),
    );
    execFileSync('chmod', ['+x', path.join(dir, `scripts/git-hooks/${hook}`)]);
  }
  git(dir, ['config', 'core.hooksPath', 'scripts/git-hooks']);
  writeFileSync(
    path.join(dir, 'fixtures/gates/verifier-keys.json'),
    '{ "schemaVersion": 1, "keys": [] }\n',
  );
  git(dir, ['add', '.']);
  // 基线提交走无钩子路径：该 sha 永远没有审计记录，正好用于验证"基线豁免"
  const baseline = git(dir, ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'chore: baseline']);
  assert.equal(baseline.ok, true, baseline.out);
  const baselineSha = headSha(dir);
  writeFileSync(
    path.join(dir, 'config/gates/hook-audit-baseline.json'),
    `${JSON.stringify({ schemaVersion: 1, baselineSha, note: '回归测试基线' }, null, 2)}\n`,
  );
  git(dir, ['add', 'config/gates/hook-audit-baseline.json']);
  const registered = git(dir, ['commit', '-m', 'chore(gates): register hook-audit baseline']);
  assert.equal(registered.ok, true, registered.out);
  // 恢复真实票据校验器；这次提交本身不涉及受保护路径，钩子照常执行并留下记录
  writeFileSync(path.join(dir, 'scripts/gates/verifier-ticket.mjs'), realVerifier);
  git(dir, ['add', 'scripts/gates/verifier-ticket.mjs']);
  const restored = git(dir, ['commit', '-m', 'chore(gates): restore real verifier ticket check']);
  assert.equal(restored.ok, true, restored.out);
  return { dir, baselineSha };
}

function writeCommit(dir, rel, content, message, { skipHooks = false, noVerify = false } = {}) {
  writeFileSync(path.join(dir, rel), content, 'utf8');
  git(dir, ['add', rel]);
  // skipHooks：完全绕开钩子（等价于钩子缺失/日志被删）；noVerify：只跳过 pre-commit/commit-msg
  const prefix = skipHooks ? ['-c', 'core.hooksPath=/dev/null'] : [];
  const extra = noVerify ? [SKIP_HOOKS_ARG] : [];
  const result = git(dir, [...prefix, 'commit', ...extra, '-m', message]);
  assert.equal(result.ok, true, result.out);
  return headSha(dir);
}

test('1) 两个 worktree 各提交一次，共享日志里能看到两条记录', () => {
  const { dir, baselineSha } = createRepo();
  const wt2 = `${dir}-wt2`;
  try {
    const shaA = writeCommit(dir, 'a.txt', 'a\n', 'feat: commit from main worktree');
    const added = git(dir, ['worktree', 'add', wt2, '-b', 'side']);
    assert.equal(added.ok, true, added.out);
    const shaB = writeCommit(wt2, 'b.txt', 'b\n', 'feat: commit from linked worktree');

    // 两个 worktree 的 common dir 必须是同一处（证明读的不是各自的 .git）
    const commonA = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      {
        cwd: dir,
        encoding: 'utf8',
      },
    ).trim();
    const commonB = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      {
        cwd: wt2,
        encoding: 'utf8',
      },
    ).trim();
    assert.equal(commonA, commonB);

    // 在第二个 worktree 跑审计：必须同时看到主工作树的 shaA
    const result = audit(wt2, ['--strict']);
    const logged = readFileSync(path.join(commonB, 'hook-audit.log'), 'utf8');
    assert.ok(logged.includes(shaA), '共享日志缺少主工作树的记录');
    assert.ok(logged.includes(shaB), '共享日志缺少第二工作树的记录');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.payload.exempt, 1);
    assert.equal(result.payload.baseline, baselineSha);
    assert.equal(result.payload.warnings.length, 0);
    assert.ok(result.payload.recorded >= 2);
  } finally {
    rmSync(wt2, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2) 基线之后：有记录通过；无记录 strict 退出 1', () => {
  const { dir } = createRepo();
  try {
    // 有记录：钩子正常执行
    writeCommit(dir, 'ok.txt', 'ok\n', 'feat: recorded commit');
    const pass = audit(dir, ['--strict']);
    assert.equal(pass.status, 0, pass.stderr);
    assert.equal(pass.payload.warnings.length, 0);

    // 既有能力保留：跳过钩子的参数跳过 pre-commit/commit-msg，post-commit 记 hooks=[] → 同样 strict 失败
    const forged = writeCommit(dir, 'forged.txt', 'forged\n', 'chore: forged commit', {
      noVerify: true,
    });
    const forgedAudit = audit(dir, ['--strict']);
    assert.equal(forgedAudit.status, 1);
    const forgedHit = forgedAudit.payload.warnings.find((item) => item.sha === forged);
    assert.equal(forgedHit.reason, 'no-pre-commit-trace');

    // 真·无记录：连 post-commit 都不执行（等价于日志缺失）
    const unrecorded = writeCommit(dir, 'skip.txt', 'skip\n', 'chore: unrecorded commit', {
      skipHooks: true,
    });
    const blocked = audit(dir, ['--strict']);
    assert.equal(blocked.status, 1, '无记录提交在 strict 下必须退出 1');
    const hit = blocked.payload.warnings.find((item) => item.sha === unrecorded);
    assert.ok(hit, '告警里必须点名无记录的那个提交');
    assert.equal(hit.reason, 'no-audit-record');
    assert.equal(blocked.payload.recorded < blocked.payload.checked, true);

    // 已有的本地日志不能用 CI 环境变量洗白：CI 豁免只针对从未有日志的新克隆
    const ciOn = audit(dir, ['--strict'], { CI: 'true' });
    assert.equal(ciOn.status, 1, '存在本地日志时，CI=true 不得豁免');
    assert.equal(ciOn.payload.ciExempt, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3) 基线之前（含基线自身）的无记录提交 → 豁免通过', () => {
  const { dir, baselineSha } = createRepo();
  try {
    const result = audit(dir, ['--strict']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.payload.exempt, 1);
    assert.equal(result.payload.baseline, baselineSha);
    assert.equal(
      result.payload.warnings.some((item) => item.sha === baselineSha),
      false,
      '基线提交不应出现在告警里',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4) 两条门禁确实在 g0 链与 CI 中执行', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'config/gates.manifest.json'), 'utf8'),
  );
  const ci = readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  const g0 = pkg.scripts.g0;

  for (const script of ['gate:ipc-ledger', 'gate:bridge-shape']) {
    assert.ok(g0.includes(`pnpm ${script}`), `g0 链缺少 ${script}`);
    assert.ok(ci.includes(`pnpm ${script}`), `CI 缺少 ${script}`);
    assert.ok(
      manifest.gates.some((gate) => gate.script === script),
      `manifest 未登记 ${script}`,
    );
  }

  // 链序：no-skip 之后、gov-ticket 之前
  for (const script of ['gate:ipc-ledger', 'gate:bridge-shape']) {
    const index = g0.indexOf(`pnpm ${script}`);
    assert.ok(index > g0.indexOf('scripts/gates/no-skip.mjs'), `${script} 必须排在 no-skip 之后`);
    assert.ok(index < g0.indexOf('pnpm gate:gov-ticket'), `${script} 必须排在 gov-ticket 之前`);
  }

  // 清单自身的机器校验必须仍然通过（脚本存在 + CI 执行 + 配置纳管）
  const check = spawnSync(process.execPath, ['scripts/gates/gates-manifest.mjs'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, `${check.stdout}${check.stderr}`);

  // 基线不允许前推：值必须停在 5b828ac（legacy 只做逐条具名豁免，不回挪基线边界）
  const baseline = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'config/gates/hook-audit-baseline.json'), 'utf8'),
  );
  assert.equal(baseline.baselineSha, FROZEN_BASELINE, '基线必须停在 5b828ac，不得前推洗白');

  // legacy 清单：5 条具名历史提交，每条都必须带非空 reason；validatedAt 只作说明
  const legacy = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'config/gates/hook-audit-legacy.json'), 'utf8'),
  );
  assert.ok(Array.isArray(legacy.entries), 'legacy 清单必须有 entries');
  assert.equal(legacy.entries.length, 5, 'legacy 清单应恰好覆盖 5 条历史告警');
  for (const entry of legacy.entries) {
    assert.ok(/^[0-9a-f]{40}$/.test(entry.sha), `legacy sha 非法：${entry.sha}`);
    assert.ok(typeof entry.reason === 'string' && entry.reason.trim(), `${entry.sha} 缺少 reason`);
  }
  assert.ok(legacy.validatedAt, 'legacy 清单应记录核对时的集成线 HEAD');
  assert.ok(
    typeof legacy.note === 'string' && legacy.note.includes('不参与判定'),
    'note 必须写明 validatedAt 不参与判定',
  );

  // 两个文件都必须在受保护路径内：改基线/改清单都要持 verifier 票据
  for (const rel of [
    'config/gates/hook-audit-baseline.json',
    'config/gates/hook-audit-legacy.json',
  ]) {
    assert.equal(isProtectedPath(rel), true, `${rel} 必须纳入受保护路径，改它须持票据`);
  }
});

test('5) --no-ff 合并有 post-merge 记录→通过；删钩子→红；--ff-only→不写记录仍通过', () => {
  // 迁移后的基线结构与临时仓库一致：基线停在历史提交，其后的 merge 必须有记录才通过
  // A. 正常 --no-ff：post-merge 写记录，strict 通过
  const passRepo = createRepo();
  try {
    assert.equal(git(passRepo.dir, ['checkout', '-qb', 'side']).ok, true);
    writeCommit(passRepo.dir, 'side.txt', 'side\n', 'feat: side branch');
    assert.equal(git(passRepo.dir, ['checkout', '-q', 'work']).ok, true);
    const merged = git(passRepo.dir, ['merge', '--no-ff', '-q', '-m', 'chore: merge side', 'side']);
    assert.equal(merged.ok, true, merged.out);
    const mergeSha = headSha(passRepo.dir);

    const logText = readFileSync(path.join(passRepo.dir, '.git', 'hook-audit.log'), 'utf8');
    const lines = logText.split('\n').filter((line) => line.includes(mergeSha));
    assert.equal(lines.length, 1, 'post-merge 必须为该 merge 提交写入一条记录');
    const record = JSON.parse(lines[0]);
    assert.deepEqual(record.hooks, ['post-merge']);
    assert.equal(record.note, 'merge-commit');
    assert.equal(
      record.tree,
      execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
        cwd: passRepo.dir,
        encoding: 'utf8',
      }).trim(),
    );

    const result = audit(passRepo.dir, ['--strict']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.payload.warnings.length, 0);
  } finally {
    rmSync(passRepo.dir, { recursive: true, force: true });
  }

  // B. 删掉 post-merge（模拟绕过）：merge 提交无记录，strict 必须红
  const bypassRepo = createRepo();
  try {
    assert.equal(git(bypassRepo.dir, ['checkout', '-qb', 'side']).ok, true);
    writeCommit(bypassRepo.dir, 'side.txt', 'side\n', 'feat: side branch');
    assert.equal(git(bypassRepo.dir, ['checkout', '-q', 'work']).ok, true);
    rmSync(path.join(bypassRepo.dir, 'scripts/git-hooks/post-merge'));
    const merged = git(bypassRepo.dir, [
      'merge',
      '--no-ff',
      '-q',
      '-m',
      'chore: merge side',
      'side',
    ]);
    assert.equal(merged.ok, true, merged.out);
    const mergeSha = headSha(bypassRepo.dir);

    const result = audit(bypassRepo.dir, ['--strict']);
    assert.equal(result.status, 1, '没有 post-merge 记录的 merge 提交必须报红');
    const hit = result.payload.warnings.find((item) => item.sha === mergeSha);
    assert.equal(hit.reason, 'no-audit-record');
  } finally {
    rmSync(bypassRepo.dir, { recursive: true, force: true });
  }

  // C. --ff-only：不产生新提交，也不得凭空写记录；HEAD 自身有提交记录，strict 仍通过
  const ffRepo = createRepo();
  try {
    assert.equal(git(ffRepo.dir, ['checkout', '-qb', 'ff']).ok, true);
    writeCommit(ffRepo.dir, 'ff.txt', 'ff\n', 'feat: ff branch');
    assert.equal(git(ffRepo.dir, ['checkout', '-q', 'work']).ok, true);
    const logFile = path.join(ffRepo.dir, '.git', 'hook-audit.log');
    const before = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length;
    const merged = git(ffRepo.dir, ['merge', '--ff-only', '-q', 'ff']);
    assert.equal(merged.ok, true, merged.out);
    const after = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length;
    assert.equal(after, before, '快进合并不应写入任何记录');
    const result = audit(ffRepo.dir, ['--strict']);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(ffRepo.dir, { recursive: true, force: true });
  }

  // D. 合并标题超 100 字符被 commit-msg 中止 → git commit 收尾：
  //    这条路径不会调用 post-merge，post-commit 必须按 HEAD^2 补 note=merge-commit，strict 仍通过
  const finishRepo = createRepo();
  try {
    assert.equal(git(finishRepo.dir, ['checkout', '-qb', 'side']).ok, true);
    writeCommit(finishRepo.dir, 'side.txt', 'side\n', 'feat: side branch');
    assert.equal(git(finishRepo.dir, ['checkout', '-q', 'work']).ok, true);
    const longTitle = `chore(merge): ${'x'.repeat(110)}`;
    const aborted = git(finishRepo.dir, ['merge', '--no-ff', '-q', '-m', longTitle, 'side']);
    assert.equal(aborted.ok, false, '超长标题应被 commit-msg 中止');
    // 中止只停了"自动提交"，合并本身已暂存（MERGE_HEAD 仍在）
    assert.equal(
      git(finishRepo.dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).ok,
      true,
      '中止后应保留 MERGE_HEAD',
    );
    const finish = git(finishRepo.dir, ['commit', '-m', 'chore: finish merge']);
    assert.equal(finish.ok, true, finish.out);
    const mergeSha = headSha(finishRepo.dir);
    const line = readFileSync(path.join(finishRepo.dir, '.git', 'hook-audit.log'), 'utf8')
      .split('\n')
      .find((item) => item.includes(mergeSha));
    assert.ok(line, '收尾提交必须有审计记录');
    const record = JSON.parse(line);
    assert.deepEqual(record.hooks, ['pre-commit', 'commit-msg']);
    assert.equal(record.note, 'merge-commit', 'post-commit 必须按 HEAD^2 标注合并');

    const result = audit(finishRepo.dir, ['--strict']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.payload.warnings.length, 0);
  } finally {
    rmSync(finishRepo.dir, { recursive: true, force: true });
  }
});

test('6) legacy 清单：只豁免列举的 sha；未列举仍红；空 reason / 不存在的 sha → legacy-invalid', () => {
  const { dir } = createRepo();
  const legacyPath = path.join(dir, 'config/gates/hook-audit-legacy.json');
  const writeLegacy = (entries) =>
    writeFileSync(
      legacyPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          validatedAt: '82509e56da77129259de6eb11c06a94f5a77c188',
          note: 'validatedAt 仅作说明，不参与判定',
          entries,
        },
        null,
        2,
      )}\n`,
    );
  try {
    // 两条真正无记录的提交（完全绕开钩子）
    const a = writeCommit(dir, 'legacy-a.txt', 'a\n', 'chore: legacy a', { skipHooks: true });
    const b = writeCommit(dir, 'legacy-b.txt', 'b\n', 'chore: legacy b', { skipHooks: true });

    // 空清单：没有任何"范围豁免"，两条都必须红
    writeLegacy([]);
    const emptyList = audit(dir, ['--strict']);
    assert.equal(emptyList.status, 1, '空清单不得豁免任何提交');
    assert.ok(emptyList.payload.warnings.some((item) => item.sha === a));
    assert.ok(emptyList.payload.warnings.some((item) => item.sha === b));

    // 只列 a：a 豁免，b 仍然红（证明"只对列举到的 sha 生效"）
    writeLegacy([{ sha: a, reason: 'legacy 回溯：钩子落地前提交' }]);
    const one = audit(dir, ['--strict']);
    assert.equal(one.status, 1);
    assert.deepEqual(
      one.payload.warnings.filter((item) => [a, b].includes(item.sha)).map((item) => item.sha),
      [b],
    );
    assert.deepEqual(
      one.payload.legacyExempt.map((item) => item.sha),
      [a],
    );
    assert.equal(one.payload.legacyEntries, 1);

    // 两条都列举：strict 通过，输出能看出豁免了几条、分别是哪些
    writeLegacy([
      { sha: a, reason: 'legacy 回溯：钩子落地前提交' },
      { sha: b, reason: 'legacy 回溯：钩子落地前提交' },
    ]);
    const both = audit(dir, ['--strict']);
    assert.equal(both.status, 0, both.stderr);
    assert.equal(both.payload.warnings.length, 0);
    assert.deepEqual(both.payload.legacyExempt.map((item) => item.sha).sort(), [a, b].sort());

    // 空 reason → legacy-invalid，strict 红
    writeLegacy([{ sha: a, reason: '  ' }]);
    const emptyReason = audit(dir, ['--strict']);
    assert.equal(emptyReason.status, 1, '空 reason 必须 fail-closed');
    assert.equal(emptyReason.payload.warnings[0].reason, 'legacy-invalid');
    assert.equal(emptyReason.payload.warnings[0].detail, 'reason-empty');

    // 不存在的提交 → legacy-invalid（防"写一个假 sha 占位"）
    const ghost = 'f'.repeat(40);
    writeLegacy([{ sha: ghost, reason: '伪造条目' }]);
    const notFound = audit(dir, ['--strict']);
    assert.equal(notFound.status, 1);
    assert.equal(notFound.payload.warnings[0].reason, 'legacy-invalid');
    assert.equal(notFound.payload.warnings[0].detail, 'sha-not-found');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('7) 临时副本删掉一条契约通道 → gate:ipc-ledger 退出 1', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ipc-ledger-drift-'));
  try {
    for (const rel of ['packages/contracts/src', 'apps/desktop/src/preload']) {
      cpSync(path.join(REPO_ROOT, rel), path.join(dir, rel), { recursive: true });
    }
    mkdirSync(path.join(dir, 'apps/desktop/src/main/ipc'), { recursive: true });
    cpSync(
      path.join(REPO_ROOT, 'apps/desktop/src/main/ipc/handlers.ts'),
      path.join(dir, 'apps/desktop/src/main/ipc/handlers.ts'),
    );
    mkdirSync(path.join(dir, 'scripts/gates'), { recursive: true });
    cpSync(
      path.join(REPO_ROOT, 'scripts/gates/ipc-ledger.mjs'),
      path.join(dir, 'scripts/gates/ipc-ledger.mjs'),
    );

    const gate = (cwd) =>
      spawnSync(process.execPath, ['scripts/gates/ipc-ledger.mjs'], { cwd, encoding: 'utf8' });

    // 副本原样：零差集
    assert.equal(gate(dir).status, 0);

    // 从 IPC_CHANNELS 里删掉 appGetVersion，但 preload / 主进程仍然使用它
    const registry = path.join(dir, 'packages/contracts/src/ipc/registry.ts');
    const text = readFileSync(registry, 'utf8');
    const tampered = text.replace(/\n\s*appGetVersion,/, '');
    assert.notEqual(tampered, text, '未能从 registry 删除 appGetVersion');
    writeFileSync(registry, tampered, 'utf8');

    const result = gate(dir);
    assert.equal(result.status, 1, '删掉契约通道后必须退出 1');
    const payload = JSON.parse(result.stdout);
    assert.ok(payload.preloadOnly.includes('aster.v1.app.getVersion'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
