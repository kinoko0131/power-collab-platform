/**
 * 受保护路径票据闸门的自动化验收（作者：Sam / @sam）
 *
 * 覆盖 6 类场景：
 * 1) 暂存 fixtures/** 且无票据 → 提交被拒；
 * 2) 同一提交里自填票据（未进入历史）→ 被拒；
 * 3) 签名非法 / 公钥不在信任环 → 被拒；
 * 4) 合法签名 + 票据已在历史 → 放行；
 * 5) 只设 ALLOW_VERIFIER_WRITE=1、无票据 → 仍被拒（证明 env 不再是后门）；
 * 6) hook-audit 能报出 env 使用记录（allow-verifier-write-used）。
 *
 * 所有用例都在系统临时目录内建独立仓库，不触碰真实仓库与 tests.lock.json。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { artifactSha256, canonicalTicket } from '../verifier-ticket.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const RING = 'fixtures/gates/verifier-keys.json';

function run(cwd, args, env) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: env ?? process.env });
  return {
    ok: result.status === 0,
    status: result.status,
    out: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

/** 建临时仓库：复制被测脚本与钩子，基线提交关闭钩子（bootstrap 之前不自我阻断） */
function createRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gov-ticket-'));
  run(dir, ['init', '-q', '--initial-branch=work']);
  run(dir, ['config', 'user.email', 'ticket@example.com']);
  run(dir, ['config', 'user.name', 'ticket-test']);
  mkdirSync(path.join(dir, 'scripts/gates'), { recursive: true });
  mkdirSync(path.join(dir, 'scripts/git-hooks'), { recursive: true });
  mkdirSync(path.join(dir, 'fixtures/gates'), { recursive: true });
  mkdirSync(path.join(dir, 'reports/tickets'), { recursive: true });
  for (const file of ['verifier-ticket.mjs', 'hook-audit.mjs']) {
    cpSync(path.join(REPO_ROOT, `scripts/gates/${file}`), path.join(dir, `scripts/gates/${file}`));
  }
  for (const hook of ['pre-commit', 'commit-msg', 'post-commit']) {
    cpSync(
      path.join(REPO_ROOT, `scripts/git-hooks/${hook}`),
      path.join(dir, `scripts/git-hooks/${hook}`),
    );
  }
  execFileSync('chmod', [
    '+x',
    path.join(dir, 'scripts/git-hooks/pre-commit'),
    path.join(dir, 'scripts/git-hooks/commit-msg'),
  ]);
  run(dir, ['config', 'core.hooksPath', 'scripts/git-hooks']);
  writeFileSync(path.join(dir, 'tests.lock.json'), '{}\n');
  writeFileSync(
    path.join(dir, RING),
    `${JSON.stringify({ schemaVersion: 1, keys: [] }, null, 2)}\n`,
  );
  writeFileSync(path.join(dir, 'reports/tickets/.gitkeep'), '');
  run(dir, ['add', '.']);
  const baseline = run(dir, ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'chore: baseline']);
  assert.equal(baseline.ok, true, baseline.out);
  return dir;
}

function newKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** 通过唯一一次 bootstrap 例外，把公钥登记进信任环（该提交只暂存信任环文件） */
function registerKey(dir, keyId, publicKeyPem) {
  writeFileSync(
    path.join(dir, RING),
    `${JSON.stringify(
      { schemaVersion: 1, keys: [{ keyId, algorithm: 'ed25519', publicKeyPem }] },
      null,
      2,
    )}\n`,
  );
  run(dir, ['add', RING]);
  const result = run(dir, ['commit', '-m', 'chore(gov): register verifier key']);
  assert.equal(result.ok, true, result.out);
}

function stageProtected(dir, rel, content) {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), content);
  run(dir, ['add', rel]);
}

function commit(dir, subject, trailer, env) {
  const args = ['commit', '-m', subject];
  if (trailer) args.push('-m', `Verifier-Ticket: ${trailer}`);
  return run(dir, args, env);
}

/** 构造票据：canonicalTicket 去掉 signature 后按字段名排序，与校验器保持同一口径 */
function makeTicket(id, digest, privateKey, keyId) {
  const base = {
    id,
    ticketUrl: `https://example.com/tickets/${id}`,
    signedBy: 'verifier:acceptance',
    signedAt: new Date().toISOString(),
    keyId,
    artifactSha256: digest,
  };
  return { ...base, signature: sign(null, canonicalTicket(base), privateKey).toString('base64') };
}

function commitTicket(dir, ticket) {
  writeFileSync(
    path.join(dir, `reports/tickets/${ticket.id}.json`),
    `${JSON.stringify(ticket, null, 2)}\n`,
  );
  run(dir, ['add', `reports/tickets/${ticket.id}.json`]);
  return run(dir, ['commit', '-m', `chore(ticket): register ${ticket.id}`]);
}

/** 先暂存受保护文件求摘要，再撤出暂存（票据必须先单独进入历史） */
function digestFor(dir, rel, content) {
  stageProtected(dir, rel, content);
  const digest = artifactSha256([rel], dir);
  run(dir, ['reset', '-q', '--', rel]);
  rmSync(path.join(dir, rel), { force: true });
  return digest;
}

const ENV_ONLY = { ...process.env, ALLOW_VERIFIER_WRITE: '1' };

test('1) 暂存 fixtures/** 无票据 → 提交被拒', () => {
  const dir = createRepo();
  try {
    stageProtected(dir, 'fixtures/agent/case.json', '{"v":1}\n');
    const result = commit(dir, 'test: change fixture without ticket');
    assert.equal(result.ok, false);
    assert.match(result.out, /受保护路径/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('2) 同提交自填票据（未进入历史）→ 被拒', () => {
  const dir = createRepo();
  try {
    const { privateKey, publicKeyPem } = newKeyPair();
    registerKey(dir, 'test-key', publicKeyPem);
    stageProtected(dir, 'fixtures/agent/case.json', '{"v":2}\n');
    const digest = artifactSha256(['fixtures/agent/case.json'], dir);
    const ticket = makeTicket('T-SELF-1', digest, privateKey, 'test-key');
    writeFileSync(
      path.join(dir, 'reports/tickets/T-SELF-1.json'),
      `${JSON.stringify(ticket, null, 2)}\n`,
    );
    run(dir, ['add', 'reports/tickets/T-SELF-1.json']);
    const result = commit(dir, 'test: self-filled ticket', 'T-SELF-1');
    assert.equal(result.ok, false);
    assert.match(result.out, /暂存区新增票据不作为依据/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3a) 票据签名非法 → 被拒', () => {
  const dir = createRepo();
  try {
    const { publicKeyPem } = newKeyPair();
    registerKey(dir, 'test-key', publicKeyPem);
    const digest = digestFor(dir, 'fixtures/agent/case.json', '{"v":3}\n');
    const ticket = makeTicket(
      'T-BAD-SIG',
      digest,
      generateKeyPairSync('ed25519').privateKey,
      'test-key',
    );
    // 结构合法（64 字节 base64）但签名内容与信任环公钥无关
    ticket.signature = Buffer.alloc(64, 7).toString('base64');
    assert.equal(commitTicket(dir, ticket).ok, true);
    stageProtected(dir, 'fixtures/agent/case.json', '{"v":3}\n');
    const result = commit(dir, 'test: bad signature', 'T-BAD-SIG');
    assert.equal(result.ok, false);
    assert.match(result.out, /Ed25519 签名校验失败/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3b) 公钥不在信任环 → 被拒', () => {
  const dir = createRepo();
  try {
    const { publicKeyPem } = newKeyPair();
    registerKey(dir, 'test-key', publicKeyPem);
    const digest = digestFor(dir, 'fixtures/agent/case.json', '{"v":4}\n');
    const rogue = generateKeyPairSync('ed25519');
    const ticket = makeTicket('T-ROGUE-KEY', digest, rogue.privateKey, 'rogue-key');
    assert.equal(commitTicket(dir, ticket).ok, true);
    stageProtected(dir, 'fixtures/agent/case.json', '{"v":4}\n');
    const result = commit(dir, 'test: rogue key', 'T-ROGUE-KEY');
    assert.equal(result.ok, false);
    assert.match(result.out, /不在信任环/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('4) 合法签名票据 + 已在历史 → 放行', () => {
  const dir = createRepo();
  try {
    const { privateKey, publicKeyPem } = newKeyPair();
    registerKey(dir, 'test-key', publicKeyPem);
    const digest = digestFor(dir, 'fixtures/agent/case.json', '{"v":5}\n');
    const ticket = makeTicket('T-GOOD', digest, privateKey, 'test-key');
    assert.equal(commitTicket(dir, ticket).ok, true);
    stageProtected(dir, 'fixtures/agent/case.json', '{"v":5}\n');
    const result = commit(dir, 'test: approved fixture change', 'T-GOOD');
    assert.equal(result.ok, true, result.out);
    const shown = execFileSync('git', ['show', 'HEAD:fixtures/agent/case.json'], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(shown, '{"v":5}\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('5) 仅设 ALLOW_VERIFIER_WRITE=1、无票据 → 仍被拒', () => {
  const dir = createRepo();
  try {
    stageProtected(dir, 'fixtures/agent/case.json', '{"v":6}\n');
    const result = commit(dir, 'test: env bypass attempt', undefined, ENV_ONLY);
    assert.equal(result.ok, false);
    assert.match(result.out, /不再是放行条件/);
    assert.match(result.out, /缺少有效 verifier 票据/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('6) hook-audit 能报出 env 使用记录', () => {
  const dir = createRepo();
  try {
    const { privateKey, publicKeyPem } = newKeyPair();
    registerKey(dir, 'test-key', publicKeyPem);
    const digest = digestFor(dir, 'fixtures/agent/case.json', '{"v":7}\n');
    assert.equal(commitTicket(dir, makeTicket('T-ENV', digest, privateKey, 'test-key')).ok, true);
    stageProtected(dir, 'fixtures/agent/case.json', '{"v":7}\n');
    const result = commit(dir, 'test: approved with env trace', 'T-ENV', ENV_ONLY);
    assert.equal(result.ok, true, result.out);

    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const log = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
    const record = readFileSync(path.join(log, 'hook-audit.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((item) => item.sha === sha);
    assert.equal(record.allowVerifierWrite, true);
    assert.equal(record.protectedCount, 1);

    const audit = spawnSync(process.execPath, ['scripts/gates/hook-audit.mjs', '--strict'], {
      cwd: dir,
      encoding: 'utf8',
    });
    const payload = JSON.parse(audit.stdout);
    const warnings = payload.warnings.filter((item) => item.sha === sha);
    assert.ok(warnings.some((item) => item.reason === 'allow-verifier-write-used'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('7) 信任环已有公钥后再改信任环 → 无票据被拒（bootstrap 只能发生一次）', () => {
  const dir = createRepo();
  try {
    const { publicKeyPem } = newKeyPair();
    registerKey(dir, 'test-key', publicKeyPem);
    const extra = newKeyPair();
    writeFileSync(
      path.join(dir, RING),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          keys: [
            { keyId: 'test-key', algorithm: 'ed25519', publicKeyPem },
            { keyId: 'extra-key', algorithm: 'ed25519', publicKeyPem: extra.publicKeyPem },
          ],
        },
        null,
        2,
      )}\n`,
    );
    run(dir, ['add', RING]);
    const result = commit(dir, 'chore(gov): append second verifier key');
    assert.equal(result.ok, false);
    assert.match(result.out, /缺少有效 verifier 票据/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
