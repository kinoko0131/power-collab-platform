#!/usr/bin/env node
/**
 * gate:acceptance-debt —— 验收欠账台账门禁（spec/51 §6.1「裁决：选 A（建仓内 runner）」第一步）
 *
 * 判据口径（写死，来自 spec/51 §6.1 表格与 §4.3 E7）：判定对象是**有没有未登记的红**，不是「有没有红」。
 *   1) 全部绿 → PASS；2) 有红但每条都在台账内、字段齐全且满足 Z-1~Z-5 → PASS 并打印欠账条数；
 *   3) 任一未登记的红 → FAIL（非零退出）。
 *
 * 为什么指纹必须由门禁现场计算（Z-3）：`caseSha256` / `assertionLines` 只作比对目标、不作计算输入。
 * 否则「把断言改成恒真但保留台账条目」就能让门禁绿而覆盖消失——台账由验收方写、指纹由校验方算，
 * 两处独立才有证据力。同理 `reviewRunId`（Z-4）必须等于本轮 `test:acceptance` 输出算出的指纹，
 * 只刷新 `reviewBy` 日期不算复核。
 *
 * 为什么票据要独立成文件（Z-1）：`registeredByTicket` 指向 `docs/acceptance/tickets/<id>.yaml`，
 * 门禁读该文件并把 `approver` 与台账 `registeredBy` 比对；只校验字符串格式等于让实现方
 * 编个姓名就能过。`registeredBy` 以 `impl-` 开头一律视为自登记 → 未登记。
 *
 * 为什么「跳过 / 未收集」也算红：`gate:no-skip` 明确不扫 docs/**，验收套若靠 skip 变绿无人可拦，
 * 所以 skip/todo/待运行与「磁盘有用例但本轮没收集到」都判成红，且不允许用删用例的方式清账。
 *
 * 参数：
 *   --verify（默认）        执行验收套并按上述口径判定
 *   --skip-run --run-json   复用已有的 vitest json 输出（CI 里避免跑两遍）
 *   --self-test             内存夹具自测判定分支，不跑 vitest、不触碰真实仓库
 *   --help                  打印用法并退出 0
 * 输出：stdout 仅一份 JSON { ok, mode, collected, passed, reds, debtCount, runFingerprint,
 *       unregistered:[{casePath,status,problems}], registered:[...], archivedInPlace, debtCap }；
 *       人类可读诊断写 stderr。退出码：0 通过；1 不通过；2 参数或环境错误。
 *
 * 作者：Sam（@sam）
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// 仓库相对路径 → 绝对路径的唯一换算点（判定与报错都用工作区绝对根，AGENTS.md §12）
const abs = (rel) => path.join(ROOT, rel);
const CONFIG_REL = 'vitest.acceptance.config.ts';
const LEDGER_REL = 'docs/acceptance/acceptance-debt.json';
const TICKET_DIR_REL = 'docs/acceptance/tickets';
const HISTORY_DIR_REL = 'docs/acceptance/debt-history';
const ACCEPT_REL = 'docs/acceptance';
const IMPL_PREFIX = 'impl-';
const BASELINE_MARK = '"baseline": true';
const REQUIRED_FIELDS = [
  'casePath',
  'failureSummary',
  'registeredBy',
  'registeredByTicket',
  'reason',
  'reviewBy',
  'reviewRunId',
  'caseSha256',
  'assertionLines',
];

const USAGE = `用法：node scripts/gates/acceptance-debt.mjs [--verify | --skip-run --run-json <file> | --self-test | --help]

--verify              默认：跑 vitest.acceptance.config.ts 并按「未登记红即 FAIL」判定
--skip-run            不重新执行 vitest，需配合 --run-json 传入已有 JSON 输出
--run-json <file>     已有的 vitest --reporter=json 输出文件
--self-test           内存夹具自测判定分支（不跑 vitest、不写仓库）
--help                打印本用法并退出 0`;

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** 断言条数口径：含断言调用的「行数」（Z-3 需要跨提交稳定；按出现次数计会被换行与链式写法干扰） */
export function countAssertionLines(text) {
  return text
    .split('\n')
    .filter(
      (line) =>
        /(^|[^.\w])expect\s*\(/u.test(line) ||
        /(^|[^.\w])assert\s*[.(]/u.test(line) ||
        /\bawait\s+expect\b/u.test(line),
    ).length;
}

// ANSI 序列用运行时拼接构造而非正则字面量：字面量会命中 eslint no-control-regex，
// 而 vitest JSON 报告的消息字段确实携带色码，必须先去色再取判定行。
const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'gu');

/** 失败摘要归一：去 ANSI、只取第一处判定行并限长，保证指纹不受堆栈行号抖动影响 */
export function normalizeFailure(messages) {
  for (const raw of messages ?? []) {
    const line = String(raw)
      .replace(ANSI_RE, '')
      .split('\n')
      .map((item) => item.trim())
      .find((item) => item.length > 0);
    if (line !== undefined) return line.slice(0, 300);
  }
  return '';
}

/** 单条红的复核指纹（Z-4）：只由本轮实跑结果算出，台账里的值仅作比对目标 */
export function caseRunId(red) {
  return sha256(`acceptance-v1|${red.casePath}|${red.caseSha256}|${red.status}|${red.failureText}`);
}

/** 整轮指纹：季度复核可绑定整轮输出，避免逐条改日期式「假复核」 */
export function runFingerprint(reds, greens) {
  const lines = [
    ...greens.map((rel) => `${rel}:green`),
    ...reds.map((red) => `${red.casePath}:red:${red.caseSha256}:${red.failureText}`),
  ].sort();
  return sha256(lines.join('\n'));
}

/** 票据（Z-1）：只读扁平 `key: value`，approver 必须与台账 registeredBy 完全一致 */
export function readTicket(ticketId, reader) {
  if (typeof ticketId !== 'string' || ticketId.trim() === '') {
    return { ok: false, problems: ['registeredByTicket 为空'] };
  }
  if (!/^[A-Za-z0-9._-]+$/u.test(ticketId))
    return { ok: false, problems: [`票据 id 非法：${ticketId}`] };
  const rel = `${TICKET_DIR_REL}/${ticketId}.yaml`;
  const text = reader(rel);
  if (text === null) return { ok: false, problems: [`票据文件不存在：${rel}`] };
  const approver = text.match(/^approver:\s*(\S+)\s*$/mu)?.[1];
  const id = text.match(/^id:\s*(\S+)\s*$/mu)?.[1];
  const problems = [];
  if (approver === undefined) problems.push(`票据 ${ticketId} 缺 approver 字段`);
  if (id !== undefined && id !== ticketId) problems.push(`票据文件名与 id 不一致（${id}）`);
  return { ok: problems.length === 0, approver, problems };
}

/** 季度换算：2026Q4 -> 2026Q3；用于 Z-2 找上一季度快照 */
export function previousQuarter(quarter) {
  const m = /^(\d{4})Q([1-4])$/u.exec(quarter ?? '');
  if (!m) return null;
  const year = Number(m[1]);
  const index = Number(m[2]);
  return index === 1 ? `${year - 1}Q4` : `${year}Q${index - 1}`;
}

/** reviewBy 必须是 ISO 日期且未过期：逾期条目按「未登记」处理（spec/51 配套条款 3） */
export function reviewExpired(reviewBy, today) {
  const m = /^(\d{4}-\d{2}-\d{2})/u.exec(String(reviewBy ?? ''));
  if (!m) return 'reviewBy 不是 YYYY-MM-DD';
  return m[1] < today ? `reviewBy ${m[1]} 已过期（今天 ${today}）` : null;
}

/**
 * 台账条目判定（纯函数，自测直接喂夹具）。
 * metaProvider 是 Z-3 的关键：现场算 sha256/断言条数的入口，台账值只当比对目标。
 */
export function judgeEntry(red, entry, context) {
  const problems = [];
  if (entry === undefined) return ['台账中没有该用例条目'];
  for (const field of REQUIRED_FIELDS) {
    const value = entry[field];
    if (value === undefined || value === null || String(value).trim() === '')
      problems.push(`字段缺失或为空：${field}`);
  }
  if (entry.casePath !== red.casePath) problems.push('casePath 与实跑用例不一致');
  const registeredBy = String(entry.registeredBy ?? '');
  if (registeredBy.startsWith(IMPL_PREFIX))
    problems.push(`实现方自登记（registeredBy=${registeredBy}）`);
  const ticket = readTicket(entry.registeredByTicket, context.readText);
  if (!ticket.ok) problems.push(...ticket.problems);
  else if (ticket.approver !== registeredBy)
    problems.push(`票据批准人 ${ticket.approver} != registeredBy ${registeredBy}`);
  const expired = reviewExpired(entry.reviewBy, context.today);
  if (expired !== null) problems.push(expired);
  const meta = context.metaOf(red.casePath);
  if (meta === null) problems.push('用例文件不在磁盘上（禁止用删用例清账）');
  else {
    if (meta.assertionLines === 0) problems.push('用例没有任何断言（恒真/空用例）');
    if (String(entry.caseSha256) !== meta.caseSha256)
      problems.push(`caseSha256 与现场计算不符（现场 ${meta.caseSha256}）`);
    if (Number(entry.assertionLines) !== meta.assertionLines)
      problems.push(`assertionLines 与现场计算不符（现场 ${meta.assertionLines}）`);
  }
  const runId = String(entry.reviewRunId ?? '');
  if (runId !== '' && runId !== red.runId && runId !== context.runFingerprint)
    problems.push('reviewRunId 对不上本轮运行输出（只改日期不算复核，Z-4）');
  return problems;
}

/** Z-5：baseline 只认首次接入的那一次提交；后续提交再含该字段即 FAIL */
export function judgeBaseline(entriesWithBaseline, baselineState) {
  if (entriesWithBaseline.length === 0) return [];
  if (!baselineState.tracked)
    return [`baseline 条目只存在于工作区（台账 ${LEDGER_REL} 尚未随接入提交落库）`];
  const problems = [];
  if (baselineState.commitsWithMark.length === 0)
    problems.push(`git 历史中找不到首次引入 ${BASELINE_MARK} 的提交`);
  if (baselineState.commitsWithMark.length > 1)
    problems.push(
      `baseline 字段出现在 ${baselineState.commitsWithMark.length} 个提交（只允许首次接入那一次，Z-5）`,
    );
  if (baselineState.headHasMark && baselineState.headSha !== baselineState.firstCommit)
    problems.push('当前 HEAD 仍在引入新的 baseline 条目（基线封存已被复用，Z-5）');
  return problems;
}

/** Z-2：欠账条数不得高于上一季度快照；有历史目录却缺上一季度快照时 fail-closed */
export function judgeDebtCap(debtCount, ledgerQuarter, historyReader) {
  const quarters = historyReader();
  if (quarters.length === 0)
    return { ok: true, note: '无历史快照（首轮基线），本次不做上限比较', limit: null };
  const prev = previousQuarter(ledgerQuarter);
  if (prev === null || !quarters.includes(prev))
    return {
      ok: false,
      note: `欠账上限无法核对：缺上一季度快照 ${HISTORY_DIR_REL}/${prev}.json`,
      limit: null,
    };
  const snapshot = historyReader(prev);
  const limit = Array.isArray(snapshot?.entries) ? snapshot.entries.length : 0;
  return debtCount > limit
    ? { ok: false, note: `欠账 ${debtCount} 条高于上一季度（${prev}）${limit} 条`, limit }
    : { ok: true, note: `欠账 ${debtCount} 条未高于上一季度（${prev}）${limit} 条`, limit };
}

/**
 * 主判定（纯函数，便于自测）：输入本轮 vitest 结果 + 磁盘用例清单 + 台账 + 环境读取器。
 */
export function judge({ files, json, ledger, context }) {
  const results = new Map();
  for (const result of json.testResults ?? []) {
    const rel = path
      .relative(ROOT, result.name ?? '')
      .split(path.sep)
      .join('/');
    results.set(rel, result);
  }
  const greens = [];
  const reds = [];
  for (const rel of files) {
    const result = results.get(rel);
    const meta = context.metaOf(rel);
    const base = {
      casePath: rel,
      caseSha256: meta?.caseSha256 ?? 'missing',
      assertionLines: meta?.assertionLines ?? 0,
    };
    if (result === undefined) {
      reds.push({ ...base, status: 'not-collected', failureText: '用例在磁盘上但本轮未被收集' });
      continue;
    }
    const assertions = result.assertionResults ?? [];
    const skipped = assertions.filter((a) => ['skipped', 'pending', 'todo'].includes(a.status));
    const failed = assertions.filter((a) => a.status === 'failed');
    if (assertions.length === 0 && result.status !== 'passed') {
      reds.push({
        ...base,
        status: 'load-error',
        failureText: normalizeFailure([result.message ?? '用例文件未能加载/无测试']),
      });
    } else if (skipped.length > 0) {
      reds.push({
        ...base,
        status: 'skipped',
        failureText: `skip/todo/pending 用例 ${skipped.length} 条（no-skip 不扫 docs/**，此处必须拦）`,
      });
    } else if (failed.length > 0) {
      reds.push({
        ...base,
        status: 'failed',
        failureText: normalizeFailure(failed.map((a) => (a.failureMessages ?? [])[0])),
      });
    } else greens.push(rel);
  }
  for (const rel of results.keys())
    if (!files.includes(rel))
      reds.push({
        casePath: rel,
        caseSha256: 'ghost',
        assertionLines: 0,
        status: 'not-on-disk',
        failureText: '本轮收集到但磁盘上没有该用例（收集面被改写）',
      });
  const withRun = reds.map((red) => ({ ...red, runId: caseRunId(red) }));
  // 局部名不得与函数 runFingerprint 同名（const 遮蔽会在下一行触发自引用 TDZ 错误）
  const fingerprint = runFingerprint(withRun, greens);
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  const byPath = new Map(entries.map((entry) => [String(entry?.casePath ?? ''), entry]));
  const registered = [];
  const unregistered = [];
  for (const red of withRun) {
    const problems = judgeEntry(red, byPath.get(red.casePath), {
      ...context,
      runFingerprint: fingerprint,
    });
    if (problems.length === 0) registered.push({ casePath: red.casePath, runId: red.runId });
    else
      unregistered.push({ casePath: red.casePath, status: red.status, runId: red.runId, problems });
  }
  const baselineProblems = judgeBaseline(
    entries.filter((entry) => entry?.baseline === true),
    context.baselineState,
  );
  const debtCap = judgeDebtCap(entries.length, ledger?.quarter, context.readHistory);
  const ok =
    unregistered.length === 0 && baselineProblems.length === 0 && debtCap.ok && files.length > 0;
  return {
    ok,
    collected: files.length,
    passed: greens.length,
    reds: withRun.length,
    debtCount: entries.length,
    runFingerprint: fingerprint,
    registered,
    unregistered,
    baselineProblems,
    debtCap: debtCap.note,
    ...(files.length === 0 ? { error: 'NO_CASE_COLLECTED' } : {}),
  };
}

/* ------------------------------------------------------------------ 真实环境适配 */

function listCaseFiles(root = ROOT) {
  const base = path.join(root, ACCEPT_REL);
  if (!existsSync(base)) return [];
  const out = [];
  for (const module of readdirSync(base)) {
    const casesDir = path.join(base, module, 'cases');
    if (!existsSync(casesDir) || !statSync(casesDir).isDirectory()) continue;
    for (const name of readdirSync(casesDir)) {
      if (!/\.test\.ts$/u.test(name)) continue;
      out.push(`${ACCEPT_REL}/${module}/cases/${name}`);
    }
  }
  return out.sort();
}

/** 归档轮次用例（docs/acceptance/<模块>/<轮次>/cases）：本门禁不判定，只如实上报条数 */
function listArchivedCaseFiles() {
  const base = abs(ACCEPT_REL);
  if (!existsSync(base)) return 0;
  let count = 0;
  for (const top of readdirSync(base)) {
    if (!/^(M\d|G\d)/u.test(top)) continue;
    const roundDir = path.join(base, top);
    if (!statSync(roundDir).isDirectory()) continue;
    for (const round of readdirSync(roundDir)) {
      const cases = path.join(roundDir, round, 'cases');
      if (!existsSync(cases) || !statSync(cases).isDirectory()) continue;
      count += readdirSync(cases).filter((name) => /\.test\.tsx?$/u.test(name)).length;
    }
  }
  return count;
}

function makeMetaOf(root = ROOT) {
  const cache = new Map();
  return (rel) => {
    if (cache.has(rel)) return cache.get(rel) ?? null;
    const absRel = path.join(root, rel);
    if (!existsSync(absRel)) {
      cache.set(rel, null);
      return null;
    }
    const text = readFileSync(absRel, 'utf8');
    const meta = {
      casePath: rel,
      caseSha256: sha256(text),
      assertionLines: countAssertionLines(text),
      text,
    };
    cache.set(rel, meta);
    return meta;
  };
}

function makeReadText(root = ROOT) {
  return (rel) => {
    const absRel = path.join(root, rel);
    return existsSync(absRel) ? readFileSync(absRel, 'utf8') : null;
  };
}

/** Z-5 取证：git log -S 找首次引入 baseline 字段的提交，并统计仍含该字段的提交数 */
function baselineState(root = ROOT) {
  const git = (args) => {
    try {
      // stderr 必须吞掉：台账尚未入库时 `git show HEAD:<ledger>` 会打 fatal，混进门禁日志会误导
      return execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return null;
    }
  };
  const headSha = git(['rev-parse', 'HEAD'])?.trim() ?? null;
  if (headSha === null)
    return {
      tracked: false,
      headSha: null,
      firstCommit: null,
      commitsWithMark: [],
      headHasMark: false,
    };
  const log = git(['log', '--format=%H', '--reverse', '-S', BASELINE_MARK, '--', LEDGER_REL]);
  const commitsWithMark = [];
  for (const sha of (log ?? '').trim().split('\n').filter(Boolean)) {
    const blob = git(['show', `${sha}:${LEDGER_REL}`]);
    if (blob !== null && blob.includes(BASELINE_MARK)) commitsWithMark.push(sha);
  }
  const headBlob = git(['show', `HEAD:${LEDGER_REL}`]);
  return {
    tracked: headBlob !== null,
    headSha,
    firstCommit: commitsWithMark[0] ?? null,
    commitsWithMark,
    headHasMark: headBlob !== null && headBlob.includes(BASELINE_MARK),
  };
}

function makeReadHistory(root = ROOT) {
  const dir = path.join(root, HISTORY_DIR_REL);
  return (quarter) => {
    if (quarter === undefined)
      return existsSync(dir)
        ? readdirSync(dir)
            .filter((name) => /^[0-9]{4}Q[1-4]\.json$/u.test(name))
            .map((name) => name.replace('.json', ''))
        : [];
    try {
      return JSON.parse(readFileSync(path.join(dir, `${quarter}.json`), 'utf8'));
    } catch {
      return null;
    }
  };
}

function runVitest(root = ROOT) {
  // 临时目录只放 JSON 报告，跑完即删，避免把运行垃圾写进工作树
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'acceptance-gate-'));
  const outFile = path.join(outDir, 'acceptance-run.json');
  const bin = path.join(root, 'node_modules', '.bin', 'vitest');
  if (!existsSync(bin)) throw new Error(`找不到 vitest：${bin}（先 pnpm install）`);
  const child = spawnSync(
    bin,
    ['run', '--config', CONFIG_REL, '--reporter=json', `--outputFile=${outFile}`],
    {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  if (child.error !== undefined) {
    rmSync(outDir, { recursive: true, force: true });
    throw new Error(`vitest 执行失败：${child.error.message}`);
  }
  if (!existsSync(outFile)) {
    rmSync(outDir, { recursive: true, force: true });
    throw new Error(
      `vitest 未产出 JSON 报告（退出码 ${child.status}）：${String(child.stderr ?? '').slice(-400)}`,
    );
  }
  const json = JSON.parse(readFileSync(outFile, 'utf8'));
  rmSync(outDir, { recursive: true, force: true });
  return json;
}

function verify() {
  if (!existsSync(abs(CONFIG_REL))) {
    process.stderr.write(`[acceptance-debt] 缺少验收配置 ${CONFIG_REL}\n`);
    return { ok: false, mode: 'verify', error: 'MISSING_CONFIG' };
  }
  if (!existsSync(abs(LEDGER_REL))) {
    // 台账缺失不等于 FAIL：spec/51 §6.1 判定表第一行是「全部绿 → PASS」，与台账无关。
    // 缺失台账的真实后果是：任何红都必然「未登记」→ FAIL，判定方向仍然是收紧而非放行。
    process.stderr.write(`[acceptance-debt] 台账 ${LEDGER_REL} 不存在：本轮所有红将按未登记判定\n`);
  }
  let json;
  try {
    json = runVitest();
  } catch (error) {
    process.stderr.write(`[acceptance-debt] ${error.message}\n`);
    return { ok: false, mode: 'verify', error: 'RUN_FAILED' };
  }
  return judgeWithRealEnv(json);
}

function judgeWithRealEnv(json) {
  // 台账缺失按空台账处理：红全部判「未登记」（FAIL），全绿仍可 PASS——判定方向只收紧不放宽
  const ledger = existsSync(abs(LEDGER_REL))
    ? JSON.parse(readFileSync(abs(LEDGER_REL), 'utf8'))
    : { quarter: null, entries: [] };
  const result = judge({
    files: listCaseFiles(),
    json,
    ledger,
    context: {
      today: new Date().toISOString().slice(0, 10),
      metaOf: makeMetaOf(),
      readText: makeReadText(),
      readHistory: makeReadHistory(),
      baselineState: baselineState(),
    },
  });
  return { ...result, mode: 'verify', archivedInPlace: listArchivedCaseFiles() };
}

/* ------------------------------------------------------------------ 自测 */

function selfTest() {
  const text = `import { describe, expect, it } from 'vitest';\ndescribe('x', () => {\n  it('y', () => {\n    expect(1).toBe(1);\n    expect(2).toBe(2);\n  });\n});\n`;
  const meta = {
    casePath: 'docs/acceptance/AAA/cases/TC-AAA-01-A.test.ts',
    caseSha256: sha256(text),
    assertionLines: 2,
  };
  // 夹具的 result.name 必须是「ROOT 下的绝对路径」：judge 用 path.relative(ROOT, name) 与磁盘清单对齐，
  // 用 /fixture 前缀会同时制造「not-collected」假红与「ghost」假红，正例分支永远测不到。
  const json = {
    testResults: [
      {
        name: path.join(ROOT, meta.casePath),
        status: 'failed',
        assertionResults: [
          { status: 'failed', failureMessages: ['AssertionError: 判据缺口：能力面不存在'] },
        ],
      },
    ],
  };
  const casePath = meta.casePath;
  const red = { ...meta, status: 'failed', failureText: 'AssertionError: 判据缺口：能力面不存在' };
  const runId = caseRunId(red);
  const validEntry = {
    casePath,
    failureSummary: '能力面缺失',
    registeredBy: 'verifier:qa',
    registeredByTicket: 'T-1',
    reason: '模块未实现',
    reviewBy: '2099-01-01',
    reviewRunId: runId,
    caseSha256: meta.caseSha256,
    assertionLines: 2,
  };
  const ticket = { 'T-1.yaml': 'id: T-1\napprover: verifier:qa\n' };
  const ctx = (entry, over = {}) => ({
    today: '2026-11-04',
    metaOf: (rel) => (rel === casePath ? meta : null),
    readText: (rel) => ticket[rel.replace(`${TICKET_DIR_REL}/`, '')] ?? null,
    readHistory: () => [],
    baselineState: {
      tracked: false,
      headSha: 'h',
      firstCommit: null,
      commitsWithMark: [],
      headHasMark: false,
    },
    ...over,
  });
  const run = (entries, context = ctx()) =>
    judge({ files: [casePath], json, ledger: { quarter: '2026Q4', entries }, context });
  const cases = [];
  const record = (name, expected, result) =>
    cases.push({
      name,
      expected,
      actual: result.ok,
      debtCount: result.debtCount,
      reason:
        (result.unregistered[0]?.problems ?? result.baselineProblems ?? [result.debtCap])[0] ?? '',
      passed: result.ok === expected,
    });

  record('unregistered-red-fails', false, run([]));
  record('registered-red-passes', true, run([validEntry]));
  const wrongApprover = { ...validEntry, registeredBy: 'verifier:other' };
  record('approver-mismatch-fails', false, run([wrongApprover]));
  record('expired-reviewby-fails', false, run([{ ...validEntry, reviewBy: '2020-01-01' }]));
  record(
    'stale-fingerprint-fails',
    false,
    run([{ ...validEntry, caseSha256: sha256('tampered') }]),
  );
  record(
    'self-registration-fails',
    false,
    run([{ ...validEntry, registeredBy: 'impl-fe', registeredByTicket: 'T-1' }]),
  );
  const baselineEntries = [{ ...validEntry, baseline: true }];
  record(
    'second-baseline-fails',
    false,
    run(
      baselineEntries,
      ctx(baselineEntries, {
        baselineState: {
          tracked: true,
          headSha: 'h2',
          firstCommit: 'h1',
          commitsWithMark: ['h1', 'h2'],
          headHasMark: true,
        },
      }),
    ),
  );
  record(
    'debt-over-cap-fails',
    false,
    run(
      [validEntry],
      ctx(validEntry, { readHistory: (q) => (q === undefined ? ['2026Q3'] : { entries: [] }) }),
    ),
  );
  // Z-4：只刷日期不给当轮运行指纹 → 未登记
  record('stale-review-run-id-fails', false, run([{ ...validEntry, reviewRunId: 'e'.repeat(64) }]));
  // Z-3 另一半：断言条数与现场计算不符（删断言保哈希之外的篡改面）
  record('assertion-lines-tamper-fails', false, run([{ ...validEntry, assertionLines: 5 }]));
  // Z-1 另一半：票据文件不存在（不能只靠字段字符串）
  record('missing-ticket-fails', false, run([{ ...validEntry, registeredByTicket: 'T-404' }]));
  // skip/todo 视同红且无登记通道：no-skip 不扫 docs/**，此处必须拦
  const skipJson = {
    testResults: [
      {
        name: path.join(ROOT, casePath),
        status: 'passed',
        assertionResults: [{ status: 'skipped' }],
      },
    ],
  };
  record(
    'skipped-case-fails',
    false,
    judge({
      files: [casePath],
      json: skipJson,
      ledger: { quarter: '2026Q4', entries: [] },
      context: ctx(),
    }),
  );
  // 判定表第一行：全部绿 → PASS（且不需要台账）
  const greenJson = {
    testResults: [
      { name: path.join(ROOT, casePath), status: 'passed', assertionResults: [{ status: 'pass' }] },
    ],
  };
  record(
    'all-green-passes',
    true,
    judge({
      files: [casePath],
      json: greenJson,
      ledger: { quarter: '2026Q4', entries: [] },
      context: ctx(),
    }),
  );
  // 空收集面不得静默放行（收集配置被改写就是事故）
  record(
    'no-cases-collected-fails',
    false,
    judge({
      files: [],
      json: greenJson,
      ledger: { quarter: '2026Q4', entries: [] },
      context: ctx(),
    }),
  );
  // 台账有登记但本轮没收集到 → 不许用删用例清账
  record(
    'deleted-case-with-entry-fails',
    false,
    judge({
      files: [],
      json: skipJson,
      ledger: { quarter: '2026Q4', entries: [validEntry] },
      context: ctx(),
    }),
  );
  // Z-5 正例：首次接入提交内的 baseline 允许通过
  const firstBaselineState = {
    tracked: true,
    headSha: 'h1',
    firstCommit: 'h1',
    commitsWithMark: ['h1'],
    headHasMark: true,
  };
  record(
    'first-baseline-passes',
    true,
    run(baselineEntries, ctx(baselineEntries, { baselineState: firstBaselineState })),
  );
  // Z-2 正例：欠账等于上一季度快照（持平不算增加）
  record(
    'debt-at-cap-passes',
    true,
    run(
      [validEntry],
      ctx(validEntry, {
        readHistory: (q) => (q === undefined ? ['2026Q3'] : { entries: [validEntry] }),
      }),
    ),
  );
  const ok = cases.every((item) => item.passed);
  return { ok, mode: 'self-test', cases, assertionLinesOfFixture: meta.assertionLines };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (args.includes('--self-test')) {
    const result = selfTest();
    process.stderr.write(
      `[acceptance-debt] 自测 ${result.cases.length} 项：${result.cases.map((c) => `${c.name}=${c.passed ? 'ok' : 'BAD'}`).join(' ')}\n`,
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  let result;
  if (args.includes('--skip-run')) {
    const idx = args.indexOf('--run-json');
    const file = idx >= 0 ? args[idx + 1] : undefined;
    if (!file || !existsSync(file)) {
      process.stderr.write(`--skip-run 需要 --run-json <已存在的 JSON 文件>\n${USAGE}\n`);
      process.stdout.write(
        `${JSON.stringify({ ok: false, mode: 'verify', error: 'RUN_JSON_MISSING' }, null, 2)}\n`,
      );
      return 2;
    }
    result = judgeWithRealEnv(JSON.parse(readFileSync(file, 'utf8')));
  } else {
    const extra = args.filter((a) => a !== '--verify');
    if (extra.length > 0) {
      process.stderr.write(`未知参数：${extra.join(' ')}\n${USAGE}\n`);
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: 'UNKNOWN_ARGUMENT' }, null, 2)}\n`,
      );
      return 2;
    }
    result = verify();
  }
  process.stderr.write(
    `[acceptance-debt] collected=${result.collected ?? 0} passed=${result.passed ?? 0} reds=${result.reds ?? 0} 已登记欠账=${result.debtCount ?? 0} 未登记红=${result.unregistered?.length ?? 0} 归档未转写=${result.archivedInPlace ?? 0}\n`,
  );
  for (const item of result.unregistered ?? [])
    process.stderr.write(
      `[acceptance-debt] 未登记红 ${item.casePath}（${item.status}）：${item.problems.join('；')}\n`,
    );
  for (const problem of result.baselineProblems ?? [])
    process.stderr.write(`[acceptance-debt] Z-5 ${problem}\n`);
  if (result.debtCap) process.stderr.write(`[acceptance-debt] Z-2 ${result.debtCap}\n`);
  if (result.ok) process.stderr.write('[acceptance-debt] PASS：无未登记的红\n');
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[acceptance-debt] 执行异常：${error?.stack ?? error}\n`);
  process.stdout.write(`${JSON.stringify({ ok: false, error: 'INTERNAL_ERROR' }, null, 2)}\n`);
  process.exitCode = 2;
}
