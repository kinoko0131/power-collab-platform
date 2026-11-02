#!/usr/bin/env node
/**
 * M0-T04 供应链交付物：从真实安装的依赖图生成 CycloneDX 1.5 JSON 格式的 SBOM。
 *
 * 数据来源与依据：
 * - 清单来自 pnpm 真实安装目录下的 `node_modules/.pnpm/lock.yaml` 的 `packages:` 段。
 *   该段每个条目只记录一个已解析的 `name@version`（peer 依赖上下文记录在 `snapshots:` 段，
 *   不影响组件身份），因此是「锁文件 → 已解析依赖」的权威映射。为满足零新增依赖的约束，
 *   这里不引入 YAML 解析库，仅按缩进（恰好 2 空格的键 = 依赖条目，4 空格以上为条目内部字段）
 *   提取键名。
 * - 再逐条校验 `node_modules/.pnpm/<name@version>` 目录是否真实存在，据此剔除「锁定但未安装」
 *   的平台专属可选依赖（例如 esbuild 的 aix/linux 包），保证 SBOM 描述的是本机真实已安装依赖图，
 *   而不是锁文件里的理论全集。
 * - 组件名与版本最终取自各包自身的 package.json，避免 `.pnpm` 目录名中的 peer 后缀干扰。
 *
 * 用法：node scripts/sbom.mjs [--out <dir>] [--help]
 * 产物：<out>/sbom.cdx.json（默认 reports/sbom/sbom.cdx.json）
 *
 * 作者：Sam（@sam）
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pnpmDir = path.join(repoRoot, 'node_modules', '.pnpm');
const lockPath = path.join(pnpmDir, 'lock.yaml');

/** 解析参数；任何未知参数或缺少取值都视为用法错误（退出码 1） */
function parseArgs(argv) {
  const options = { out: path.join('reports', 'sbom'), help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--out 需要一个输出目录参数');
      options.out = value;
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
    // 只认 2 空格缩进的键；更深缩进属于条目内部字段（resolution/engines/peerDependencies 等）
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

/** 列出 .pnpm 下的虚拟目录名（跳过 pnpm 自身的 lock.yaml 与 node_modules 汇总目录） */
function listVirtualDirs() {
  if (!existsSync(pnpmDir)) {
    throw new Error(`未找到已安装依赖目录 ${pnpmDir}，请先执行 pnpm install`);
  }
  return readdirSync(pnpmDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
    .map((entry) => entry.name);
}

/**
 * 定位某个 name@version 的真实安装目录。
 * 无 peer 时目录名就是 `<name>@<version>`；有 peer 时目录名追加 `_<peer 上下文>` 后缀，
 * 因此用「相等或以 `_` 分隔前缀匹配」而不是按目录名反解析，规避包名中合法的下划线。
 */
function locateVirtualDir(name, version, virtualDirs) {
  const base = `${name}@${version}`.replaceAll('/', '+');
  return virtualDirs.find((dir) => dir === base || dir.startsWith(`${base}_`)) ?? null;
}

/** 采集真实已安装的组件（同一 name@version 只保留一次） */
function collectInstalledPackages() {
  const virtualDirs = listVirtualDirs();
  const seen = new Set();
  const packages = [];
  for (const spec of readLockedSpecs()) {
    const dir = locateVirtualDir(spec.name, spec.version, virtualDirs);
    if (!dir) continue; // 锁定但未安装（平台专属可选依赖）→ 不属于真实依赖图
    const manifestPath = path.join(pnpmDir, dir, 'node_modules', spec.name, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const key = `${manifest.name}@${manifest.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    packages.push({ name: manifest.name, version: manifest.version });
  }
  if (packages.length === 0) throw new Error('真实依赖图解析结果为空，拒绝生成空 SBOM');
  return packages.sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  );
}

/** 生成 npm 生态 purl；作用域内的 `@` 按 purl 规范做百分号编码 */
function toPurl(name, version) {
  if (name.startsWith('@')) {
    const [scope, pkgName] = name.split('/');
    return `pkg:npm/${scope.replace('@', '%40')}/${pkgName}@${version}`;
  }
  return `pkg:npm/${name}@${version}`;
}

/** 组装 CycloneDX 1.5 文档（每项至少 type/name/version/purl） */
function buildBom(packages) {
  const project = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: {
        components: [{ type: 'application', name: 'powercollab-sbom', version: project.version }],
      },
    },
    components: packages.map((pkg) => ({
      type: 'library',
      name: pkg.name,
      version: pkg.version,
      purl: toPurl(pkg.name, pkg.version),
    })),
  };
}

function printHelp() {
  console.log(`用法：node scripts/sbom.mjs [--out <dir>]
  --out <dir>   SBOM 输出目录（默认 reports/sbom），产物为 <dir>/sbom.cdx.json
  --help        显示本帮助`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const bom = buildBom(collectInstalledPackages());
  const outDir = path.resolve(repoRoot, options.out);
  const outPath = path.join(outDir, 'sbom.cdx.json');
  const json = `${JSON.stringify(bom, null, 2)}\n`;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outPath, json, 'utf8');
  const sha256 = createHash('sha256').update(json).digest('hex');
  console.log(JSON.stringify({ ok: true, components: bom.components.length, outPath, sha256 }));
}

try {
  main();
} catch (error) {
  console.error(`[sbom] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
