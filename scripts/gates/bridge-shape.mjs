#!/usr/bin/env node
/**
 * gate:bridge-shape —— `window.aster.v1` 暴露面与契约通道集合一致性门禁
 *
 * 规范依据：docs/spec/11 §3.4（preload 白名单）与 docs/spec/16 §8.1.7 #5。
 * 用途：静态比对 `packages/contracts/src/ipc/public-api.ts` 中 PreloadApi 的方法路径
 *       与 `IPC_CHANNELS` 登记的通道名（去掉 `aster.v1.` 前缀），双向差集必须为空。
 *
 * 背景：K2 读取 `window.aster?.v1`，若 preload 仍暴露扁平 `aster`，
 *       合体后 UI 会静默落到 createUnavailableGateway()，门禁却全绿。
 *
 * 参数：无；`--self-test` 在临时夹具内先红后绿；`--help` 打印用法。
 * 输出：stdout 仅一份 JSON：
 *   { ok, contract:[...], exposed:[...], missing:[...], extra:[...] }
 *   missing = 契约有、暴露面没有；extra = 暴露面有、契约没有。
 * 退出码：0 双向差集为空；1 存在差集；2 参数/环境错误。
 *
 * 作者：Sam（@sam）
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REL_CONTRACT = 'packages/contracts/src';
const REL_PUBLIC_API = 'packages/contracts/src/ipc/public-api.ts';

const USAGE = `用法：node scripts/gates/bridge-shape.mjs [--self-test] [--help]

无参数运行桥形状比对；--self-test 在临时夹具内验证“少暴露一个方法必红”；
--help 打印本用法并退出 0。`;

/** 从 openIndex 处的开括号开始，返回括号内文本（跳过字符串字面量） */
function sliceBalanced(text, openIndex, open, close) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i += 1;
        i += 1;
      }
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return null;
}

/** 递归列出目录下的 .ts 文件（跳过 node_modules/dist/隐藏目录） */
function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.'))
        continue;
      walk(full, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** 收集 defineIpcChannel({ name: '...' }) 的标识符 → 通道名 */
function collectChannelNames(root) {
  const dir = path.join(root, REL_CONTRACT);
  if (!existsSync(dir)) return null;
  const byIdentifier = new Map();
  for (const file of walk(dir, [])) {
    const text = readFileSync(file, 'utf8');
    for (
      let index = text.indexOf('defineIpcChannel({');
      index !== -1;
      index = text.indexOf('defineIpcChannel({', index + 1)
    ) {
      const body = sliceBalanced(text, text.indexOf('{', index), '{', '}');
      if (body === null) continue;
      const name = /name:\s*'([^']+)'/.exec(body)?.[1];
      const prefix = text.lastIndexOf('export const ', index);
      const identifier = /export const ([A-Za-z_$][\w$]*)/.exec(text.slice(prefix, index))?.[1];
      if (name !== undefined && identifier !== undefined) byIdentifier.set(identifier, name);
    }
  }
  return byIdentifier;
}

/** 从 registry.ts 的 IPC_CHANNELS 数组解析实际登记的通道名 */
function collectContractNames(root, byIdentifier) {
  const registryPath = path.join(root, REL_CONTRACT, 'ipc/registry.ts');
  if (!existsSync(registryPath)) return null;
  const text = readFileSync(registryPath, 'utf8');
  const arrayStart = text.indexOf('IPC_CHANNELS = [');
  if (arrayStart === -1) return null;
  const inner = sliceBalanced(text, text.indexOf('[', arrayStart), '[', ']');
  if (inner === null) return null;
  const cleaned = inner.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const names = [];
  for (const match of cleaned.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
    const name = byIdentifier.get(match[1]);
    if (name !== undefined) names.push(name);
  }
  return names;
}

/**
 * 从 PreloadApi 接口中提取方法路径。
 * public-api.ts 是手写接口，命名空间与方法固定缩进；仅解析该接口块。
 * 支持「可调用对象挂子方法」的形态（如 `auth.login` 自身可调用且带 `cancel()`），
 * 会同时产出 `auth.login` 与 `auth.login.cancel`。
 */
function collectExposedPaths(root) {
  const file = path.join(root, REL_PUBLIC_API);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf('export interface PreloadApi {');
  if (start === -1) return null;
  const body = sliceBalanced(text, text.indexOf('{', start), '{', '}');
  if (body === null) return null;

  const paths = [];
  const namespacePattern = /\n {2}readonly ([A-Za-z_$][\w$]*): \{\n([\s\S]*?)\n {2}\};/g;
  for (const match of body.matchAll(namespacePattern)) {
    const [, namespace, members] = match;
    for (const member of members.matchAll(
      /(?:^|\n) {4}(?:readonly )?([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(/g,
    )) {
      paths.push(`${namespace}.${member[1]}`);
    }
    // 四空格缩进的子对象：自身作为可调用路径，内部六空格方法作为子路径
    for (const nested of members.matchAll(
      /\n {4}(?:readonly )?([A-Za-z_$][\w$]*): \{\n([\s\S]*?)\n {4}\};/g,
    )) {
      const [, parent, inner] = nested;
      paths.push(`${namespace}.${parent}`);
      for (const child of inner.matchAll(
        /(?:^|\n) {6}(?:readonly )?([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(/g,
      )) {
        paths.push(`${namespace}.${parent}.${child[1]}`);
      }
    }
  }
  return [...new Set(paths)].sort();
}

function evaluate(root) {
  const byIdentifier = collectChannelNames(root);
  if (byIdentifier === null) return { error: `契约源目录不存在：${REL_CONTRACT}` };
  const contract = collectContractNames(root, byIdentifier);
  if (contract === null || contract.length === 0) return { error: '未解析到 IPC_CHANNELS 登记项' };
  const exposed = collectExposedPaths(root);
  if (exposed === null) return { error: `preload 暴露面契约不存在：${REL_PUBLIC_API}` };

  const contractPaths = new Set(contract.map((name) => name.replace(/^aster\.v1\./, '')));
  const exposedSet = new Set(exposed);
  const missing = [...contractPaths].filter((item) => !exposedSet.has(item)).sort();
  const extra = [...exposedSet].filter((item) => !contractPaths.has(item)).sort();

  return {
    ok: missing.length === 0 && extra.length === 0,
    contract: [...contractPaths].sort(),
    exposed,
    missing,
    extra,
  };
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function fail(message) {
  process.stderr.write(`[bridge-shape] ${message}\n`);
  emit({
    ok: false,
    error: 'ENV_ERROR',
    message,
    contract: [],
    exposed: [],
    missing: [],
    extra: [],
  });
  return 2;
}

/**
 * 自测：夹具先只有一条通道的方法（红），再补上第二条（绿）。
 * 退出码 0 仅当“少暴露必红”与“补齐必绿”同时成立。
 */
function selfTest() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'bridge-shape-selftest-'));
  const write = (relative, content) => {
    const file = path.join(tmpRoot, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content, 'utf8');
  };
  const channels = [
    "export const HealthChannel = defineIpcChannel({ name: 'aster.v1.app.health', timeoutMs: 3000 });",
    "export const VersionChannel = defineIpcChannel({ name: 'aster.v1.app.getVersion', timeoutMs: 3000 });",
    'export const IPC_CHANNELS = [HealthChannel, VersionChannel];',
    '',
  ].join('\n');
  const apiWithOneMethod = [
    'export interface PreloadApi {',
    '  readonly app: {',
    '    health(): Promise<void>;',
    '  };',
    '}',
    '',
  ].join('\n');
  const apiWithBoth = [
    'export interface PreloadApi {',
    '  readonly app: {',
    '    getVersion(): Promise<void>;',
    '    health(): Promise<void>;',
    '  };',
    '}',
    '',
  ].join('\n');

  try {
    write(`${REL_CONTRACT}/ipc/channels.ts`, channels);
    write(
      `${REL_CONTRACT}/ipc/registry.ts`,
      `export const IPC_CHANNELS = [HealthChannel, VersionChannel];\n`,
    );
    write(REL_PUBLIC_API, apiWithOneMethod);

    // 反例（红）：故意少暴露 app.getVersion
    const negative = evaluate(tmpRoot);
    const negativeActual = negative.error ? 2 : negative.ok ? 0 : 1;

    // 正例（绿）：补齐后双向差集为 0
    write(REL_PUBLIC_API, apiWithBoth);
    const positive = evaluate(tmpRoot);
    const positiveActual = positive.error ? 2 : positive.ok ? 0 : 1;

    const ok = negativeActual === 1 && positiveActual === 0;
    return {
      ok,
      negative: { expected: 1, actual: negativeActual, missing: negative.missing ?? [] },
      positive: { expected: 0, actual: positiveActual },
    };
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (args.includes('--self-test')) {
    const extra = args.filter((arg) => arg !== '--self-test');
    if (extra.length > 0) return fail(`--self-test 不接受其他参数：${extra.join(' ')}`);
    const result = selfTest();
    process.stderr.write(
      `[bridge-shape] 自测 negative=${result.negative.actual}(missing=${result.negative.missing.join(',')}) positive=${result.positive.actual}\n`,
    );
    emit(result);
    return result.ok ? 0 : 1;
  }
  if (args.length > 0) return fail(`未知参数：${args.join(' ')}`);

  const result = evaluate(ROOT);
  if (result.error) return fail(result.error);
  process.stderr.write(
    `[bridge-shape] 契约 ${result.contract.length} 条，暴露 ${result.exposed.length} 条，缺 ${result.missing.length} 条，多 ${result.extra.length} 条\n`,
  );
  emit(result);
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[bridge-shape] 执行异常：${error?.stack ?? error}\n`);
  emit({ ok: false, error: 'INTERNAL_ERROR', message: String(error?.message ?? error) });
  process.exitCode = 2;
}
