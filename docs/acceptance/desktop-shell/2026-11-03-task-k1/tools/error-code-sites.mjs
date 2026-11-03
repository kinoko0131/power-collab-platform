#!/usr/bin/env node
/**
 * K1 返工 R1：错误码「源码派生 + 抛出点计数」核对（只读脚本，不修改任何文件）。
 *
 * 目的：不靠“删登记/改数字”变绿，而是从源码派生闭集并逐码统计真实引用点，
 * 证明每个码要么有可执行的抛出点，要么明确归属其它里程碑、K1 仅预留声明。
 *
 * 判定（退出码 0 = 通过）：
 *   1. ERROR_CODES 与 ERROR_META 逐码一致（无缺登记、无重复）；
 *   2. 不存在「除 errors.ts 外全仓零引用」的僵尸声明；
 *   3. 弃用码在 apps/desktop 生产源码（非测试）中零引用（R2 回归护栏）。
 *
 * 用法：node docs/acceptance/desktop-shell/2026-11-03-task-k1/tools/error-code-sites.mjs
 * 作者：Sam（@sam）
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../');
const ERRORS_TS = path.join(REPO, 'packages/contracts/src/errors.ts');
const SCAN_DIRS = ['apps', 'packages', 'services', 'scripts', 'fixtures'];

/** 从源码块中抽取 `'CODE'` 字面量 */
function codesInBlock(source, name) {
  const start = source.indexOf(`const ${name} = [`);
  if (start < 0) throw new Error(`未找到源码块：${name}`);
  const end = source.indexOf('] as const;', start);
  if (end < 0) throw new Error(`源码块未闭合：${name}`);
  const block = source.slice(start, end);
  return [...block.matchAll(/'([A-Z][A-Z0-9-]+)'/g)].map((match) => match[1]);
}

function spreadsOf(source, name) {
  const start = source.indexOf(`const ${name} = [`);
  const end = source.indexOf('] as const;', start);
  return [...source.slice(start, end).matchAll(/\.\.\.(\w+)/g)].map((match) => match[1]);
}

/** 递归收集源码文件（跳过 node_modules/dist/coverage） */
function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'coverage'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|mts|cts|js|mjs)\b/.test(entry.name)) out.push(full);
  }
}

const source = readFileSync(ERRORS_TS, 'utf8');
const declared = spreadsOf(source, 'ERROR_CODES')
  .flatMap((name) => codesInBlock(source, name))
  // 保留源码顺序并去重
  .filter((code, index, list) => list.indexOf(code) === index);
const metaCodes = spreadsOf(source, 'ERROR_META')
  .flatMap((name) => codesInBlock(source, name))
  .filter((code, index, list) => list.indexOf(code) === index);
const deprecated = [
  ...new Set(
    [...source.matchAll(/DEPRECATED_ERROR_CODES = \{([\s\S]*?)\} as const/g)]
      .flatMap((match) => [...match[1].matchAll(/'([A-Z0-9-]+)':/g)])
      .map((match) => match[1]),
  ),
];

const files = [];
for (const dir of SCAN_DIRS) {
  const full = path.join(REPO, dir);
  if (existsSync(full)) walk(full, files);
}

const hits = new Map(declared.map((code) => [code, []]));
for (const file of files) {
  const relative = path.relative(REPO, file).split(path.sep).join('/');
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    for (const code of declared) {
      const token = new RegExp(`'${code}'|"${code}"`);
      if (token.test(line)) hits.get(code).push({ file: relative, line: index + 1, text: line.trim() });
    }
  });
}

const isTest = (file) => /\.(test|spec)\.(ts|js|mts|mjs)$/.test(file) || /\/test\//.test(file);
const isContracts = (file) => file.startsWith('packages/contracts/');
const isK1App = (file) => file.startsWith('apps/desktop/') && !isTest(file);

const problems = [];
const missingMeta = declared.filter((code) => !metaCodes.includes(code));
const extraMeta = metaCodes.filter((code) => !declared.includes(code));
if (missingMeta.length) problems.push(`ERROR_META 缺登记：${missingMeta.join(', ')}`);
if (extraMeta.length) problems.push(`ERROR_META 多登记：${extraMeta.join(', ')}`);
if (declared.length !== metaCodes.length) {
  problems.push(`闭集数量不一致：ERROR_CODES=${declared.length} ERROR_META=${metaCodes.length}`);
}

const zombies = declared.filter((code) => {
  const sites = hits.get(code);
  return sites.length === 0 || sites.every((site) => site.file === 'packages/contracts/src/errors.ts');
});
if (zombies.length) problems.push(`僵尸声明（errors.ts 外零引用）：${zombies.join(', ')}`);

for (const code of deprecated) {
  const leaked = hits.get(code)?.filter((site) => isK1App(site.file)) ?? [];
  if (leaked.length) {
    problems.push(
      `弃用码 ${code} 在 apps/desktop 生产源码新增引用：${leaked.map((site) => `${site.file}:${site.line}`).join(', ')}`,
    );
  }
}

const summary = declared.map((code) => {
  const sites = hits.get(code) ?? [];
  return {
    code,
    throwSites: sites.filter((site) => isK1App(site.file)).map((site) => `${site.file}:${site.line}`),
    contract: sites.filter((site) => isContracts(site.file)).length,
    tests: sites.filter((site) => isTest(site.file)).length,
  };
});

process.stdout.write('# 错误码「源码派生 + 抛出点计数」核对（只读）\n');
process.stdout.write(`# 派生来源：packages/contracts/src/errors.ts（ERROR_CODES 由各分类块拼接）\n`);
process.stdout.write(
  `[source] ERROR_CODES=${declared.length} ERROR_META=${metaCodes.length} DEPRECATED=${deprecated.join(',')}\n`,
);
process.stdout.write('[legend] throwSites=apps/desktop 生产源码（非测试）字面量命中；contract=契约声明命中；tests=测试命中\n\n');
for (const item of summary) {
  process.stdout.write(
    `[code] ${item.code} throwSites=${item.throwSites.length} contract=${item.contract} tests=${item.tests}\n`,
  );
  if (item.throwSites.length > 0 && item.throwSites.length <= 6) {
    for (const site of item.throwSites) process.stdout.write(`  - throw@ ${site}\n`);
  }
}
process.stdout.write('\n# 无 apps/desktop 抛出点的码（须写明归属；references 可能落在其它包）\n');
for (const item of summary.filter((entry) => entry.throwSites.length === 0)) {
  const sites = hits.get(item.code) ?? [];
  process.stdout.write(`[no-throw-site] ${item.code}\n`);
  for (const site of sites) process.stdout.write(`  - ref@ ${site.file}:${site.line}\n`);
}
process.stdout.write('\n# 弃用码在 apps/desktop 生产源码的引用（要求为 0）\n');
for (const code of deprecated) {
  const sites = summary.find((item) => item.code === code)?.throwSites ?? [];
  process.stdout.write(`[deprecated] ${code} throwSites=${sites.length}${sites.map((site) => ` @ ${site}`).join('')}\n`);
}
process.stdout.write(`\n[result] problems=${problems.length} ${problems.length === 0 ? 'PASS' : 'FAIL'}\n`);
for (const problem of problems) process.stdout.write(`[problem] ${problem}\n`);
process.exitCode = problems.length === 0 ? 0 : 1;
