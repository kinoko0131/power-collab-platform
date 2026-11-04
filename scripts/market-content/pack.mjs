#!/usr/bin/env node
/**
 * 市场内容打包器：把 docs/market-content 下的资产目录变成"可验签的安装包目录"。
 *
 * 作者：Sam（@sam）
 *
 * 本轮口径（docs/spec/24 §2.5.2 + docs/spec/23 §6.2.1）：
 *   1. `manifest.json` 由打包器注入，作者手写的 integrity 一律覆盖，不提供手填模式。
 *   2. 两段哈希解决自指：
 *      - `integrity.hash`：只覆盖**内容文件**（排除 manifest.json 与 signature.json）；
 *      - `digest`：覆盖**除 signature.json 外全部文件（含 manifest.json）**，它才是签名对象。
 *      打包顺序固定：内容 → integrity → manifest → digest → signature。
 *   3. 单项哈希口径：`sha256(relPath + "\0" + 内容)`；清单项写作 `relPath + "\0" + hex + "\n"`；
 *      终值 = `sha256:` + `sha256(按 UTF-8 字节序升序拼接的清单项)`。
 *   4. 遍历拒绝符号链接／硬链接／`..`／绝对路径／仅大小写不同的重复路径（PKG-001）。
 *   5. skill 包禁止出现 `entry` / `commands` / `permissions` / `activationEvents`，出现即 ERROR（PKG-003）。
 *   6. 产物形态是**目录**：宿主 `ExtensionHost.install(sourceDir)` 接收目录，不是 zip。
 *
 * 用法：
 *   node scripts/market-content/pack.mjs <资产目录> --self-trust [--out <包目录>] [--verify]
 *   node scripts/market-content/pack.mjs <包目录> --verify (--trust-ring <信任环JSON> | --self-trust)
 *
 * 信任边界：打包器**只读**信任环，绝不写 `fixtures/`。私钥只落 `$TMPDIR/pc-market-pack-keys/`。
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// 签名载荷规范化只有一份：直接复用扩展宿主的实现，打包器不再自己拼载荷
import {
  buildSignaturePayload,
  canonicalJson,
} from '../../packages/extension-host/src/signature-payload.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_OUT_ROOT = path.join(ROOT, 'dist', 'market-content');
const KEY_ID = 'pc-market-pack-test';
const KEY_DIR = path.join(os.tmpdir(), 'pc-market-pack-keys');

/** 不确定的业务值统一"配置键 + 默认值 + 示例值"，不假装成规范值 */
const DEFAULT_PUBLISHER = { id: 'pc', name: 'PowerCollab', verified: false };
const DEFAULT_ENGINE_CLIENT = '>=0.1.0';
const FORBIDDEN_FIELDS = ['entry', 'commands', 'permissions', 'activationEvents'];
const CLASSIFICATION_RE = /^L[1-4]$/u;
const RENDER_ENGINES = new Set(['docx-v1', 'pptx-v1', 'xlsx-v1', 'md-v1', 'scaffold-v1']);
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/u;
const HASH_RE = /^[0-9a-f]{64}$/u;
const MANIFEST_REQUIRED = [
  'schemaVersion',
  'kind',
  'id',
  'name',
  'version',
  'publisher',
  'engine',
  'integrity',
  'classification',
  'owner',
  'review',
];
const EXCLUDED = new Set(['signature.json']);

function fail(message) {
  process.stderr.write(`ERROR ${message}\n`);
  process.exit(1);
}

function relOf(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

/**
 * 递归收集文件，返回 UTF-8 字节序升序的相对路径列表。
 * 拒绝符号链接/硬链接/绝对路径/..／仅大小写不同的重复路径（spec/23 §6.2.1）。
 */
function listFiles(dir) {
  const files = [];
  const seenLower = new Map();
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const full = path.join(current, name);
      const info = lstatSync(full);
      if (info.isSymbolicLink()) fail(`拒绝符号链接：${relOf(full)}`);
      if (info.isDirectory()) {
        walk(full);
        continue;
      }
      if (!info.isFile()) fail(`拒绝非常规文件：${relOf(full)}`);
      if (info.nlink > 1) fail(`拒绝硬链接：${relOf(full)}`);
      const relative = path.relative(dir, full).split(path.sep).join('/');
      if (relative.startsWith('../') || path.isAbsolute(relative))
        fail(`拒绝越界路径：${relative}`);
      const lower = relative.toLowerCase();
      if (seenLower.has(lower))
        fail(`拒绝仅大小写不同的重复路径：${relative} / ${seenLower.get(lower)}`);
      seenLower.set(lower, relative);
      files.push(relative);
    }
  };
  walk(dir);
  return files
    .filter((relative) => !EXCLUDED.has(relative))
    .sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')));
}

function singleHash(packageDir, relative) {
  const content = readFileSync(path.join(packageDir, relative));
  return createHash('sha256')
    .update(Buffer.from(relative, 'utf8'))
    .update(Buffer.from([0]))
    .update(content)
    .digest('hex');
}

/** §6.2.1 终值：先算单项 hex，再按序拼 "relPath\0hex\n" 求 sha256 */
function digestOf(packageDir, files) {
  const manifestLines = files.map(
    (relative) => `${relative}\0${singleHash(packageDir, relative)}\n`,
  );
  const hash = createHash('sha256');
  for (const line of manifestLines) hash.update(Buffer.from(line, 'utf8'));
  return `sha256:${hash.digest('hex')}`;
}

/** 内容文件 = 排除 manifest.json 与 signature.json */
function contentFiles(packageDir) {
  return listFiles(packageDir).filter((relative) => relative !== 'manifest.json');
}

/**
 * 零依赖 YAML 子集解析：支持缩进映射/序列、行内数组/行内映射、引号、布尔与数字，
 * 足以覆盖 skill.yaml（两层）与 template.yaml（三层，含 variables 列表）。
 * 语法无法确定时抛错（由调用方转成 ERROR），不猜。
 */
function parseYaml(text, file) {
  const lines = [];
  text.split(/\r?\n/u).forEach((rawLine, index) => {
    const line = stripComment(rawLine);
    if (line.trim() === '') return;
    lines.push({ indent: line.length - line.trimStart().length, text: line.trim(), no: index + 1 });
  });
  let cursor = 0;
  const where = () => `${file}:${lines[cursor]?.no ?? lines.length}`;

  const parseBlock = (indent) => {
    const first = lines[cursor];
    if (first === undefined) return null;
    return first.text.startsWith('- ') ? parseSequence(indent) : parseMapping(indent);
  };

  const parseMapping = (indent) => {
    const result = {};
    while (cursor < lines.length) {
      const line = lines[cursor];
      if (line.indent !== indent || line.text.startsWith('- ')) break;
      const split = splitKey(line.text);
      if (split === null) throw new Error(`${where()} 无法解析映射行：${line.text}`);
      const [key, rest] = split;
      cursor += 1;
      if (rest !== '') {
        result[key] = parseScalar(rest, where());
        continue;
      }
      const next = lines[cursor];
      if (
        next === undefined ||
        next.indent < indent ||
        (next.indent === indent && !next.text.startsWith('- '))
      ) {
        result[key] = null;
        continue;
      }
      result[key] = parseBlock(next.indent);
    }
    return result;
  };

  const parseSequence = (indent) => {
    const result = [];
    while (cursor < lines.length) {
      const line = lines[cursor];
      if (line.indent !== indent || !line.text.startsWith('- ')) break;
      const content = line.text.slice(2).trim();
      if (splitKey(content) === null) {
        result.push(parseScalar(content, where()));
        cursor += 1;
        continue;
      }
      // `- key: value` 等价于缩进两格的映射首行，统一交给 parseMapping
      lines[cursor] = { ...line, indent: indent + 2, text: content };
      result.push(parseMapping(indent + 2));
    }
    return result;
  };

  return parseBlock(lines[0]?.indent ?? 0);
}

/** 去除行尾注释，引号内的 # 保留 */
function stripComment(text) {
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '#' && (index === 0 || /\s/u.test(text[index - 1]))) return text.slice(0, index);
  }
  return text;
}

function splitKey(text) {
  const matched = /^([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/u.exec(text);
  return matched === null ? null : [matched[1], (matched[2] ?? '').trim()];
}

/** 按顶层逗号切分，括号与引号内的逗号不切 */
function splitTopLevel(body) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (const char of body) {
    if (quote !== null) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '[' || char === '{') depth += 1;
    if (char === ']' || char === '}') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current !== '') parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

function parseScalar(value, where) {
  if (value.startsWith('[') && value.endsWith(']')) {
    return splitTopLevel(value.slice(1, -1)).map((item) => parseScalar(item, where));
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const result = {};
    for (const part of splitTopLevel(value.slice(1, -1))) {
      const split = splitKey(part);
      if (split === null) throw new Error(`${where} 无法解析行内映射：${value}`);
      result[split[0]] = split[1] === '' ? null : parseScalar(split[1], where);
    }
    return result;
  }
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  if (value === 'true' || value === 'false') return value === 'true';
  if (value === 'null' || value === '~') return null;
  if (/^-?\d+(?:\.\d+)?$/u.test(value)) return Number(value);
  return value;
}

function readAssetItem(assetDir) {
  const file = path.join(assetDir, 'market-item.json');
  if (!existsSync(file))
    fail(`缺少 market-item.json，无法推导 id/kind/version：${relOf(assetDir)}`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** 内容层元数据文件名按 kind 分支：skill 用 skill.yaml，template 用 template.yaml */
const META_FILE = { skill: 'skill.yaml', template: 'template.yaml' };

function readMetaYaml(assetDir, kind) {
  const relative = META_FILE[kind];
  if (relative === undefined) fail(`不支持的 kind=${kind}`);
  const file = path.join(assetDir, relative);
  if (!existsSync(file)) fail(`kind=${kind} 必须带 ${relative}（不能拿另一类的元数据文件顶替）`);
  try {
    return parseYaml(readFileSync(file, 'utf8'), relOf(file));
  } catch (error) {
    fail(`${relative} 解析失败：${error.message}`);
  }
}

/**
 * 密级只接受规范定义的 L1–L4（spec/24 §2）。
 * 不再做 public/internal/… 的静默映射：新资产写旧词会让 manifest 看似合法、
 * skill.yaml 却在加载期失败，正是这次事故的成因。非法即拒绝，不猜。
 */
function classificationOf(meta) {
  const raw = meta?.['classification'];
  if (typeof raw === 'string' && CLASSIFICATION_RE.test(raw)) return raw;
  fail(`classification=${JSON.stringify(raw)} 非法：只允许 L1/L2/L3/L4（spec/24 §2）`);
}

/**
 * manifest.summary 的契约是双语对象（spec/47 §2.2、SkillManifestSchema）。
 * 内容层 skill.yaml/template.yaml 已声明双语 summary 时原样采用；
 * 缺失时才把 market-item 的单语摘要包装成 {zh-CN}，绝不把裸字符串写进清单。
 */
function localizedSummary(item, meta) {
  const raw = meta?.['summary'];
  if (raw !== undefined) {
    const valid =
      raw !== null &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      typeof raw['zh-CN'] === 'string' &&
      raw['zh-CN'] !== '' &&
      (raw['en-US'] === undefined || typeof raw['en-US'] === 'string');
    if (!valid) {
      fail(`${META_FILE[item['kind']]} summary 必须是 {zh-CN, en-US?} 双语对象（spec/47 §2.2）`);
    }
    return raw;
  }
  if (typeof item['summary'] === 'string' && item['summary'] !== '') {
    return { 'zh-CN': item['summary'] };
  }
  return undefined;
}

/**
 * 依据 §2.5.2 字段表生成 manifest：
 * schemaVersion "1.0"、kind、id、双语 name、version、publisher 对象、engine.client、
 * integrity {algorithm, hash}、classification、owner、review.required。
 * skill/template 绝不生成 entry/commands/permissions/activationEvents。
 */
function buildManifest(item, meta, integrityHash, options) {
  const name =
    typeof meta?.['name'] === 'object' && meta['name'] !== null
      ? meta['name']
      : { 'zh-CN': item['name'] };
  const owner = meta?.['owner'];
  if (owner === undefined || typeof owner !== 'object') {
    fail(`${META_FILE[item['kind']]} 缺 owner，无法生成合规 manifest（不伪造负责人）`);
  }
  const review = meta?.['review'];
  const manifest = {
    schemaVersion: '1.0',
    kind: item['kind'],
    id: item['id'],
    name,
    version: item['version'],
    publisher: { ...options.publisher },
    engine: { client: options.engineClient },
    integrity: { algorithm: 'sha256', hash: integrityHash },
    classification: classificationOf(meta),
    owner: { deptId: owner['deptId'], userId: owner['userId'], contact: owner['contact'] },
    review: { required: review?.['required'] === true || review?.['required'] === 'true' },
  };
  const summary = localizedSummary(item, meta);
  if (summary !== undefined) manifest.summary = summary;
  // 模板清单按 spec/47 §2.2 必须携带 variables 与 renderEngine，缺一不可
  if (item['kind'] === 'template') {
    manifest.variables = buildVariables(meta, META_FILE.template);
    const renderEngine = meta?.['renderEngine'];
    if (!RENDER_ENGINES.has(renderEngine)) {
      fail(
        `${META_FILE.template} renderEngine=${JSON.stringify(renderEngine)} 非法：只允许 ${[...RENDER_ENGINES].join('/')}`,
      );
    }
    manifest.renderEngine = renderEngine;
  }
  for (const field of FORBIDDEN_FIELDS) {
    if (field in manifest) fail(`manifest 出现禁止字段 ${field}（kind=${manifest.kind}，PKG-003）`);
  }
  return manifest;
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** 规范化 JSON 只保留共享实现（见顶部 import），此处不再复写 */

function sameJson(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

/** variables.json 是 template.yaml.variables 的机器可读副本，字段原样照搬，不新增 */
function buildVariables(meta, file) {
  const variables = meta?.['variables'];
  if (!Array.isArray(variables) || variables.length === 0) {
    fail(`${file} 缺 variables（spec/26 §2.3.1 必填）`);
  }
  variables.forEach((variable, index) => {
    for (const field of ['key', 'label', 'type', 'required']) {
      if (variable?.[field] === undefined) fail(`${file} variables[${index}] 缺必填字段 ${field}`);
    }
  });
  return variables;
}

/**
 * 生成 variables.json：作者不用手抄两份。
 * 若作者已写，必须与 template.yaml.variables 一致，否则按 PKG-003 报错（不许两份漂移）。
 */
function writeVariables(outDir, variables) {
  const target = path.join(outDir, 'variables.json');
  if (existsSync(target)) {
    let existing;
    try {
      existing = JSON.parse(readFileSync(target, 'utf8'));
    } catch {
      fail(`variables.json 不是合法 JSON：${relOf(target)}`);
    }
    if (!sameJson(existing, variables)) {
      fail(
        `variables.json 与 template.yaml.variables 不一致（PKG-003，删除该文件由打包器生成）：${relOf(target)}`,
      );
    }
  }
  writeJson(target, variables);
}

/** spec/26 §3：模板主文件按 renderEngine 决定扩展名；当前资产只有 markdown 源 */
const TEMPLATE_ENGINE = 'md-v1';

/** CHANGELOG.md 由 template.yaml 的 changeNote 派生，缺字段直接报错，不编造版本说明 */
function changelogText(meta, version) {
  const note = meta?.['changeNote'];
  if (typeof note !== 'string' || note.trim() === '') {
    throw new Error('template.yaml 缺 changeNote，无法生成 CHANGELOG.md（不编造版本说明）');
  }
  return `# 变更记录\n\n## ${version}\n${note.trim()}\n`;
}

/** 派生文件写入：作者若已自备，必须与派生结果一致（PKG-003），否则报错提示删除 */
function writeDerived(outDir, relative, content) {
  const target = path.join(outDir, relative);
  if (existsSync(target) && readFileSync(target, 'utf8') !== content) {
    fail(`${relative} 与派生内容不一致（PKG-003，删除该文件由打包器生成）：${relOf(target)}`);
  }
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

/** 模板包结构派生：TEMPLATE.md → content/main.md，changeNote → CHANGELOG.md，并移除根级旧文件 */
function deriveTemplate(outDir, assetDir, meta, item) {
  if (meta?.['renderEngine'] !== TEMPLATE_ENGINE) {
    fail(
      `template.yaml renderEngine=${meta?.['renderEngine']}：当前仅支持 ${TEMPLATE_ENGINE}（TEMPLATE.md 为 markdown 源）`,
    );
  }
  const templateBody = readFileSync(path.join(assetDir, 'TEMPLATE.md'), 'utf8');
  writeDerived(outDir, 'content/main.md', templateBody);
  try {
    writeDerived(outDir, 'CHANGELOG.md', changelogText(meta, item['version']));
  } catch (error) {
    fail(error.message);
  }
  // 「改名放入 content/」：包内不再保留根级 TEMPLATE.md
  rmSync(path.join(outDir, 'TEMPLATE.md'), { force: true });
}

/** 私钥目录若落在仓库根内直接拒绝；必须在任何写盘之前判定 */
function assertKeyDirOutsideRepo() {
  const resolved = path.resolve(KEY_DIR);
  if (resolved === ROOT || resolved.startsWith(`${ROOT}${path.sep}`)) {
    fail(`私钥目录不得位于仓库内：${resolved}`);
  }
}

function ensureKeyPair() {
  assertKeyDirOutsideRepo();
  const privateFile = path.join(KEY_DIR, 'ed25519.pem');
  const publicFile = path.join(KEY_DIR, 'ed25519.pub');
  if (!existsSync(privateFile)) {
    mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
    const pair = generateKeyPairSync('ed25519');
    writeFileSync(privateFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
    });
    writeFileSync(publicFile, pair.publicKey.export({ type: 'spki', format: 'pem' }), 'utf8');
  }
  const privateKey = createPrivateKey(readFileSync(privateFile, 'utf8'));
  // 公钥缺失不是崩溃点：公钥可由私钥导出，按需重建
  let publicPem;
  if (existsSync(publicFile)) {
    publicPem = readFileSync(publicFile, 'utf8');
  } else {
    publicPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
    writeFileSync(publicFile, publicPem, 'utf8');
  }
  return { privateKey, publicPem };
}

/**
 * 信任环解析（只读）：默认必须显式 `--trust-ring`，否则要求 `--self-trust`。
 * 绝不隐式回落到仓库内的 fixture——那是历史公钥登记，不是本次签发的证书。
 */
function resolveTrust(options, publicPem) {
  if (options.trustRing !== undefined) {
    const file = path.resolve(options.trustRing);
    if (!existsSync(file)) fail(`信任环不存在：${file}`);
    let ring;
    try {
      ring = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`信任环不是合法 JSON：${file}（${error.message}）`);
    }
    return { ring, label: relOf(file), selfTrust: false };
  }
  if (!options.selfTrust) {
    fail('缺少 --trust-ring：验签必须显式指定信任环；临时自签请加 --self-trust');
  }
  let pem = publicPem;
  if (pem === undefined) {
    const publicFile = path.join(KEY_DIR, 'ed25519.pub');
    if (!existsSync(publicFile)) fail('自签公钥不存在，请先打包生成密钥对，或改用 --trust-ring');
    pem = readFileSync(publicFile, 'utf8');
  }
  process.stdout.write('SELF-TRUST: 本次验签不构成外部信任根验证\n');
  return { ring: { [KEY_ID]: pem }, label: 'self', selfTrust: true };
}

function copyAsset(assetDir, outDir) {
  const files = listFiles(assetDir);
  rmSync(outDir, { recursive: true, force: true });
  for (const relative of files) {
    const target = path.join(outDir, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(assetDir, relative), target);
  }
  return files.length;
}

/**
 * 验签：两段哈希都要对。
 *   - integrity.hash ← 内容文件（排除 manifest.json / signature.json）
 *   - digest        ← 除 signature.json 外全部文件（含 manifest.json）
 */
function verifyPackage(packageDir, trust) {
  const manifest = JSON.parse(readFileSync(path.join(packageDir, 'manifest.json'), 'utf8'));
  const manifestRaw = readFileSync(path.join(packageDir, 'manifest.json'));
  const signature = JSON.parse(readFileSync(path.join(packageDir, 'signature.json'), 'utf8'));
  const notes = [];
  const integrity = digestOf(packageDir, contentFiles(packageDir)).slice('sha256:'.length);
  const digest = digestOf(packageDir, listFiles(packageDir));
  const manifestHash = `sha256:${createHash('sha256').update(manifestRaw).digest('hex')}`;
  // 先验签：载荷只取 signature.json 声明的字段（缺失即省略，绝不以实算值顶替）。
  // 签名证明「这些声明值被签过」，不证明「内容与声明一致」——后者由下面的比对负责。
  const publicPem = trust.ring[signature.keyId];
  let signatureOk = false;
  if (typeof publicPem !== 'string') {
    notes.push(`信任环缺少 keyId=${signature.keyId}`);
  } else {
    // 直接复用 signature.ts 的 buildSignaturePayload：只取声明的六字段、缺省省略、末尾无换行
    const payload = buildSignaturePayload(signature);
    signatureOk = verify(
      null,
      Buffer.from(payload, 'utf8'),
      createPublicKey(publicPem),
      Buffer.from(String(signature.signature ?? ''), 'base64'),
    );
    if (!signatureOk) notes.push('Ed25519 验签失败');
  }
  // 先验签（spec/23 §6.2.3）：失败即 PKG-006，直接返回，不再打完整性差异，
  // 避免 PKG-006 与 PKG-005 混在一条 FAIL 里无法区分责任。
  if (!signatureOk) {
    return { integrity, digest, signatureOk, files: listFiles(packageDir).length, notes };
  }
  // 验签通过后再比对声明值与实算值：Ed25519 通过不代表内容没被改
  const declared = String(manifest.integrity?.hash ?? '');
  if (declared.startsWith('sha256:')) {
    notes.push('integrity.hash 不得带前缀，见 spec/24 §2.5.2');
  } else if (!HASH_RE.test(declared)) {
    notes.push(`manifest.integrity.hash 形态非法：${declared}`);
  } else if (declared !== integrity) {
    notes.push(`INTEGRITY_MISMATCH integrity.hash=${declared} != ${integrity}`);
  }
  for (const field of MANIFEST_REQUIRED) {
    if (manifest[field] === undefined) notes.push(`manifest 缺必填字段 ${field}`);
  }
  if (manifest.integrity?.algorithm !== 'sha256')
    notes.push(`integrity.algorithm=${manifest.integrity?.algorithm} 应为 "sha256"`);
  if (!['skill', 'template'].includes(manifest.kind))
    notes.push(`kind=${manifest.kind} 不在 skill/template`);
  if (signature.schemaVersion !== 1)
    notes.push(`signature.schemaVersion=${signature.schemaVersion} 应为 1`);
  if (signature.digest !== digest)
    notes.push(`INTEGRITY_MISMATCH signature.digest=${signature.digest} != ${digest}`);
  if (!DIGEST_RE.test(String(signature.digest)))
    notes.push(`signature.digest 格式非法：${signature.digest}`);
  if (signature.manifestHash !== manifestHash)
    notes.push(
      `INTEGRITY_MISMATCH signature.manifestHash=${signature.manifestHash} != ${manifestHash}`,
    );
  if (signature.algorithm !== 'ed25519') notes.push(`signature.algorithm=${signature.algorithm}`);
  if (typeof signature.signedAt !== 'string' || Number.isNaN(Date.parse(signature.signedAt))) {
    notes.push('signature.signedAt 缺失或不是 ISO-8601');
  }
  if (manifest.schemaVersion !== '1.0')
    notes.push(`schemaVersion=${manifest.schemaVersion} 应为 "1.0"`);
  for (const field of FORBIDDEN_FIELDS) {
    if (field in manifest) notes.push(`禁止字段 ${field}（PKG-003）`);
  }
  // 模板：派生文件必须与源一致，否则机器可读副本与包结构都已失真
  if (manifest.kind === 'template') {
    const metaFile = path.join(packageDir, 'template.yaml');
    if (!existsSync(metaFile)) notes.push('kind=template 缺 template.yaml');
    else {
      try {
        const meta = parseYaml(readFileSync(metaFile, 'utf8'), 'template.yaml');
        const variablesFile = path.join(packageDir, 'variables.json');
        if (!existsSync(variablesFile)) notes.push('kind=template 缺 variables.json');
        else if (!sameJson(JSON.parse(readFileSync(variablesFile, 'utf8')), meta?.['variables'])) {
          notes.push('variables.json 与 template.yaml.variables 不一致');
        }
        const mainFile = path.join(packageDir, 'content/main.md');
        if (!existsSync(mainFile)) notes.push('kind=template 缺 content/main.md');
        if (existsSync(path.join(packageDir, 'TEMPLATE.md')))
          notes.push('根级 TEMPLATE.md 应已改名为 content/main.md');
        const changelog = path.join(packageDir, 'CHANGELOG.md');
        if (!existsSync(changelog)) notes.push('kind=template 缺 CHANGELOG.md');
        else if (readFileSync(changelog, 'utf8') !== changelogText(meta, manifest.version)) {
          notes.push('CHANGELOG.md 与 template.yaml.changeNote 不一致');
        }
      } catch (error) {
        notes.push(`模板派生校验失败：${error.message}`);
      }
    }
  }
  return { integrity, digest, signatureOk, files: listFiles(packageDir).length, notes };
}

function parseArgs(argv) {
  const options = {
    assetDir: undefined,
    out: undefined,
    verify: false,
    trustRing: undefined,
    selfTrust: false,
    publisher: { ...DEFAULT_PUBLISHER },
    engineClient: DEFAULT_ENGINE_CLIENT,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--verify') options.verify = true;
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--trust-ring') options.trustRing = argv[++index];
    else if (arg === '--self-trust') options.selfTrust = true;
    else if (arg === '--publisher-id') options.publisher.id = argv[++index];
    else if (arg === '--publisher-name') options.publisher.name = argv[++index];
    else if (arg === '--engine-client') options.engineClient = argv[++index];
    else if (arg.startsWith('-')) fail(`未知参数：${arg}`);
    else if (options.assetDir === undefined) options.assetDir = arg;
    else fail(`多余参数：${arg}`);
  }
  if (options.assetDir === undefined) {
    fail(
      '用法：node scripts/market-content/pack.mjs <资产目录|包目录> [--out <包目录>] [--verify] (--trust-ring <信任环JSON> | --self-trust)',
    );
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  // 私钥目录判定必须在任何写盘之前
  assertKeyDirOutsideRepo();
  const assetDir = path.resolve(options.assetDir);
  if (!existsSync(assetDir)) fail(`资产目录不存在：${assetDir}`);

  // 输入已是包时 --verify 只校验，不重打包；重打包会重新签名，掩盖篡改
  const packed =
    existsSync(path.join(assetDir, 'manifest.json')) &&
    existsSync(path.join(assetDir, 'signature.json'));
  if (packed) {
    if (!options.verify) fail('输入已是安装包；请加 --verify 做验签，或换资产目录重新打包');
    const manifest = JSON.parse(readFileSync(path.join(assetDir, 'manifest.json'), 'utf8'));
    const trust = resolveTrust(options);
    const result = verifyPackage(assetDir, trust);
    if (result.notes.length > 0) {
      process.stdout.write(`VERIFY ${manifest['id']} FAIL ${result.notes.join('；')}\n`);
      process.stdout.write(`     signature=ed25519 ${result.signatureOk ? 'PASS' : 'FAIL'}\n`);
      process.exit(1);
    }
    process.stdout.write(
      `VERIFY ${manifest['id']} PASS files=${result.files} digest=${result.digest} signature=ed25519 PASS\n`,
    );
    return;
  }

  const item = readAssetItem(assetDir);
  // 作者若自带 manifest.json，先查禁止字段：skill/template 不得声明运行态字段（PKG-003）
  const authorManifest = path.join(assetDir, 'manifest.json');
  if (existsSync(authorManifest)) {
    const raw = JSON.parse(readFileSync(authorManifest, 'utf8'));
    for (const field of FORBIDDEN_FIELDS) {
      if (field in raw)
        fail(`asset 自带 manifest.json 出现禁止字段 ${field}（PKG-003）：${relOf(assetDir)}`);
    }
  }
  for (const field of ['id', 'packageId', 'kind', 'name', 'version']) {
    if (typeof item[field] !== 'string' || item[field] === '') fail(`market-item.json 缺 ${field}`);
  }
  if (item['id'] !== item['packageId']) fail('id 与 packageId 不一致');
  if (!['skill', 'template'].includes(item['kind']))
    fail(`pack.mjs 只打包 skill/template，收到 kind=${item['kind']}`);
  if (!/^\d+\.\d+\.\d+$/u.test(item['version'])) fail(`version 非法：${item['version']}`);

  const outDir = path.resolve(options.out ?? path.join(DEFAULT_OUT_ROOT, item['id']));
  if (outDir.startsWith(`${assetDir}${path.sep}`) || outDir === assetDir)
    fail('输出目录不得位于资产目录内');

  const keys = ensureKeyPair();
  const trust = resolveTrust(options, keys.publicPem);

  copyAsset(assetDir, outDir);

  const meta = readMetaYaml(assetDir, item['kind']);
  if (meta?.['id'] !== item['id'])
    fail(`${META_FILE[item['kind']]} id=${meta?.['id']} 与 market-item id 不一致`);
  if (meta?.['version'] !== item['version'])
    fail(`${META_FILE[item['kind']]} version 与 market-item 不一致`);
  if (item['kind'] === 'template' && !existsSync(path.join(assetDir, 'TEMPLATE.md'))) {
    fail('kind=template 必须带 TEMPLATE.md（核心文件）');
  }

  // 模板派生：content/main.md、CHANGELOG.md、variables.json 均由打包器生成，作者不用手抄
  if (item['kind'] === 'template') {
    deriveTemplate(outDir, assetDir, meta, item);
    writeVariables(outDir, buildVariables(meta, META_FILE['template']));
  }

  // 顺序固定：内容（含派生文件）→ integrity（只算内容文件）→ manifest → digest（含 manifest）→ signature
  const contentHash = digestOf(outDir, contentFiles(outDir)).slice('sha256:'.length);
  writeJson(path.join(outDir, 'manifest.json'), buildManifest(item, meta, contentHash, options));
  const digest = digestOf(outDir, listFiles(outDir));
  // manifestHash 取 manifest 原始字节（不做 JSON 规范化），与 spec/23 §6.2 v0.13 一致
  const manifestHash = `sha256:${createHash('sha256')
    .update(readFileSync(path.join(outDir, 'manifest.json')))
    .digest('hex')}`;
  const signatureFields = {
    schemaVersion: 1,
    algorithm: 'ed25519',
    keyId: KEY_ID,
    digest,
    manifestHash,
    signedAt: new Date().toISOString(),
  };
  // 与宿主验签共用同一规范化实现，杜绝"打包自验通过、安装验签失败"
  const payload = buildSignaturePayload(signatureFields);
  writeJson(path.join(outDir, 'signature.json'), {
    ...signatureFields,
    signature: sign(null, Buffer.from(payload, 'utf8'), keys.privateKey).toString('base64'),
  });

  process.stdout.write(
    `PACK ${item['id']} kind=${item['kind']} files=${listFiles(outDir).length} ` +
      `integrity(hex)=${contentHash} digest=${digest}\n` +
      `     out=${relOf(outDir)} trust=${trust.label} keyId=${KEY_ID}\n`,
  );

  if (options.verify) {
    const result = verifyPackage(outDir, trust);
    if (result.notes.length > 0) {
      process.stdout.write(`VERIFY ${item['id']} FAIL ${result.notes.join('；')}\n`);
      process.stdout.write(`     signature=ed25519 ${result.signatureOk ? 'PASS' : 'FAIL'}\n`);
      process.exit(1);
    }
    process.stdout.write(
      `VERIFY ${item['id']} PASS files=${result.files} digest=${result.digest} signature=ed25519 PASS\n`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
