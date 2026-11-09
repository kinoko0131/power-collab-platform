#!/usr/bin/env node
/**
 * gate:package-hygiene —— 发布产物「无 mock 数据 / 全 fail-closed」体检（spec/51 §4.3 E0）
 *
 * 规范依据：AGENTS.md §13 规则 3（mock 数据/仿真 profile 禁止进入安装包；仿真只允许替换传输层）
 *          与规则 9（凭证只以引用出现）；docs/spec/51 §4.3 E0 判据「包内不含 mock 分支与开发凭证」。
 * 用途：对已打包产物（.app bundle 或 .asar）做机器判定，把 E0 该判据从人工扫描变成门禁。
 *
 * 能证明（判定内核，全部是文本级结构证据）：
 *   1) 包内不存在 mock 数据/仿真 profile 资产：asar 条目与 Resources 散文件的路径模式
 *      （fixtures/、examples/、.env*、*.key/*.pem/id_rsa、keyring/keychain、测试密钥材料）；
 *   2) 包内不存在明文密钥形态（复用 scripts/gates/secrets.mjs 的 RULES，不复制规则本身）；
 *   3) 每一处 `=== "mock"` 运行时比较都被归入四类之一，归不进前三类即判违规：
 *      a. fail-closed 守卫——同语句窗口内 throw 已登记错误码 ASTER-DEP-MODE-ILLEGAL
 *         （该码必须在 packages/contracts/src/errors.ts 登记，否则脚本以退出码 2 报错，fail-closed）；
 *      b. 契约枚举/校验——同行含 real/deferred 白名单比较或 zod enum；
 *      c. 传输层选择三元——`mode === "mock" ? mock实现 : real实现`；
 *      d. 其余 = 可执行 mock 分支（命中即 FAIL）；
 *   4) 若产物含传输层选择分支，则整包必须同时具备：a 类 throw 守卫 + `isPackaged ? "production"`
 *      的打包态环境强制 + 包内 external-deps 清单 production/default 不为 mock。三者齐备时
 *      「打包运行解析出 mock 即抛错」在文本级成立，c 类分支在打包态不可达。
 *   5) dev-only 标记的仿真模块若出现在包内即违规（AGENTS.md §13.3 要求从发布产物排除）。
 *      已知局限：esbuild 不保留注释，源码里的 dev-only 说明不会进产物，这一条对 bundle 形态
 *      实际无法触发（实测 `dev-only` 在 dist/main/index.js 命中数恒为 0）；仿真排除的真判据
 *      改由 scripts/gates/simulation-exclusion-guard.mjs 承担（正向标记 + 载荷缺席 + 漏斗不变量 + 替身签名对账）。
 *
 * 不能证明（如实登记，不假装）：
 *   1) 调用图支配性——c 类分支读取的 mode 值是否必然来自被守卫的解析器，本脚本不做数据流分析；
 *      该缺口由「整包第 4 条三要件 + 发布负责人签核」补偿，签核记录归档 docs/acceptance/；
 *   2) 运行时动态拼串/反射构造的 mock 通路（本仓库禁止此类写法，但文本扫描无法穷尽证明）；
 *   3) asar 之外由安装器解压生成的内容。
 *
 * 参数：node scripts/gates/package-hygiene.mjs <path-to-.app|.asar>
 *       node scripts/gates/package-hygiene.mjs --require-egress-gate [--bundle <file|dir|asar|.app>] [--source <file>]
 *       node scripts/gates/package-hygiene.mjs --require-simulation-exclusion [--bundle <file|dir|asar|.app>]
 *       node scripts/gates/package-hygiene.mjs --self-test
 *       node scripts/gates/package-hygiene.mjs --help
 * 输出：stdout 仅一份 JSON（见 --self-test 与 scan 两种 mode）；人类可读诊断写 stderr。
 * 退出码：0 PASS；1 FAIL（存在 c 类违规/mock 数据/明文密钥/未守卫 mock 分支，或出网闸门产物漂移）；
 *        2 参数、环境或依赖错误。
 *
 * `--require-egress-gate`（2026-11-05 追加，判据内核在 scripts/gates/egress-bundle-guard.mjs，规则只有一份）：
 *   对**构建产物**做「预览出网闸门与源码同源」对账。起因是当天实测残留——`dist/main/index.js`
 *   打包时间早于安全复验 N-1 修复，源码已声明 ws/wss 两条通配过滤器，产物里一条都没有；
 *   所有既有门禁都跑在源码上，没有任何一条看过产物，这类"出包即静默丢掉安全控制"的回归无人可拦。
 *   判定含三向对账：源码协议下限（弱化源码即使产物一致也判红）、源码声明→产物在场（漂移逐条报出）、
 *   判定骨架标记（只剩过滤器、审计或 cancel 被摇掉同样判红）。AGENTS.md §12：打包不是常规门禁，
 *   本条只在产物已存在时判定，不进 g0 链。
 *
 * 登记方式：只作为发布阶段按需门禁（AGENTS.md §12：打包不是常规门禁），不进 g0 链；
 *          CI 以 --self-test 形态执行本脚本自身的判定逻辑（含出网闸门判定内核），
 *          并在 `pnpm build:desktop` 之后对真实产物再跑一次 --require-egress-gate。
 *
 * 作者：Sam（@sam）
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { egressSelfTest, runEgressGuard } from './egress-bundle-guard.mjs';
import { runSimulationExclusionGuard, simulationSelfTest } from './simulation-exclusion-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ERRORS_REGISTRY = 'packages/contracts/src/errors.ts';
const MODE_ILLEGAL_CODE = 'ASTER-DEP-' + 'MODE-ILLEGAL';
const USAGE = `用法：node scripts/gates/package-hygiene.mjs [<path-to-.app|.asar> | --require-egress-gate [--bundle <产物>] [--source <源码>] | --require-simulation-exclusion [--bundle <产物>]] [--self-test | --help]

对发布产物做 mock 分支与开发凭证体检；--require-egress-gate 对构建产物做「预览出网闸门与源码同源」对账
（判据内核 scripts/gates/egress-bundle-guard.mjs）；--require-simulation-exclusion 判「发布产物不含仿真实现」
（判据内核 scripts/gates/simulation-exclusion-guard.mjs，AGENTS.md §13.3）；--self-test 在临时目录构造夹具自测判定逻辑。`;

const diag = (m) => process.stderr.write(`[package-hygiene] ${m}\n`);
const emit = (payload) => process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);

/** 只加载仓库已安装的 @electron/asar（.pnpm 目录通配），不新增任何依赖 */
function loadAsar() {
  const pnpmDir = path.join(ROOT, 'node_modules', '.pnpm');
  const cands = [];
  if (existsSync(pnpmDir)) {
    for (const dir of readdirSync(pnpmDir)) {
      if (dir.startsWith('@electron+asar@')) {
        cands.push(path.join(pnpmDir, dir, 'node_modules', '@electron', 'asar'));
      }
    }
  }
  try {
    cands.push(createRequire(import.meta.url).resolve('@electron/asar'));
  } catch {
    /* 根 node_modules 未直链时走 .pnpm 路径 */
  }
  for (const cand of cands) {
    try {
      return createRequire(import.meta.url)(cand);
    } catch {
      /* 尝试下一个候选 */
    }
  }
  throw new Error(
    '未找到 @electron/asar（node_modules/.pnpm）：拒绝降级为手工解析 asar 头，fail-closed',
  );
}

/** 复用 secrets.mjs 的 RULES：从其源码文本提取 name/source，避免在本脚本复制规则字面量 */
function loadSecretRules() {
  const text = readFileSync(path.join(ROOT, 'scripts', 'gates', 'secrets.mjs'), 'utf8');
  const block = text.match(/const RULES = \[([\s\S]*?)\]\.map/);
  if (!block) throw new Error('无法从 secrets.mjs 提取 RULES（格式漂移即报错，不静默放宽）');
  const rules = [];
  const re = /name: '([^']+)',\s*source: `([^`]*)`/g;
  for (const m of block[1].matchAll(re)) {
    // secrets.mjs 的模板插值一律是引号字面量；残留 `${` 即报错，不做猜测解析
    const source = m[2].replace(/\$\{['"](.*?)['"]\}/g, '$1');
    if (/\$\{/.test(source))
      throw new Error('secrets.mjs RULES 出现未支持的字面量形态，fail-closed');
    rules.push({ name: m[1], regex: new RegExp(source) });
  }
  if (rules.length === 0) throw new Error('secrets.mjs RULES 提取为 0 条：fail-closed');
  return rules;
}

// 判定用正则：mock 比较行及其分类。注释与字符串行不参与执行性判定。
const MOCK_CMP_RE = /===\s*["']mock["']/;
const THROW_WINDOW = 3;
const PATH_VIOLATION_RE =
  /(^|\/)(fixtures|examples)\/|(^|\/)\.env$|\.env\.[a-z]+$|\.key$|\.pem$|id_rsa|id_ed25519|keyring|keystore|keychain/i;
const JS_EXT_RE = /\.(js|mjs|cjs|json)$/;
const LOOSE_TEXT_RE = /\.(json|ya?ml|txt|plist|properties)$/i;
const MAX_SCAN_BYTES = 4 * 1024 * 1024;

/** 收集产物内全部条目：{ rel, content(buffer) | null（超限/二进制只按路径判定）, origin } */
function collectEntries(target, asar) {
  const entries = [];
  const pushFile = (abs, rel, origin) => {
    const size = statSync(abs).size;
    const content = size > MAX_SCAN_BYTES ? null : readFileSync(abs);
    entries.push({ rel, origin, content });
  };
  if (target.endsWith('.asar')) {
    for (const rel of asar.listPackage(target)) {
      const clean = rel.replace(/^\//, '');
      let isDir = false;
      try {
        isDir = asar.statFile(target, clean)?.size === undefined;
      } catch {
        isDir = false;
      }
      if (isDir) continue;
      entries.push({
        rel: `asar:/${clean}`,
        origin: 'asar',
        content: JS_EXT_RE.test(clean) ? asar.extractFile(target, clean) : null,
      });
    }
    const unpacked = path.join(path.dirname(target), path.basename(target, '.asar') + '.unpacked');
    if (existsSync(unpacked))
      walk(unpacked, unpacked, (abs, rel) => pushFile(abs, `unpacked:${rel}`, 'file'));
    return entries;
  }
  const resources = path.join(target, 'Contents', 'Resources');
  const asarPath = path.join(resources, 'app.asar');
  if (!existsSync(asarPath)) throw new Error(`.app 内未找到 app.asar：${asarPath}`);
  entries.push(...collectEntries(asarPath, asar));
  walk(resources, resources, (abs, rel) => {
    if (rel === 'app.asar' || rel.startsWith('app.asar.unpacked') || /\.lproj(\/|$)/.test(rel))
      return;
    if (JS_EXT_RE.test(rel) || LOOSE_TEXT_RE.test(rel)) pushFile(abs, `resources:${rel}`, 'file');
  });
  return entries;
}

function walk(dir, base, visit) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, base, visit);
    else visit(abs, path.relative(base, abs).split(path.sep).join('/'));
  }
}

/** 对单个 JS/JSON 文本按行找 mock 比较并分类：guard | validation | transport | executable */
function classifyMockLines(text, file) {
  const lines = text.split('\n');
  const findings = [];
  lines.forEach((line, index) => {
    if (!MOCK_CMP_RE.test(line)) return;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
    const window = lines.slice(index, index + THROW_WINDOW + 1).join('\n');
    let category = 'executable';
    if (/throw\b/.test(window) && window.includes(MODE_ILLEGAL_CODE)) category = 'guard';
    else if (/(["']real["']|deferred)/.test(line) && !/\?/.test(line)) category = 'validation';
    else if (/enum\s*\(/.test(line)) category = 'validation';
    else if (/\?/.test(line)) category = 'transport';
    findings.push({ file, line: index + 1, category, excerpt: trimmed.slice(0, 140) });
  });
  return findings;
}

function scan(target, asar, rules) {
  if (!existsSync(target)) throw new Error(`产物路径不存在：${target}`);
  const entries = collectEntries(target, asar);
  const violations = [];
  const mockFindings = [];
  const secretHits = [];
  const devOnlyModules = [];
  const mockDataFiles = [];
  let guardFound = null;
  let packagedForcing = null;
  let manifestModesChecked = 0;

  for (const entry of entries) {
    if (PATH_VIOLATION_RE.test(entry.rel))
      mockDataFiles.push({ file: entry.rel, reason: 'path-pattern' });
    if (entry.content === null) continue;
    if (entry.content.includes(0)) continue;
    const text = entry.content.toString('utf8');
    for (const rule of rules) {
      text.split('\n').forEach((line, i) => {
        if (rule.regex.test(line))
          secretHits.push({ file: entry.rel, line: i + 1, pattern: rule.name });
      });
    }
    if (/dev-only/.test(text)) devOnlyModules.push(entry.rel);
    if (JS_EXT_RE.test(entry.rel)) {
      for (const f of classifyMockLines(text, entry.rel)) {
        mockFindings.push(f);
        if (f.category === 'guard' && guardFound === null) guardFound = f;
      }
      if (/isPackaged\s*\?\s*["']production["']/.test(text))
        packagedForcing ??= { file: entry.rel };
    }
    if (/external-deps\.manifest\.json$/.test(entry.rel)) {
      try {
        const manifest = JSON.parse(text);
        for (const dep of manifest.deps ?? []) {
          const modes = dep.modes ?? {};
          manifestModesChecked += 1;
          if (modes.production === 'mock' || modes.default === 'mock') {
            violations.push({
              reason: 'manifest-resolves-mock-in-production',
              file: entry.rel,
              depId: dep.depId,
            });
          }
        }
      } catch {
        violations.push({ reason: 'manifest-unparsable', file: entry.rel });
      }
    }
  }

  const executable = mockFindings.filter((f) => f.category === 'executable');
  const transport = mockFindings.filter((f) => f.category === 'transport');
  const transportsGuarded =
    transport.length === 0 ||
    (guardFound !== null && packagedForcing !== null && manifestModesChecked > 0);
  if (executable.length > 0) {
    for (const f of executable)
      violations.push({
        reason: 'executable-mock-branch',
        file: f.file,
        line: f.line,
        excerpt: f.excerpt,
      });
  }
  if (transport.length > 0 && !transportsGuarded) {
    violations.push({
      reason: 'transport-branch-without-fail-closed-proof',
      need: 'ASTER-DEP-MODE-ILLEGAL throw 守卫 + isPackaged→production 强制 + 包内 external-deps 清单三要件齐备',
    });
  }
  for (const f of mockDataFiles)
    violations.push({ reason: 'mock-data-or-credential-artifact', file: f.file });
  for (const h of secretHits) violations.push({ reason: 'plaintext-secret', ...h });
  for (const d of devOnlyModules)
    violations.push({ reason: 'dev-only-simulation-module-bundled', file: d });

  const counts = {};
  for (const key of ['guard', 'validation', 'transport', 'executable']) {
    counts[key] = mockFindings.filter((f) => f.category === key).length;
  }
  return {
    entries: entries.length,
    counts,
    mockFindings,
    mockDataFiles,
    secretHits,
    devOnlyModules,
    guardProof: {
      failClosedThrow: guardFound,
      packagedProduction: packagedForcing,
      manifestEntriesChecked: manifestModesChecked,
      transportsGuarded,
    },
    violations,
    ok: violations.length === 0,
  };
}

function runScan(target) {
  const asar = loadAsar();
  const rules = loadSecretRules();
  if (!existsSync(path.join(ROOT, ERRORS_REGISTRY))) {
    diag(`错误码登记表缺失：${ERRORS_REGISTRY}（无法验证守卫码已登记，fail-closed）`);
    emit({ ok: false, error: 'ERRORS_REGISTRY_MISSING', mode: 'scan' });
    return 2;
  }
  if (!readFileSync(path.join(ROOT, ERRORS_REGISTRY), 'utf8').includes(MODE_ILLEGAL_CODE)) {
    diag(`${MODE_ILLEGAL_CODE} 未在 ${ERRORS_REGISTRY} 登记：守卫不可证明，fail-closed`);
    emit({ ok: false, error: 'GUARD_CODE_NOT_REGISTERED', mode: 'scan' });
    return 2;
  }
  const stat = existsSync(target) ? statSync(target) : null;
  if (!stat || (!target.endsWith('.app') && !target.endsWith('.asar'))) {
    diag(`参数错误：需要 .app bundle 或 .asar，收到 ${target}`);
    emit({ ok: false, error: 'BAD_TARGET', mode: 'scan' });
    return 2;
  }
  const result = scan(target, asar, rules);
  emit({ mode: 'scan', ok: result.ok, target, ...result });
  diag(
    `条目 ${result.entries}；mock 比较 guard=${result.counts.guard} validation=${result.counts.validation} ` +
      `transport=${result.counts.transport} executable=${result.counts.executable}；` +
      `mock数据文件 ${result.mockDataFiles.length}；密钥命中 ${result.secretHits.length}；` +
      `dev-only 模块 ${result.devOnlyModules.length}；违规 ${result.violations.length} 项 → ${result.ok ? 'PASS' : 'FAIL'}`,
  );
  return result.ok ? 0 : 1;
}

/** 自测夹具生成器：按给定文件表构造 .asar（@electron/asar createPackageFromFiles） */
async function buildFixtureAsar(asar, dir, files) {
  const paths = [];
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
    paths.push(abs);
  }
  const out = path.join(dir, 'fixture.asar');
  await asar.createPackageFromFiles(dir, out, paths);
  return out;
}

const CLEAN_MAIN = [
  'function resolveEnvName(e, isPackaged) { return isPackaged ? "production" : e ?? "development"; }',
  'async function resolve(options) {',
  '  const mode = options.mode;',
  `  if (resolveEnvName(options.env, true) === "production" && mode === "mock") {`,
  `    throw new DependencyError("${MODE_ILLEGAL_CODE}", "生产禁止 mock");`,
  '  }',
  '  return mode === "mock" ? buildMock() : buildReal();',
  '}',
].join('\n');
const RETURNING_BRANCH_MAIN = [
  'async function resolve(options) {',
  '  const mode = options.mode;',
  '  if (mode === "mock") {',
  '    return buildMockSession();',
  '  }',
  '  return buildReal();',
  '}',
].join('\n');
const GOOD_MANIFEST = JSON.stringify({
  deps: [
    { depId: 'idp.dingtalk', modes: { development: 'mock', production: 'real', default: 'real' } },
  ],
});
const BAD_MANIFEST = JSON.stringify({
  deps: [{ depId: 'idp.dingtalk', modes: { production: 'mock', default: 'real' } }],
});
const FAKE_PEM = [
  '-----BEGIN ' + 'PRIVATE KEY-----',
  'TVg0dGVzdC1vbmx5LW5vdC1hLXJlYWwta2V5MTIzNDU2Nzg5MDEyMzQ1Njc4OTA=',
  '-----END ' + 'PRIVATE KEY-----',
].join('\n');

async function selfTest() {
  const asar = loadAsar();
  const rules = loadSecretRules();
  const work = mkdtempSync(path.join(tmpdir(), 'package-hygiene-self-test-'));
  const cases = [];
  const record = async (name, expectOk, files) => {
    const dir = mkdtempSync(path.join(work, 'fx-'));
    try {
      const target = await buildFixtureAsar(asar, dir, files);
      const result = scan(target, asar, rules);
      cases.push({
        name,
        expect: expectOk ? 'PASS' : 'FAIL',
        actual: result.ok ? 'PASS' : 'FAIL',
        pass: result.ok === expectOk,
        violations: result.violations.map((v) => v.reason),
      });
    } catch (error) {
      cases.push({
        name,
        expect: expectOk ? 'PASS' : 'FAIL',
        actual: 'ERROR',
        pass: false,
        detail: String(error),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  try {
    await record('干净产物：守卫+传输选择齐备 → PASS', true, {
      'dist/main/index.js': CLEAN_MAIN,
      'config/external-deps.manifest.json': GOOD_MANIFEST,
    });
    await record('包内混入 mock 数据夹具（fixtures/ 路径） → FAIL', false, {
      'dist/main/index.js': CLEAN_MAIN,
      'config/external-deps.manifest.json': GOOD_MANIFEST,
      'fixtures/mock/dingtalk-oidc/profile.json': JSON.stringify({ profileId: 'dingtalk-v1' }),
    });
    await record('包内出现明文私钥 → FAIL', false, {
      'dist/main/index.js': CLEAN_MAIN + '\n' + FAKE_PEM,
      'config/external-deps.manifest.json': GOOD_MANIFEST,
    });
    await record('mock 分支正常 return（未抛错、无守卫） → FAIL', false, {
      'dist/main/index.js': RETURNING_BRANCH_MAIN,
      'config/external-deps.manifest.json': GOOD_MANIFEST,
    });
    await record('清单 production=mock（打包态可解析出 mock） → FAIL', false, {
      'dist/main/index.js': CLEAN_MAIN,
      'config/external-deps.manifest.json': BAD_MANIFEST,
    });

    // 仿真剥离判定内核：规则只在 scripts/gates/simulation-exclusion-guard.mjs 存一份，
    // 本条确认其判定成立（AGENTS.md §13.3「仿真代码从发布产物排除」的机器判定）。
    const simulation = simulationSelfTest();
    cases.push({
      name: '仿真剥离产物判定内核（simulation-exclusion-guard 自测）→ PASS',
      expect: 'PASS',
      actual: simulation.ok ? 'PASS' : 'FAIL',
      pass: simulation.ok === true,
      violations: simulation.cases
        .filter((item) => item.pass !== true)
        .map((item) => `${item.name}(${item.actual})`),
    });

    // 出网闸门产物漂移判定内核：夹具与规则都只在 scripts/gates/egress-bundle-guard.mjs 里存一份，
    // 本条只确认其判定成立——两处各写一份判据的话，规则漂移就会让两条门禁同时失效。
    const egress = egressSelfTest();
    cases.push({
      name: '出网闸门产物判定内核（egress-bundle-guard 自测）→ PASS',
      expect: 'PASS',
      actual: egress.ok ? 'PASS' : 'FAIL',
      pass: egress.ok === true,
      violations: egress.cases
        .filter((item) => item.pass !== true)
        .map((item) => `${item.name}(${item.actual})`),
    });

    const ok = cases.every((item) => item.pass === true);
    emit({ ok, mode: 'self-test', cases });
    diag(`自测 ${ok ? 'PASS' : 'FAIL'}（${cases.length} 条判定）`);
    return ok ? 0 : 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}
try {
  if (argv.includes('--self-test')) {
    if (argv.length > 1) {
      diag('--self-test 不接受其他参数');
      process.exit(2);
    }
    process.exit(await selfTest());
  }
  // 构建产物 / 包内出网闸门与源码同源对账；判据在 egress-bundle-guard.mjs，此处只做门禁编排
  if (argv.includes('--require-egress-gate')) {
    const guard = runEgressGuard(argv);
    emit(guard.payload);
    process.exit(guard.code);
  }
  // 发布产物不含仿真实现（AGENTS.md §13.3）；判据在 simulation-exclusion-guard.mjs，此处只做编排
  if (argv.includes('--require-simulation-exclusion')) {
    const rest = argv.filter((item) => item !== '--require-simulation-exclusion');
    const guard = runSimulationExclusionGuard(rest);
    emit(guard.payload);
    process.exit(guard.code);
  }
  if (argv.length !== 1) {
    diag(`需要且仅需要一个产物路径参数\n${USAGE}`);
    emit({ ok: false, error: 'BAD_ARGUMENTS', mode: 'scan' });
    process.exit(2);
  }
  process.exit(runScan(path.resolve(argv[0])));
} catch (error) {
  diag(`执行异常：${error?.stack ?? error}`);
  emit({ ok: false, error: 'INTERNAL_ERROR', mode: 'scan' });
  process.exit(2);
}
