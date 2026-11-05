#!/usr/bin/env node
/**
 * gate:egress-bundle-guard —— 「预览出网闸门」在**构建产物**里必须与源码同源（防构建漂移）
 *
 * 规范依据：AGENTS.md §6（安全改动必须有回归）、§12（打包不是常规门禁，本脚本只在产物已生成后判定）、
 *          docs/spec/51 §4.3 E0（发布产物机器判定）；判据对象是安全审查复验 N-1 的落点。
 *
 * 背景（2026-11-05 实测残留）：`apps/desktop/dist/main/index.js`（Nov-5 01:08 产物）打包时间早于 N-1 修复，
 * 源码 `PREVIEW_REQUEST_GATE_URL_FILTERS` 已声明 ws 与 wss 两条通配过滤器，产物里却一条都没有；
 * 真实 Electron 复验证明闸门对 ws/wss 握手确实生效（源码是对的），但按当天产物出包会静默丢掉这条控制。
 * 单测、契约、安全门禁全部跑在**源码**上，没有任何一条门禁看过**产物**——这类回归当时无人可拦。
 *
 * 判定内核（三向对账；不是"某字符串缺失就红"那么弱）：
 *   1) 来源下限：源码声明的过滤器集合必须包含 REQUIRED_PROTOCOL_FILTERS（ws/wss）。
 *      缺了判 `egress-source-missing-required-protocol`——源码被弱化时，"产物与弱化后的源码完全一致"
 *      也不许通过；这正是只看产物字符串会漏掉的那一类。
 *   2) 来源→产物漂移：源码声明的**每一条**过滤器字面量都必须原样出现在产物里，缺哪条报哪条
 *      （`egress-filter-missing-in-bundle`）。比对基准取自源码本身，新增协议会自动纳入要求。
 *   3) 判定代码在场：挂载/监听/审计/取消/主机清单/解析复核六组标记在产物中各自至少命中一条
 *      （`egress-marker-missing-in-bundle`）。只剩过滤器数组、把 `cancel` 或审计行摇掉的产物同样判红。
 *   4) fail-closed：源码数组解析不出、产物文件缺失、参数非法 → 退出码 2，不猜、不降级。
 *
 * 能证明：文本级结构证据——产物与源码在"过滤器清单 + 闸门判定骨架"上同源。
 * 不能证明：产物运行期确实取消了一条 ws 握手。那是真实 Electron 行为，见
 *          `apps/desktop/src/e2e/preview-egress-ws.test.ts`（端到端用例）与
 *          `scripts/evidence/preview-ws-egress-evidence.mjs`（三态复测取证，非门禁）。本脚本不假装覆盖。
 *
 * 参数：node scripts/gates/egress-bundle-guard.mjs [--bundle <file|dir|app.asar|.app>] [--source <file>]
 *       node scripts/gates/egress-bundle-guard.mjs --self-test
 *       node scripts/gates/egress-bundle-guard.mjs --help
 * 输出：stdout 仅一份 JSON {ok, mode, source, bundle, sourceFilters, bundleFilters, checks, violations}；
 *      人类可读诊断写 stderr。
 * 退出码：0 PASS；1 FAIL（来源弱化 / 产物漂移 / 判定标记缺失）；2 参数、文件或来源格式错误。
 *
 * 登记方式：发布/构建阶段按需门禁，**不进 g0 链**（AGENTS.md §12）；CI 以 `--self-test` 验证判定内核，
 *          并在 `pnpm build:desktop` 之后对真实产物真跑一次。
 *          `scripts/gates/package-hygiene.mjs --require-egress-gate` 复用本文件的 `runEgressGuard()`，
 *          使 E0「包内判定」与「产物漂移」在同一条包门禁下出同一份证据，判定规则只有一份。
 *
 * 作者：Sam（@sam）
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** 过滤器清单的唯一来源：源码常量（不是产物，也不是本脚本里的副本） */
export const GATE_FILTERS_CONST = 'PREVIEW_REQUEST_GATE_URL_FILTERS';
export const DEFAULT_SOURCE_REL = 'apps/desktop/src/main/preview-service.ts';
export const DEFAULT_BUNDLE_REL = 'apps/desktop/dist/main/index.js';

/**
 * 协议硬下限：无论源码怎么写，ws/wss 握手都必须被请求闸门覆盖（安全审查 N-1 的结论）。
 * 这一条刻意**不**从源码推导——否则削弱源码即可让门禁自我满足。
 */
export const REQUIRED_PROTOCOL_FILTERS = Object.freeze(['ws://*/*', 'wss://*/*']);

/** 判定骨架标记：每组至少命中一条alternatives，全组落空即判红 */
export const GATE_MARKER_GROUPS = Object.freeze([
  { name: 'gate-entry', alternatives: ['armPreviewRequestEgressGate', GATE_FILTERS_CONST] },
  { name: 'listener-registration', alternatives: ['onBeforeRequest'] },
  { name: 'deny-audit-event', alternatives: ['preview.egress_denied'] },
  { name: 'cancel-decision', alternatives: ['cancel: true', 'cancel:true', 'cancel:!0'] },
  { name: 'host-allowlist-decision', alternatives: ['host-not-allowlisted'] },
  {
    name: 'resolved-address-recheck',
    alternatives: ['requiresResolvedAddressCheck', 'resolved-address-blocked'],
  },
]);

const USAGE = `用法：node scripts/gates/egress-bundle-guard.mjs [选项]

  --bundle <path>   产物路径：JS 文件 / 目录（递归取 *.js *.cjs）/ app.asar / .app
                    默认 apps/desktop/dist/main/index.js
  --source <path>   过滤器清单所在源码，默认 apps/desktop/src/main/preview-service.ts
  --self-test       临时目录夹具自测判定内核（含"弱化源码"与"产物漂移"两条反例）
  --help            打印本用法

退出码：0 PASS / 1 FAIL / 2 参数或环境错误（fail-closed）。`;

const diag = (message) => process.stderr.write(`[egress-bundle-guard] ${message}\n`);
const emit = (payload) => process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);

/**
 * 从文本里取 `NAME ... = [ ... ]` 的字符串条目。
 * 不用单条正则：TS 的类型标注 `readonly string[]` 自带方括号，正则极易把类型段当数组。
 * 解析失败返回 null，由调用方按 fail-closed 处理（绝不"当作没有要求"放行）。
 */
export function extractFilterList(text, constName = GATE_FILTERS_CONST) {
  const declaredAt = text.indexOf(constName);
  if (declaredAt === -1) return null;
  const equals = text.indexOf('=', declaredAt + constName.length);
  if (equals === -1) return null;
  const open = text.indexOf('[', equals);
  if (open === -1) return null;
  const close = text.indexOf(']', open);
  if (close === -1) return null;
  const body = text.slice(open + 1, close);
  const found = [...body.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]);
  return found.length > 0 ? [...new Set(found)] : null;
}

/** 标记组命中情况：返回每组实际命中的第一条 */
export function matchMarkers(bundleText, groups = GATE_MARKER_GROUPS) {
  return groups.map((group) => ({
    name: group.name,
    matched: group.alternatives.find((needle) => bundleText.includes(needle)) ?? null,
  }));
}

/**
 * 判定内核（纯函数，夹具可直接喂文本，便于 --self-test 覆盖真实仓库拿不到的形态）。
 */
export function judgeEgressBundle({ sourceText, bundleText }) {
  const violations = [];
  const sourceFilters = extractFilterList(sourceText);
  const bundleFilters = extractFilterList(bundleText);

  if (sourceFilters === null) {
    violations.push({
      reason: 'egress-source-filters-unparsable',
      detail: `源码里解析不出 ${GATE_FILTERS_CONST} 数组（格式漂移即 fail-closed，不静默放宽）`,
    });
  }
  if (!bundleText.includes('aster-preview') && !bundleText.includes('PREVIEW_PARTITION')) {
    violations.push({
      reason: 'egress-preview-partition-missing',
      detail: '产物中找不到预览分区标识，闸门挂载点可能已被摇掉',
    });
  }

  const missingInSource =
    sourceFilters === null
      ? REQUIRED_PROTOCOL_FILTERS.slice()
      : REQUIRED_PROTOCOL_FILTERS.filter((item) => !sourceFilters.includes(item));
  for (const filter of missingInSource) {
    // 弱化源码：产物再怎么"与源码一致"都不放行
    violations.push({ reason: 'egress-source-missing-required-protocol', filter });
  }

  const expected = sourceFilters ?? [...REQUIRED_PROTOCOL_FILTERS];
  const missingInBundle = expected.filter((filter) => !bundleText.includes(filter));
  for (const filter of missingInBundle) {
    violations.push({ reason: 'egress-filter-missing-in-bundle', filter });
  }

  const markers = matchMarkers(bundleText);
  for (const marker of markers) {
    if (marker.matched === null) {
      violations.push({
        reason: 'egress-marker-missing-in-bundle',
        marker: marker.name,
        expected: GATE_MARKER_GROUPS.find((group) => group.name === marker.name)?.alternatives,
      });
    }
  }

  return {
    ok: violations.length === 0,
    sourceFilters,
    bundleFilters,
    requiredProtocols: [...REQUIRED_PROTOCOL_FILTERS],
    missingInSource,
    missingInBundle,
    markers,
    violations,
  };
}

/** 只加载仓库已安装的 @electron/asar（.pnpm 通配），不新增依赖；缺失即报错不降级 */
function loadAsar() {
  const pnpmDir = path.join(ROOT, 'node_modules', '.pnpm');
  const candidates = [];
  if (existsSync(pnpmDir)) {
    for (const dir of readdirSync(pnpmDir)) {
      if (dir.startsWith('@electron+asar@')) {
        candidates.push(path.join(pnpmDir, dir, 'node_modules', '@electron', 'asar'));
      }
    }
  }
  for (const candidate of candidates) {
    try {
      return createRequire(import.meta.url)(candidate);
    } catch {
      /* 尝试下一个候选 */
    }
  }
  throw new Error('未找到 @electron/asar：拒绝手工解析 asar 头，fail-closed');
}

/** 目录形态：递归取 JS（跳过 sourcemap），保证对 dist/ 与解包后的 Resources 同样可用 */
function walkJs(dir, base, out) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walkJs(abs, base, out);
    else if (/\.(?:js|cjs|mjs)$/.test(name) && !name.endsWith('.map'))
      out.push({ rel: path.relative(base, abs).split(path.sep).join('/'), abs });
  }
  return out;
}

/**
 * 读取产物文本。四种形态：单个 JS / 目录 / app.asar / .app bundle（内部定位 app.asar）。
 * 返回 { files, text }；空集合或读取失败由调用方按环境错误处理。
 */
export function readBundleText(target) {
  if (!existsSync(target)) throw new Error(`产物路径不存在：${target}`);
  if (statSync(target).isFile()) {
    return { files: [path.basename(target)], text: readFileSync(target, 'utf8') };
  }
  if (target.endsWith('.asar')) {
    const asar = loadAsar();
    const files = asar
      .listPackage(target)
      .map((rel) => rel.replace(/^\//, ''))
      .filter((rel) => /\.(?:js|cjs|mjs)$/.test(rel) && !rel.endsWith('.map'));
    const chunks = files.map((rel) => asar.extractFile(target, rel).toString('utf8'));
    return { files, text: chunks.join('\n') };
  }
  const asarInside = path.join(target, 'Contents', 'Resources', 'app.asar');
  if (statSync(target).isDirectory() && existsSync(asarInside)) return readBundleText(asarInside);
  const found = walkJs(target, target, []);
  return {
    files: found.map((item) => item.rel),
    text: found.map((item) => readFileSync(item.abs, 'utf8')).join('\n'),
  };
}

function readArg(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

/**
 * 真跑一次产物判定（被 --require-egress-gate 与本脚本默认模式共用）。
 * 返回 { code, payload }：0 PASS / 1 FAIL / 2 环境或来源错误。
 */
export function runEgressGuard(argv = []) {
  const sourcePath = readArg(argv, '--source') ?? path.join(ROOT, DEFAULT_SOURCE_REL);
  const bundlePath = readArg(argv, '--bundle') ?? path.join(ROOT, DEFAULT_BUNDLE_REL);
  if (!existsSync(sourcePath)) {
    diag(`源码缺失：${sourcePath}`);
    return { code: 2, payload: { ok: false, error: 'SOURCE_MISSING', mode: 'egress-gate' } };
  }
  let bundle;
  try {
    bundle = readBundleText(bundlePath);
  } catch (error) {
    diag(`产物读取失败：${error.message}`);
    return { code: 2, payload: { ok: false, error: 'BUNDLE_UNREADABLE', mode: 'egress-gate' } };
  }
  if (bundle.text.length === 0) {
    diag(`产物为空集合：${bundlePath}（未构建或路径错误，不做"无要求"放行）`);
    return { code: 2, payload: { ok: false, error: 'BUNDLE_EMPTY', mode: 'egress-gate' } };
  }
  const result = judgeEgressBundle({
    sourceText: readFileSync(sourcePath, 'utf8'),
    bundleText: bundle.text,
  });
  const payload = {
    mode: 'egress-gate',
    ok: result.ok,
    source: path.relative(ROOT, sourcePath),
    bundle: path.relative(ROOT, bundlePath),
    bundleFiles: bundle.files.length,
    ...result,
  };
  diag(
    `来源过滤器 ${result.sourceFilters ? result.sourceFilters.length : '解析失败'} 条；` +
      `产物缺失 ${result.missingInBundle.length} 条（${result.missingInBundle.join(', ') || '无'}）；` +
      `来源缺协议 ${result.missingInSource.length} 条；` +
      `标记 ${result.markers.filter((item) => item.matched !== null).length}/${result.markers.length} 命中；` +
      `违规 ${result.violations.length} 项 → ${result.ok ? 'PASS' : 'FAIL'}`,
  );
  return { code: result.ok ? 0 : 1, payload };
}

/** 夹具：与真实源码同构的声明段 + 判定骨架，缺哪个部件就删哪个 */
function fixtureSource(filters) {
  return [
    'const PREVIEW_PARTITION = "aster-preview";',
    `export const ${GATE_FILTERS_CONST}: readonly string[] = [`,
    ...filters.map((item) => `  '${item}',`),
    '];',
  ].join('\n');
}

function fixtureBundle(filters, options = {}) {
  const omit = options.omitMarkers ?? [];
  const lines = [
    'const PREVIEW_PARTITION = "aster-preview";',
    `const ${GATE_FILTERS_CONST} = [`,
    ...filters.map((item) => `  "${item}",`),
    '];',
  ];
  const skeleton = {
    'gate-entry': 'function armPreviewRequestEgressGate(deps) {',
    'listener-registration':
      'deps.session.webRequest.onBeforeRequest({ urls: GATE_FILTERS }, cb) {',
    'deny-audit-event': 'logger.warn("preview.egress_denied", { reason, host });',
    'cancel-decision': 'callback({ cancel: true });',
    'host-allowlist-decision': 'return { ok: false, host, reason: "host-not-allowlisted" };',
    'resolved-address-recheck': 'if (!requiresResolvedAddressCheck(host)) return callback({});',
  };
  for (const group of GATE_MARKER_GROUPS) {
    if (!omit.includes(group.name)) lines.push(skeleton[group.name]);
  }
  return lines.join('\n');
}

/** --self-test：六条判定，正例与四类反例各占其一，全部走真实判定内核 */
export function egressSelfTest() {
  const cases = [];
  const record = (name, expectOk, result) =>
    cases.push({
      name,
      expect: expectOk ? 'PASS' : 'FAIL',
      actual: result.ok ? 'PASS' : 'FAIL',
      pass: result.ok === expectOk,
      reasons: [...new Set(result.violations.map((item) => item.reason))],
    });

  const four = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];

  record(
    '产物与源码同源（四条过滤器 + 判定骨架齐备）→ PASS',
    true,
    judgeEgressBundle({
      sourceText: fixtureSource(four),
      bundleText: fixtureBundle(four),
    }),
  );

  // 本次残留现场：产物早于修复，缺 ws/wss 两条，源码是对的
  record(
    '产物缺 ws/wss 过滤器而源码声明（Nov-5 残留现场）→ FAIL',
    false,
    judgeEgressBundle({
      sourceText: fixtureSource(four),
      bundleText: fixtureBundle(['http://*/*', 'https://*/*']),
    }),
  );

  // 关键反例：源码被弱化后产物"与源码一致"——只看产物字符串会误判通过
  record(
    '源码与产物同步弱化（源码不再声明 ws/wss）→ FAIL',
    false,
    judgeEgressBundle({
      sourceText: fixtureSource(['http://*/*', 'https://*/*']),
      bundleText: fixtureBundle(['http://*/*', 'https://*/*']),
    }),
  );

  record(
    '产物只剩过滤器、审计与取消动作被摇掉 → FAIL',
    false,
    judgeEgressBundle({
      sourceText: fixtureSource(four),
      bundleText: fixtureBundle(four, { omitMarkers: ['deny-audit-event', 'cancel-decision'] }),
    }),
  );

  record(
    '源码常量被改名/格式漂移（解析不出）→ FAIL',
    false,
    judgeEgressBundle({
      sourceText: 'const someOtherThing = 1;',
      bundleText: fixtureBundle(four),
    }),
  );

  record(
    '产物多出一条源码未声明的过滤器（不视为违规）→ PASS',
    true,
    judgeEgressBundle({
      sourceText: fixtureSource(four),
      bundleText: fixtureBundle([...four, 'wss://127.0.0.1/*']),
    }),
  );

  // 真实仓库产物：存在就必须判红/判绿；尚未构建时如实标 SKIP，由 `--require-egress-gate` 真跑覆盖
  // （真跑模式对缺失产物是退出 2 的 fail-closed，不在这里假装通过）。
  const realBundlePath = path.join(ROOT, DEFAULT_BUNDLE_REL);
  if (!existsSync(realBundlePath)) {
    cases.push({
      name: `真实仓库产物判定（${DEFAULT_BUNDLE_REL} 未构建 → 交真跑模式）`,
      expect: 'SKIP',
      actual: 'SKIP',
      pass: true,
      reasons: [],
    });
  } else {
    const real = runEgressGuard([]);
    cases.push({
      name: `真实仓库产物判定（${DEFAULT_BUNDLE_REL}）`,
      expect: 'PASS',
      actual: real.code === 0 ? 'PASS' : `EXIT${real.code}`,
      pass: real.code === 0,
      reasons: real.code === 0 ? [] : (real.payload.violations ?? []).map((item) => item.reason),
    });
  }

  const ok = cases.every((item) => item.pass === true);
  return { ok, mode: 'self-test', cases };
}

/**
 * CLI 入口判定：package-hygiene.mjs 会 import 本文件的判定内核复用同一条规则，
 * 若不加这道判定，被 import 时顶层的 process.exit 会直接把包门禁带跑。
 */
const isCliEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function main() {
  const argv = process.argv.slice(2);

  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }

  if (argv.includes('--self-test')) {
    const result = egressSelfTest();
    emit(result);
    diag(`自测 ${result.ok ? 'PASS' : 'FAIL'}（${result.cases.length} 条判定）`);
    process.exit(result.ok ? 0 : 1);
  }

  const valueFlags = ['--bundle', '--source'];
  const unknown = argv.filter(
    (item, index) =>
      !valueFlags.includes(item) && !(index > 0 && valueFlags.includes(argv[index - 1])),
  );
  if (unknown.length > 0) {
    diag(`未知参数：${unknown.join(' ')}\n${USAGE}`);
    emit({ ok: false, error: 'BAD_ARGUMENTS', mode: 'egress-gate' });
    process.exit(2);
  }

  try {
    const guard = runEgressGuard(argv);
    emit(guard.payload);
    process.exit(guard.code);
  } catch (error) {
    diag(`执行异常：${error?.stack ?? error}`);
    emit({ ok: false, error: 'INTERNAL_ERROR', mode: 'egress-gate' });
    process.exit(2);
  }
}

if (isCliEntry) main();
