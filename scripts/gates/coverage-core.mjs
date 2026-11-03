/**
 * 安全核心模块覆盖率门槛（B-02 / F-02）。
 *
 * 背景：Vitest 2.x 的 `coverage.thresholds` 只能对全局生效，无法按 glob 分级；
 * 验收要求「安全核心模块行 ≥90 / 分支 ≥80」，因此由本脚本基于
 * `coverage/coverage-summary.json` 逐文件判定，避免把安全面与普通模块混在一个阈值里。
 *
 * 阈值来源：`ops/gates/thresholds.yaml`（单一来源，已被 gate:tests-lock 锁定）。
 * 下限守卫：核心阈值不得低于验收基线（行 90 / 分支 80），配置被改小会直接判红。
 *
 * 参数：`--summary <path>`（默认 `coverage/coverage-summary.json`）
 *       `--config <path>`（默认 `ops/gates/thresholds.yaml`）
 *       `--self-test`（临时摘要 + 临时配置，验证配置驱动与下限守卫）
 * 输出：单份 JSON `{ok, global, core:[{file,lines,branches,ok,reason}], thresholds}`
 * 退出码：0 全部达标；1 有文件不达标或阈值低于下限；2 摘要/配置缺失或不可解析
 *
 * 作者：Sam（@sam）
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CORE_FILES = [
  'apps/desktop/src/main/ipc/guard.ts',
  'apps/desktop/src/main/ipc/router.ts',
  'apps/desktop/src/main/ipc/handlers.ts',
  'apps/desktop/src/main/window.ts',
  'apps/desktop/src/main/security.ts',
];

/** 制度基线：配置只允许调高，不允许低于此值（可被 diff 审查，但不接受静默下调） */
const FLOOR = { lines: 90, branches: 80 };

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 || process.argv[index + 1] === undefined ? fallback : process.argv[index + 1];
}

/** 极简 YAML 读取：只支持本文件用到的 `section:` + 两空格 `key: 数字` 结构 */
function readThresholds(file) {
  const text = readFileSync(file, 'utf8');
  const sections = {};
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trimEnd();
    if (!line.trim()) continue;
    const section = /^([A-Za-z]+):$/.exec(line);
    if (section) {
      current = section[1];
      sections[current] = {};
      continue;
    }
    const item = /^\s+([A-Za-z]+):\s*(\d+)$/.exec(line);
    if (item && current) sections[current][item[1]] = Number(item[2]);
  }
  return sections;
}

const pick = (entry) => ({
  lines: entry?.lines?.pct ?? Number.NaN,
  branches: entry?.branches?.pct ?? Number.NaN,
});

/** 纯函数：给定摘要与配置返回退出码与输出，便于自测复用 */
function evaluate(summaryPath, configPath) {
  let summary;
  try {
    summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  } catch (error) {
    return {
      code: 2,
      payload: { ok: false, error: `无法读取覆盖率摘要 ${summaryPath}: ${String(error)}` },
    };
  }

  let config;
  try {
    config = readThresholds(configPath);
  } catch (error) {
    return {
      code: 2,
      payload: { ok: false, error: `无法读取阈值配置 ${configPath}: ${String(error)}` },
    };
  }

  const core = config.core ?? {};
  const minLines = Number(core.lines);
  const minBranches = Number(core.branches);
  if (!Number.isFinite(minLines) || !Number.isFinite(minBranches)) {
    return {
      code: 2,
      payload: { ok: false, error: 'THRESHOLD_CONFIG_INVALID', config },
    };
  }
  // 下限守卫：配置低于验收基线时直接红，避免"把阈值改小"绕过门禁
  if (minLines < FLOOR.lines || minBranches < FLOOR.branches) {
    return {
      code: 1,
      payload: {
        ok: false,
        error: 'THRESHOLD_BELOW_FLOOR',
        thresholds: { lines: minLines, branches: minBranches },
        floor: FLOOR,
      },
    };
  }

  const repoRoot = process.cwd();
  const global = pick(summary.total);
  const rows = CORE_FILES.map((relative) => {
    const entry = summary[path.resolve(repoRoot, relative)];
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

  const ok = rows.every((item) => item.ok);
  return {
    code: ok ? 0 : 1,
    payload: { ok, global, core: rows, thresholds: { lines: minLines, branches: minBranches } },
  };
}

/** 自测：低覆盖摘要 + 三种配置，验证配置真实驱动判定、且下调到 10/10 必红 */
function selfTest() {
  const work = mkdtempSync(path.join(tmpdir(), 'coverage-core-'));
  try {
    const lowPct = { lines: 89, branches: 79 };
    const summary = { total: { lines: { pct: lowPct.lines }, branches: { pct: lowPct.branches } } };
    for (const file of CORE_FILES) summary[path.resolve(process.cwd(), file)] = lowPct;
    const summaryPath = path.join(work, 'summary.json');
    writeFileSync(summaryPath, JSON.stringify(summary), 'utf8');

    const writeConfig = (name, lines, branches) => {
      const file = path.join(work, `${name}.yaml`);
      writeFileSync(file, `core:\n  lines: ${lines}\n  branches: ${branches}\n`, 'utf8');
      return file;
    };
    const baseline = evaluate(summaryPath, writeConfig('baseline', 90, 80)).code;
    const lowered = evaluate(summaryPath, writeConfig('lowered', 10, 10));
    const raised = evaluate(summaryPath, writeConfig('raised', 95, 85)).code;
    const ok =
      baseline === 1 &&
      lowered.code === 1 &&
      lowered.payload.error === 'THRESHOLD_BELOW_FLOOR' &&
      raised === 1;
    if (!ok)
      process.stderr.write(
        `[coverage-core] 自测失败 ${JSON.stringify({ baseline, lowered, raised })}\n`,
      );
    return { ok, baselineExit: baseline, loweredExit: lowered.code, raisedExit: raised };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const emit = (payload) => process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);

if (process.argv.includes('--self-test')) {
  const result = selfTest();
  process.stderr.write(`[coverage-core] 自测 ok=${result.ok}\n`);
  emit(result);
  process.exit(result.ok ? 0 : 1);
}

const result = evaluate(
  path.resolve(readArg('--summary', 'coverage/coverage-summary.json')),
  path.resolve(readArg('--config', 'ops/gates/thresholds.yaml')),
);
emit(result.payload);
process.exit(result.code);
