/**
 * 仿真剥离门禁「真的有强制点」回归测试（作者：Sam / @sam）
 *
 * 起因：2026-11-05 独立复核 H-1 —— 剥离机制当时没有任何自动化强制点，删掉 build.mjs 的
 * plugins 接线、或出包脚本漏设环境变量，CI 仍全绿。本测试把四处接线（出包链 / package.json /
 * 门禁清单 / CI）与判定内核自身钉死，并给出「接线被删即判红」的反例，避免新增门禁又变成
 * 「绿只证明脚本认为绿」。
 *
 * 只读四个配置文件 + 直接 import 判定内核；不构建、不出包、不联网、不改真实仓库。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXCLUSION_MARKER,
  findDirectSimulationImports,
  judgeSimulationExclusion,
  simulationSelfTest,
} from '../simulation-exclusion-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
const readText = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

/** 出包链强制点判定：抽成纯函数，便于对「接线被删」的篡改体做反例断言 */
function assertReleaseChain(scripts) {
  for (const name of ['pack', 'dist:mac', 'dist:win']) {
    const chain = scripts[name];
    assert.ok(typeof chain === 'string', `缺少 ${name} 脚本`);
    assert.match(chain, /ASTER_EXCLUDE_SIMULATION=1/, `${name} 未以发布态环境变量构建`);
    assert.match(chain, /simulation-exclusion-guard\.mjs/, `${name} 未串入产物判定`);
    assert.ok(
      chain.indexOf('simulation-exclusion-guard.mjs') < chain.indexOf('electron-builder'),
      `${name} 的判定必须排在 electron-builder 之前，否则含仿真的包已经产出`,
    );
  }
}

test('1) 出包链三条脚本都强制「发布态构建 → 产物判定 → 出包」', () => {
  assertReleaseChain(readJson('apps/desktop/package.json').scripts);
});

test('2) 删掉任一强制点，断言本身必须判红（不是恒真断言）', () => {
  const scripts = readJson('apps/desktop/package.json').scripts;
  const withoutGuard = {
    ...scripts,
    pack: scripts.pack.replace('node ../../scripts/gates/simulation-exclusion-guard.mjs && ', ''),
  };
  assert.throws(() => assertReleaseChain(withoutGuard), /未串入产物判定/);

  const withoutEnv = { ...scripts, pack: scripts.pack.replace('ASTER_EXCLUDE_SIMULATION=1 ', '') };
  assert.throws(() => assertReleaseChain(withoutEnv), /未以发布态环境变量构建/);
});

test('3) 门禁在 package.json / 清单 / CI 三处一致登记，且回归用例真被收集', () => {
  const pkg = readJson('package.json');
  const manifest = readJson('config/gates.manifest.json');
  const ci = readText('.github/workflows/ci.yml');
  assert.match(pkg.scripts['gate:simulation-exclusion'] ?? '', /--self-test/);
  assert.ok(
    manifest.gates.some((gate) => gate.script === 'gate:simulation-exclusion'),
    '门禁清单未登记 gate:simulation-exclusion',
  );
  assert.match(ci, /pnpm gate:simulation-exclusion/, 'CI 未执行该门禁');
  assert.match(
    pkg.scripts['gate:gates-regression'] ?? '',
    /simulation-exclusion-gate\.test\.mjs/,
    '写了测试但没被 gate:gates-regression 收集，等于没跑',
  );
});

test('4) CI 有产物级真跑：发布态构建 → 判定 → 恢复开发态', () => {
  const ci = readText('.github/workflows/ci.yml');
  const step = ci.match(/- name: simulation-exclusion-release-build[\s\S]*?(?=\n {6}- name:)/);
  assert.ok(step, 'CI 缺少 simulation-exclusion-release-build 步骤');
  const body = step[0];
  assert.match(body, /ASTER_EXCLUDE_SIMULATION=1 node apps\/desktop\/scripts\/build\.mjs/);
  assert.match(body, /node scripts\/gates\/simulation-exclusion-guard\.mjs/);
  // 恢复开发态是硬要求：后续 egress-bundle-guard / SBOM 必须拿到常规构建产物
  assert.equal(
    (body.match(/node apps\/desktop\/scripts\/build\.mjs/g) ?? []).length,
    2,
    '必须恰好两次构建：发布态判定 + 恢复开发态',
  );
});

test('5) 判定内核：静态 from / 动态 import() / require() 三种直连都识别，类型导入不误报', () => {
  for (const line of [
    "import { x } from './mock-transport.js';",
    "const m = await import('./mock-transport.js');",
    "const m = require('./fixture-profile.js');",
  ]) {
    assert.equal(findDirectSimulationImports(line).length, 1, `漏判直连形态：${line}`);
  }
  assert.equal(
    findDirectSimulationImports("import type { X } from './fixture-profile.js';").length,
    0,
    '类型导入擦除后不进依赖图，不得误报',
  );
  assert.equal(simulationSelfTest().ok, true, '判定内核自测必须全绿');
});

test('6) 判定内核对「剥离标记在场但仿真载荷回包」仍能判红', () => {
  const result = judgeSimulationExclusion({
    bundleText: `const marker = '${EXCLUSION_MARKER}';\nconst leak = 'mock-auth-code';`,
    seamSource:
      "import { a } from './mock-transport.js';\nimport { b } from './fixture-profile.js';\nexport function entryA() {}\n",
    stubSource: "export function entryA() { return 'blocked'; }\n",
    expectation: 'release',
  });
  assert.equal(result.ok, false);
  assert.ok(
    result.violations.some((item) => item.reason === 'simulation-payload-in-package'),
    '标记在场不得成为载荷回包的免死金牌',
  );
});
