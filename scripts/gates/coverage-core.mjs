/**
 * 安全核心模块覆盖率门槛（B-02）。
 *
 * 背景：Vitest 2.x 的 `coverage.thresholds` 只能对全局生效，无法按 glob 分级；
 * 验收要求「安全核心模块行 ≥90 / 分支 ≥80」，因此由本脚本基于
 * `coverage/coverage-summary.json` 逐文件判定，避免把安全面与普通模块混在一个阈值里。
 *
 * 参数：`--summary <path>`（默认 `coverage/coverage-summary.json`）
 *       `--lines <n>`（默认 90）`--branches <n>`（默认 80）
 * 输出：单份 JSON `{ok, global, core:[{file,lines,branches,ok,reason}]}`
 * 退出码：0 全部达标；1 有文件不达标；2 覆盖率摘要缺失/不可解析
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const CORE_FILES = [
  'apps/desktop/src/main/ipc/guard.ts',
  'apps/desktop/src/main/ipc/router.ts',
  'apps/desktop/src/main/ipc/handlers.ts',
  'apps/desktop/src/main/window.ts',
  'apps/desktop/src/main/security.ts',
];

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 || process.argv[index + 1] === undefined ? fallback : process.argv[index + 1];
}

const summaryPath = path.resolve(readArg('--summary', 'coverage/coverage-summary.json'));
const minLines = Number(readArg('--lines', '90'));
const minBranches = Number(readArg('--branches', '80'));

let summary;
try {
  summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
} catch (error) {
  console.log(
    JSON.stringify({ ok: false, error: `无法读取覆盖率摘要 ${summaryPath}: ${String(error)}` }),
  );
  process.exit(2);
}

const repoRoot = process.cwd();
const pick = (entry) => ({
  lines: entry?.lines?.pct ?? Number.NaN,
  branches: entry?.branches?.pct ?? Number.NaN,
});

const global = pick(summary.total);
const core = CORE_FILES.map((relative) => {
  const absolute = path.resolve(repoRoot, relative);
  const entry = summary[absolute];
  if (!entry) {
    return { file: relative, lines: null, branches: null, ok: false, reason: '未纳入覆盖率统计' };
  }
  const { lines, branches } = pick(entry);
  const ok = lines >= minLines && branches >= minBranches;
  return {
    file: relative,
    lines,
    branches,
    ok,
    reason: ok ? 'pass' : `行 ${lines}% / 分支 ${branches}% 未达 ${minLines}/${minBranches}`,
  };
});

const ok = core.every((item) => item.ok);
console.log(
  JSON.stringify({ ok, global, core, thresholds: { lines: minLines, branches: minBranches } }),
);
process.exit(ok ? 0 : 1);
