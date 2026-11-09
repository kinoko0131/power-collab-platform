#!/usr/bin/env node
/**
 * gate:gates-manifest —— “必须通过的门禁清单”机器校验
 *
 * 规范依据：docs/spec/16 §8.1.7（未登记脚本清单 / 门禁不得人工判定）、docs/spec/33 §3.6（fail-closed）。
 * 用途：把“少跑一条门禁”从靠人记变成机器可查的错误。以 config/gates.manifest.json 为唯一事实源，
 *      校验四处一致，任何一处缺失即失败：
 *       1) 清单内 script 必须存在于根 package.json 的 scripts；
 *       2) 清单内 script 必须在 .github/workflows/ci.yml 里以 `pnpm <script>` 实际执行；
 *       3) 仓库内任何“独立 vitest 配置”（apps/ packages/ services/ 与仓库根）都必须被清单某条 configFile 纳管；
 *       4) 清单声明的 configFile 必须真实存在；声明 requires=postgres 的门禁，CI 必须提供 postgres 服务。
 *
 * 背景（S6）：身份网关有独立 vitest 配置（4 文件 / 41 用例），根 g1 的 include 不覆盖它，
 *           网关改坏了 g1 照样绿。实测并入根配置会因共享固定 idp schema + TRUNCATE 而并行互踩
 *           （18 项失败）；全局串行可绿但 5.46s → 25.90s（4.7 倍）。故单列 g1:gateway，
 *           并用本清单保证它不会被“忘记执行”。
 *
 * 参数：无；--help 打印用法。
 * 输出：stdout 仅一份 JSON：{ ok, gates, missingScripts, missingCiSteps, unmanagedConfigs,
 *       missingConfigFiles, postgresUnbacked }；人类可读诊断写入 stderr。
 * 退出码：0 四项校验全过；1 存在缺失；2 参数/环境错误。
 *
 * 作者：Sam（@sam）
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REL_MANIFEST = 'config/gates.manifest.json';
const REL_PACKAGE = 'package.json';
const REL_CI = '.github/workflows/ci.yml';

const USAGE = `用法：node scripts/gates/gates-manifest.mjs [--help]

无参数执行四项一致性校验；--help 打印本用法并退出 0。`;

/** 独立 vitest 配置的扫描根：应用/包/服务目录，外加仓库根（深度 1） */
const SCAN_DIRS = ['apps', 'packages', 'services'];
/** 典型文件名：vitest.config.ts / vitest.e2e.config.ts / vitest.unit.config.ts 等 */
const CONFIG_NAME_RE =
  /^vitest(?:\.(?:e2e|unit|integration|security|contract))?\.config\.(?:ts|mts|cts|js|mjs|cjs)$/;

const problems = [];

function fail(message) {
  problems.push(message);
}

function readJson(relPath) {
  const abs = path.join(ROOT, relPath);
  if (!existsSync(abs)) {
    fail(`${relPath} 不存在`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(abs, 'utf8'));
  } catch (error) {
    fail(`${relPath} 不是合法 JSON：${error.message}`);
    return null;
  }
}

/** 收集某个目录（depth 1）内的 vitest 配置文件相对路径 */
function collectConfigs(dirRel, out) {
  const abs = path.join(ROOT, dirRel);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return;
  for (const name of readdirSync(abs)) {
    if (name === 'node_modules') continue;
    const childRel = path.posix.join(dirRel, name);
    const childAbs = path.join(ROOT, childRel);
    let isDir = false;
    try {
      isDir = statSync(childAbs).isDirectory();
    } catch {
      continue;
    }
    if (!isDir) {
      if (CONFIG_NAME_RE.test(name)) out.push(childRel);
      continue;
    }
    // 只下钻一层：apps/<app>/、packages/<pkg>/、services/<svc>/
    for (const inner of readdirSync(childAbs)) {
      if (inner === 'node_modules') continue;
      if (!CONFIG_NAME_RE.test(inner)) continue;
      const stat = (() => {
        try {
          return statSync(path.join(childAbs, inner));
        } catch {
          return null;
        }
      })();
      if (stat && stat.isFile()) out.push(path.posix.join(childRel, inner));
    }
  }
}

function main() {
  const manifest = readJson(REL_MANIFEST);
  const pkg = readJson(REL_PACKAGE);
  const ciAbs = path.join(ROOT, REL_CI);
  if (manifest === null || pkg === null) return 1;
  if (!existsSync(ciAbs)) {
    fail(`${REL_CI} 不存在：门禁无法被 CI 执行`);
    return 1;
  }
  const ciText = readFileSync(ciAbs, 'utf8');

  const gates = Array.isArray(manifest.gates) ? manifest.gates : [];
  if (gates.length === 0) {
    fail(`${REL_MANIFEST} 未登记任何门禁`);
    return 1;
  }

  const scripts = pkg.scripts ?? {};
  const configFiles = new Set();
  const requiresPostgres = [];

  for (const gate of gates) {
    if (typeof gate.id !== 'string' || typeof gate.script !== 'string') {
      fail(`清单条目缺 id/script：${JSON.stringify(gate)}`);
      continue;
    }
    // 1) package.json 登记
    if (!scripts[gate.script]) {
      fail(`门禁 ${gate.id} 的脚本 ${gate.script} 未在 package.json 登记`);
    }
    // 2) CI 实际执行（精确到命令名，避免 g1 被 g1:gateway 前缀误判）
    const ciRe = new RegExp(`pnpm\\s+${gate.script.replace(/[:.]/g, (m) => `\\${m}`)}(?![\\w:-])`);
    if (!ciRe.test(ciText)) {
      fail(`门禁 ${gate.id}（pnpm ${gate.script}）未在 ${REL_CI} 中执行`);
    }
    // 3) configFile 纳管与存在性
    if (typeof gate.configFile === 'string') {
      configFiles.add(gate.configFile);
      if (!existsSync(path.join(ROOT, gate.configFile))) {
        fail(`门禁 ${gate.id} 声明的 configFile 不存在：${gate.configFile}`);
      }
    }
    if (Array.isArray(gate.requires) && gate.requires.includes('postgres')) {
      requiresPostgres.push(gate.id);
    }
  }

  // 4) 独立 vitest 配置全部纳管
  const foundConfigs = [];
  for (const dir of SCAN_DIRS) collectConfigs(dir, foundConfigs);
  collectConfigs('.', foundConfigs);
  const unmanagedConfigs = foundConfigs.filter((rel) => !configFiles.has(rel));
  for (const rel of unmanagedConfigs) {
    fail(`独立 vitest 配置未被清单纳管：${rel}（请在 ${REL_MANIFEST} 登记并在 CI 加执行步骤）`);
  }

  // 5) requires=postgres 的门禁，CI 必须提供 postgres 服务（否则 fail-closed 的门禁在 CI 上必然红）
  const postgresUnbacked = [];
  if (requiresPostgres.length > 0) {
    const hasService = /\n\s+postgres:\s*\n/.test(ciText) || /\n\s+services:\s*\n/.test(ciText);
    const hasPort = /55440:5432/.test(ciText);
    const hasPassword = /power_dev_pw/.test(ciText);
    if (!hasService || !hasPort || !hasPassword) {
      postgresUnbacked.push(...requiresPostgres);
      fail(
        `${REL_CI} 未提供测试所需 postgres（需 services.postgres + 55440:5432 + power_dev_pw）；受影响门禁：${requiresPostgres.join(', ')}`,
      );
    }
  }

  const result = {
    ok: problems.length === 0,
    gates: gates.length,
    configFiles: [...configFiles].sort(),
    scannedConfigs: foundConfigs.sort(),
    missingScripts: problems.filter((p) => p.includes('未在 package.json 登记')).length,
    missingCiSteps: problems.filter((p) => p.includes('中执行')).length,
    unmanagedConfigs,
    postgresUnbacked,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);

  if (problems.length > 0) {
    for (const p of problems) process.stderr.write(`[gates-manifest] ${p}\n`);
    return 1;
  }
  process.stderr.write(
    `[gates-manifest] 清单 ${gates.length} 条；package.json 与 CI 全覆盖；独立配置 ${foundConfigs.length} 个均已纳管\n`,
  );
  return 0;
}

if (process.argv.includes('--help')) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

try {
  process.exit(main());
} catch (error) {
  process.stderr.write(`[gates-manifest] 执行异常：${error.message}\n`);
  process.exit(2);
}
