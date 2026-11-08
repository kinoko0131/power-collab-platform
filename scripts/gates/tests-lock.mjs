#!/usr/bin/env node
/**
 * gate:tests-lock —— 测试资产哈希锁门禁
 *
 * 规范依据：docs/spec/16 §8.1.7 / docs/spec/33 §3.1
 * 用途：锁定「测试资产」的 sha256 并与仓库根 tests.lock.json 比对，防止"改断言/删用例就变绿"。
 * 锁定集合（B-07 修正）：
 *   1) 任意目录下的测试文件 `*.test.ts / *.spec.ts(x)`（含 `.tsx/.mts/.cts/.js/.jsx`），
 *      即 `g1` 收集的 12 个单测文件与 `test:e2e` 收集的 1 个 e2e 文件之和 = 13 个；
 *   2) `test/ fixtures/ perf/` 下全部受控文件（夹具、占位、性能脚本）；
 *   3) `ops/gates/thresholds.yaml`（若存在）；
 *   4) `vitest.config.ts`（O-5：覆盖率阈值所在配置，改小阈值必须触发漂移）；
 *   5) 任意 `__snapshots__/` 目录下的 `.snap` 快照（CR-09：`vitest -u` 会静默重写，
 *      不入锁则可用 `-u` 绕过断言锁）。
 *   旧实现只锁 1)、2) 中的目录，导致 13 个真实测试文件一条都没进锁（B-07 阻塞项）。
 * 参数：
 *   --verify（默认）        校验锁定值，输出漂移清单
 *   --update --ticket <id>  写入 tests.lock.json（必须带 verifier 工单号）
 *   --self-test             在系统临时目录构造仓库夹具，跑正例（update 后 verify 通过）、
 *                           反例一（改一条断言 → drift 命中）、反例二（篡改夹具文件 → drift 命中）、
 *                           反例三（改小覆盖率阈值 → drift 命中）、反例四（重写快照 → drift 命中）
 *   --help                  打印用法并退出 0
 * 输出：stdout 仅一份 JSON：
 *   verify   { ok, mode:'verify', locked, checked, testFiles, drift:[{path,reason}] }
 *   update   { ok, mode:'update', ticket, files, testFiles, lockSha256 }
 *   self-test{ ok, positive:{expected,actual}, negative:{expected,actual},
 *              assertionChange:{expectedExit,actualExit,driftPaths},
 *              thresholdRegression:{...}, snapshotChange:{...} }
 * 退出码：0 通过；1 不通过（有漂移 / 自测不符预期）；2 参数或环境错误。
 *
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCK_NAME = 'tests.lock.json';
// 夹具/占位/性能目录整体锁定
const ASSET_DIRS = ['test/', 'fixtures/', 'perf/'];
// 任意目录下的测试文件（与 g1 / test:e2e 的收集集合一致）
const TEST_FILE_SUFFIX = /\.(test|spec)\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
// 用例可通过 helper/timing/夹具变弱；只锁断言文件不能保护实际测试行为。
const NESTED_ASSETS = /(^|\/)(test|tests|__tests__|fixtures|__fixtures__|test-support)\//;
const TEST_SUPPORT = /(^|\/)(test-support|test-helpers|timing)\.[^/]+$/;
const RUNNER_CONFIG = /(^|\/)vitest(\.[^/]+)?\.config\.(ts|mts|cts|js|mjs|cjs)$/;
// 额外锁定文件：阈值配置与覆盖率阈值所在配置（O-5：改小阈值必须触发漂移）
const EXTRA_FILES = ['ops/gates/thresholds.yaml', 'vitest.config.ts'];
// 快照目录与快照后缀（CR-09：vitest -u 会静默重写 .snap，必须入锁）
const SNAPSHOT_DIR = /(^|\/)__snapshots__\//;
const SNAPSHOT_SUFFIX = /\.snap$/;

const USAGE = `用法：node scripts/gates/tests-lock.mjs [--verify | --update --ticket <verifier工单号> | --self-test] [--help]

--verify                 默认模式，校验 tests.lock.json 与当前测试资产是否一致
--update --ticket <id>   重新生成 tests.lock.json（必须提供 verifier 工单号）
--self-test              临时仓库夹具内自测正例与反例，不触碰真实仓库
--help                   打印本用法并退出 0`;

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function listTracked(root) {
  const buffer = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });
  return buffer.toString('utf8').split('\0').filter(Boolean);
}

/** 是否为测试资产：任意目录的测试文件、`__snapshots__` 下的快照，或 test/ fixtures/ perf/ 下的受控文件 */
function isTestAsset(file) {
  if (TEST_FILE_SUFFIX.test(file)) return true;
  if (NESTED_ASSETS.test(file) || TEST_SUPPORT.test(file) || RUNNER_CONFIG.test(file)) return true;
  // CR-09：快照可被 `vitest -u` 静默重写，必须与测试文件同等纳入锁定集合
  if (SNAPSHOT_DIR.test(file) && SNAPSHOT_SUFFIX.test(file)) return true;
  return ASSET_DIRS.some((dir) => file.startsWith(dir));
}

/** 覆盖范围内的全部受控文件（仓库相对 POSIX 路径，字典序） */
function coveredFiles(root) {
  const files = listTracked(root).filter(isTestAsset);
  for (const extra of EXTRA_FILES) {
    if (existsSync(path.join(root, extra))) files.push(extra);
  }
  return [...new Set(files)].sort();
}

/** 测试文件数（不含夹具目录），用于在输出中显式核对 g1 + e2e 的收集集合 */
function countTestFiles(files) {
  return files.filter((file) => TEST_FILE_SUFFIX.test(file)).length;
}

/** 计算当前覆盖文件的哈希表（键按字典序稳定） */
function collectHashes(root) {
  const result = {};
  for (const file of coveredFiles(root)) {
    const absolute = path.join(root, file);
    if (!existsSync(absolute)) continue; // 索引存在但工作区缺失，不计入当前快照
    result[file] = sha256(readFileSync(absolute));
  }
  return result;
}

function writeLock(root, hashes) {
  const lockPath = path.join(root, LOCK_NAME);
  // 键按字典序排序后序列化，保证锁文件稳定可复现
  const sorted = {};
  for (const key of Object.keys(hashes).sort()) sorted[key] = hashes[key];
  const content = `${JSON.stringify(sorted, null, 2)}\n`;
  writeFileSync(lockPath, content, 'utf8');
  return sha256(Buffer.from(content, 'utf8'));
}

/** 校验：返回 { ok, mode, locked, checked, drift } */
function verifyLock(root) {
  const lockPath = path.join(root, LOCK_NAME);
  if (!existsSync(lockPath)) {
    return {
      ok: false,
      mode: 'verify',
      locked: 0,
      checked: 0,
      drift: [{ path: LOCK_NAME, reason: 'lock-file-missing' }],
    };
  }
  const lock = readJson(lockPath);
  const current = collectHashes(root);
  const drift = [];
  for (const [file, hash] of Object.entries(lock)) {
    if (!(file in current)) drift.push({ path: file, reason: 'missing' });
    else if (current[file] !== hash) drift.push({ path: file, reason: 'changed' });
  }
  for (const file of Object.keys(current)) {
    if (!(file in lock)) drift.push({ path: file, reason: 'new' });
  }
  drift.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    ok: drift.length === 0,
    mode: 'verify',
    locked: Object.keys(lock).length,
    checked: Object.keys(current).length,
    testFiles: countTestFiles(Object.keys(current)),
    drift,
  };
}

function updateLock(root, ticket) {
  const hashes = collectHashes(root);
  const lockSha256 = writeLock(root, hashes);
  return {
    ok: true,
    mode: 'update',
    ticket,
    files: Object.keys(hashes).length,
    testFiles: countTestFiles(Object.keys(hashes)),
    lockSha256,
  };
}

/** 自测：只在系统临时目录内建仓，绝不写真实仓库 */
function selfTest() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'tests-lock-selftest-'));
  const tmpReal = path.resolve(tmpRoot);
  if (!tmpReal.startsWith(path.resolve(os.tmpdir()))) {
    throw new Error('临时仓库路径异常，拒绝继续');
  }
  const git = (args) => execFileSync('git', args, { cwd: tmpReal, stdio: 'pipe' });

  try {
    git(['init', '-q']);
    for (const dir of ['test', 'fixtures', 'perf'])
      mkdirSync(path.join(tmpReal, dir), { recursive: true });
    writeFileSync(path.join(tmpReal, 'test', 'a.txt'), 'alpha\n', 'utf8');
    writeFileSync(path.join(tmpReal, 'fixtures', 'b.txt'), 'beta\n', 'utf8');
    writeFileSync(path.join(tmpReal, 'perf', 'c.txt'), 'gamma\n', 'utf8');

    // 真实测试文件在 apps/ 下，旧实现不会锁它（B-07 的复现场景）
    const testDir = path.join(tmpReal, 'apps', 'desktop', 'src', 'main');
    mkdirSync(testDir, { recursive: true });
    const testFile = path.join(testDir, 'demo.test.ts');
    const original = [
      "import { expect, it } from 'vitest';",
      "it('demo', () => { expect(guard()).toBe(true); });",
      '',
    ].join('\n');
    // 反例一即「改一条断言」：把 toBe(true) 改成 toBe(false)，等价于放宽/改写既有断言
    const tampered = original.replace('toBe(true)', 'toBe(false)');
    writeFileSync(testFile, original, 'utf8');

    // O-5 夹具：覆盖率阈值配置文件（阈值 90 / 75）
    const configPath = path.join(tmpReal, 'vitest.config.ts');
    const configOriginal =
      'export default { test: { coverage: { thresholds: { lines: 90, branches: 75 } } } };\n';
    writeFileSync(configPath, configOriginal, 'utf8');

    // CR-09 夹具：`__snapshots__` 下的快照（模拟 vitest 生成的 .snap）
    const snapshotPath = path.join(
      tmpReal,
      'packages',
      'model-provider',
      'test',
      '__snapshots__',
      'demo.test.ts.snap',
    );
    mkdirSync(path.dirname(snapshotPath), { recursive: true });
    const snapshotOriginal = 'exports[`demo 1`] = `"guard"`;\n';
    // 反例四即「vitest -u 静默重写快照」：把期望值改掉
    const snapshotTampered = snapshotOriginal.replace('"guard"', '"guard-tampered"');
    writeFileSync(snapshotPath, snapshotOriginal, 'utf8');
    git(['add', '-A']);

    // 正例：update 后 verify 应通过（退出码等价 0）
    updateLock(tmpReal, 'SELFTEST');
    const positive = verifyLock(tmpReal);
    const positiveActual = positive.ok ? 0 : 1;

    // 反例一（验收要求）：改一条断言后必须 drift，且命中路径为被改的测试文件
    writeFileSync(testFile, tampered, 'utf8');
    const assertion = verifyLock(tmpReal);
    const assertionActual = assertion.ok ? 0 : 1;

    // 反例二：篡改夹具文件后 verify 应失败（退出码等价 1）
    writeFileSync(path.join(tmpReal, 'test', 'a.txt'), 'alpha-tampered\n', 'utf8');
    const negative = verifyLock(tmpReal);
    const negativeActual = negative.ok ? 0 : 1;

    // 反例三（O-5）：把覆盖率阈值 lines 由 90 改成 50，verify 必须失败且命中 vitest.config.ts
    writeFileSync(configPath, configOriginal.replace('lines: 90', 'lines: 50'), 'utf8');
    const threshold = verifyLock(tmpReal);
    const thresholdActual = threshold.ok ? 0 : 1;

    // 反例四（CR-09）：快照被 `vitest -u` 重写后 verify 必须失败，且命中 .snap 路径
    writeFileSync(snapshotPath, snapshotTampered, 'utf8');
    const snapshot = verifyLock(tmpReal);
    const snapshotActual = snapshot.ok ? 0 : 1;
    const snapshotRel = 'packages/model-provider/test/__snapshots__/demo.test.ts.snap';

    const ok =
      positiveActual === 0 &&
      assertionActual === 1 &&
      negativeActual === 1 &&
      thresholdActual === 1 &&
      snapshotActual === 1 &&
      assertion.drift.some((item) => item.path === 'apps/desktop/src/main/demo.test.ts') &&
      threshold.drift.some((item) => item.path === 'vitest.config.ts') &&
      snapshot.drift.some((item) => item.path === snapshotRel);
    if (!ok) {
      process.stderr.write(
        `[tests-lock] 自测失败：positive=${positiveActual} assertion=${assertionActual} negative=${negativeActual} threshold=${thresholdActual} snapshot=${snapshotActual}\n`,
      );
    }
    return {
      ok,
      positive: { expected: 0, actual: positiveActual },
      negative: { expected: 1, actual: negativeActual },
      assertionChange: {
        expectedExit: 1,
        actualExit: assertionActual,
        driftPaths: assertion.drift.map((item) => item.path),
      },
      thresholdRegression: {
        expectedExit: 1,
        actualExit: thresholdActual,
        driftPaths: threshold.drift.map((item) => item.path),
      },
      snapshotChange: {
        expectedExit: 1,
        actualExit: snapshotActual,
        driftPaths: snapshot.drift.map((item) => item.path),
      },
      lockedTestFiles: positive.testFiles,
    };
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const mode = args.includes('--update')
    ? 'update'
    : args.includes('--self-test')
      ? 'self-test'
      : 'verify';
  if (args.includes('--update') && args.includes('--self-test')) {
    process.stderr.write(`--update 与 --self-test 不能同时使用\n${USAGE}\n`);
    emit({ ok: false, error: 'CONFLICTING_ARGUMENT' });
    return 2;
  }

  if (mode === 'self-test') {
    const extra = args.filter((a) => a !== '--self-test');
    if (extra.length > 0) {
      process.stderr.write(`--self-test 不接受其他参数：${extra.join(' ')}\n${USAGE}\n`);
      emit({ ok: false, error: 'UNKNOWN_ARGUMENT' });
      return 2;
    }
    const result = selfTest();
    process.stderr.write(
      `[tests-lock] 自测 positive=${result.positive.actual} assertion=${result.assertionChange.actualExit} negative=${result.negative.actual} threshold=${result.thresholdRegression.actualExit} lockedTestFiles=${result.lockedTestFiles}\n`,
    );
    emit(result);
    return result.ok ? 0 : 1;
  }

  if (mode === 'update') {
    const rest = args.filter((a) => a !== '--update');
    const ticketIndex = rest.indexOf('--ticket');
    const ticket = ticketIndex >= 0 ? rest[ticketIndex + 1] : undefined;
    const unknown = rest.filter((a, i) => i !== ticketIndex && i !== ticketIndex + 1);
    if (unknown.length > 0) {
      process.stderr.write(`未知参数：${unknown.join(' ')}\n${USAGE}\n`);
      emit({ ok: false, error: 'UNKNOWN_ARGUMENT' });
      return 2;
    }
    if (!ticket || ticket.startsWith('--')) {
      process.stderr.write(`--update 必须提供 --ticket <verifier工单号>\n${USAGE}\n`);
      emit({ ok: false, error: 'TICKET_REQUIRED' });
      return 2;
    }
    const result = updateLock(ROOT, ticket);
    process.stderr.write(`[tests-lock] 已更新 ${LOCK_NAME}，文件数 ${result.files}\n`);
    emit(result);
    return 0;
  }

  const extra = args.filter((a) => a !== '--verify');
  if (extra.length > 0) {
    process.stderr.write(`未知参数：${extra.join(' ')}\n${USAGE}\n`);
    emit({ ok: false, error: 'UNKNOWN_ARGUMENT' });
    return 2;
  }
  const result = verifyLock(ROOT);
  process.stderr.write(
    `[tests-lock] locked=${result.locked} checked=${result.checked} drift=${result.drift.length}\n`,
  );
  for (const item of result.drift) {
    process.stderr.write(`[tests-lock] ${item.path} -> ${item.reason}\n`);
  }
  emit(result);
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[tests-lock] 执行异常：${error?.stack ?? error}\n`);
  emit({ ok: false, error: 'INTERNAL_ERROR' });
  process.exitCode = 2;
}
