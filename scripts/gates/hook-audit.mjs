#!/usr/bin/env node
/**
 * gate:hook-audit —— 提交钩子审计留痕检查（O-6）
 *
 * 检查最近 20 个提交是否都有本地钩子审计记录（$GIT_DIR/hook-audit.log，由三个钩子写入）。
 * 边界：可检测而非不可绕过——任何跳过钩子的手段（禁用钩子、改 core.hooksPath）只留缺失记录；
 *       日志在本地 .git、不随克隆分发，故默认只报 warning（退出 0），--strict 才退出 1。
 * 输出：stdout 一份 JSON { ok, mode, checked, recorded, warnings, strict }。
 * 退出码：0 通过（warning 允许）；1 --strict 下有 warning；2 参数或环境错误。
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REQUIRED_HOOKS = ['pre-commit', 'commit-msg'];
const LIMIT = 20;
const USAGE = '用法：node scripts/gates/hook-audit.mjs [--strict] [--self-test] [--help]';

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
      warnings.push({
        sha,
        reason: record.note === 'no-pre-commit-trace' ? 'no-pre-commit-trace' : 'no-hooks',
      });
      continue;
    }
    const missing = REQUIRED_HOOKS.filter((hook) => !hooks.includes(hook));
    if (missing.length > 0) warnings.push({ sha, reason: 'hooks-missing', missing });
  }
  return { warnings };
}
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

/** 自测：正例 + 缺失记录 + 伪造空钩子痕迹 */
function selfTest() {
  const shas = ['a1', 'b2', 'c3'];
  const full = shas.map((sha) => ({ sha, hooks: [...REQUIRED_HOOKS] }));
  const positive = evaluate(full, shas).warnings.length;
  const missing = evaluate(full.slice(0, 2), shas).warnings;
  const forged = evaluate(
    [...full.slice(0, 2), { sha: 'c3', hooks: [], note: 'no-pre-commit-trace' }],
    shas,
  ).warnings;
  const ok =
    positive === 0 &&
    missing.length === 1 &&
    missing[0].reason === 'no-audit-record' &&
    forged.length === 1 &&
    forged[0].reason === 'no-pre-commit-trace';
  if (!ok)
    process.stderr.write(`[hook-audit] 自测失败 positive=${positive} missing=${missing.length}\n`);
  return {
    ok,
    positive,
    missingRecord: missing[0]?.reason,
    forgedTrace: forged[0]?.reason,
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
