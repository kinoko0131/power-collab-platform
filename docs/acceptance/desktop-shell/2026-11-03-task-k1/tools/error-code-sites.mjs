#!/usr/bin/env node
/**
 * 错误码「源码派生 + 引用点计数 + 反向扫描」核对（只读；--self-test 会临时写夹具）。
 *
 * 方向说明（第二轮验收 M1 修正）：
 *   A. 正向：从 packages/contracts/src/errors.ts 源码派生 ERROR_CODES/ERROR_META 闭集，
 *      逐码统计 apps/desktop 生产源码引用（refSites，不是“抛出点”，命名按真实语义）；
 *   B. 反向：剥离注释后扫描 apps/** 与 packages/** 的所有 ASTER-* 字面量，
 *      凡不在闭集内一律报红并给出 文件:行；errors.ts 自身排除，避免自证。
 *
 * 判定（退出码 0 = 通过）：
 *   1. ERROR_CODES 与 ERROR_META 逐码一致（无缺登记、无多登记）；
 *   2. 无「errors.ts 外零引用」的僵尸声明；
 *   3. 无未登记 ASTER-* 字面量（反向扫描）；
 *   4. 弃用码在 apps/desktop 生产源码零引用（R2 回归护栏）。
 *
 * 自测：node .../error-code-sites.mjs --self-test
 *   写入未登记夹具 → 必须报红；删除夹具 → 必须转绿；两次原始输出全部打印。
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
const SCAN_DIRS = ['apps', 'packages'];
const SKIP_DIRS = ['node_modules', 'dist', 'coverage', 'build', '.turbo'];
// ASTER- 后至少一段；兼容 ASTER-INTERNAL 这类单段码，避免漏扫
const CODE_SHAPE = /ASTER-[A-Z0-9]+(?:-[A-Z0-9]+)*/g;
const FIXTURE = path.join(REPO, 'apps/desktop/src/__error-code-orphan.fixture.ts');
const FIXTURE_REL = 'apps/desktop/src/__error-code-orphan.fixture.ts';
const FIXTURE_CODE = 'ASTER-NOT-IN-REGISTRY';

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
            // 允许「已登记码的前缀」字面量（用于 startsWith 判定或拼接 `${prefix}-X`），
            // 例如 'ASTER-DEP'、'ASTER-APPROVAL-'；其余形态一律视为未登记码。
            const isPrefix = declared.some((code) => code.startsWith(`${match[0]}-`));
            const entry = { code: match[0], file: relative, line: index + 1 };
            (isPrefix ? prefixes : unknown).push(entry);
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
      refSites: sites
        .filter((site) => site.file.startsWith('apps/desktop/') && !isTest(site.file))
        .map((site) => `${site.file}:${site.line}`),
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
  lines.push('[legend] refSites=apps/desktop 生产源码（非测试）字面量引用；contract=契约声明；tests=测试引用');
  for (const item of summary) {
    lines.push(`[code] ${item.code} refSites=${item.refSites.length} contract=${item.contract} tests=${item.tests}`);
    if (item.refSites.length > 0 && item.refSites.length <= 6) {
      for (const site of item.refSites) lines.push(`  - ref@ ${site}`);
    }
  }
  lines.push('');
  lines.push('# 无 apps/desktop 引用的码（须写明归属）');
  for (const item of summary.filter((entry) => entry.refSites.length === 0)) {
    lines.push(`[no-app-ref] ${item.code}`);
    for (const site of forward.get(item.code) ?? []) lines.push(`  - ref@ ${site.file}:${site.line}`);
  }
  lines.push('');
  lines.push('# 弃用码在 apps/desktop 生产源码的引用（要求为 0）');
  for (const code of deprecated) {
    const sites = summary.find((item) => item.code === code)?.refSites ?? [];
    lines.push(`[deprecated] ${code} refSites=${sites.length}${sites.map((site) => ` @ ${site}`).join('')}`);
  }
  lines.push('');
  lines.push(`# 反向扫描：源码中出现但未登记的 ASTER-* 字面量（要求为 0）`);
  lines.push(`[unknown] count=${unknown.length}`);
  for (const entry of unknown) lines.push(`  - unregistered ${entry.code} @ ${entry.file}:${entry.line}`);
  lines.push(`[prefix-allowlisted] count=${prefixes.length}（已登记码的前缀，用于 startsWith/拼接）`);
  for (const entry of new Set(prefixes.map((entry) => entry.code))) lines.push(`  - prefix ${entry}`);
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
  const header = `# self-test：写入夹具 ${FIXTURE_REL}（内容 '${FIXTURE_CODE}'）→ 必须 RED；删除夹具 → 必须 GREEN\n`;
  writeFileSync(FIXTURE, `// 临时夹具（自测结束即删除）\nexport const ORPHAN_ERROR_CODE = '${FIXTURE_CODE}';\n`);
  const red = runAudit();
  if (existsSync(FIXTURE)) unlinkSync(FIXTURE);
  const green = runAudit();
  const redOk = red.problems.some((problem) => problem.includes(FIXTURE_CODE));
  const greenOk = green.problems.length === 0;
  process.stdout.write(header);
  process.stdout.write(`\n===== RUN 1（夹具存在，期望 RED）=====\n${red.output}`);
  process.stdout.write(`\n===== RUN 2（夹具已删除，期望 GREEN）=====\n${green.output}`);
  process.stdout.write(
    `\n[self-test] run1_red=${redOk} run2_green=${greenOk} ${redOk && greenOk ? 'PASS' : 'FAIL'}\n`,
  );
  process.exitCode = redOk && greenOk ? 0 : 1;
}
