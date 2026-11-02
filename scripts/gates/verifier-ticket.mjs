#!/usr/bin/env node
/**
 * tests.lock 变更的 verifier 票据闸门（结构性防复发，作者：Sam / @sam）
 *
 * 规则（spec/33 §6.2.5）：
 * 1) 提交未变更 tests.lock.json → 直接放行。
 * 2) 变更后的锁与权威基线（origin/main，回退到 PR 基线 commit）完全一致 → 放行（去签署/回退例外）。
 * 3) 其余任何变更（含只调整空白/格式）必须同时满足：
 *    - 暂存区存在 reports/tickets/<id>.json，含 ticketUrl、signedBy、signedAt、artifactSha256；
 *    - artifactSha256 == 暂存锁文件 sha256，且 signedBy 不是实现方身份；
 *    - 提交信息含 `Verifier-Ticket: <id>` 尾注，且 id 与票据文件对应。
 *
 * 分工：pre-commit 校验暂存票据与哈希；commit-msg 校验尾注（git 在 pre-commit 阶段
 * 尚未生成本次提交信息，见 scripts/git-hooks/commit-msg 顶部说明）。任一环节失败即阻断。
 *
 * 用法：
 *   node scripts/gates/verifier-ticket.mjs --staged
 *   node scripts/gates/verifier-ticket.mjs --commit-msg <msgFile>
 *   node scripts/gates/verifier-ticket.mjs --self-test
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const BASE_REFS = ['origin/main', 'main'];
const BASE_FALLBACK = 'fd61e12fa158b3ca0bfef664bd552fde4964a441';
const LOCK = 'tests.lock.json';
const TICKET_DIR = 'reports/tickets';
const IMPL_PREFIX = 'impl-';

const git = (args, opts = {}) =>
  execFileSync('git', args, {
    cwd: opts.cwd ?? ROOT,
    encoding: opts.binary ? 'buffer' : 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function baseLockSha() {
  for (const ref of BASE_REFS) {
    try {
      return sha256(git(['show', `${ref}:${LOCK}`], { binary: true }));
    } catch {
      /* 该 ref 不存在，尝试下一个 */
    }
  }
  try {
    return sha256(git(['show', `${BASE_FALLBACK}:${LOCK}`], { binary: true }));
  } catch {
    return null;
  }
}

function stagedLockSha() {
  try {
    return sha256(git(['show', `:${LOCK}`], { binary: true }));
  } catch {
    return null; // 锁被删除：按变更处理
  }
}

function stagedFiles() {
  // 含删除（D）：删除锁文件同样属于"变更锁"，必须走票据校验
  return git(['diff', '--cached', '--name-only', '--diff-filter=ACMRD'])
    .trim()
    .split('\n')
    .filter(Boolean);
}

function ticketById(id) {
  const file = `${TICKET_DIR}/${id}.json`;
  try {
    // 必须读暂存区（`git show :<path>`）；`git show <path>` 会把裸路径当成 revision，返回空内容
    const raw = git(['show', `:${file}`], { binary: true });
    const t = JSON.parse(raw.toString('utf8'));
    const problems = [];
    if (t.id !== id) problems.push('id 与文件名不一致');
    if (typeof t.ticketUrl !== 'string' || !/^https?:\/\//.test(t.ticketUrl))
      problems.push('ticketUrl 不是可解析 URL');
    if (typeof t.signedBy !== 'string' || !t.signedBy.trim()) problems.push('signedBy 为空');
    if (typeof t.signedBy === 'string' && t.signedBy.startsWith(IMPL_PREFIX))
      problems.push('signedBy 不得为实现方身份');
    if (typeof t.signedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(t.signedAt))
      problems.push('signedAt 不是 ISO 时间');
    if (typeof t.artifactSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(t.artifactSha256))
      problems.push('artifactSha256 非 64 位小写十六进制');
    return { ok: problems.length === 0, problems, ticket: t };
  } catch {
    return { ok: false, problems: ['票据文件不存在或无法解析'], ticket: null };
  }
}

function checkStaged() {
  const staged = stagedFiles();
  if (!staged.includes(LOCK)) return { ok: true, reason: 'no-lock-change' };
  const stagedSha = stagedLockSha();
  const baseSha = baseLockSha();
  if (baseSha && stagedSha === baseSha) return { ok: true, reason: 'revert-to-authoritative-lock' };
  const tickets = staged.filter((p) => p.startsWith(`${TICKET_DIR}/`) && p.endsWith('.json'));
  for (const p of tickets) {
    const id = path.basename(p, '.json');
    const checked = ticketById(id);
    if (checked.ok && checked.ticket.artifactSha256 === stagedSha) {
      return { ok: true, reason: 'staged-ticket', ticketId: id };
    }
  }
  return {
    ok: false,
    reason: 'missing-or-invalid-ticket',
    message: `tests.lock.json 变更必须携带 ${TICKET_DIR}/<id>.json（ticketUrl/signedBy/signedAt/artifactSha256=${stagedSha}）`,
  };
}

function checkCommitMsg(msgFile) {
  let indexSha = null;
  try {
    indexSha = sha256(git(['show', `:${LOCK}`], { binary: true }));
  } catch {
    indexSha = null;
  }
  let headSha = null;
  try {
    headSha = sha256(git(['show', `HEAD:${LOCK}`], { binary: true }));
  } catch {
    headSha = null;
  }
  const stagedFilesList = stagedFiles();
  const lockStaged = stagedFilesList.includes(LOCK) || indexSha !== headSha;
  if (!lockStaged) return { ok: true, reason: 'no-lock-change' };
  const baseSha = baseLockSha();
  if (baseSha && indexSha === baseSha) return { ok: true, reason: 'revert-to-authoritative-lock' };

  const msg = execFileSync('cat', [msgFile], { encoding: 'utf8' });
  const m = msg.match(/^Verifier-Ticket:\s*(\S+)\s*$/m);
  if (!m) {
    return {
      ok: false,
      reason: 'missing-trailer',
      message: '提交信息缺少 `Verifier-Ticket: <id>` 尾注',
    };
  }
  const id = m[1];
  const checked = ticketById(id);
  if (!checked.ok) {
    return {
      ok: false,
      reason: 'invalid-ticket',
      message: `票据 ${id} 无效：${checked.problems.join('；')}`,
    };
  }
  if (checked.ticket.artifactSha256 !== indexSha) {
    return {
      ok: false,
      reason: 'artifact-mismatch',
      message: `票据 artifactSha256 与暂存 tests.lock.json 不一致`,
    };
  }
  return { ok: true, reason: 'trailer-and-ticket', ticketId: id };
}

function selfTest() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vt-self-'));
  const hook = (cwd, args) => {
    try {
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return { ok: true };
    } catch (err) {
      return { ok: false, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
    }
  };
  const cases = [];
  const runCase = (name, fn) => {
    const r = fn();
    cases.push({ name, expected: r.expected, actual: r.actual, passed: r.expected === r.actual });
  };
  try {
    git(['init', '-q', '--initial-branch=work'], { cwd: tmp });
    git(['config', 'user.email', 'selftest@example.com'], { cwd: tmp });
    git(['config', 'user.name', 'selftest'], { cwd: tmp });
    mkdirSync(path.join(tmp, 'scripts/gates'), { recursive: true });
    mkdirSync(path.join(tmp, 'scripts/git-hooks'), { recursive: true });
    copyFileSync(
      path.join(ROOT, 'scripts/gates/verifier-ticket.mjs'),
      path.join(tmp, 'scripts/gates/verifier-ticket.mjs'),
    );
    copyFileSync(
      path.join(ROOT, 'scripts/git-hooks/pre-commit'),
      path.join(tmp, 'scripts/git-hooks/pre-commit'),
    );
    copyFileSync(
      path.join(ROOT, 'scripts/git-hooks/commit-msg'),
      path.join(tmp, 'scripts/git-hooks/commit-msg'),
    );
    execFileSync('chmod', [
      '+x',
      path.join(tmp, 'scripts/git-hooks/pre-commit'),
      path.join(tmp, 'scripts/git-hooks/commit-msg'),
    ]);
    git(['config', 'core.hooksPath', 'scripts/git-hooks'], { cwd: tmp });

    const baseLock = { 'test/a.test.ts': 'a'.repeat(64), 'test/b.test.ts': 'b'.repeat(64) };
    writeFileSync(path.join(tmp, LOCK), `${JSON.stringify(baseLock, null, 2)}\n`);
    mkdirSync(path.join(tmp, TICKET_DIR), { recursive: true });
    writeFileSync(path.join(tmp, TICKET_DIR, '.gitkeep'), '');
    git(['add', '.'], { cwd: tmp });
    // 基线提交自身尚无权威 ref，脚手架阶段临时置空 core.hooksPath（自测用例 1-4 才启用钩子）
    const init = hook(tmp, ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'chore: base lock']);
    if (!init.ok) throw new Error(`自测基线提交失败：${init.out}`);
    const baseCommit = git(['rev-parse', 'HEAD'], { cwd: tmp }).trim();
    git(['update-ref', 'refs/remotes/origin/main', baseCommit], { cwd: tmp });

    const writeLock = (obj) =>
      writeFileSync(path.join(tmp, LOCK), `${JSON.stringify(obj, null, 2)}\n`);
    const commit = (m1, m2) => hook(tmp, ['commit', '-m', m1].concat(m2 ? ['-m', m2] : []));

    // 用例 1：无票据改锁 → 拒绝
    runCase('no-ticket-rejected', () => {
      writeLock({ ...baseLock, 'test/c.test.ts': 'c'.repeat(64) });
      git(['add', LOCK], { cwd: tmp });
      const r = commit('chore: sign lock');
      return { expected: 'reject', actual: r.ok ? 'allow' : 'reject' };
    });
    git(['reset', '-q', '--hard', 'HEAD'], { cwd: tmp });

    // 用例 2：只改格式/空白（无语义变化）→ 同样拒绝
    runCase('whitespace-only-rejected', () => {
      writeFileSync(path.join(tmp, LOCK), `${JSON.stringify(baseLock, null, 4)}\n`);
      git(['add', LOCK], { cwd: tmp });
      const r = commit('chore: reformat lock');
      return { expected: 'reject', actual: r.ok ? 'allow' : 'reject' };
    });
    git(['reset', '-q', '--hard', 'HEAD'], { cwd: tmp });

    // 用例 3：带临时票据 + 尾注 → 放行
    runCase('ticket-allowed', () => {
      const next = { ...baseLock, 'test/d.test.ts': 'd'.repeat(64) };
      writeLock(next);
      const target = path.join(tmp, LOCK);
      const sha = sha256(execFileSync('cat', [target]));
      const id = 'T-SELFTEST-001';
      writeFileSync(
        path.join(tmp, TICKET_DIR, `${id}.json`),
        `${JSON.stringify(
          {
            id,
            ticketUrl: 'https://example.com/tickets/T-SELFTEST-001',
            signedBy: 'verifier:acceptance-agent',
            signedAt: new Date().toISOString(),
            artifactSha256: sha,
          },
          null,
          2,
        )}\n`,
      );
      git(['add', LOCK, `${TICKET_DIR}/${id}.json`], { cwd: tmp });
      const r = commit('chore: sign lock with ticket', `Verifier-Ticket: ${id}`);
      return { expected: 'allow', actual: r.ok ? 'allow' : 'reject' };
    });

    // 用例 4：回退到权威基线（去签署）→ 放行
    runCase('revert-to-base-allowed', () => {
      writeFileSync(
        path.join(tmp, LOCK),
        git(['show', 'origin/main:tests.lock.json'], { cwd: tmp }),
      );
      git(['add', LOCK], { cwd: tmp });
      const r = commit('revert: restore authoritative lock');
      return { expected: 'allow', actual: r.ok ? 'allow' : 'reject' };
    });

    const ok = cases.every((c) => c.passed);
    const result = { ok, mode: 'self-test', cases };
    console.log(JSON.stringify(result, null, 2));
    return ok ? 0 : 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) return selfTest();
  if (args.includes('--staged')) {
    const r = checkStaged();
    console.log(JSON.stringify({ mode: 'staged', ...r }));
    return r.ok ? 0 : 1;
  }
  const msgIdx = args.indexOf('--commit-msg');
  if (msgIdx >= 0 && args[msgIdx + 1]) {
    const r = checkCommitMsg(args[msgIdx + 1]);
    console.log(JSON.stringify({ mode: 'commit-msg', ...r }));
    return r.ok ? 0 : 1;
  }
  console.error('用法：--staged | --commit-msg <file> | --self-test');
  return 2;
}

process.exit(main());
