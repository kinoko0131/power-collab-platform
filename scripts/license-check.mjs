#!/usr/bin/env node
/**
 * M0-T04 供应链交付物：扫描真实已安装依赖的许可证，按允许列表判定是否放行。
 *
 * 数据来源与依据：与 `scripts/sbom.mjs` 保持同一事实源——先解析
 * `node_modules/.pnpm/lock.yaml` 的 `packages:` 段得到已解析的 name@version，
 * 再定位 `.pnpm` 虚拟目录并读取 `<dir>/node_modules/<name>/package.json` 的 `license` 字段
 * （兼容 `license` 字符串、`license.type` 对象与 `licenses` 数组/对象）。
 * 锁定但未安装的平台专属可选依赖不参与扫描；读不到许可证字段的真实依赖记为 UNKNOWN 并按违规处理。
 *
 * SPDX 表达式：按 `OR` / `AND` 与括号拆分判断——OR 分组命中任意一个即放行，AND 分组需全部放行。
 *
 * 用法：node scripts/license-check.mjs [--allow <file>] [--json <out>] [--help]
 *
 * 作者：Sam（@sam）
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pnpmDir = path.join(repoRoot, 'node_modules', '.pnpm');
const lockPath = path.join(pnpmDir, 'lock.yaml');

/** 允许的宽松开源许可证（真实 SPDX 标识符）；GPL/AGPL/商业许可等一律不在其中 */
const DEFAULT_ALLOWED = [
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'MPL-2.0',
  'Python-2.0',
  'MIT-0',
  'Zlib',
];

/**
 * 上游落库时的非标准写法归一化——只允许「有据可查的拼写错误」，不得用于放宽许可证等级。
 * `@typescript-eslint/parser@8.18.0` 的 package.json 写成 `MITClause`，
 * 其 LICENSE 文件正文为 MIT License（已逐文件核对），故按 MIT 判定。
 */
const LICENSE_ALIASES = new Map([['MITClause', 'MIT']]);

/** 解析参数；未知参数或缺少取值按用法错误处理（退出码 1） */
function parseArgs(argv) {
  const options = { allowFile: null, jsonPath: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--allow' || arg === '--json') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} 需要一个文件路径参数`);
      if (arg === '--allow') options.allowFile = value;
      else options.jsonPath = value;
      i += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

/** 提取 lock.yaml `packages:` 段的顶层键，得到锁文件中已解析的 name@version 全集 */
function readLockedSpecs() {
  if (!existsSync(lockPath)) {
    throw new Error(`未找到依赖图 ${lockPath}，请先执行 pnpm install`);
  }
  const specs = [];
  let inPackages = false;
  for (const line of readFileSync(lockPath, 'utf8').split('\n')) {
    if (line.startsWith('packages:')) {
      inPackages = true;
      continue;
    }
    if (line.startsWith('snapshots:')) {
      inPackages = false;
      continue;
    }
    if (!inPackages) continue;
    const match = /^ {2}([^ ].*?):$/.exec(line);
    if (!match) continue;
    const key = match[1].trim().replaceAll("'", '').replaceAll('"', '');
    const at = key.lastIndexOf('@');
    if (at <= 0) continue;
    const name = key.slice(0, at);
    const version = key.slice(at + 1);
    if (!/^\d+\.\d+\.\d+/.test(version)) continue;
    specs.push({ name, version });
  }
  if (specs.length === 0) throw new Error('依赖图为空：lock.yaml 的 packages 段未解析到任何条目');
  return specs;
}

/**
 * 定位某个 name@version 的真实安装目录：
 * 无 peer 时目录名为 `<name>@<version>`，有 peer 时追加 `_<peer 上下文>` 后缀。
 */
function locateVirtualDir(name, version, virtualDirs) {
  const base = `${name}@${version}`.replaceAll('/', '+');
  return virtualDirs.find((dir) => dir === base || dir.startsWith(`${base}_`)) ?? null;
}

/** 读取依赖的许可证原始声明（字符串 / 对象 / 数组三种历史写法，缺失记为 UNKNOWN） */
function readLicense(manifest) {
  if (typeof manifest.license === 'string' && manifest.license.trim())
    return manifest.license.trim();
  if (manifest.license && typeof manifest.license.type === 'string') return manifest.license.type;
  const licenses = manifest.licenses;
  if (Array.isArray(licenses)) {
    const types = licenses
      .map((item) => (typeof item === 'string' ? item : item && item.type))
      .filter((item) => typeof item === 'string' && item)
      .map((item) => item.trim());
    if (types.length > 0) return types.join(' OR ');
  }
  if (licenses && typeof licenses.type === 'string') return licenses.type;
  return 'UNKNOWN';
}

function normalizeToken(token) {
  const trimmed = token.trim();
  return LICENSE_ALIASES.get(trimmed) ?? trimmed;
}

/** SPDX 表达式判定：OR 分组任一命中即通过，AND 分组需全部通过 */
function isAllowed(expression, allowed) {
  const flattened = expression.replaceAll('(', ' ').replaceAll(')', ' ').trim();
  if (!flattened) return false;
  return flattened
    .split(/\s+OR\s+/i)
    .some((group) =>
      group.split(/\s+AND\s+/i).every((token) => allowed.has(normalizeToken(token))),
    );
}

/** 读取 `--allow` 追加清单：一行一个 SPDX 表达式，忽略空行与 # 注释 */
function loadAllowFile(filePath) {
  const resolved = path.resolve(repoRoot, filePath);
  if (!existsSync(resolved)) throw new Error(`--allow 指定的文件不存在：${resolved}`);
  return readFileSync(resolved, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

/** 扫描真实已安装依赖（同一 name@version 只判定一次） */
function scanPackages() {
  if (!existsSync(pnpmDir)) {
    throw new Error(`未找到已安装依赖目录 ${pnpmDir}，请先执行 pnpm install`);
  }
  const virtualDirs = readdirSync(pnpmDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
    .map((entry) => entry.name);
  const seen = new Set();
  const records = [];
  for (const spec of readLockedSpecs()) {
    const dir = locateVirtualDir(spec.name, spec.version, virtualDirs);
    if (!dir) continue; // 锁定但未安装（平台专属可选依赖）
    const manifestPath = path.join(pnpmDir, dir, 'node_modules', spec.name, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const key = `${manifest.name}@${manifest.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    records.push({
      name: manifest.name,
      version: manifest.version,
      license: readLicense(manifest),
    });
  }
  if (records.length === 0) throw new Error('真实依赖图解析结果为空，无法完成许可证扫描');
  return records;
}

function printHelp() {
  console.log(`用法：node scripts/license-check.mjs [--allow <file>] [--json <out>]
  --allow <file>  追加允许的 SPDX 表达式清单（一行一个，# 开头为注释）
  --json <out>    把扫描结果与违规清单写入指定 JSON 文件
  --help          显示本帮助`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const allowed = new Set(DEFAULT_ALLOWED);
  const extraAllowed = options.allowFile ? loadAllowFile(options.allowFile) : [];
  for (const expression of extraAllowed) allowed.add(expression);
  const records = scanPackages();
  const violations = records
    .filter((record) => !isAllowed(record.license, allowed))
    .map(({ name, version, license }) => ({ name, version, license }));
  const result = { ok: violations.length === 0, packagesScanned: records.length, violations };
  console.log(JSON.stringify(result));

  if (options.jsonPath) {
    const outPath = path.resolve(repoRoot, options.jsonPath);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }
  if (!result.ok) process.exit(1);
}

try {
  main();
} catch (error) {
  console.error(`[license-check] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
