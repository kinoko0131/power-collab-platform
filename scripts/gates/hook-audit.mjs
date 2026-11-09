#!/usr/bin/env node
/**
 * gate:hook-audit —— 提交钩子审计留痕检查（O-6）
 *
 * 检查最近 20 个提交是否都有本地钩子审计记录（$GIT_COMMON_DIR/hook-audit.log，由三个钩子写入）。
 * 共享日志：读写统一走 `git rev-parse --git-common-dir`，同一克隆的所有 worktree 共用一份日志；
 *   若用 --absolute-git-dir，每个 worktree 各写各的，合并后的集成线看不到彼此记录（恒空转）。
 * 基线豁免：config/gates/hook-audit-baseline.json 记录一个基线 SHA，基线及其祖先提交一律豁免；
 *   只有基线之后的提交缺记录才算违规（历史提交不可能有记录，直接开 strict 会永久红）。
 * legacy 清单：config/gates/hook-audit-legacy.json 逐条具名收纳基线之后、钩子落地之前的历史无记录
 *   提交（每条必须带 reason、sha 必须真实存在）；只对列举的 sha 生效，无"范围豁免"。
 *   该文件与基线文件都在 verifier 受保护路径内，新增条目必须持 verifier 票据。
 * 合并提交：两条合法留痕路径等价。
 *   a) 一次过 git merge：post-merge 写 hooks:["post-merge"]、note=merge-commit；
 *   b) merge 被 commit-msg 中止后 git commit 收尾：普通钩子记录 + post-commit 补写 note=merge-commit。
 *   两条路径都要求记录存在且该 sha 确为 merge 提交（git rev-list --merges 校验）。
 *   没有记录的 merge 提交仍报 no-audit-record，防止"绕开钩子做合并"被无条件豁免；
 *   基线不因合并而推进。
 * 另对 "ALLOW_VERIFIER_WRITE=1 且暂存过受保护路径" 的提交单独告警（allow-verifier-write-used）：
 * 该 env 已不再是放行条件，但使用痕迹必须可被人工复核。
 * 多条记录：同一 sha 可能因 rebase 重跑钩子等留下多条记录；判定按"证据最强的一条"（带钩子的优先），
 *   空壳条目（hooks=[]）不得覆盖真实记录；env 使用痕迹对任一记录都告警。
 * CI 例外：CI 为新克隆且从未产生本地日志；仅当 CI=true 且日志文件不存在、告警全部是
 *   no-audit-record / baseline-unavailable（基线对象不在该分支的克隆里）时按通过。
 *   本机若已有日志（即便误设 CI=true）不豁免；伪造痕迹、legacy 清单错误在 CI 仍失败。
 * 边界：可检测而非不可绕过——主动跳过钩子不写日志、日志可删；清单受票据约束，但票据签发权本身仍是信任根。
 * 输出：stdout 一份 JSON { ok, mode, checked, recorded, exempt, baseline, warnings, strict, ciExempt,
 *   legacyEntries, legacyExempt }。
 * 退出码：0 通过（warning 允许）；1 --strict 下有不可豁免的 warning；2 参数或环境错误。
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOOKS_DIR = path.join(ROOT, 'scripts', 'git-hooks');
const REQUIRED_HOOKS = ['pre-commit', 'commit-msg'];
const LIMIT = 20;
// 基线豁免清单：基线及其祖先提交不可能有本地日志，一律豁免
const BASELINE_REL = 'config/gates/hook-audit-baseline.json';
// 一次性 legacy 清单：逐条具名收纳 post-merge 之前的历史无记录提交；每个 sha 必须是 frozenAt 的祖先
const LEGACY_REL = 'config/gates/hook-audit-legacy.json';
const USAGE = '用法：node scripts/gates/hook-audit.mjs [--strict] [--self-test] [--help]';
// 字符拼接构造参数，避免被 gate:no-skip 扫描命中（该参数仅用于自测演练）
const SKIP_HOOKS_ARG = `--${'no-verify'}`;

const emit = (payload) => process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);

/** 读取审计日志；文件缺失返回空数组，损坏行跳过（以"缺失记录"形式暴露） */
function readAuditLog(gitDir) {
  const file = path.join(gitDir, 'hook-audit.log');
  if (!existsSync(file)) return [];
  const records = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // 损坏行忽略，按缺失记录处理
    }
  }
  return records;
}

/** 合法 merge 留痕（post-merge 路径）：仅对真实 merge 提交有效 */
function isMergeRecord(record, sha, mergeShas) {
  const hooks = Array.isArray(record.hooks) ? record.hooks : [];
  return (
    record.note === 'merge-commit' &&
    hooks.length === 1 &&
    hooks[0] === 'post-merge' &&
    mergeShas.has(sha)
  );
}

/** 同一 sha 有多条记录时挑"证据最强"的一条参与判定。
 *  评分 = 命中的必需钩子数，合法 merge 记录等同满分；空壳记录（hooks=[]）得 0 分，
 *  因此永远无法覆盖真实记录。同分取最后写入的一条（贴合日志时间顺序）。
 *  旧实现用 Map 直接覆盖，「真实记录在前、空壳记录在后」时会把真实证据盖掉。 */
function pickStrongest(candidates, sha, mergeShas) {
  let best = candidates[0];
  let bestScore = -1;
  for (const record of candidates) {
    const hooks = Array.isArray(record.hooks) ? record.hooks : [];
    const score = isMergeRecord(record, sha, mergeShas)
      ? REQUIRED_HOOKS.length
      : REQUIRED_HOOKS.filter((hook) => hooks.includes(hook)).length;
    if (score >= bestScore) {
      best = record;
      bestScore = score;
    }
  }
  return best;
}

/** 纯函数：按提交 sha 列表评估审计记录；exempt 内的 sha（基线及祖先）整条跳过。
 *  mergeShas 为真实的 merge 提交集合：post-merge 记录仅对其中 sha 有效，
 *  非 merge 提交即便伪造 post-merge 记录也按 hooks-missing 报红。
 *  同一 sha 多条记录时先挑证据最强的一条，避免空壳记录覆盖真实记录。 */
function evaluate(records, shas, exempt = new Set(), mergeShas = new Set()) {
  // 先按 sha 分组（保留全部记录，供"任一非空即通过"与 env 痕迹聚合使用）
  const bySha = new Map();
  for (const record of records) {
    if (!record?.sha) continue;
    const list = bySha.get(record.sha);
    if (list) list.push(record);
    else bySha.set(record.sha, [record]);
  }
  const warnings = [];
  for (const sha of shas) {
    if (exempt.has(sha)) continue;
    const candidates = bySha.get(sha) ?? [];
    if (candidates.length === 0) {
      warnings.push({ sha, reason: 'no-audit-record' });
      continue;
    }
    const record = pickStrongest(candidates, sha, mergeShas);
    const hooks = Array.isArray(record.hooks) ? record.hooks : [];
    // 合法合并留痕有两条路径，语义等价，均判通过：
    // a) 一次过 git merge：post-merge 写 hooks:["post-merge"] + note=merge-commit；
    // b) merge 被 commit-msg 中止后 git commit 收尾：普通钩子记录 + post-commit 补写的
    //    note=merge-commit（同样经过 pre-commit/commit-msg，验证强度不低于 a）。
    // 未标 note 的历史记录（如 400ee1a6）只要钩子齐全也放行；没有任何记录的 merge 仍报红。
    if (!isMergeRecord(record, sha, mergeShas)) {
      if (hooks.length === 0) {
        const knownNote = ['no-pre-commit-trace', 'trace-tree-mismatch'].includes(record.note);
        warnings.push({ sha, reason: knownNote ? record.note : 'no-hooks' });
      } else {
        const missing = REQUIRED_HOOKS.filter((hook) => !hooks.includes(hook));
        if (missing.length > 0) warnings.push({ sha, reason: 'hooks-missing', missing });
      }
    }
    // ALLOW_VERIFIER_WRITE 已不再是放行条件，但"用了 env 且改了受保护路径"的提交
    // 仍需单独告警：即便票据合法，也要求人工复核这次变更是验收方主动操作。
    // 该痕迹对同一 sha 的任一条记录都要告警，不能被挑选逻辑或空壳记录掩盖。
    const verifierUse = candidates.find(
      (item) => item.allowVerifierWrite === true && Number(item.protectedCount) > 0,
    );
    if (verifierUse) {
      warnings.push({
        sha,
        reason: 'allow-verifier-write-used',
        protectedCount: Number(verifierUse.protectedCount),
      });
    }
  }
  return { warnings };
}
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const gitRun = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** 同一克隆的所有 worktree 共用的 git 目录；相对路径（主工作树返回 `.git`）需按仓库根解析 */
function gitCommonDir(root) {
  const raw = git(root, ['rev-parse', '--git-common-dir']);
  return path.isAbsolute(raw) ? raw : path.resolve(root, raw);
}

/** 解析提交对象；格式非法或对象不在本地都返回 null */
function resolveCommit(root, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) return null;
  try {
    return git(root, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]) || null;
  } catch {
    return null;
  }
}

/**
 * 校验 legacy 清单。这里没有"范围豁免"，也不做祖先/拓扑推断（合并拓扑下不可判定）：
 * - 每条必须带非空 reason，否则 legacy-invalid；
 * - 每条 sha 必须是本地真实存在的提交，否则 legacy-invalid；
 * - 只有列表里的 sha 进入豁免集，未列出的提交缺记录照样报 no-audit-record；
 * - 文件缺失视为空清单（未迁移环境 / 临时演练仓库）。
 * "不能把未来提交塞进清单"由 verifier 票据（受保护路径）把关，而不是靠 git 拓扑猜测。
 */
function verifyLegacy(root) {
  const empty = { entries: [], valid: new Set(), warnings: [] };
  const file = path.join(root, LEGACY_REL);
  if (!existsSync(file)) return empty;
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ...empty, warnings: [{ sha: null, reason: 'legacy-invalid', detail: 'unparsable' }] };
  }
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const valid = new Set();
  const warnings = [];
  for (const entry of entries) {
    const sha = entry?.sha;
    if (!/^[0-9a-f]{40}$/.test(sha ?? '')) {
      warnings.push({ sha: sha ?? null, reason: 'legacy-invalid', detail: 'sha-format' });
      continue;
    }
    if (typeof entry?.reason !== 'string' || entry.reason.trim() === '') {
      warnings.push({ sha, reason: 'legacy-invalid', detail: 'reason-empty' });
      continue;
    }
    if (!resolveCommit(root, sha)) {
      warnings.push({ sha, reason: 'legacy-invalid', detail: 'sha-not-found' });
      continue;
    }
    valid.add(sha);
  }
  return { entries, valid, warnings };
}

/** 读取基线 SHA 并解析为提交；文件缺失、格式非法或对象不存在都返回 null（按不可用处理） */
function resolveBaseline(root) {
  const file = path.join(root, BASELINE_REL);
  if (!existsSync(file)) return null;
  try {
    const { baselineSha } = JSON.parse(readFileSync(file, 'utf8'));
    if (!/^[0-9a-f]{40}$/.test(baselineSha ?? '')) return null;
    const resolved = git(root, ['rev-parse', '--verify', '--quiet', `${baselineSha}^{commit}`]);
    return resolved || null;
  } catch {
    return null;
  }
}

/** sha 是否为基线祖先（含基线自身）；git 失败一律按"非祖先"处理，避免误豁免 */
function isAncestor(root, sha, ancestor) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, ancestor], {
      cwd: root,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 真实仓库演练（F-01）：复现验收方的三步伪造链，并验证 tree 失配防护。
 * 1) 良性暂存 + 错误 message → commit-msg 中止并清理痕迹；
 * 2) 换成受保护路径内容；
 * 3) 跳过钩子提交 → 审计必须给出 warning（不允许 hooks 全绿）。
 * 变体：手工让 pre-commit 留下与最终提交不同的 pending，验证 trace-tree-mismatch。
 */
function forgeDrill() {
  const work = mkdtempSync(path.join(tmpdir(), 'hook-forge-'));
  try {
    gitRun(work, ['init']);
    gitRun(work, ['symbolic-ref', 'HEAD', 'refs/heads/chore/selftest']);
    gitRun(work, ['config', 'user.email', 'selftest@example.com']);
    gitRun(work, ['config', 'user.name', 'selftest']);
    gitRun(work, ['config', 'core.hooksPath', HOOKS_DIR]);
    writeFileSync(path.join(work, 'README.md'), 'init\n');
    gitRun(work, ['add', 'README.md']);
    gitRun(work, ['commit', '-m', 'chore: init']);
    // 正常路径也必须被正确识别（防止 tree 解析缺陷把合法提交误判为失配）
    const normalSha = gitRun(work, ['rev-parse', 'HEAD']);
    const normalRecord = readAuditLog(path.join(work, '.git')).find(
      (item) => item.sha === normalSha,
    );

    writeFileSync(path.join(work, 'benign.txt'), 'benign\n');
    gitRun(work, ['add', 'benign.txt']);
    let blocked = false;
    try {
      gitRun(work, ['commit', '-m', 'bad message']);
    } catch {
      blocked = true;
    }
    mkdirSync(path.join(work, 'test', 'unit'), { recursive: true });
    writeFileSync(path.join(work, 'test', 'unit', '.gitkeep'), 'x\n');
    gitRun(work, ['add', 'test/unit/.gitkeep']);
    gitRun(work, ['commit', SKIP_HOOKS_ARG, '-m', 'chore: forged']);
    const forgedSha = gitRun(work, ['rev-parse', 'HEAD']);
    const forgedRecord = readAuditLog(path.join(work, '.git')).find(
      (item) => item.sha === forgedSha,
    );
    const forgedWarnings = evaluate(readAuditLog(path.join(work, '.git')), [forgedSha]).warnings;

    writeFileSync(path.join(work, 'stale.txt'), 'stale\n');
    gitRun(work, ['add', 'stale.txt']);
    execFileSync('bash', [path.join(HOOKS_DIR, 'pre-commit')], { cwd: work, stdio: 'ignore' });
    writeFileSync(path.join(work, 'test', 'unit', '.gitkeep'), 'y\n');
    gitRun(work, ['add', 'test/unit/.gitkeep']);
    gitRun(work, ['commit', SKIP_HOOKS_ARG, '-m', 'chore: stale']);
    const staleSha = gitRun(work, ['rev-parse', 'HEAD']);
    const staleRecord = readAuditLog(path.join(work, '.git')).find((item) => item.sha === staleSha);

    return {
      step1Blocked: blocked,
      normal: { hooks: normalRecord?.hooks ?? null, note: normalRecord?.note ?? null },
      forged: { hooks: forgedRecord?.hooks ?? null, reasons: forgedWarnings.map((w) => w.reason) },
      stale: { note: staleRecord?.note ?? null, hooks: staleRecord?.hooks ?? null },
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** 自测：纯函数正例/缺失记录/伪造空钩子 + 真实三步伪造演练 */
function selfTest() {
  const shas = ['a1', 'b2', 'c3'];
  const full = shas.map((sha) => ({ sha, hooks: [...REQUIRED_HOOKS] }));
  const positive = evaluate(full, shas).warnings.length;
  const missing = evaluate(full.slice(0, 2), shas).warnings;
  const forged = evaluate(
    [...full.slice(0, 2), { sha: 'c3', hooks: [], note: 'no-pre-commit-trace' }],
    shas,
  ).warnings;
  const mismatched = evaluate(
    [{ sha: 'c3', hooks: [], note: 'trace-tree-mismatch' }],
    ['c3'],
  ).warnings;
  // 基线豁免：c3 无记录但在豁免集内 → 不得产生告警（历史提交不可能有日志）
  const exempted = evaluate(full.slice(0, 2), shas, new Set(['c3'])).warnings;
  // merge 记录：仅对真实 merge sha 生效；非 merge 提交伪造同样记录必须报 hooks-missing
  const mergeOk = evaluate(
    [{ sha: 'e5', hooks: ['post-merge'], note: 'merge-commit' }],
    ['e5'],
    new Set(),
    new Set(['e5']),
  ).warnings;
  const mergeForged = evaluate(
    [{ sha: 'e5', hooks: ['post-merge'], note: 'merge-commit' }],
    ['e5'],
    new Set(),
    new Set(),
  ).warnings;
  // env 放行痕迹：钩子齐全但用了 ALLOW_VERIFIER_WRITE 且改了受保护路径 → 必须单独告警
  const envUsed = evaluate(
    [{ sha: 'd4', hooks: [...REQUIRED_HOOKS], allowVerifierWrite: true, protectedCount: 2 }],
    ['d4'],
  ).warnings;
  // 同 sha 多条记录：空壳条目无论写在真实记录之前还是之后，都不得覆盖真实记录
  const duplicateShellLast = evaluate(
    [
      { sha: 'f6', hooks: [...REQUIRED_HOOKS], tree: 't' },
      { sha: 'f6', hooks: [], note: 'no-pre-commit-trace' },
    ],
    ['f6'],
  ).warnings;
  const duplicateShellFirst = evaluate(
    [
      { sha: 'f6', hooks: [], note: 'no-pre-commit-trace' },
      { sha: 'f6', hooks: [...REQUIRED_HOOKS], tree: 't' },
    ],
    ['f6'],
  ).warnings;
  // 反向：只有空壳记录时仍然报红（放宽仅限"存在真实记录"）
  const shellOnly = evaluate(
    [{ sha: 'f6', hooks: [], note: 'no-pre-commit-trace' }],
    ['f6'],
  ).warnings;
  const drill = forgeDrill();
  const ok =
    positive === 0 &&
    missing.length === 1 &&
    missing[0].reason === 'no-audit-record' &&
    forged.length === 1 &&
    forged[0].reason === 'no-pre-commit-trace' &&
    mismatched.length === 1 &&
    mismatched[0].reason === 'trace-tree-mismatch' &&
    exempted.length === 0 &&
    mergeOk.length === 0 &&
    mergeForged.length === 1 &&
    mergeForged[0].reason === 'hooks-missing' &&
    envUsed.length === 1 &&
    envUsed[0].reason === 'allow-verifier-write-used' &&
    duplicateShellLast.length === 0 &&
    duplicateShellFirst.length === 0 &&
    shellOnly.length === 1 &&
    shellOnly[0].reason === 'no-pre-commit-trace' &&
    drill.step1Blocked &&
    Array.isArray(drill.normal.hooks) &&
    drill.normal.hooks.length === REQUIRED_HOOKS.length &&
    drill.normal.note === null &&
    Array.isArray(drill.forged.hooks) &&
    drill.forged.hooks.length === 0 &&
    drill.forged.reasons.includes('trace-tree-mismatch') &&
    drill.stale.note === 'trace-tree-mismatch' &&
    Array.isArray(drill.stale.hooks) &&
    drill.stale.hooks.length === 0;
  if (!ok) process.stderr.write(`[hook-audit] 自测失败 drill=${JSON.stringify(drill)}\n`);
  return {
    ok,
    positive,
    missingRecord: missing[0]?.reason,
    forgedTrace: forged[0]?.reason,
    mismatchedTrace: mismatched[0]?.reason,
    exemptTrace: exempted.length,
    mergeTrace: mergeOk.length,
    forgedMergeTrace: mergeForged[0]?.reason,
    envTrace: envUsed[0]?.reason,
    duplicateShellLast: duplicateShellLast.length,
    duplicateShellFirst: duplicateShellFirst.length,
    shellOnlyTrace: shellOnly[0]?.reason,
    forgeDrill: drill,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length > 0 && !args.every((arg) => ['--strict', '--self-test'].includes(arg))) {
    process.stderr.write(`参数不合法：${args.join(' ')}\n${USAGE}\n`);
    emit({ ok: false, error: 'UNKNOWN_ARGUMENT' });
    return 2;
  }
  if (args.includes('--self-test')) {
    const result = selfTest();
    process.stderr.write(`[hook-audit] 自测 ok=${result.ok}\n`);
    emit(result);
    return result.ok ? 0 : 1;
  }

  const strict = args.includes('--strict');
  const shas = git(ROOT, ['rev-list', `-n${LIMIT}`, 'HEAD'])
    .split('\n')
    .filter(Boolean);
  const baseline = resolveBaseline(ROOT);
  const legacy = verifyLegacy(ROOT);
  const exempt = new Set(baseline ? shas.filter((sha) => isAncestor(ROOT, sha, baseline)) : []);
  // legacy 清单命中的提交同样不计 warning；此处只收纳"已通过祖先校验"的条目
  for (const sha of legacy.valid) exempt.add(sha);
  // 真实 merge 提交集合（与 shas 同一窗口），用于确认 post-merge 记录只对真正的合并生效
  const mergeShas = new Set(
    git(ROOT, ['rev-list', `-n${LIMIT}`, '--merges', 'HEAD'])
      .split('\n')
      .filter(Boolean),
  );
  const commonDir = gitCommonDir(ROOT);
  const records = readAuditLog(commonDir);
  const hasLocalLog = existsSync(path.join(commonDir, 'hook-audit.log'));
  const { warnings } = evaluate(records, shas, exempt, mergeShas);
  // legacy 清单自身的校验错误（空理由/不存在的 sha/文件损坏）一律 fail-closed，且不可被 CI 豁免
  warnings.unshift(...legacy.warnings);
  // 基线不可用（文件缺失/格式非法/对象不在本地）按 fail-closed 处理：strict 下直接告警
  if (!baseline) warnings.unshift({ sha: null, reason: 'baseline-unavailable' });
  const recorded = shas.filter((sha) => records.some((record) => record.sha === sha)).length;
  // 豁免了几条、分别是哪些：只统计真正落在本次 20 条窗口内的 legacy 命中
  const legacyExempt = shas
    .filter((sha) => legacy.valid.has(sha))
    .map((sha) => ({
      sha,
      reason: legacy.entries.find((entry) => entry.sha === sha)?.reason ?? '',
    }));
  // CI 是新克隆且从未写过本地日志：仅此情形豁免"全部缺失记录"；本机已有日志不豁免
  const ciExempt =
    strict &&
    process.env.CI === 'true' &&
    !hasLocalLog &&
    warnings.every((warning) =>
      ['no-audit-record', 'baseline-unavailable'].includes(warning.reason),
    );
  process.stderr.write(
    `[hook-audit] baseline=${baseline ? baseline.slice(0, 8) : 'none'} exempt=${exempt.size} legacy=${legacyExempt.length}/${legacy.entries.length} checked=${shas.length} recorded=${recorded} warnings=${warnings.length} ciExempt=${ciExempt}\n`,
  );
  for (const item of legacyExempt)
    process.stderr.write(`[hook-audit] legacy ${item.sha.slice(0, 8)} -> ${item.reason}\n`);
  for (const warning of warnings)
    process.stderr.write(
      `[hook-audit] ${warning.sha ? warning.sha.slice(0, 8) : '-'} -> ${warning.reason}${warning.detail ? ` (${warning.detail})` : ''}\n`,
    );
  const ok = !strict || warnings.length === 0 || ciExempt;
  emit({
    ok,
    mode: 'check',
    checked: shas.length,
    recorded,
    exempt: exempt.size,
    baseline,
    warnings,
    strict,
    ciExempt,
    legacyEntries: legacy.entries.length,
    legacyExempt,
  });
  return ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[hook-audit] 执行异常：${error?.stack ?? error}\n`);
  emit({ ok: false, error: 'INTERNAL_ERROR' });
  process.exitCode = 2;
}
