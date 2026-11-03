#!/usr/bin/env node
/**
 * 首批市场内容校验（docs/market-content/v1/**）。
 *
 * 只做静态校验，不读文件系统以外的状态、不修改任何资产：
 *   1. id 正则按 docs/spec/24 §2.3 的点号分层规则（放宽而非破坏）；
 *   2. `id === packageId`；
 *   3. 必填字段齐全，`kind` 必填且与 id 的类型段一致；
 *   4. `requiredLicense` 只有“省略 = 公开”与许可键两种合法形态；
 *   5. 禁止运行态字段 installed / installedVersion / commands；
 *   6. `SKILL.md` frontmatter 完整且与 market-item.json 一致；
 *   7. 必须有至少 1 条验收用例；
 *   8. 单文件 ≤ 800 行。
 *
 * 中间态不算通过：不合规项照实报出，规则不因“还没写完”而放宽。
 * 作者：Sam（@sam）
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_CONTENT_ROOT = path.join(ROOT, 'docs', 'market-content', 'v1');

/** spec/24 §2.3：总长 3–64、段数 ≤ 5、每段 [a-z][a-z0-9-]{1,62} */
export const ID_PATTERN = /^(?=.{3,64}$)[a-z][a-z0-9-]{1,62}(?:\.[a-z][a-z0-9-]{1,62}){0,4}$/;
/** 首批资产共用命名空间：pc.<type>.<domain>.<name> */
const TYPE_PREFIX_PATTERN = /^pc\.(skill|template|plugin)\./;
const KIND_BY_TYPE = { skill: 'skill', template: 'template', plugin: 'plugin' };
const KINDS = new Set(['skill', 'template', 'plugin']);
const REQUIRED_FIELDS = ['id', 'packageId', 'name', 'version', 'summary', 'kind'];
const RUNTIME_FIELDS = ['installed', 'installedVersion', 'commands'];
const KNOWN_FIELDS = new Set([
  'id',
  'packageId',
  'name',
  'version',
  'summary',
  'kind',
  'requiredLicense',
  'tags',
  'category',
  'classification',
  'publisher',
]);
const LICENSE_PATTERN = /^license\.[a-z0-9-]+$/;
const PLACEHOLDER_PATTERN = /待业务确认|待确认|待定|TBD|TODO/iu;
const MAX_FILE_LINES = 800;

const errors = [];
const warnings = [];

function error(rel, rule, message) {
  errors.push({ rel, rule, message });
}

function warn(rel, rule, message) {
  warnings.push({ rel, rule, message });
}

function relOf(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function readText(file) {
  return readFileSync(file, 'utf8');
}

function lineCount(text) {
  return text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** 递归收集含 market-item.json 的资产目录；只认这一种锚点，避免把普通文档当资产 */
export function findAssetDirs(root) {
  const dirs = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      if (!statSync(full).isDirectory()) continue;
      if (readdirSync(full).includes('market-item.json')) {
        dirs.push(full);
        continue;
      }
      walk(full);
    }
  };
  walk(root);
  return dirs;
}

/** 解析极简 frontmatter：只支持 key: value 与行内数组，不引入 YAML 依赖 */
export function parseFrontmatter(text) {
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) return null;
  const lines = text.split(/\r?\n/u);
  const end = lines.indexOf('---', 1);
  if (end === -1) return null;
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (match === null) continue;
    const [, key, raw] = match;
    let value = raw.trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      fields[key] = value
        .slice(1, -1)
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '');
      continue;
    }
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return fields;
}

/** 验收用例允许两种布局：samples/（任务口径）与 tests/（spec/24 §1） */
export function findAcceptanceFiles(assetDir) {
  const found = [];
  const probe = (dir) => {
    let names;
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        probe(full);
        continue;
      }
      if (/acceptance|case/i.test(name) && name.endsWith('.md')) found.push(full);
    }
  };
  probe(path.join(assetDir, 'tests'));
  probe(path.join(assetDir, 'samples'));
  return found;
}

/** 加载资产清单；build-index 复用，保证索引与校验看的是同一份输入 */
export function loadAssets(root = DEFAULT_CONTENT_ROOT) {
  return findAssetDirs(root).map((dir) => {
    const file = path.join(dir, 'market-item.json');
    return { dir, rel: relOf(file), file, item: JSON.parse(readText(file)) };
  });
}

function checkIdAndPackageId(asset) {
  const { item, rel, dir } = asset;
  const id = item['id'];
  const packageId = item['packageId'];
  if (typeof id !== 'string' || id === '') {
    error(rel, 'id-missing', '`id` 缺失或不是非空字符串');
  } else {
    if (!ID_PATTERN.test(id)) {
      error(
        rel,
        'id-format',
        `\`${id}\` 不符合 spec/24 §2.3：总长 3–64、段数 ≤ 5、每段 [a-z][a-z0-9-]{1,62}`,
      );
    }
    if (!TYPE_PREFIX_PATTERN.test(id)) {
      error(rel, 'id-type-prefix', `\`${id}\` 缺少 \`pc.<type>.\` 前缀（skill/template/plugin）`);
    }
  }
  if (typeof packageId !== 'string' || packageId === '') {
    error(rel, 'packageId-missing', '`packageId` 缺失或不是非空字符串');
  }
  if (typeof id === 'string' && typeof packageId === 'string' && id !== packageId) {
    error(rel, 'id-packageId-mismatch', `id=\`${id}\` 与 packageId=\`${packageId}\` 不一致`);
  }
  if (typeof id === 'string' && path.basename(dir) !== id) {
    error(rel, 'dir-name', `目录名 \`${path.basename(dir)}\` 与 id \`${id}\` 不一致`);
  }
}

function checkRequiredAndKind(asset) {
  const { item, rel } = asset;
  for (const field of REQUIRED_FIELDS) {
    if (item[field] === undefined || item[field] === null || item[field] === '') {
      error(rel, 'required-field', `缺少必填字段 \`${field}\``);
    }
  }
  if (typeof item['version'] === 'string' && !/^\d+\.\d+\.\d+$/u.test(item['version'])) {
    error(rel, 'version-format', `version=\`${item['version']}\` 不是 x.y.z`);
  }
  const kind = item['kind'];
  if (kind !== undefined && kind !== null && kind !== '') {
    if (!KINDS.has(kind)) {
      error(rel, 'kind-unknown', `kind=\`${kind}\` 不在 skill/template/plugin 内`);
    } else if (typeof item['id'] === 'string') {
      const match = TYPE_PREFIX_PATTERN.exec(item['id']);
      const expected = match === null ? null : KIND_BY_TYPE[match[1]];
      if (expected !== null && expected !== kind) {
        error(rel, 'kind-consistency', `id 类型段要求 kind=\`${expected}\`，实际 \`${kind}\``);
      }
    }
  }
  for (const field of Object.keys(item)) {
    if (!KNOWN_FIELDS.has(field)) {
      warn(rel, 'unknown-field', `未登记字段 \`${field}\`，请确认是否属于契约扩展`);
    }
  }
}

function checkRuntimeFields(asset) {
  const { item, rel } = asset;
  for (const field of RUNTIME_FIELDS) {
    if (field in item) {
      error(rel, 'runtime-field', `禁止运行态字段 \`${field}\`（由安装/调用时生成，不得入内容包）`);
    }
  }
}

function checkLicense(asset) {
  const { item, rel } = asset;
  if (!('requiredLicense' in item)) return;
  const value = item['requiredLicense'];
  if (value === null || value === undefined || value === '') {
    error(rel, 'license-empty', '`requiredLicense` 省略表示公开；不得写 null/空串');
    return;
  }
  if (typeof value === 'string' && PLACEHOLDER_PATTERN.test(value)) {
    error(
      rel,
      'license-placeholder',
      `\`requiredLicense=${JSON.stringify(value)}\` 是占位串：省略即公开，不得用“待确认”顶替许可键`,
    );
    return;
  }
  if (typeof value !== 'string' || !LICENSE_PATTERN.test(value)) {
    error(
      rel,
      'license-format',
      `\`requiredLicense=${JSON.stringify(value)}\` 非法：应省略（公开）或写 \`license.<key>\``,
    );
  }
}

function checkPlaceholders(asset) {
  const { item, rel } = asset;
  for (const [key, value] of Object.entries(item)) {
    // requiredLicense 已由 checkLicense 单独判定，避免同一问题计两次
    if (key === 'requiredLicense') continue;
    if (typeof value !== 'string' || !PLACEHOLDER_PATTERN.test(value)) continue;
    warn(rel, 'placeholder-value', `字段 \`${key}\` 含占位串 \`${value}\`，发布前须替换`);
  }
}

function checkSkillDoc(asset) {
  const { dir, rel, item } = asset;
  const idMatch = typeof item['id'] === 'string' ? TYPE_PREFIX_PATTERN.exec(item['id']) : null;
  const inferred = idMatch === null ? 'skill' : KIND_BY_TYPE[idMatch[1]];
  // kind 缺失时按 id 类型段推断文档名，避免把“缺 kind”误报成“缺 SKILL.md”
  const docKind = item['kind'] === undefined ? inferred : item['kind'];
  const kind = docKind === 'template' ? 'template' : 'skill';
  if (docKind !== 'skill' && docKind !== 'template') return;
  const docName = kind === 'template' ? 'TEMPLATE.md' : 'SKILL.md';
  const docPath = path.join(dir, docName);
  let text;
  try {
    text = readText(docPath);
  } catch {
    error(rel, 'doc-missing', `kind=\`${kind}\` 缺少 ${docName}`);
    return;
  }
  const docRel = relOf(docPath);
  const fields = parseFrontmatter(text);
  if (kind === 'template') {
    if (fields === null) {
      warn(
        docRel,
        'frontmatter-missing',
        'TEMPLATE.md 无 frontmatter（模板类不强制，但建议标注 id/version）',
      );
    }
    return;
  }
  if (fields === null) {
    error(docRel, 'frontmatter-missing', '缺少以 --- 包裹的 frontmatter');
    return;
  }
  for (const key of ['name', 'description', 'version', 'license', 'domain', 'tags']) {
    const value = fields[key];
    const empty =
      value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
    if (empty) error(docRel, 'frontmatter-field', `frontmatter 缺少 \`${key}\``);
  }
  if (typeof fields['name'] === 'string' && fields['name'] !== item['id']) {
    error(docRel, 'frontmatter-name', `frontmatter name=\`${fields['name']}\` 与 id 不一致`);
  }
  if (typeof fields['version'] === 'string' && fields['version'] !== item['version']) {
    error(docRel, 'frontmatter-version', `frontmatter version 与 market-item.json 不一致`);
  }
  if (typeof fields['description'] === 'string' && fields['description'].length > 400) {
    warn(
      docRel,
      'frontmatter-length',
      `description 超过 400 字符（${fields['description'].length}）`,
    );
  }
}

function checkAcceptance(asset) {
  const { dir, rel, item } = asset;
  // 模板与技能的验收结构不共用（spec/26 §3.1）：模板用 tests/render-cases.yaml
  if (item['kind'] === 'template') {
    if (!existsSync(path.join(dir, 'tests', 'render-cases.yaml'))) {
      error(
        rel,
        'acceptance-missing',
        '模板验收缺 tests/render-cases.yaml（spec/26 §3.1，不是 cases.yaml）',
      );
    }
    if (existsSync(path.join(dir, 'tests', 'cases.yaml'))) {
      warn(rel, 'legacy-cases', '仍有旧形态 tests/cases.yaml，模板应改用 render-cases.yaml');
    }
    if (!existsSync(path.join(dir, 'template.yaml'))) {
      warn(rel, 'template-yaml-missing', 'spec/26 §2.3.1 要求 template.yaml（元数据 + variables）');
    }
    return;
  }
  const found = findAcceptanceFiles(dir);
  if (found.length === 0) {
    error(
      rel,
      'acceptance-missing',
      '没有验收用例：samples/ 或 tests/ 下需至少 1 个 acceptance-case.md',
    );
    return;
  }
  const underSamples = found.some((file) => relOf(file).includes('/samples/'));
  if (!underSamples) {
    warn(
      rel,
      'acceptance-location',
      `验收用例只在 \`${relOf(found[0])}\`；spec/24 §2.4 要求 tests/cases.yaml（≥8 条，trigger/no-trigger 各 ≥3），内容侧待迁移`,
    );
  }
  if (!readdirSync(dir).includes('skill.yaml')) {
    warn(
      rel,
      'skill-yaml-missing',
      'spec/24 §1 要求 skill.yaml（元数据）；当前仅有 SKILL.md frontmatter',
    );
  }
}

function checkLineLimit(root) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      let text;
      try {
        text = readText(full);
      } catch {
        continue;
      }
      const lines = lineCount(text);
      if (lines > MAX_FILE_LINES) {
        error(relOf(full), 'line-limit', `${lines} 行，超过 ${MAX_FILE_LINES} 行上限`);
      }
    }
  };
  walk(root);
}

function checkDuplicates(assets) {
  const seen = new Map();
  for (const asset of assets) {
    for (const key of ['id', 'packageId']) {
      const value = asset.item[key];
      if (typeof value !== 'string' || value === '') continue;
      const marked = `${key}:${value}`;
      if (seen.has(marked)) {
        error(asset.rel, 'duplicate-id', `${key}=\`${value}\` 与 ${seen.get(marked)} 重复`);
      } else {
        seen.set(marked, asset.rel);
      }
    }
  }
}

function printGrouped(assets) {
  const groups = new Map();
  for (const asset of assets) {
    const group = path.relative(DEFAULT_CONTENT_ROOT, path.dirname(asset.dir)).split(path.sep)[0];
    const bucket = groups.get(group) ?? { assets: 0, errors: 0, warnings: 0 };
    bucket.assets += 1;
    groups.set(group, bucket);
  }
  for (const item of errors) {
    const group = item.rel.split('/')[3] ?? '(root)';
    if (groups.has(group)) groups.get(group).errors += 1;
  }
  for (const item of warnings) {
    const group = item.rel.split('/')[3] ?? '(root)';
    if (groups.has(group)) groups.get(group).warnings += 1;
  }
  process.stdout.write('\n分批汇总（资产数 / 错误 / 警告）：\n');
  for (const [group, bucket] of [...groups].sort()) {
    process.stdout.write(
      `  ${group.padEnd(16)} ${String(bucket.assets).padStart(3)} / ${String(bucket.errors).padStart(3)} / ${bucket.warnings}\n`,
    );
  }
}

function main() {
  const argRoot = process.argv.indexOf('--root');
  const root =
    argRoot === -1
      ? DEFAULT_CONTENT_ROOT
      : path.resolve(process.argv[argRoot + 1] ?? DEFAULT_CONTENT_ROOT);

  if (!statSync(root, { throwIfNoEntry: false })) {
    process.stderr.write(`内容根不存在：${root}\n`);
    process.exit(2);
  }

  let assets;
  try {
    assets = loadAssets(root);
  } catch (failure) {
    process.stderr.write(`读取 market-item.json 失败：${failure.message}\n`);
    process.exit(2);
  }

  for (const asset of assets) {
    checkIdAndPackageId(asset);
    checkRequiredAndKind(asset);
    checkRuntimeFields(asset);
    checkLicense(asset);
    checkPlaceholders(asset);
    checkSkillDoc(asset);
    checkAcceptance(asset);
  }
  checkDuplicates(assets);
  checkLineLimit(root);

  for (const item of errors)
    process.stdout.write(`ERROR ${item.rel} [${item.rule}] ${item.message}\n`);
  for (const item of warnings)
    process.stdout.write(`WARN  ${item.rel} [${item.rule}] ${item.message}\n`);
  printGrouped(assets);

  process.stdout.write(
    `\n校验结果：${assets.length} 个资产，${errors.length} ERROR / ${warnings.length} WARN\n`,
  );
  process.exitCode = errors.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
