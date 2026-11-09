#!/usr/bin/env node
/**
 * 错误码「源码派生 + 引用点计数 + 反向扫描」核对（只读；--self-test 会临时写夹具）。
 *
 * 方向说明（第三轮验收 B1/B2 修正）：
 *   A. 正向：从 packages/contracts/src/errors.ts 源码派生 ERROR_CODES/ERROR_META 闭集，
 *      统计**全仓**（apps/packages/services，含测试）字面量引用；refSites 语义即“引用点”，
 *      与反向扫描口径一致（两边都全仓含测试）。
 *   B. 反向：剥离注释后扫描同一批 roots 的所有 ASTER-* 字面量，
 *      凡不在闭集内一律报红并给出 文件:行；errors.ts 自身排除，避免自证。
 *
 * 前缀放行（B1 收紧）：只允许两种情况——
 *   ① 字面量本身带尾 '-'（例如 'ASTER-MODEL-'，用于显式拼接；
 *      注意 'ASTER-MODEL-RATE' 这种“截断码”不满足此条，必须报红）；
 *   ② 命中 tools/prefix-allowlist.json 中显式登记的前缀（每条必须写 source 与 purpose，
 *      禁止从已登记码自动推导）。
 *
 * 判定（退出码 0 = 通过）：
 *   1. ERROR_CODES 与 ERROR_META 逐码一致（无缺登记、无多登记）；
 *   2. 无「errors.ts 外零引用」的僵尸声明；
 *   3. 无未登记 ASTER-* 字面量（反向扫描）；
 *   4. 弃用码在 apps/desktop 生产源码零引用（R2 回归护栏，口径单独标注）。
 *
 * 自测：node .../error-code-sites.mjs --self-test
 *   夹具 1：未登记码 → 必须 RED；夹具 2：截断码 ASTER-MODEL-RATE → 必须 RED；
 *   删除夹具 → 必须 GREEN；三次原始输出全部打印，退出码 0 仅当三者都成立。
 *
 * 用法：node docs/acceptance/desktop-shell/2026-11-03-task-k1/tools/error-code-sites.mjs
 * 作者：Sam（@sam）
 */
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../');
const ERRORS_TS = path.join(REPO, 'packages/contracts/src/errors.ts');
const ERRORS_REL = 'packages/contracts/src/errors.ts';
// B2：正向与反向都扫描同一批 roots（全仓含测试）；services 也纳入，避免口径缺角
const SCAN_DIRS = ['apps', 'packages', 'services'];
const SKIP_DIRS = ['node_modules', 'dist', 'coverage', 'build', '.turbo'];
// ASTER- 后至少一段；末尾可带一个 '-'（表示显式拼接前缀，如 'ASTER-MODEL-'）
const CODE_SHAPE = /ASTER-[A-Z0-9]+(?:-[A-Z0-9]+)*(-(?![A-Z0-9]))?/g;
const FIXTURE = path.join(REPO, 'apps/desktop/src/__error-code-orphan.fixture.ts');
const FIXTURE_REL = 'apps/desktop/src/__error-code-orphan.fixture.ts';
const FIXTURE_CODE = 'ASTER-NOT-IN-REGISTRY';
// 第二条固定夹具：真实存在的前缀截断（它是 ASTER-MODEL-RATE-LIMIT 的前缀但本身未登记）
const TRUNCATED_FIXTURE_CODE = 'ASTER-MODEL-RATE';
const PREFIX_ALLOWLIST = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'prefix-allowlist.json',
);

/** 读取显式前缀白名单（缺文件视为空清单，不静默推导） */
function loadPrefixAllowlist() {
  if (!existsSync(PREFIX_ALLOWLIST)) return [];
  const parsed = JSON.parse(readFileSync(PREFIX_ALLOWLIST, 'utf8'));
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries.filter(
    (entry) =>
      typeof entry.prefix === 'string' &&
      typeof entry.source === 'string' &&
      typeof entry.purpose === 'string',
  );
}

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

/** 递归收集源码文件（跳过构建产物目录） */
function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts|js|mjs)\b/.test(entry.name)) out.push(full);
  }
}

/**
 * 剥离注释但保留换行与字符位置，保证行号仍准确。
 * 字符串/模板字面量原样保留，避免把 `https://` 当成行注释。
 */
function stripCommentsKeepLines(text) {
  let out = '';
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (quote !== null) {
      out += char;
      if (char === '\\') {
        out += next ?? '';
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      out += char;
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') {
        out += ' ';
        index += 1;
      }
      out += '\n';
      continue;
    }
    if (char === '/' && next === '*') {
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) {
        out += text[index] === '\n' ? '\n' : ' ';
        index += 1;
      }
      out += '  ';
      index += 1;
      continue;
    }
    out += char;
  }
  return out;
}

function isTest(file) {
  return /\.(test|spec)\.(ts|tsx|js|mts|mjs)$/.test(file) || /\/test\//.test(file);
}

/** 执行一次完整核对，返回结果与可读输出 */
function runAudit() {
  const source = readFileSync(ERRORS_TS, 'utf8');
  const declared = spreadsOf(source, 'ERROR_CODES')
    .flatMap((name) => codesInBlock(source, name))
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
  const declaredSet = new Set(declared);

  const files = [];
  for (const dir of SCAN_DIRS) {
    const full = path.join(REPO, dir);
    if (existsSync(full)) walk(full, files);
  }

  const allowlist = loadPrefixAllowlist();
  const allowlistedPrefixes = new Set(allowlist.map((entry) => entry.prefix));
  const forward = new Map(declared.map((code) => [code, []]));
  const unknown = [];
  const prefixes = [];
  for (const file of files) {
    const relative = path.relative(REPO, file).split(path.sep).join('/');
    const cleaned = stripCommentsKeepLines(readFileSync(file, 'utf8'));
    const lines = cleaned.split('\n');
    lines.forEach((line, index) => {
      const literals = [...line.matchAll(CODE_SHAPE)];
      if (relative !== ERRORS_REL) {
        for (const match of literals) {
          if (!declaredSet.has(match[0])) {
            const entry = { code: match[0], file: relative, line: index + 1 };
            if (match[0].endsWith('-')) {
              // ① 字面量本身带尾 '-'：显式拼接前缀，允许
              prefixes.push({ ...entry, reason: 'trailing-dash' });
            } else if (allowlistedPrefixes.has(match[0])) {
              // ② 命中显式白名单（每条带 source/purpose），允许
              prefixes.push({ ...entry, reason: 'allowlisted' });
            } else {
              // 其余一律报红：包括 ASTER-MODEL-RATE 这类“截断但未登记”的码
              unknown.push(entry);
            }
          }
        }
      }
      if (relative === ERRORS_REL) return;
      for (const match of literals) {
        if (forward.has(match[0])) {
          forward.get(match[0]).push({ file: relative, line: index + 1 });
        }
      }
    });
  }

  const problems = [];
  const missingMeta = declared.filter((code) => !metaCodes.includes(code));
  const extraMeta = metaCodes.filter((code) => !declared.includes(code));
  if (missingMeta.length) problems.push(`ERROR_META 缺登记：${missingMeta.join(', ')}`);
  if (extraMeta.length) problems.push(`ERROR_META 多登记：${extraMeta.join(', ')}`);
  if (declared.length !== metaCodes.length) {
    problems.push(`闭集数量不一致：ERROR_CODES=${declared.length} ERROR_META=${metaCodes.length}`);
  }
  for (const entry of unknown) {
    problems.push(`未登记错误码字面量：${entry.code} @ ${entry.file}:${entry.line}`);
  }
  const zombies = declared.filter((code) => {
    const sites = forward.get(code) ?? [];
    return sites.length === 0;
  });
  if (zombies.length) problems.push(`僵尸声明（errors.ts 外零引用）：${zombies.join(', ')}`);
  for (const code of deprecated) {
    const leaked = (forward.get(code) ?? []).filter(
      (site) => site.file.startsWith('apps/desktop/') && !isTest(site.file),
    );
    if (leaked.length) {
      problems.push(
        `弃用码 ${code} 在 apps/desktop 生产源码新增引用：${leaked
          .map((site) => `${site.file}:${site.line}`)
          .join(', ')}`,
      );
    }
  }

  const summary = declared.map((code) => {
    const sites = forward.get(code) ?? [];
    return {
      code,
      // B2：refSites 与反向扫描同口径——全仓（apps/packages/services，含测试）字面量引用
      refSites: sites.map((site) => `${site.file}:${site.line}`),
      contract: sites.filter((site) => site.file.startsWith('packages/contracts/')).length,
      tests: sites.filter((site) => isTest(site.file)).length,
    };
  });

  const lines = [];
  lines.push('# 错误码「源码派生 + 引用点 + 反向扫描」核对（只读）');
  lines.push('# 派生来源：packages/contracts/src/errors.ts（ERROR_CODES 由各分类块拼接）');
  lines.push(
    `[source] ERROR_CODES=${declared.length} ERROR_META=${metaCodes.length} DEPRECATED=${deprecated.join(',')}`,
  );
  lines.push(
    '[legend] refSites=全仓（apps/packages/services，含测试）字面量引用（与反向扫描同口径）；contract=契约声明；tests=测试引用（refSites 子集）',
  );
  lines.push(
    '[legend] deprecated 单列规则：仅统计 apps/desktop 生产源码（非测试）引用，用于旧码泄漏回归',
  );
  for (const item of summary) {
    lines.push(`[code] ${item.code} refSites=${item.refSites.length} contract=${item.contract} tests=${item.tests}`);
    if (item.refSites.length > 0 && item.refSites.length <= 6) {
      for (const site of item.refSites) lines.push(`  - ref@ ${site}`);
    }
  }
  lines.push('');
  lines.push('# 全仓零引用的码（须写明归属）');
  for (const item of summary.filter((entry) => entry.refSites.length === 0)) {
    lines.push(`[no-ref] ${item.code}`);
  }
  lines.push('');
  lines.push('# 弃用码在 apps/desktop 生产源码的引用（要求为 0；独立口径：非测试）');
  for (const code of deprecated) {
    const sites = (forward.get(code) ?? []).filter(
      (site) => site.file.startsWith('apps/desktop/') && !isTest(site.file),
    );
    lines.push(
      `[deprecated] ${code} prodRefs=${sites.length}${sites.map((site) => ` @ ${site.file}:${site.line}`).join('')}`,
    );
  }
  lines.push('');
  lines.push(`# 反向扫描：源码中出现但未登记的 ASTER-* 字面量（要求为 0）`);
  lines.push(`[unknown] count=${unknown.length}`);
  for (const entry of unknown) lines.push(`  - unregistered ${entry.code} @ ${entry.file}:${entry.line}`);
  lines.push(
    `[prefix-allowlisted] count=${prefixes.length}（仅两类：字面量带尾 '-'，或命中 prefix-allowlist.json）`,
  );
  for (const entry of prefixes) {
    lines.push(`  - prefix ${entry.code} (${entry.reason}) @ ${entry.file}:${entry.line}`);
  }
  lines.push(`[prefix-allowlist-file] entries=${allowlist.length}`);
  for (const entry of allowlist) {
    lines.push(`  - allow ${entry.prefix} source=${entry.source} purpose=${entry.purpose}`);
  }
  lines.push('');
  lines.push(`[result] problems=${problems.length} ${problems.length === 0 ? 'PASS' : 'FAIL'}`);
  for (const problem of problems) lines.push(`[problem] ${problem}`);
  return { output: `${lines.join('\n')}\n`, problems, counts: { declared: declared.length, meta: metaCodes.length } };
}

const selfTest = process.argv.includes('--self-test');
if (!selfTest) {
  const result = runAudit();
  process.stdout.write(result.output);
  process.exitCode = result.problems.length === 0 ? 0 : 1;
} else {
  const header = `# self-test：夹具 ${FIXTURE_REL}\n# RUN 1 = 未登记码 '${FIXTURE_CODE}'（期望 RED）；RUN 2 = 截断码 '${TRUNCATED_FIXTURE_CODE}'（期望 RED）；RUN 3 = 删除夹具（期望 GREEN）\n`;
  writeFileSync(FIXTURE, `// 临时夹具（自测结束即删除）\nexport const ORPHAN_ERROR_CODE = '${FIXTURE_CODE}';\n`);
  const unregisteredRed = runAudit();
  writeFileSync(
    FIXTURE,
    `// 临时夹具（自测结束即删除）\n// '${TRUNCATED_FIXTURE_CODE}' 是 ASTER-MODEL-RATE-LIMIT 的前缀，但本身未登记\nexport const TRUNCATED_ERROR_CODE = '${TRUNCATED_FIXTURE_CODE}';\n`,
  );
  const truncatedRed = runAudit();
  if (existsSync(FIXTURE)) unlinkSync(FIXTURE);
  const green = runAudit();
  const unregisteredOk = unregisteredRed.problems.some((problem) => problem.includes(FIXTURE_CODE));
  const truncatedOk = truncatedRed.problems.some((problem) =>
    problem.includes(TRUNCATED_FIXTURE_CODE),
  );
  const greenOk = green.problems.length === 0;
  process.stdout.write(header);
  process.stdout.write(`\n===== RUN 1（未登记夹具存在，期望 RED）=====\n${unregisteredRed.output}`);
  process.stdout.write(`\n===== RUN 2（截断码夹具存在，期望 RED）=====\n${truncatedRed.output}`);
  process.stdout.write(`\n===== RUN 3（夹具已删除，期望 GREEN）=====\n${green.output}`);
  process.stdout.write(
    `\n[self-test] run1_unregistered_red=${unregisteredOk} run2_truncated_red=${truncatedOk} run3_green=${greenOk} ${unregisteredOk && truncatedOk && greenOk ? 'PASS' : 'FAIL'}\n`,
  );
  process.exitCode = unregisteredOk && truncatedOk && greenOk ? 0 : 1;
}
