#!/usr/bin/env node
/**
 * gate:simulation-exclusion-guard —— 发布产物必须**不含仿真实现**（AGENTS.md §13.3）
 *
 * 规范依据：AGENTS.md §13 规则 3（仿真代码标记 dev-only 并从发布产物排除）与规则 9
 *          （凭证只以引用出现）；docs/spec/51 §4.3 E0 判据「包内不含 mock 分支与开发凭证」。
 *
 * 为什么需要这条门禁（2026-11-05 实测）：`apps/desktop/dist/main/index.js` 里同时存在
 * `createMockTransport`、`createMockBrowserOpener`、合成凭证 `synthetic-*` 与 cassette 资产路径
 * `fixtures/mock/dingtalk-oidc`——运行期虽有"打包态解析出 mock 即抛 ASTER-DEP-MODE-ILLEGAL"的守卫，
 * 但代码本体随包分发，与 §13.3 的字面要求不符。既有 package-hygiene 的第 5 条（dev-only 标记）
 * 抓不到它：esbuild 不保留注释，产物里 `dev-only` 命中数恒为 0，那条规则实际上永远不会触发。
 *
 * 判定内核（六向；不靠"某个函数名不在"这种弱证据——名字不在可能只是被改名）：
 *   1) 正向标记：产物必须含替身的 fail-closed 标记 `simulation-excluded-from-release`，
 *      用以区分"剥离生效"与"代码恰好不在"（缺即 `simulation-exclusion-marker-missing`）。
 *   2) 仿真载荷缺席：SIMULATION_PAYLOAD_LITERALS 逐条必须在产物中为 0 命中
 *      （合成授权码、合成凭证前缀、cassette 资产路径、回放未命中与故障注入文案）。
 *      这份清单是**硬下限**，不从产物或源码推导——否则删掉源码里的字面量即可让门禁自我满足。
 *   3) 接缝漏斗：`simulation-provider.ts` 必须仍然 import 仿真实现本体
 *      （mock-transport / fixture-profile）。它空了意味着仿真不再是"经这一处引入"，剥离落点失效。
 *   4) 替身纯度：`simulation-provider.release-stub.ts` 不得有仿真实现的价值导入
 *      （`import type` 擦除后不进依赖图，允许；`import {` 出现仿真模块即 `simulation-stub-…`）。
 *   5) 漏斗不变量：除接缝外，`src/main` 业务代码不得直接 import 仿真实现
 *      （`simulation-direct-import`）——这一条防的是"以后有人新开一条直连路径，把仿真又带回包里"；
 *      静态 `from`、动态 `import()`、`require()` 三种形态都在扫描范围内（独立复核 M-2）。
 *   6) 替身签名对账：替身导出的**值名称集合**必须与接缝逐字相等
 *      （`simulation-stub-export-drift`）。替换是"整模块换掉"，签名漂移=接缝新增的仿真入口在
 *      发布态没有抛错落点；接缝导出集为空同样判红（无法对账时不当作"无要求"放行）。
 *
 * 能证明：构建依赖图与产物文本层面的结构证据——发布 bundle 里没有仿真实现本体及其合成数据。
 * 不能证明：运行期动态 require/反射把仿真再拉回来（本仓库禁止此类写法，文本扫描无法穷尽）；
 *          以及"打包态真的登录成功"——那是 E1/E2 的真实 Electron 取证，不由本脚本冒充。
 *
 * 反证模式（--expect-simulation-present）：判定开发态产物必须**含**这些载荷且**不含**剥离标记。
 * 用途是让"这条规则有能力判红"变成一条可复跑的命令，而不是靠人记忆。
 *
 * 参数：node scripts/gates/simulation-exclusion-guard.mjs [--bundle <file|dir|app.asar|.app>]
 *       node scripts/gates/simulation-exclusion-guard.mjs --expect-simulation-present [--bundle <产物>]
 *       node scripts/gates/simulation-exclusion-guard.mjs --self-test
 *       node scripts/gates/simulation-exclusion-guard.mjs --help
 * 输出：stdout 仅一份 JSON {ok, mode, bundle, seam, stub, payloadCounts, violations, ...}；诊断写 stderr。
 * 退出码：0 PASS；1 FAIL（标记缺失/载荷在场/漏斗被绕过/替身签名漂移）；2 参数、文件或来源格式错误（fail-closed）。
 *
 * 登记方式：发布阶段按需门禁，**不进 g0 链**（AGENTS.md §12：打包不是常规门禁）。
 *          强制点三处：`pack`/`dist:mac`/`dist:win` 在 build 与 electron-builder 之间串入本 guard；
 *          CI 的 `simulation-exclusion-release-build` 以发布态环境变量重建并真跑（独立复核 H-1 整改）；
 *          `pnpm gate:simulation-exclusion` 跑 `--self-test` 验证判定内核本身。
 *          `scripts/gates/package-hygiene.mjs --require-simulation-exclusion` 复用同一内核做安装包真跑；
 *          四处接线由 scripts/gates/__tests__/simulation-exclusion-gate.test.mjs 断言。规则只在本文件存一份。
 *
 * 作者：Sam（@sam）
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { readBundleText, ROOT } from './egress-bundle-guard.mjs';

export const SEAM_REL = 'apps/desktop/src/main/services/auth/simulation-provider.ts';
export const STUB_REL = 'apps/desktop/src/main/services/auth/simulation-provider.release-stub.ts';
export const BUSINESS_DIR_REL = 'apps/desktop/src';
export const DEFAULT_BUNDLE_REL = 'apps/desktop/dist/main/index.js';

/** 替身里的 fail-closed 标记：只在 §13.3 剥离生效时才会出现在产物中 */
export const EXCLUSION_MARKER = 'simulation-excluded-from-release';

/**
 * 仿真载荷硬下限（不随源码改动收窄）：每条都只在仿真实现本体里出现，
 * 真实模式与业务代码都不需要它们，因此发布产物里必须为 0 命中。
 */
export const SIMULATION_PAYLOAD_LITERALS = Object.freeze([
  'mock-auth-code',
  'synthetic-',
  'fixtures/mock/',
  'cassette miss',
  'simulated upstream timeout',
]);

/** 仿真实现模块文件名（接缝之外不得被业务代码以值导入方式直接引用） */
export const SIMULATION_IMPLEMENTATION_MODULES = Object.freeze([
  'mock-transport.js',
  'fixture-profile.js',
]);

const USAGE = `用法：node scripts/gates/simulation-exclusion-guard.mjs [选项]

  --bundle <path>              产物路径：JS / 目录 / app.asar / .app，默认 ${DEFAULT_BUNDLE_REL}
  --expect-simulation-present  反证模式：判定开发态产物确实含仿真载荷（证明本规则有能力判红）
  --self-test                  自测判定内核（正例 + 六类反例 + 真实产物形态对账）
  --help                       打印本用法

退出码：0 PASS / 1 FAIL / 2 参数或环境错误（fail-closed）。`;

const diag = (message) => process.stderr.write(`[simulation-exclusion-guard] ${message}\n`);
const emit = (payload) => process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);

function countOccurrences(text, needle) {
  let count = 0;
  let at = text.indexOf(needle);
  while (at !== -1) {
    count += 1;
    at = text.indexOf(needle, at + needle.length);
  }
  return count;
}

/**
 * 源码里对仿真实现模块的"价值导入"。
 * `import type` / `export type` 擦除后不进依赖图，不计——否则替身与 barrel 的类型转述会被误判。
 * 三种形态都要认：静态 `from`、动态 `import()`、CommonJS `require()`。独立复核 M-2 实测
 * 「await import('./mock-transport.js')」在只匹配 from 时 hits=0，仿真体会被直连带回发布包。
 */
export function findDirectSimulationImports(sourceText) {
  const hits = [];
  sourceText.split('\n').forEach((line, index) => {
    const trimmed = line.trim();
    if (/^(\/\/|\/\*|\*)/.test(trimmed)) return;
    if (/^(import|export)\s+type\b/.test(trimmed)) return;
    const specifiers = [
      ...trimmed.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g),
      ...trimmed.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
      ...trimmed.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map((match) => match[1]);
    for (const value of specifiers) {
      const base = value.split('/').pop();
      for (const mod of SIMULATION_IMPLEMENTATION_MODULES) {
        if (base === mod) hits.push({ line: index + 1, module: mod, specifier: value });
      }
    }
  });
  return hits;
}

/**
 * 抽取模块导出的**值**名称（替身必须与接缝逐字相等，否则接缝新增入口在发布态失去 fail-closed 落点）。
 * 只认声明式导出：`export function|const|let|class NAME` 与不带 from 的 `export { NAME }`。
 */
export function exportedValueNames(sourceText) {
  const names = new Set();
  for (const match of sourceText.matchAll(
    /^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)/gm,
  )) {
    if (match[1] !== 'default') names.add(match[1]);
  }
  for (const match of sourceText.matchAll(/^export\s*\{([^}]*)\}\s*;?\s*$/gm)) {
    for (const item of match[1].split(',')) {
      const name = item
        .trim()
        .split(/\s+as\s+/)
        .pop();
      if (name) names.add(name);
    }
  }
  return [...names].sort();
}

/**
 * 判定内核（纯函数：夹具可直接喂文本，便于 --self-test 覆盖真实仓库拿不到的形态）。
 * @param {{bundleText:string, seamSource:string, stubSource:string, businessSources?:Array<{file:string,text:string}>, expectation?:'release'|'development'}} input
 */
export function judgeSimulationExclusion(input) {
  const expectation = input.expectation ?? 'release';
  const { bundleText, seamSource, stubSource } = input;
  const businessSources = input.businessSources ?? [];
  const violations = [];
  const payloadCounts = SIMULATION_PAYLOAD_LITERALS.map((literal) => ({
    literal,
    count: countOccurrences(bundleText, literal),
  }));
  const markerCount = countOccurrences(bundleText, EXCLUSION_MARKER);

  if (expectation === 'release') {
    if (markerCount === 0) {
      violations.push({
        reason: 'simulation-exclusion-marker-missing',
        detail: `产物里没有 ${EXCLUSION_MARKER}：无法区分"剥离生效"与"代码恰好不在"（多半是没用出包脚本构建）`,
      });
    }
    for (const item of payloadCounts) {
      if (item.count > 0) {
        violations.push({
          reason: 'simulation-payload-in-package',
          literal: item.literal,
          occurrences: item.count,
        });
      }
    }
  } else {
    // 反证模式：开发态产物必须确实带着仿真载荷，否则本门禁的"判红能力"无法被证明
    for (const item of payloadCounts) {
      if (item.count === 0) {
        violations.push({
          reason: 'simulation-payload-absent-in-development-bundle',
          literal: item.literal,
        });
      }
    }
    if (markerCount > 0) {
      violations.push({
        reason: 'exclusion-marker-in-development-bundle',
        occurrences: markerCount,
      });
    }
  }

  // 漏斗不变量：接缝必须仍是仿真实现的唯一入口
  const seamImports = findDirectSimulationImports(seamSource);
  const modulesInSeam = new Set(seamImports.map((hit) => hit.module));
  for (const mod of SIMULATION_IMPLEMENTATION_MODULES) {
    if (!modulesInSeam.has(mod)) {
      violations.push({
        reason: 'simulation-seam-not-a-funnel',
        module: mod,
        detail: `${SEAM_REL} 不再 import ${mod}：剥离落点失效（仿真可能改由别处进入依赖图）`,
      });
    }
  }
  for (const hit of findDirectSimulationImports(stubSource)) {
    violations.push({
      reason: 'simulation-stub-imports-simulation',
      module: hit.module,
      line: hit.line,
      detail: '替身一旦价值导入仿真实现，仿真本体就会随替身一起进入发布 bundle',
    });
  }
  // 签名对账：替身必须与接缝导出同一组入口，否则接缝新增的仿真入口在发布态没有 fail-closed 落点
  const seamExports = exportedValueNames(seamSource);
  const stubExports = exportedValueNames(stubSource);
  if (seamExports.length === 0) {
    violations.push({
      reason: 'simulation-seam-export-drift',
      detail: `${SEAM_REL} 没有可识别的导出：替身签名无从对账（fail-closed，不当作"无要求"放行）`,
    });
  } else if (seamExports.join(',') !== stubExports.join(',')) {
    violations.push({
      reason: 'simulation-stub-export-drift',
      onlyInSeam: seamExports.filter((name) => !stubExports.includes(name)),
      onlyInStub: stubExports.filter((name) => !seamExports.includes(name)),
      detail: '替身与接缝导出集不等：接缝多出的入口在发布态不会被替换成抛错，仿真可能仍可被触达',
    });
  }
  for (const source of businessSources) {
    const base = source.file.split('/').pop();
    if (base === 'simulation-provider.ts' || base === 'simulation-provider.release-stub.ts') {
      continue; // 接缝与替身各自已在上面单独判定
    }
    for (const hit of findDirectSimulationImports(source.text)) {
      violations.push({
        reason: 'simulation-direct-import',
        file: source.file,
        module: hit.module,
        line: hit.line,
      });
    }
  }

  return {
    ok: violations.length === 0,
    expectation,
    bundleBytes: bundleText.length,
    exclusionMarkerOccurrences: markerCount,
    payloadCounts,
    seamImports,
    seamExports,
    stubExports,
    violations,
  };
}

/**
 * 递归取业务源码（跳过测试与仿真实现本体：后者被接缝引用是设计如此，不算绕过漏斗）。
 */
export function collectBusinessSources(dirAbs, baseAbs) {
  const out = [];
  for (const name of readdirSync(dirAbs)) {
    const abs = path.join(dirAbs, name);
    if (statSync(abs).isDirectory()) {
      out.push(...collectBusinessSources(abs, baseAbs));
      continue;
    }
    if (!/\.ts$/.test(name) || /\.test\.ts$/.test(name) || name.endsWith('.d.ts')) continue;
    if (name === 'mock-transport.ts' || name === 'fixture-profile.ts') continue;
    out.push({
      file: path.relative(baseAbs, abs).split(path.sep).join('/'),
      text: readFileSync(abs, 'utf8'),
    });
  }
  return out;
}

function readArg(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

/**
 * 真跑一次判定（被 package-hygiene 的 --require-simulation-exclusion 与本脚本默认模式共用）。
 * 返回 { code, payload }：0 PASS / 1 FAIL / 2 环境错误。
 */
export function runSimulationExclusionGuard(argv = []) {
  const wantPresence = argv.includes('--expect-simulation-present');
  const bundlePath = readArg(argv, '--bundle') ?? path.join(ROOT, DEFAULT_BUNDLE_REL);
  const seamPath = path.join(ROOT, SEAM_REL);
  const stubPath = path.join(ROOT, STUB_REL);
  const businessDir = path.join(ROOT, BUSINESS_DIR_REL);
  for (const [label, file] of [
    ['接缝模块', seamPath],
    ['替身模块', stubPath],
    ['业务源码目录', businessDir],
  ]) {
    if (!existsSync(file)) {
      diag(`${label}缺失：${file}（无法判定漏斗不变量，fail-closed）`);
      return { code: 2, payload: { ok: false, error: 'SOURCE_MISSING', mode: 'simulation' } };
    }
  }
  let bundle;
  try {
    bundle = readBundleText(bundlePath);
  } catch (error) {
    diag(`产物读取失败：${error.message}`);
    return { code: 2, payload: { ok: false, error: 'BUNDLE_UNREADABLE', mode: 'simulation' } };
  }
  if (bundle.text.length === 0) {
    diag(`产物为空集合：${bundlePath}（未构建或路径错误，不做"无要求"放行）`);
    return { code: 2, payload: { ok: false, error: 'BUNDLE_EMPTY', mode: 'simulation' } };
  }
  const result = judgeSimulationExclusion({
    bundleText: bundle.text,
    seamSource: readFileSync(seamPath, 'utf8'),
    stubSource: readFileSync(stubPath, 'utf8'),
    businessSources: collectBusinessSources(businessDir, businessDir),
    expectation: wantPresence ? 'development' : 'release',
  });
  const payload = {
    mode: 'simulation',
    bundle: path.relative(ROOT, bundlePath),
    bundleFiles: bundle.files.length,
    seam: SEAM_REL,
    stub: STUB_REL,
    ...result,
  };
  diag(
    `期望 ${result.expectation}；剥离标记 ${result.exclusionMarkerOccurrences} 次；` +
      `载荷命中 ${
        result.payloadCounts
          .filter((item) => item.count > 0)
          .map((item) => `${item.literal}=${item.count}`)
          .join(', ') || '无'
      }；` +
      `接缝 import ${result.seamImports.length} 条 / 导出 ${result.seamExports.length} 个，` +
      `替身导出 ${result.stubExports.length} 个；` +
      `违规 ${result.violations.length} 项 → ${result.ok ? 'PASS' : 'FAIL'}`,
  );
  return { code: result.ok ? 0 : 1, payload };
}

const FIXTURE_SEAM = [
  "import { loadIdentityProfile } from './fixture-profile.js';",
  "import { createMockTransport } from './mock-transport.js';",
  'export function loadSimulationProfile(dir) { return dir; }',
  'export function createSimulationTransport(profile) { return profile; }',
].join('\n');
const FIXTURE_STUB = [
  "import { DependencyError } from './dependency-errors.js';",
  "import type { IdentityProfile } from './fixture-profile.js';",
  `export function loadSimulationProfile(dir) { return '${EXCLUSION_MARKER}' + dir; }`,
  'export function createSimulationTransport(profile) { return profile; }',
].join('\n');
const FIXTURE_STUB_DIRTY = [
  "import { createMockTransport } from './mock-transport.js';",
  FIXTURE_STUB,
].join('\n');
const FIXTURE_STUB_CLEAN = FIXTURE_STUB;

function releaseBundleFixture({ marker = true, payloads = [] } = {}) {
  const lines = ['const epilogue = 1;'];
  if (marker) lines.push(`const reason = '${EXCLUSION_MARKER}';`);
  for (const literal of payloads) lines.push(`const leak = ${JSON.stringify(literal)};`);
  return lines.join('\n');
}

/** --self-test：正例 + 反例 + 开发态反证 + 真实产物形态对账，全部走真实判定内核 */
export function simulationSelfTest() {
  const cases = [];
  const record = (name, expectOk, result) =>
    cases.push({
      name,
      expect: expectOk ? 'PASS' : 'FAIL',
      actual: result.ok ? 'PASS' : 'FAIL',
      pass: result.ok === expectOk,
      reasons: [...new Set(result.violations.map((item) => item.reason))],
    });
  const judge = (bundleText, options = {}) =>
    judgeSimulationExclusion({
      bundleText,
      seamSource: options.seam ?? FIXTURE_SEAM,
      stubSource: options.stub ?? FIXTURE_STUB_CLEAN,
      businessSources: options.business ?? [],
      expectation: options.expectation,
    });

  record('发布产物：有剥离标记且仿真载荷为 0 → PASS', true, judge(releaseBundleFixture()));
  record(
    '发布产物：无剥离标记（未用出包脚本构建）→ FAIL',
    false,
    judge(releaseBundleFixture({ marker: false })),
  );
  record(
    '发布产物：仿真载荷在场（合成授权码 + 合成凭证）→ FAIL',
    false,
    judge(
      releaseBundleFixture({
        payloads: ['mock-auth-code', 'synthetic-x', 'fixtures/mock/dingtalk'],
      }),
    ),
  );
  record(
    '替身价值导入仿真实现（仿真随替身回到包内）→ FAIL',
    false,
    judge(releaseBundleFixture(), { stub: FIXTURE_STUB_DIRTY }),
  );
  record(
    '业务代码绕过接缝直连仿真模块 → FAIL',
    false,
    judge(releaseBundleFixture(), {
      business: [
        { file: 'services/auth/elsewhere.ts', text: "import { x } from './mock-transport.js';" },
      ],
    }),
  );
  // 独立复核 M-2：规则 5 曾只匹配静态 from，动态 import / require 能把仿真体带回包而不判红。
  // 这两条反例把"直连路径"的三种形态都钉死在真实判定内核上，不是只改注释。
  record(
    '业务代码以动态 import() 直连仿真模块 → FAIL',
    false,
    judge(releaseBundleFixture(), {
      business: [
        {
          file: 'services/auth/elsewhere.ts',
          text: "const mod = await import('./mock-transport.js');",
        },
      ],
    }),
  );
  record(
    '业务代码以 require() 直连仿真模块 → FAIL',
    false,
    judge(releaseBundleFixture(), {
      business: [
        {
          file: 'services/auth/elsewhere.ts',
          text: "const mod = require('./fixture-profile.js');",
        },
      ],
    }),
  );
  record(
    '接缝被掏空（不再 import 仿真实现）→ FAIL',
    false,
    judge(releaseBundleFixture(), { seam: 'export const nothing = 1;' }),
  );
  record(
    '接缝新增仿真入口而替身未同步（发布态无抛错落点）→ FAIL',
    false,
    judge(releaseBundleFixture(), {
      seam: `${FIXTURE_SEAM}\nexport function createMockBrowserOpener() { return 1; }`,
    }),
  );
  record(
    '接缝无可识别导出（签名无从对账，fail-closed）→ FAIL',
    false,
    judge(releaseBundleFixture(), {
      seam: "import { createMockTransport } from './mock-transport.js';\nimport { loadIdentityProfile } from './fixture-profile.js';",
    }),
  );
  record(
    '开发态产物反证：载荷齐备且无剥离标记 → PASS',
    true,
    judge(releaseBundleFixture({ marker: false, payloads: [...SIMULATION_PAYLOAD_LITERALS] }), {
      expectation: 'development',
    }),
  );
  record(
    '开发态产物缺载荷（规则失去判红能力的现场）→ FAIL',
    false,
    judge(releaseBundleFixture({ marker: false, payloads: ['cassette miss'] }), {
      expectation: 'development',
    }),
  );

  // 真实仓库产物：一次构建只可能是两种形态之一——出包脚本产的"已剥离"，或 build:desktop 产的
  // "含仿真"。两者都不满足（例如载荷在场且标记也在场）才判红。CI 跑的是后者，不能因为
  // 开发态产物没有剥离标记就误报；真正的强制点在 E0 对 .app 跑 --require-simulation-exclusion。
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
    const asRelease = runSimulationExclusionGuard([]);
    const asDevelopment = runSimulationExclusionGuard(['--expect-simulation-present']);
    const matched = asRelease.code === 0 || asDevelopment.code === 0;
    cases.push({
      name: `真实仓库产物形态对账（${DEFAULT_BUNDLE_REL}：发布态已剥离 或 开发态含仿真，二者必居其一）`,
      expect: 'PASS',
      actual: matched
        ? asRelease.code === 0
          ? 'PASS(release)'
          : 'PASS(development)'
        : `EXIT${asRelease.code}/EXIT${asDevelopment.code}`,
      pass: matched,
      reasons: matched
        ? []
        : [
            ...(asRelease.payload.violations ?? []).map((item) => `release:${item.reason}`),
            ...(asDevelopment.payload.violations ?? []).map((item) => `dev:${item.reason}`),
          ],
    });
  }

  const ok = cases.every((item) => item.pass === true);
  return { ok, mode: 'self-test', cases };
}

const isCliEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  if (argv.includes('--self-test')) {
    const result = simulationSelfTest();
    emit(result);
    diag(`自测 ${result.ok ? 'PASS' : 'FAIL'}（${result.cases.length} 条判定）`);
    process.exit(result.ok ? 0 : 1);
  }
  const valueFlags = ['--bundle'];
  const booleanFlags = ['--expect-simulation-present'];
  const unknown = argv.filter(
    (item, index) =>
      !valueFlags.includes(item) &&
      !booleanFlags.includes(item) &&
      !(index > 0 && valueFlags.includes(argv[index - 1])),
  );
  if (unknown.length > 0) {
    diag(`未知参数：${unknown.join(' ')}\n${USAGE}`);
    emit({ ok: false, error: 'BAD_ARGUMENTS', mode: 'simulation' });
    process.exit(2);
  }
  try {
    const guard = runSimulationExclusionGuard(argv);
    emit(guard.payload);
    process.exit(guard.code);
  } catch (error) {
    diag(`执行异常：${error?.stack ?? error}`);
    emit({ ok: false, error: 'INTERNAL_ERROR', mode: 'simulation' });
    process.exit(2);
  }
}

if (isCliEntry) main();
