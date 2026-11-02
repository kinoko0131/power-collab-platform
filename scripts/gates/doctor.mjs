#!/usr/bin/env node
/**
 * gate:doctor —— 环境探测门禁
 *
 * 规范依据：docs/spec/16 §8.1.7 / docs/spec/33 §3.1
 * 用途：探测 Node / pnpm / Electron / Vitest / Playwright 的实际版本，
 *      与根 package.json 的 engines 与 devDependencies 声明比对，防止环境不符仍跑门禁。
 * 参数：无（--help 打印用法后退出 0；--self-test 在临时夹具内跑正例/反例）
 * 输出：stdout 仅输出一份 JSON：
 *   正常   { ok, checks: [{ name, expected, actual, ok }] }
 *   自测   { ok, positive:{expected,actual}, negative:{expected,actual,failedChecks} }
 *      人类可读诊断写入 stderr。
 * 退出码：0 全部满足；1 任一不满足；2 参数/环境错误。
 *
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = `用法：node scripts/gates/doctor.mjs [--self-test] [--help]

无参数执行环境探测；--self-test 在系统临时目录构造夹具验证"版本不符必红"；
--help 打印本用法并退出 0。`;

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 取版本的数字三段，忽略前缀 v 与预发布后缀；非法返回 null */
function numericParts(version) {
  const m = String(version ?? '')
    .trim()
    .replace(/^v/, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareParts(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** 支持 ">=22.15.0 <23" 形式的最小范围判断（不做依赖，仅覆盖本仓库 engines） */
function satisfiesRange(actual, range) {
  const parts = numericParts(actual);
  if (!parts) return false;
  const tokens = String(range).trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.every((token) => {
    // 允许省略次要段（如 "<23"），缺省位补 0
    const m = token.match(/^(>=|<=|>|<|=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
    if (!m) return false;
    const op = m[1] ?? '=';
    const target = [Number(m[2]), Number(m[3] ?? 0), Number(m[4] ?? 0)];
    const cmp = compareParts(parts, target);
    if (op === '>=') return cmp >= 0;
    if (op === '<=') return cmp <= 0;
    if (op === '>') return cmp > 0;
    if (op === '<') return cmp < 0;
    return cmp === 0;
  });
}

function isRange(value) {
  return (
    typeof value === 'string' && /^(>=|<=|>|<|=|\d)/.test(value.trim()) && /[\s<>=]/.test(value)
  );
}

function detectPnpm() {
  try {
    const out = execFileSync('corepack', ['pnpm', '--version'], {
      encoding: 'utf8',
      timeout: 60000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const line = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .pop();
    return line || 'unknown';
  } catch {
    return 'unknown';
  }
}

/** 依赖版本读取：根 node_modules 优先，其次 apps/desktop（pnpm workspace 提升差异） */
function detectPackageVersion(root, name) {
  const candidates = [
    path.join(root, 'node_modules', name, 'package.json'),
    path.join(root, 'apps', 'desktop', 'node_modules', name, 'package.json'),
  ];
  for (const candidate of candidates) {
    const pkg = readJson(candidate);
    if (pkg && typeof pkg.version === 'string') return pkg.version;
  }
  return 'unknown';
}

/** 对指定根目录做版本比对，返回 checks 列表（root 可注入用于自测） */
function evaluate(root) {
  const rootPkg = readJson(path.join(root, 'package.json')) ?? {};
  const desktopPkg = readJson(path.join(root, 'apps', 'desktop', 'package.json')) ?? {};
  const engines = rootPkg.engines ?? {};

  const checks = [];
  const add = (name, expected, actual) => {
    const exp = expected ?? 'unknown';
    const act = actual ?? 'unknown';
    let ok = false;
    if (exp !== 'unknown' && act !== 'unknown') {
      ok = isRange(exp) ? satisfiesRange(act, exp) : act === exp;
    }
    checks.push({ name, expected: exp, actual: act, ok });
  };

  // Node：期望根 engines.node；pnpm：期望根 engines.pnpm（均为范围表达式）
  add('node', engines.node ?? null, process.version);
  add('pnpm', engines.pnpm ?? null, detectPnpm());

  // Electron 在 workspace 子包声明，兜底读取 apps/desktop 的 devDependencies
  for (const name of ['electron', 'vitest', 'playwright']) {
    const expected =
      (rootPkg.devDependencies ?? {})[name] ?? (desktopPkg.devDependencies ?? {})[name] ?? null;
    add(name, expected, detectPackageVersion(root, name));
  }
  return checks;
}

/**
 * 自测（O-3）：在临时夹具内构造"声明与实际一致"与"声明被改坏"两种场景，
 * 证明版本比对真的会让门禁变红，而不是只打印。
 */
function selfTest() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'doctor-selftest-'));
  const deps = { electron: '1.2.3', vitest: '1.2.3', playwright: '1.2.3' };
  const writeFixture = (electronExpected) =>
    writeFileSync(
      path.join(tmpRoot, 'package.json'),
      `${JSON.stringify(
        {
          name: 'doctor-fixture',
          engines: { node: process.version, pnpm: detectPnpm() },
          devDependencies: { ...deps, electron: electronExpected },
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

  try {
    // 正例：声明 == 实际（node/pnpm 取当前实测值，依赖装到夹具 node_modules）
    for (const [name, version] of Object.entries(deps)) {
      const dir = path.join(tmpRoot, 'node_modules', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, 'package.json'),
        `${JSON.stringify({ name, version })}\n`,
        'utf8',
      );
    }
    writeFixture(deps.electron);
    const positive = evaluate(tmpRoot);
    const positiveActual = positive.every((c) => c.ok) ? 0 : 1;

    // 反例：把 electron 的期望版本改成 9.9.9（实际仍是 1.2.3），必须判定失败
    writeFixture('9.9.9');
    const negative = evaluate(tmpRoot);
    const negativeActual = negative.every((c) => c.ok) ? 0 : 1;

    const ok = positiveActual === 0 && negativeActual === 1;
    return {
      ok,
      positive: { expected: 0, actual: positiveActual },
      negative: {
        expected: 1,
        actual: negativeActual,
        failedChecks: negative.filter((c) => !c.ok).map((c) => c.name),
      },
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
  if (args.includes('--self-test')) {
    if (args.length > 1) {
      process.stderr.write(
        `--self-test 不接受其他参数：${args.filter((a) => a !== '--self-test').join(' ')}\n${USAGE}\n`,
      );
      emit({ ok: false, error: 'UNKNOWN_ARGUMENT' });
      return 2;
    }
    const result = selfTest();
    process.stderr.write(
      `[doctor] 自测 positive=${result.positive.actual} negative=${result.negative.actual} failed=${result.negative.failedChecks.join(',')}\n`,
    );
    emit(result);
    return result.ok ? 0 : 1;
  }
  if (args.length > 0) {
    process.stderr.write(`未知参数：${args.join(' ')}\n${USAGE}\n`);
    emit({ ok: false, error: 'UNKNOWN_ARGUMENT', checks: [] });
    return 2;
  }

  const checks = evaluate(ROOT);
  const ok = checks.every((c) => c.ok);
  for (const c of checks) {
    process.stderr.write(
      `[doctor] ${c.ok ? 'OK  ' : 'FAIL'} ${c.name}: expected=${c.expected} actual=${c.actual}\n`,
    );
  }
  emit({ ok, checks });
  return ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[doctor] 执行异常：${error?.stack ?? error}\n`);
  emit({ ok: false, error: 'INTERNAL_ERROR', checks: [] });
  process.exitCode = 2;
}
