#!/usr/bin/env node
/**
 * 受保护路径（test/ fixtures/ perf/ tests.lock.json + 审计基线与 legacy 清单）的 verifier 票据闸门（作者：Sam / @sam）
 *
 * 治理目标（修复"环境变量即后门"的漏洞）：
 * 1) 各类受保护路径统一走同一道票据校验，不存在任何 env 直接放行的捷径；
 *    ALLOW_VERIFIER_WRITE 仅由钩子写入审计，不再参与放行判定。
 * 2) 票据必须携带 Ed25519 签名；验签公钥只来自仓库信任环 fixtures/gates/verifier-keys.json
 *    （只存公钥），且信任环必须已在 HEAD 中，避免同提交注入自己的公钥。
 * 3) 票据必须已存在于 HEAD 提交历史（`git show HEAD:reports/tickets/<id>.json`），
 *    不接受暂存区自填票据。唯一例外是信任环首次登记（见 isKeyBootstrap）：
 *    HEAD 中信任环不存在或 keys 为空，且本次暂存只含该信任环文件 —— 只能发生一次。
 *    另一处一次性例外是 legacy 清单首次落库（见 isLegacyBootstrap）：HEAD 中无此文件
 *    且受保护暂存只有它；落库后任何增删条目都必须持票据。
 * 4) artifactSha256 覆盖本次暂存的全部受保护路径（含 tests.lock.json），不再只覆盖锁文件。
 *
 * 票据 JSON 字段（扁平标量）：
 *   id / ticketUrl / signedBy / signedAt / keyId / artifactSha256 / signature
 *   - signature：Ed25519 签名（base64，64 字节），签名对象为 canonicalTicket(ticket)：
 *     去掉 signature 字段后按字段名字典序序列化的 UTF-8 JSON。
 *   - artifactSha256：sha256(JSON.stringify({path: sha256(暂存内容) | "deleted"}))，
 *     路径按字典序；path 为本次暂存的受保护路径。
 *
 * 分工：pre-commit 校验暂存内容能找到"某个"有效历史票据；commit-msg 校验
 * `Verifier-Ticket: <id>` 尾注指向同一张票据（git 在 pre-commit 阶段尚未生成本次提交信息）。
 * 任一环节失败即阻断。
 *
 * 用法：
 *   node scripts/gates/verifier-ticket.mjs --staged
 *   node scripts/gates/verifier-ticket.mjs --commit-msg <msgFile>
 *   node scripts/gates/verifier-ticket.mjs --self-test
 */
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.cwd();
const BASE_REFS = ['origin/main', 'main'];
const BASE_FALLBACK = 'fd61e12fa158b3ca0bfef664bd552fde4964a441';
const LOCK = 'tests.lock.json';
const TICKET_DIR = 'reports/tickets';
// 验签公钥信任环：只存公钥；文件本身位于受保护目录，变更需票据
const KEYRING = 'fixtures/gates/verifier-keys.json';
const IMPL_PREFIX = 'impl-';
// 受保护路径：验收物料目录 + 测试锁文件 + 审计基线（与 pre-commit 的判定保持一致）
const PROTECTED_DIRS = ['test/', 'fixtures/', 'perf/'];
// 基线 SHA 与 legacy 清单决定哪些历史提交豁免缺失记录，改它们等于改豁免边界 →
// 必须持票据，防止"前推基线/往清单里塞新提交"洗白
const BASELINE = 'config/gates/hook-audit-baseline.json';
const LEGACY = 'config/gates/hook-audit-legacy.json';

const git = (args, opts = {}) =>
  execFileSync('git', args, {
    cwd: opts.cwd ?? ROOT,
    encoding: opts.binary ? 'buffer' : 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** 是否属于受保护路径 */
export function isProtectedPath(file) {
  return (
    file === LOCK ||
    file === BASELINE ||
    file === LEGACY ||
    PROTECTED_DIRS.some((dir) => file.startsWith(dir))
  );
}

/** 读取 HEAD 中某个仓库相对路径的文本内容；不存在返回 null（历史优先，拒绝工作区/暂存区自填） */
function headText(rel, cwd = ROOT) {
  try {
    return git(['show', `HEAD:${rel}`], { binary: true, cwd }).toString('utf8');
  } catch {
    return null;
  }
}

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
  // 含删除（D）：删除受保护文件同样属于"变更"，必须走票据校验
  return git(['diff', '--cached', '--name-only', '--diff-filter=ACMRD'])
    .trim()
    .split('\n')
    .filter(Boolean);
}

function protectedStaged(files) {
  return files.filter(isProtectedPath).sort();
}

/**
 * 受保护路径的规范化摘要：{path: 内容 sha256 或 "deleted"} 按路径字典序序列化后再取 sha256。
 * 票据的 artifactSha256 必须等于该值，验收方据此把"本次暂存的全部受保护改动"绑定到票据。
 */
export function artifactSha256(paths, cwd = ROOT) {
  const map = {};
  for (const file of [...paths].sort()) {
    try {
      map[file] = sha256(git(['show', `:${file}`], { binary: true, cwd }));
    } catch {
      map[file] = 'deleted';
    }
  }
  return sha256(Buffer.from(JSON.stringify(map), 'utf8'));
}

/** 票据规范化载荷：去掉 signature，按字段名排序（票据只允许扁平标量字段） */
export function canonicalTicket(ticket) {
  const payload = {};
  for (const key of Object.keys(ticket)
    .filter((k) => k !== 'signature')
    .sort()) {
    payload[key] = ticket[key];
  }
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

/** 读取 HEAD 中已登记的票据 id 列表 */
function listHeadTicketIds() {
  try {
    const out = git(['ls-tree', '-r', '--name-only', 'HEAD', TICKET_DIR]).trim();
    if (!out) return [];
    return out
      .split('\n')
      .filter((p) => p.startsWith(`${TICKET_DIR}/`) && p.endsWith('.json'))
      .map((p) => path.posix.basename(p, '.json'));
  } catch {
    return [];
  }
}

/** 从 HEAD 读取信任环；只接受 Ed25519 公钥，非法条目忽略 */
function loadTrustRing() {
  const raw = headText(KEYRING);
  if (raw === null) {
    return { ok: false, keys: new Map(), problems: [`信任环 ${KEYRING} 不在 HEAD 中`] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, keys: new Map(), problems: [`${KEYRING} 不是合法 JSON`] };
  }
  const entries = Array.isArray(parsed.keys) ? parsed.keys : [];
  const keys = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.keyId !== 'string' || typeof entry.publicKeyPem !== 'string')
      continue;
    if (entry.algorithm && entry.algorithm !== 'ed25519') continue;
    try {
      keys.set(entry.keyId, createPublicKey(entry.publicKeyPem));
    } catch {
      // 非法 PEM 忽略，不阻断其他公钥
    }
  }
  return {
    ok: keys.size > 0,
    keys,
    problems: keys.size > 0 ? [] : [`${KEYRING} 中没有可用的 Ed25519 公钥`],
  };
}

/** base64 → 64 字节 Ed25519 签名；格式不合法返回 null */
function decodeSignature(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  return buf.length === 64 ? buf : null;
}

/** 校验单张票据：字段 + 信任环 + Ed25519 签名；票据内容必须来自 HEAD 历史 */
function inspectTicket(id, ring) {
  const file = `${TICKET_DIR}/${id}.json`;
  const raw = headText(file);
  if (raw === null) {
    return {
      ok: false,
      problems: [`票据 ${id} 不在 HEAD 提交历史中（禁止同提交自填票据）`],
      ticket: null,
    };
  }
  let ticket;
  try {
    ticket = JSON.parse(raw);
  } catch {
    return { ok: false, problems: [`票据 ${id} 无法解析`], ticket: null };
  }
  const problems = [];
  if (ticket.id !== id) problems.push('id 与文件名不一致');
  if (typeof ticket.ticketUrl !== 'string' || !/^https?:\/\//.test(ticket.ticketUrl))
    problems.push('ticketUrl 不是可解析 URL');
  if (typeof ticket.signedBy !== 'string' || !ticket.signedBy.trim())
    problems.push('signedBy 为空');
  if (typeof ticket.signedBy === 'string' && ticket.signedBy.startsWith(IMPL_PREFIX))
    problems.push('signedBy 不得为实现方身份');
  if (typeof ticket.signedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(ticket.signedAt))
    problems.push('signedAt 不是 ISO 时间');
  if (typeof ticket.artifactSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(ticket.artifactSha256))
    problems.push('artifactSha256 非 64 位小写十六进制');
  if (typeof ticket.keyId !== 'string' || !ticket.keyId.trim()) problems.push('缺少 keyId');
  const signature = decodeSignature(ticket.signature);
  if (!signature) problems.push('signature 缺失或不是 64 字节 base64 Ed25519 签名');
  if (!ring.ok) problems.push(...ring.problems);
  if (problems.length === 0) {
    const publicKey = ring.keys.get(ticket.keyId);
    if (!publicKey) {
      problems.push(`keyId ${ticket.keyId} 不在信任环 ${KEYRING}`);
    } else if (!verify(null, canonicalTicket(ticket), publicKey, signature)) {
      problems.push('Ed25519 签名校验失败');
    }
  }
  return { ok: problems.length === 0, problems, ticket };
}

/** 锁回退到权威基线：允许去签署（不新增风险，恢复的是基线内容） */
function isLockRevert(paths) {
  if (paths.length !== 1 || paths[0] !== LOCK) return false;
  const stagedSha = stagedLockSha();
  const baseSha = baseLockSha();
  return Boolean(stagedSha && baseSha && stagedSha === baseSha);
}

/**
 * 信任环一次性 bootstrap：HEAD 中信任环不存在或 keys 为空，且本次暂存只含该文件。
 * 这是"信任锚首次落库"的唯一例外，之后信任环变更必须由既有可信公钥签发的票据放行。
 */
function isKeyBootstrap(paths) {
  if (paths.length !== 1 || paths[0] !== KEYRING) return false;
  const raw = headText(KEYRING);
  if (raw === null) return true;
  try {
    const parsed = JSON.parse(raw);
    return !Array.isArray(parsed.keys) || parsed.keys.length === 0;
  } catch {
    return false;
  }
}

/**
 * legacy 清单的一次性 bootstrap：HEAD 中不存在该文件，且本次暂存的受保护路径只有它。
 * 仅用于"清单首次落库"这一次；落库之后任何增删条目都必须持票据。
 */
function isLegacyBootstrap(paths) {
  if (paths.length !== 1 || paths[0] !== LEGACY) return false;
  return headText(LEGACY) === null;
}

/** 暂存内容前置判定：无受保护变更 / 锁回退 / 信任环 bootstrap / legacy 清单首次落库可豁免票据 */
function stagedPrecheck(paths) {
  if (paths.length === 0) return { ok: true, reason: 'no-protected-change' };
  if (isLockRevert(paths)) return { ok: true, reason: 'revert-to-authoritative-lock' };
  if (isKeyBootstrap(paths)) return { ok: true, reason: 'bootstrap-register-verifier-key' };
  if (isLegacyBootstrap(paths)) return { ok: true, reason: 'bootstrap-register-legacy-list' };
  return null;
}

function checkStaged() {
  const staged = stagedFiles();
  const paths = protectedStaged(staged);
  const pre = stagedPrecheck(paths);
  if (pre) return pre;
  const digest = artifactSha256(paths);
  const ring = loadTrustRing();
  const historyProblems = [];
  // 在 HEAD 历史票据中寻找与本次暂存摘要一致的有效票据（不读取暂存区票据）
  for (const id of listHeadTicketIds()) {
    const checked = inspectTicket(id, ring);
    if (checked.ok && checked.ticket.artifactSha256 === digest) {
      return {
        ok: true,
        reason: 'signed-ticket-in-history',
        ticketId: id,
        artifactSha256: digest,
      };
    }
    if (!checked.ok) historyProblems.push(`${id}: ${checked.problems.join('；')}`);
  }
  const stagedTickets = staged.filter((p) => p.startsWith(`${TICKET_DIR}/`) && p.endsWith('.json'));
  return {
    ok: false,
    reason: 'missing-valid-ticket',
    artifactSha256: digest,
    protectedPaths: paths,
    message: [
      '受保护路径（test/ fixtures/ perf/ tests.lock.json config/gates/hook-audit-baseline.json config/gates/hook-audit-legacy.json）变更必须携带验收方票据',
      `artifactSha256=${digest}`,
      `票据须已签名（公钥登记于 ${KEYRING}）且已存在于 HEAD 提交历史`,
      stagedTickets.length
        ? `暂存区新增票据不作为依据（须先进入历史）：${stagedTickets.join(', ')}`
        : '',
      historyProblems.length ? `历史票据校验失败：${historyProblems.join(' | ')}` : '',
      'ALLOW_VERIFIER_WRITE 不再放行，仅写入审计留痕',
    ]
      .filter(Boolean)
      .join('；'),
  };
}

function checkCommitMsg(msgFile) {
  const paths = protectedStaged(stagedFiles());
  const pre = stagedPrecheck(paths);
  if (pre) return pre;
  const digest = artifactSha256(paths);
  const msg = execFileSync('cat', [msgFile], { encoding: 'utf8' });
  const m = msg.match(/^Verifier-Ticket:\s*(\S+)\s*$/m);
  if (!m) {
    return {
      ok: false,
      reason: 'missing-trailer',
      message: '受保护路径变更的提交信息缺少 `Verifier-Ticket: <id>` 尾注',
    };
  }
  const id = m[1];
  const ring = loadTrustRing();
  const checked = inspectTicket(id, ring);
  if (!checked.ok) {
    return {
      ok: false,
      reason: 'invalid-ticket',
      message: `票据 ${id} 无效：${checked.problems.join('；')}`,
    };
  }
  if (checked.ticket.artifactSha256 !== digest) {
    return {
      ok: false,
      reason: 'artifact-mismatch',
      message: `票据 artifactSha256 与暂存受保护路径摘要不一致（期望 ${digest}）`,
    };
  }
  return { ok: true, reason: 'trailer-and-signed-ticket', ticketId: id, artifactSha256: digest };
}

function selfTest() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vt-self-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const cases = [];
  const recordCase = (name, expected, actual) =>
    cases.push({ name, expected, actual, passed: expected === actual });
  const hook = (args, env) => {
    try {
      execFileSync('git', args, {
        cwd: tmp,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: env ?? process.env,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
    }
  };
  const add = (...files) => git(['add', ...files], { cwd: tmp });
  const writeJson = (rel, value) =>
    writeFileSync(path.join(tmp, rel), `${JSON.stringify(value, null, 2)}\n`);
  try {
    git(['init', '-q', '--initial-branch=work'], { cwd: tmp });
    git(['config', 'user.email', 'selftest@example.com'], { cwd: tmp });
    git(['config', 'user.name', 'selftest'], { cwd: tmp });
    mkdirSync(path.join(tmp, 'scripts/gates'), { recursive: true });
    mkdirSync(path.join(tmp, 'scripts/git-hooks'), { recursive: true });
    mkdirSync(path.join(tmp, 'fixtures/gates'), { recursive: true });
    mkdirSync(path.join(tmp, 'reports/tickets'), { recursive: true });
    for (const file of ['gates/verifier-ticket.mjs']) {
      copyFileSync(path.join(ROOT, `scripts/${file}`), path.join(tmp, `scripts/${file}`));
    }
    for (const file of ['pre-commit', 'commit-msg', 'post-commit']) {
      copyFileSync(
        path.join(ROOT, `scripts/git-hooks/${file}`),
        path.join(tmp, `scripts/git-hooks/${file}`),
      );
    }
    execFileSync('chmod', [
      '+x',
      path.join(tmp, 'scripts/git-hooks/pre-commit'),
      path.join(tmp, 'scripts/git-hooks/commit-msg'),
      path.join(tmp, 'scripts/git-hooks/post-commit'),
    ]);
    git(['config', 'core.hooksPath', 'scripts/git-hooks'], { cwd: tmp });

    // 基线：空锁 + 空信任环 + 空票据目录（hooks 关闭提交，避免 bootstrap 之前被自我阻断）
    writeJson(LOCK, {});
    writeJson(KEYRING, { schemaVersion: 1, keys: [] });
    writeFileSync(path.join(tmp, `${TICKET_DIR}/.gitkeep`), '');
    add('.');
    if (!hook(['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'chore: base']).ok)
      throw new Error('自测基线提交失败');

    // 用例 A：信任环首次登记（HEAD 中 keys 为空）→ 一次性 bootstrap 放行
    writeJson(KEYRING, {
      schemaVersion: 1,
      keys: [{ keyId: 'selftest-key', algorithm: 'ed25519', publicKeyPem }],
    });
    add(KEYRING);
    const bootstrap = hook(['commit', '-m', 'chore(gov): bootstrap verifier key']);
    recordCase('bootstrap-key-allowed', true, bootstrap.ok);

    const ticketFor = (id, digest, signature) => ({
      id,
      ticketUrl: `https://example.com/tickets/${id}`,
      signedBy: 'verifier:selftest',
      signedAt: new Date().toISOString(),
      keyId: 'selftest-key',
      artifactSha256: digest,
      signature,
    });

    // 用例 B：无票据改夹具 → 拒绝
    writeFileSync(path.join(tmp, 'fixtures/a.json'), '{"a":1}\n');
    add('fixtures/a.json');
    recordCase('no-ticket-rejected', false, hook(['commit', '-m', 'test: change fixture']).ok);
    hook(['reset', '-q', '--hard', 'HEAD']);
    rmSync(path.join(tmp, 'fixtures/a.json'), { force: true });

    // 用例 C：签名合法但票据必须先在历史中登记 → 放行
    writeFileSync(path.join(tmp, 'fixtures/a.json'), '{"a":2}\n');
    add('fixtures/a.json');
    const digest = artifactSha256(['fixtures/a.json'], tmp);
    git(['reset', '-q', '--', 'fixtures/a.json'], { cwd: tmp });
    const signed = ticketFor('T-SELFTEST-001', digest);
    signed.signature = sign(null, canonicalTicket(signed), privateKey).toString('base64');
    writeJson(`${TICKET_DIR}/T-SELFTEST-001.json`, signed);
    add(`${TICKET_DIR}/T-SELFTEST-001.json`);
    const ticketCommit = hook(['commit', '-m', 'chore(ticket): register selftest ticket']);
    recordCase('register-ticket-allowed', true, ticketCommit.ok);
    add('fixtures/a.json');
    const signedCommit = hook([
      'commit',
      '-m',
      'test: change fixture with ticket',
      '-m',
      'Verifier-Ticket: T-SELFTEST-001',
    ]);
    recordCase('signed-ticket-in-history-allowed', true, signedCommit.ok);

    // 用例 D：只设 ALLOW_VERIFIER_WRITE=1、无票据 → 仍拒绝（env 不再是后门）
    mkdirSync(path.join(tmp, 'perf'), { recursive: true });
    writeFileSync(path.join(tmp, 'perf/b.txt'), 'perf\n');
    add('perf/b.txt');
    const envOnly = hook(['commit', '-m', 'perf: change perf asset'], {
      ...process.env,
      ALLOW_VERIFIER_WRITE: '1',
    });
    recordCase('env-only-rejected', false, envOnly.ok);

    const ok = cases.every((item) => item.passed);
    console.log(JSON.stringify({ ok, mode: 'self-test', cases }, null, 2));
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

// 仅在被直接执行时跑 CLI；被测试 import 时只导出纯函数（canonicalTicket / artifactSha256）
const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry === fileURLToPath(import.meta.url)) process.exit(main());
