#!/usr/bin/env node
/**
 * gate:ipc-ledger —— IPC 通道账本双向差集校验门禁
 *
 * 规范依据：docs/spec/16 §8.1.7 #5 / docs/spec/33 §3.1 / docs/spec/11 §3.2
 * 用途：比对「契约登记表」与「preload 暴露面 + 主进程 handler 注册表」，双向差集必须为空。
 * 参数：无（--help 打印用法后退出 0）
 * 事实源：packages/contracts/src/** 中 IPC_CHANNELS 数组元素指向的通道定义，取其 `name: '...'` 字面量
 * 消费侧：apps/desktop/src/preload/**（生产代码）与 apps/desktop/src/main/ipc/handlers.ts 的 Map 键
 * 输出：stdout 仅一份 JSON：
 *   { ok, contract:[...], preloadOnly:[...], mainOnly:[...], contractMissing:[...] }
 *   preloadOnly / mainOnly = 消费侧存在但契约未登记；contractMissing = 契约已登记但 preload 或主进程未实现
 * 退出码：0 双向差集全为空；1 存在差集；2 参数/环境错误（契约源缺失或不可解析）。
 *
 * 通道引用支持两种写法：契约常量按 `<const>.name` 引用，或直接写 `'aster.v1.xxx'` 字面量。
 *
 * 作者：Sam（@sam）
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 以脚本位置推导仓库根，保证任意 cwd 下结论一致
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONTRACT_ROOT = path.join(ROOT, 'packages/contracts/src');
const PRELOAD_ROOT = path.join(ROOT, 'apps/desktop/src/preload');
const HANDLERS_PATH = path.join(ROOT, 'apps/desktop/src/main/ipc/handlers.ts');
const CHANNEL_LITERAL = /aster\.v1\.[A-Za-z0-9]+\.[A-Za-z0-9]+/;
const USAGE = `用法：node scripts/gates/ipc-ledger.mjs [--help]

无参数运行 IPC 账本比对；--help 打印本用法并退出 0。
取事实源：${path.relative(ROOT, CONTRACT_ROOT)} 的通道定义；
取消费侧：${path.relative(ROOT, PRELOAD_ROOT)} 与 ${path.relative(ROOT, HANDLERS_PATH)}。`;

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

/** 参数/环境错误：仍需输出单份 JSON 便于流水线解析 */
function failEnv(message) {
  process.stderr.write(`[ipc-ledger] ${message}\n`);
  emit({
    ok: false,
    error: 'ENV_ERROR',
    message,
    contract: [],
    preloadOnly: [],
    mainOnly: [],
    contractMissing: [],
  });
  return 2;
}

/** 递归列出目录下满足条件的文件（跳过依赖与构建产物） */
function walk(dir, accept) {
  const out = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.'))
          continue;
        stack.push(full);
      } else if (accept(full)) {
        out.push(full);
      }
    }
  }
  return out.sort();
}

/**
 * 从 openIndex 处的开括号开始，返回括号内的文本（跳过字符串字面量中的括号）。
 * 用于解析 `defineIpcChannel({...})`、`IPC_CHANNELS = [...]`、`new Map([...])` 等结构。
 */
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
    if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return null;
}

/** 按顶层逗号切分数组项，忽略嵌套括号与字符串中的逗号 */
function splitTopLevel(text) {
  const items = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      current += ch;
      i += 1;
      while (i < text.length && text[i] !== quote) {
        current += text[i];
        if (text[i] === '\\' && i + 1 < text.length) {
          i += 1;
          current += text[i];
        }
        i += 1;
      }
      if (i < text.length) current += text[i];
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      items.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') items.push(current);
  return items;
}

/** 读取对象/定义文本里的第一个 name 字面量 */
function nameFromText(text) {
  const match = text.match(/name\s*:\s*(['"`])([^'"`\n]+)\1/);
  return match ? match[2] : null;
}

/**
 * 建立「契约常量名 → 通道名」索引。
 * 通道必须由 defineIpcChannel({...}) 定义，因此只认这种形态，避免把协议字段中的 name 误当通道。
 */
function collectDefinitions() {
  if (!existsSync(CONTRACT_ROOT)) return null;
  const files = walk(CONTRACT_ROOT, (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
  const byIdentifier = new Map();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const pattern = /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*defineIpcChannel\s*\(\s*\{/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const openBrace = match.index + match[0].length - 1;
      const body = sliceBalanced(text, openBrace, '{', '}');
      const name = body ? nameFromText(body) : null;
      if (name && CHANNEL_LITERAL.test(name)) byIdentifier.set(match[1], name);
    }
  }
  return byIdentifier;
}

/** 解析 IPC_CHANNELS 数组，得到契约登记的通道名（保持登记顺序并去重） */
function collectContract(byIdentifier) {
  const files = walk(CONTRACT_ROOT, (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
  const registryFile = files.find((file) =>
    /export\s+const\s+IPC_CHANNELS\s*=\s*\[/.test(readFileSync(file, 'utf8')),
  );
  if (!registryFile)
    return { error: `在 ${path.relative(ROOT, CONTRACT_ROOT)} 未找到 IPC_CHANNELS 数组定义` };

  const text = readFileSync(registryFile, 'utf8');
  const match = text.match(/export\s+const\s+IPC_CHANNELS\s*=\s*\[/);
  const openBracket = match.index + match[0].length - 1;
  const body = sliceBalanced(text, openBracket, '[', ']');
  if (body === null)
    return { error: `IPC_CHANNELS 数组未闭合（${path.relative(ROOT, registryFile)}）` };

  const names = [];
  const unresolved = [];
  for (const rawItem of splitTopLevel(body)) {
    const item = rawItem.trim();
    if (item === '') continue;
    if (item.startsWith('{')) {
      // 内联写法：IPC_CHANNELS = [{ name: 'aster.v1.app.getVersion', ... }]
      const name = nameFromText(item);
      if (name) names.push(name);
      else unresolved.push(item);
    } else if (byIdentifier.has(item)) {
      names.push(byIdentifier.get(item));
    } else {
      unresolved.push(item);
    }
  }
  if (unresolved.length > 0) {
    return { error: `IPC_CHANNELS 中存在无法解析的通道定义：${unresolved.join(', ')}` };
  }
  return { names: [...new Set(names)], registryFile };
}

/** 把 `<const>.name` 引用与通道字符串字面量解析为通道名 */
function collectRefs(text, byIdentifier) {
  const names = new Set();
  for (const match of text.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*name\b/g)) {
    const identifier = match[1];
    if (byIdentifier.has(identifier)) names.add(byIdentifier.get(identifier));
  }
  for (const match of text.matchAll(/(['"`])(aster\.v1\.[^'"`\s]+)\1/g)) {
    if (CHANNEL_LITERAL.test(match[2])) names.add(match[2]);
  }
  return names;
}

/** 解析表达式为通道名：'字面量' / const.name / 裸常量标识符 */
function resolveExpression(expression, byIdentifier) {
  if (!expression) return null;
  const value = expression.trim();
  const literal = value.match(/^(['"`])([^'"`]+)\1$/);
  if (literal) return CHANNEL_LITERAL.test(literal[2]) ? literal[2] : null;
  const reference = value.match(/^([A-Za-z_$][\w$]*)\s*(?:\.\s*name)?$/);
  if (reference && byIdentifier.has(reference[1])) return byIdentifier.get(reference[1]);
  return null;
}

/** preload 生产代码：只扫描非测试文件，避免测试夹具造成假阳性 */
function collectPreloadNames(byIdentifier) {
  if (!existsSync(PRELOAD_ROOT)) return null;
  const files = walk(
    PRELOAD_ROOT,
    (file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('.d.ts'),
  );
  const names = new Set();
  for (const file of files) {
    for (const name of collectRefs(readFileSync(file, 'utf8'), byIdentifier)) names.add(name);
  }
  return names;
}

/** 主进程：优先按 handlers.ts 返回的 Map 条目解析键，解析失败再回退整文件引用扫描 */
function collectMainNames(byIdentifier) {
  if (!existsSync(HANDLERS_PATH)) return null;
  const text = readFileSync(HANDLERS_PATH, 'utf8');
  const names = new Set();

  const mapIndex = text.search(/new\s+Map\s*<[^>]*>\s*\(/);
  if (mapIndex >= 0) {
    const openParen = text.indexOf('(', mapIndex);
    const args = openParen >= 0 ? sliceBalanced(text, openParen, '(', ')') : null;
    const arrayStart = args === null ? -1 : args.indexOf('[');
    const entries = arrayStart >= 0 ? sliceBalanced(args, arrayStart, '[', ']') : null;
    if (entries !== null) {
      for (const entry of splitTopLevel(entries)) {
        const trimmed = entry.trim();
        if (!trimmed.startsWith('[')) continue;
        const inner = sliceBalanced(trimmed, 0, '[', ']');
        if (inner === null) continue;
        const keyExpression = splitTopLevel(inner)[0] ?? '';
        const name = resolveExpression(keyExpression, byIdentifier);
        if (name) names.add(name);
      }
    }
  }

  if (names.size === 0) {
    for (const name of collectRefs(text, byIdentifier)) names.add(name);
  }
  return names;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (args.length > 0) {
    return failEnv(`未知参数：${args.join(' ')}（本门禁不接受参数）`);
  }

  const byIdentifier = collectDefinitions();
  if (byIdentifier === null)
    return failEnv(`契约源目录不存在：${path.relative(ROOT, CONTRACT_ROOT)}`);
  if (byIdentifier.size === 0) return failEnv('未发现任何 defineIpcChannel({...}) 通道定义');

  const contractResult = collectContract(byIdentifier);
  if (contractResult.error) return failEnv(contractResult.error);

  const preloadNames = collectPreloadNames(byIdentifier);
  if (preloadNames === null)
    return failEnv(`preload 目录不存在：${path.relative(ROOT, PRELOAD_ROOT)}`);

  const mainNames = collectMainNames(byIdentifier);
  if (mainNames === null)
    return failEnv(`主进程 handler 文件不存在：${path.relative(ROOT, HANDLERS_PATH)}`);

  const contract = contractResult.names;
  const contractSet = new Set(contract);
  const preloadOnly = [...preloadNames].filter((name) => !contractSet.has(name)).sort();
  const mainOnly = [...mainNames].filter((name) => !contractSet.has(name)).sort();
  const contractMissing = contract
    .filter((name) => !preloadNames.has(name) || !mainNames.has(name))
    .sort();

  const ok = preloadOnly.length === 0 && mainOnly.length === 0 && contractMissing.length === 0;
  process.stderr.write(
    `[ipc-ledger] 契约 ${contract.length} 条，preload ${preloadNames.size} 条，main ${mainNames.size} 条，差集 ${preloadOnly.length + mainOnly.length + contractMissing.length} 条\n`,
  );

  emit({ ok, contract, preloadOnly, mainOnly, contractMissing });
  return ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[ipc-ledger] 执行异常：${error?.stack ?? error}\n`);
  emit({
    ok: false,
    error: 'INTERNAL_ERROR',
    message: String(error?.message ?? error),
    contract: [],
    preloadOnly: [],
    mainOnly: [],
    contractMissing: [],
  });
  process.exitCode = 2;
}
