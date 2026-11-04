/**
 * 审计日志去重与多记录判定回归测试（作者：Sam / @sam）
 *
 * 1) post-commit 幂等：同一 sha 连续两次跑到兜底分支 → 只写一条空壳记录；
 *    「先真实记录、后兜底」→ 不追加，且真实记录的 hooks/tree 字段原样保留。
 * 2) hook-audit 判定：同一 sha 多条记录时，任一条 hooks 非空即视为已审计，
 *    空壳记录写在真实记录之前或之后都不得覆盖；只有空壳记录时仍然报红。
 *
 * 说明：全部在系统临时目录内建仓，不触碰真实仓库与真实日志历史。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const POST_COMMIT = path.join(REPO_ROOT, 'scripts/git-hooks/post-commit');
const AUDIT_REL = 'scripts/gates/hook-audit.mjs';

const git = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** 建一个最小仓库：不启用真实钩子（避免依赖 verifier 票据），后续按需手工驱动 post-commit */
function makeRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hook-dedupe-'));
  git(dir, ['init', '-q', '--initial-branch=work']);
  git(dir, ['config', 'user.email', 'dedupe@example.com']);
  git(dir, ['config', 'user.name', 'dedupe-test']);
  return dir;
}

/** 关掉钩子提交一次：等价于"该提交没跑钩子"，日志里不会有记录 */
function commitWithoutHooks(dir, rel, content, message) {
  writeFileSync(path.join(dir, rel), content, 'utf8');
  git(dir, ['add', rel]);
  git(dir, ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

const logPath = (dir) => path.join(dir, '.git', 'hook-audit.log');
const recordsOf = (dir, sha) => {
  if (!readFileSync(logPath(dir), 'utf8').trim()) return [];
  return readFileSync(logPath(dir), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((record) => record.sha === sha);
};
const runPostCommit = (dir) =>
  spawnSync('bash', [POST_COMMIT], { cwd: dir, encoding: 'utf8', env: process.env });

test('1) post-commit 幂等：同一 sha 只保留一条记录，真实记录不被删改', () => {
  const dir = makeRepo();
  try {
    // A. 无任何痕迹 → 兜底条目；同一 sha 再跑一次必须跳过
    const shaA = commitWithoutHooks(dir, 'a.txt', 'a\n', 'feat: no trace');
    assert.equal(runPostCommit(dir).status, 0);
    let records = recordsOf(dir, shaA);
    assert.equal(records.length, 1, '首次兜底必须写入一条记录');
    assert.deepEqual(records[0].hooks, []);
    assert.equal(records[0].note, 'no-pre-commit-trace');

    assert.equal(runPostCommit(dir).status, 0);
    records = recordsOf(dir, shaA);
    assert.equal(records.length, 1, '同一 sha 不得追加第二条兜底记录');

    // B. 先真实记录、后兜底：手工构造 pre-commit 痕迹（pending），驱动真实记录写入
    const shaB = commitWithoutHooks(dir, 'b.txt', 'b\n', 'feat: traced');
    const headTree = git(dir, ['rev-parse', 'HEAD^{tree}']);
    mkdirSync(path.join(dir, '.git', 'hook-audit'), { recursive: true });
    writeFileSync(
      path.join(dir, '.git', 'hook-audit', 'pending.json'),
      `{"ts":"t","branch":"work","hookPath":"x","tree":"${headTree}","indexMtime":"0","hooks":["pre-commit"],"allowVerifierWrite":false,"protectedCount":0}\n`,
    );
    assert.equal(runPostCommit(dir).status, 0);
    let real = recordsOf(dir, shaB);
    assert.equal(real.length, 1);
    assert.deepEqual(real[0].hooks, ['pre-commit']);
    assert.equal(real[0].tree, headTree);

    // 清掉 pending 后再次触发：走兜底分支，必须因"已存在"而跳过
    assert.equal(runPostCommit(dir).status, 0);
    real = recordsOf(dir, shaB);
    assert.equal(real.length, 1, '已有真实记录时不得追加兜底条目');
    assert.deepEqual(real[0].hooks, ['pre-commit'], '真实记录的 hooks 不得被删改');
    assert.equal(real[0].tree, headTree, '真实记录的 tree 必须保留');

    // 日志里只应有两个 sha 各一条记录
    assert.equal(readFileSync(logPath(dir), 'utf8').split('\n').filter(Boolean).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2) hook-audit 判定：同 sha 多条记录时任一无空即通过，空壳不得覆盖真实记录', () => {
  const dir = makeRepo();
  try {
    mkdirSync(path.join(dir, 'scripts/gates'), { recursive: true });
    mkdirSync(path.join(dir, 'config/gates'), { recursive: true });
    cpSync(path.join(REPO_ROOT, AUDIT_REL), path.join(dir, AUDIT_REL));
    const base = commitWithoutHooks(dir, 'a.txt', 'a\n', 'chore: init');
    const target = commitWithoutHooks(dir, 'b.txt', 'b\n', 'feat: target');
    // 基线文件留在工作区（不提交）：baseline=init，target 不在豁免内，只能靠日志记录通过
    writeFileSync(
      path.join(dir, 'config/gates/hook-audit-baseline.json'),
      `${JSON.stringify({ schemaVersion: 1, baselineSha: base })}\n`,
    );

    const real = `{"sha":"${target}","ts":"t","branch":"HEAD","hooks":["pre-commit","commit-msg"],"tree":"x","allowVerifierWrite":false,"protectedCount":0}`;
    const shell = `{"sha":"${target}","ts":"t","branch":"HEAD","hooks":[],"note":"no-pre-commit-trace"}`;
    const audit = () => {
      const env = { ...process.env };
      delete env.CI;
      const result = spawnSync(process.execPath, [AUDIT_REL, '--strict'], {
        cwd: dir,
        encoding: 'utf8',
        env,
      });
      return { status: result.status, payload: JSON.parse(result.stdout), stderr: result.stderr };
    };

    for (const [label, content] of [
      ['空壳在前（集成线历史形状）', `${shell}\n${real}`],
      ['空壳在后（旧实现会被覆盖的危险形状）', `${real}\n${shell}`],
    ]) {
      writeFileSync(logPath(dir), `${content}\n`);
      const result = audit();
      assert.equal(result.status, 0, `${label}：strict 必须通过\n${result.stderr}`);
      assert.equal(result.payload.warnings.length, 0, `${label}：不得产生告警`);
      assert.equal(result.payload.recorded, 1);
    }

    // 反向：只有空壳记录时仍然红（放宽仅限"同一 sha 存在真实记录"）
    writeFileSync(logPath(dir), `${shell}\n`);
    const red = audit();
    assert.equal(red.status, 1, '只有空壳记录时必须报红');
    assert.equal(
      red.payload.warnings.find((item) => item.sha === target)?.reason,
      'no-pre-commit-trace',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
