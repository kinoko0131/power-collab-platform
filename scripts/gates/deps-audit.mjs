#!/usr/bin/env node
/**
 * gate:deps-audit —— 生产依赖高危漏洞门禁（AGENTS.md §1 高危门禁 / §13.5 DEFERRED 纪律）
 *
 * 用途：实跑 `pnpm audit --json --prod`，对 HIGH/CRITICAL 漏洞判红；
 *      唯一放行方式是该条漏洞已在 config/gates/dependency-deferrals.json 登记 DEFERRED，
 *      且字段齐全、未过 dueMilestone。DEFERRED 不是 SKIP 也不是 PASS：
 *      全部门禁放行输出 verdict=DEFERRED 并显式打印 deferred 条数，pass 计数为 0。
 * 参数：--deferrals <json>   覆盖延期台账路径（默认 config/gates/dependency-deferrals.json）
 *       --audit-json <file>  读取已落盘的 audit JSON（离线复算/自测用；缺省实跑 pnpm）
 *       --self-test          用内存夹具验证六条判定路径，不访问网络
 *       --help
 * 输出：stdout 仅一份 JSON {ok, verdict, counts:{high,critical,deferred,undeferred}, findings[], violations[], deferredEntries[]}
 *      人类可读诊断写入 stderr。
 * 退出码：0 无高危，或全部高危被有效 DEFERRED；1 存在未登记/已过期/字段缺失的高危（FAIL）；
 *        2 参数、audit 命令或台账数据错误（fail-closed）。
 *
 * 背景（B-3）：`pnpm audit --prod` 一直为红（zod 3.25.76，GHSA-mrhx-c7xc-m3w5），但没有任何门禁
 *      实际执行它，§1 的"高危门禁通过"红线无人 enforcement。本脚本把红线变成机器判定；
 *      zod 3→4 属跨全仓 Zod 边界的大版本迁移，单列延期，不在功能 PR 夹带。
 *
 * 作者：Sam（@sam）
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_DEFERRALS = path.join(ROOT, 'config/gates/dependency-deferrals.json');
const BLOCKING = new Set(['high', 'critical']);
/** 延期条目必填字段：缺一即 FAIL（AGENTS.md §13.5：登记不完整不算登记） */
const REQUIRED_FIELDS = [
  'id',
  'package',
  'versionRange',
  'severity',
  'deferredReason',
  'owner',
  'dueMilestone',
  'registeredBy',
  'revalidateBy',
  'plan',
];

const USAGE = `用法：node scripts/gates/deps-audit.mjs [选项]

  --deferrals <json>   延期台账（默认 config/gates/dependency-deferrals.json）
  --audit-json <file>  离线复算：读取 pnpm audit --json 落盘结果
  --self-test          内存夹具自测（CI 可用；不访问网络）
  --help               打印本用法

退出码：0 PASS/DEFERRED / 1 FAIL（未登记或已过期高危）/ 2 数据或环境错误。`;

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function diag(message) {
  process.stderr.write(`[deps-audit] ${message}\n`);
}

/** 语义化版本按数字段比较；仅支持 "A <op> B" 形式的单段比较符拼接范围（如 "<4.6.6"） */
function cmpVersion(a, b) {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function satisfiesRange(version, range) {
  // 中文注释：范围形如 "<4.6.6" 或 ">=1.2.3 <2.0.0"；空格分隔、全部满足才算命中。
  // 解析不了的范围一律判不满足（fail-closed），由调用方产生"未登记"违规。
  for (const part of String(range).trim().split(/\s+/)) {
    const m = /^(<=|>=|<|>|=)(.+)$/.exec(part);
    if (!m) return false;
    const c = cmpVersion(version, m[2]);
    if (m[1] === '<' && !(c < 0)) return false;
    if (m[1] === '<=' && !(c <= 0)) return false;
    if (m[1] === '>' && !(c > 0)) return false;
    if (m[1] === '>=' && !(c >= 0)) return false;
    if (m[1] === '=' && c !== 0) return false;
  }
  return true;
}

/** 日期判过期：dueMilestone 必须是 YYYY-MM-DD；格式不合法视为已过期（fail-closed） */
function isExpired(dueMilestone, today) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dueMilestone));
  if (!m) return true;
  return `${m[1]}${m[2]}${m[3]}` < today.replace(/-/g, '');
}

/** 从 pnpm audit JSON 提取 HIGH/CRITICAL 漏洞；结构不认识时抛错（fail-closed） */
function collectFindings(audit) {
  if (
    !audit ||
    typeof audit !== 'object' ||
    !audit.advisories ||
    typeof audit.advisories !== 'object'
  ) {
    throw new Error('audit JSON 缺少 advisories 结构：拒绝猜测解析');
  }
  const out = [];
  for (const adv of Object.values(audit.advisories)) {
    const sev = String(adv.severity ?? '').toLowerCase();
    if (!BLOCKING.has(sev)) continue;
    const versions = (Array.isArray(adv.findings) ? adv.findings : []).map((f) =>
      String(f.version),
    );
    out.push({
      id: adv.github_advisory_id || `advisory-${adv.id}`,
      pkg: adv.module_name || adv.module || '<unknown>',
      severity: sev,
      versions: versions.length > 0 ? versions : ['<unknown>'],
      range: String(adv.vulnerable_versions ?? ''),
      title: String(adv.title ?? ''),
    });
  }
  return out;
}

/**
 * 判定内核（纯函数，自测直接调用）：
 * 返回 { verdict, counts, findings, violations, deferredEntries }
 */
export function evaluate(audit, deferrals, today) {
  const findings = collectFindings(audit);
  const entries = Array.isArray(deferrals.deferrals) ? deferrals.deferrals : [];
  const violations = [];
  const deferredHits = [];
  const counts = { high: 0, critical: 0, deferred: 0, undeferred: 0 };
  for (const f of findings) counts[f.severity] += 1;

  for (const f of findings) {
    const matches = entries.filter(
      (d) =>
        d &&
        String(d.id) === f.id &&
        String(d.package) === f.pkg &&
        String(d.severity) === f.severity,
    );
    if (matches.length === 0) {
      counts.undeferred += 1;
      violations.push({
        finding: f.id,
        package: f.pkg,
        reason: 'HIGH/CRITICAL 漏洞未登记 DEFERRED',
      });
      continue;
    }
    // 中文注释：同 GHSA 多条登记时，只要有一条字段齐全、版本范围覆盖、未过期，即视为有效延期；
    // 但所有"命中同一条目"的登记都必须字段齐全，否则登记本身不完整，判 FAIL。
    let bad = null;
    let valid = null;
    for (const d of matches) {
      const missing = REQUIRED_FIELDS.filter(
        (k) => d[k] === undefined || String(d[k]).trim() === '',
      );
      if (missing.length > 0) {
        bad = { finding: f.id, package: f.pkg, reason: `延期登记缺字段：${missing.join(',')}` };
        break;
      }
      if (!f.versions.every((v) => satisfiesRange(v, d.versionRange))) continue;
      if (isExpired(d.dueMilestone, today)) {
        bad = {
          finding: f.id,
          package: f.pkg,
          reason: `延期已过 dueMilestone=${d.dueMilestone}，自动升级 FAIL（§13.5）`,
        };
        continue;
      }
      valid = d;
    }
    if (bad) {
      counts.undeferred += 1;
      violations.push(bad);
    } else if (valid) {
      counts.deferred += 1;
      deferredHits.push({
        id: valid.id,
        package: valid.package,
        dueMilestone: valid.dueMilestone,
        owner: valid.owner,
      });
    } else {
      counts.undeferred += 1;
      violations.push({
        finding: f.id,
        package: f.pkg,
        reason: '延期登记的 versionRange 不覆盖当前安装版本',
      });
    }
  }
  const verdict = findings.length === 0 ? 'PASS' : violations.length === 0 ? 'DEFERRED' : 'FAIL';
  return { verdict, counts, findings, violations, deferredEntries: deferredHits };
}

function runSelfTest() {
  const today = '2026-11-05';
  const mkAudit = (sev, id) => ({
    advisories: {
      1: {
        github_advisory_id: id,
        module_name: 'demo-pkg',
        severity: sev,
        vulnerable_versions: '<2.0.0',
        title: 'demo',
        findings: [{ version: '1.0.0' }],
      },
    },
  });
  const good = {
    deferrals: [
      {
        id: 'GHSA-demo-0001',
        package: 'demo-pkg',
        versionRange: '<2.0.0',
        severity: 'high',
        deferredReason: 'r',
        owner: 'o',
        dueMilestone: '2026-12-31',
        registeredBy: 'Sam (@sam)',
        revalidateBy: '2026-12-31',
        plan: 'p',
      },
    ],
  };
  const cases = [];
  const check = (name, cond) => cases.push({ name, pass: cond === true });
  check(
    'clean -> PASS exit0',
    evaluate({ advisories: {} }, { deferrals: [] }, today).verdict === 'PASS',
  );
  check(
    'high undeferred -> FAIL',
    evaluate(mkAudit('high', 'GHSA-x'), { deferrals: [] }, today).verdict === 'FAIL',
  );
  check(
    'high deferred valid -> DEFERRED',
    evaluate(mkAudit('high', 'GHSA-demo-0001'), good, today).verdict === 'DEFERRED',
  );
  const noField = JSON.parse(JSON.stringify(good));
  delete noField.deferrals[0].owner;
  check(
    'deferral missing field -> FAIL',
    evaluate(mkAudit('high', 'GHSA-demo-0001'), noField, today).verdict === 'FAIL',
  );
  const expired = JSON.parse(JSON.stringify(good));
  expired.deferrals[0].dueMilestone = '2025-01-01';
  check(
    'deferral past due -> FAIL',
    evaluate(mkAudit('high', 'GHSA-demo-0001'), expired, today).verdict === 'FAIL',
  );
  check(
    'new critical undeferred -> FAIL',
    evaluate(mkAudit('critical', 'GHSA-new'), good, today).verdict === 'FAIL',
  );
  const badRange = JSON.parse(JSON.stringify(good));
  badRange.deferrals[0].versionRange = '<0.9.0';
  check(
    'versionRange not covering -> FAIL',
    evaluate(mkAudit('high', 'GHSA-demo-0001'), badRange, today).verdict === 'FAIL',
  );
  const all = cases.every((c) => c.pass);
  emit({ ok: all, mode: 'self-test', cases, verdict: all ? 'PASS' : 'FAIL' });
  diag(
    `self-test ${all ? '全绿' : '存在失败'}：${cases.map((c) => `${c.name}=${c.pass ? 'ok' : 'NG'}`).join(' / ')}`,
  );
  return all ? 0 : 1;
}

function main(argv) {
  if (argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (argv.includes('--self-test')) return runSelfTest();

  const pick = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const deferralsPath = pick('--deferrals') ?? DEFAULT_DEFERRALS;
  const auditFile = pick('--audit-json');

  if (!existsSync(deferralsPath)) {
    diag(`延期台账不存在：${path.relative(ROOT, deferralsPath)}（fail-closed，视为无登记）`);
    return 2;
  }
  let deferrals;
  try {
    deferrals = JSON.parse(readFileSync(deferralsPath, 'utf8'));
  } catch (e) {
    diag(`延期台账不是合法 JSON：${e.message}`);
    return 2;
  }

  let audit;
  try {
    if (auditFile) {
      audit = JSON.parse(readFileSync(auditFile, 'utf8'));
      diag(`离线复算：读取 ${auditFile}`);
    } else {
      // pnpm audit 有漏洞时退出码非 0，输出仍是完整 JSON，故忽略退出码只解析 stdout
      const r = spawnSync('pnpm', ['audit', '--json', '--prod'], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      if (typeof r.stdout !== 'string' || r.stdout.trim() === '') {
        diag(
          `pnpm audit --json --prod 无输出（status=${r.status}）：${(r.stderr || '').slice(0, 200)}`,
        );
        return 2;
      }
      audit = JSON.parse(r.stdout);
    }
  } catch (e) {
    diag(`audit JSON 解析失败：${e.message}`);
    return 2;
  }

  const today = new Date().toISOString().slice(0, 10);
  let result;
  try {
    result = evaluate(audit, deferrals, today);
  } catch (e) {
    diag(e.message);
    return 2;
  }
  const payload = {
    ok: result.verdict !== 'FAIL',
    today,
    schemaVersion: deferrals.schemaVersion ?? null,
    ...result,
  };
  emit(payload);
  diag(
    `verdict=${result.verdict} high=${result.counts.high} critical=${result.counts.critical} ` +
      `deferred=${result.counts.deferred}（显式计数，不计入通过） undeferred=${result.counts.undeferred}`,
  );
  for (const v of result.violations) diag(`FAIL: ${v.finding} ${v.package} —— ${v.reason}`);
  if (result.verdict === 'DEFERRED')
    diag('DEFERRED ≠ PASS：以上高危仅被延期，dueMilestone 到期自动判红。');
  return result.verdict === 'FAIL' ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
