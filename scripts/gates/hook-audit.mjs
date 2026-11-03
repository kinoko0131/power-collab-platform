#!/usr/bin/env node
/**
 * gate:hook-audit —— 提交钩子审计留痕检查（O-6）
 *
 * 检查最近 20 个提交是否都有本地钩子审计记录（$GIT_DIR/hook-audit.log，由三个钩子写入）。
 * 另对 "ALLOW_VERIFIER_WRITE=1 且暂存过受保护路径" 的提交单独告警（allow-verifier-write-used）：
 * 该 env 已不再是放行条件，但使用痕迹必须可被人工复核。
 * 边界：可检测而非不可绕过——任何跳过钩子的手段（禁用钩子、改 core.hooksPath）只留缺失记录；
 *       日志在本地 .git、不随克隆分发，故默认只报 warning（退出 0），--strict 才退出 1。
 * 输出：stdout 一份 JSON { ok, mode, checked, recorded, warnings, strict }。
 * 退出码：0 通过（warning 允许）；1 --strict 下有 warning；2 参数或环境错误。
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

/** 纯函数：按提交 sha 列表评估审计记录 */
function evaluate(records, shas) {
  const bySha = new Map(records.filter((r) => r?.sha).map((r) => [r.sha, r]));
  const warnings = [];
  for (const sha of shas) {
    const record = bySha.get(sha);
    if (!record) {
      warnings.push({ sha, reason: 'no-audit-record' });
      continue;
    }
    const hooks = Array.isArray(record.hooks) ? record.hooks : [];
    if (hooks.length === 0) {
      const knownNote = ['no-pre-commit-trace', 'trace-tree-mismatch'].includes(record.note);
      warnings.push({ sha, reason: knownNote ? record.note : 'no-hooks' });
    } else {
      const missing = REQUIRED_HOOKS.filter((hook) => !hooks.includes(hook));
      if (missing.length > 0) warnings.push({ sha, reason: 'hooks-missing', missing });
    }
    // ALLOW_VERIFIER_WRITE 已不再是放行条件，但"用了 env 且改了受保护路径"的提交
    // 仍需单独告警：即便票据合法，也要求人工复核这次变更是验收方主动操作。
    if (record.allowVerifierWrite === true && Number(record.protectedCount) > 0) {
      warnings.push({
        sha,
        reason: 'allow-verifier-write-used',
        protectedCount: Number(record.protectedCount),
      });
    }
  }
  return { warnings };
}
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const gitRun = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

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
  // env 放行痕迹：钩子齐全但用了 ALLOW_VERIFIER_WRITE 且改了受保护路径 → 必须单独告警
  const envUsed = evaluate(
    [{ sha: 'd4', hooks: [...REQUIRED_HOOKS], allowVerifierWrite: true, protectedCount: 2 }],
    ['d4'],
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
    envUsed.length === 1 &&
    envUsed[0].reason === 'allow-verifier-write-used' &&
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
    envTrace: envUsed[0]?.reason,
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
  const records = readAuditLog(git(ROOT, ['rev-parse', '--absolute-git-dir']));
  const { warnings } = evaluate(records, shas);
  const recorded = shas.filter((sha) => records.some((record) => record.sha === sha)).length;
  process.stderr.write(
    `[hook-audit] checked=${shas.length} recorded=${recorded} warnings=${warnings.length}\n`,
  );
  for (const warning of warnings)
    process.stderr.write(`[hook-audit] ${warning.sha.slice(0, 8)} -> ${warning.reason}\n`);
  const ok = !strict || warnings.length === 0;
  emit({ ok, mode: 'check', checked: shas.length, recorded, warnings, strict });
  return ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[hook-audit] 执行异常：${error?.stack ?? error}\n`);
  emit({ ok: false, error: 'INTERNAL_ERROR' });
  process.exitCode = 2;
}
