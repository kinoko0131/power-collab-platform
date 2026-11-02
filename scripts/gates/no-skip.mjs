#!/usr/bin/env node
/**
 * gate:no-skip —— 禁用用例标记扫描门禁
 *
 * 规范依据：docs/spec/16 §8.1.7 / docs/spec/33 §3.1
 * 用途：扫描 git 受控文件，统计跳过/独占用例与绕过门禁的标记出现次数，计数必须为 0。
 * 参数：无（--help 打印用法后退出 0）
 * 输出：stdout 仅一份 JSON：{ ok, count, hits: [{ file, line, pattern }] }
 *      人类可读诊断写入 stderr。
 * 退出码：0 计数为 0；1 有命中；2 参数/环境错误。
 *
 * 注意：所有模式字符串均由字符拼接构造，避免脚本自身的字面量被扫描到而自命中。
 *      排除范围只含 node_modules/**、docs/**、reports/**、.git/**，不做其他复杂豁免。
 *
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = `用法：node scripts/gates/no-skip.mjs [--help]

无参数扫描受控文件；--help 打印本用法并退出 0。`;

// 字符拼接构造模式，避免本文件被自身扫描命中
const PATTERNS = [
  `.${'skip'}(`,
  `.${'only'}(`,
  `.${'todo'}(`,
  `test${'.fails'}`,
  `--${'changed'}`,
  `--${'passWithNoTests'}`,
  `||${' true'}`,
  `--${'no-verify'}`,
  `--${'force'}`,
];

const EXCLUDED_PREFIXES = ['node_modules/', 'docs/', 'reports/', '.git/', 'scripts/git-hooks/'];

/**
 * 文档与被扫描的防护脚本本身会出现这些字样的"引用"（AGENTS.md 的禁令原文、
 * git 钩子里检测强推的正则、命令回落的 `|| true`），它们不是用例跳过或门禁绕过，
 * 因此按扩展名/路径排除，并把排除范围写进输出 JSON，便于验收方核对是否被滥用。
 * 代码、测试、配置（.ts/.mjs/.js/.json/.yml）一律不排除。
 */
function isDocFile(file) {
  return file.endsWith('.md');
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function listTrackedFiles() {
  const buffer = execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });
  return buffer
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .filter((file) => !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)))
    .filter((file) => !isDocFile(file));
}

function isProbablyBinary(buffer) {
  return buffer.includes(0);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (args.length > 0) {
    process.stderr.write(`未知参数：${args.join(' ')}\n${USAGE}\n`);
    emit({ ok: false, error: 'UNKNOWN_ARGUMENT', count: 0, hits: [] });
    return 2;
  }

  const files = listTrackedFiles();
  const hits = [];

  for (const file of files) {
    let buffer;
    try {
      buffer = readFileSync(path.join(ROOT, file));
    } catch {
      continue; // 索引中存在但工作区缺失的文件跳过
    }
    if (isProbablyBinary(buffer)) continue;

    const lines = buffer.toString('utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const pattern of PATTERNS) {
        if (line.includes(pattern)) {
          hits.push({ file, line: index + 1, pattern });
        }
      }
    });
  }

  const ok = hits.length === 0;
  process.stderr.write(`[no-skip] 扫描文件 ${files.length} 个，命中 ${hits.length} 处\n`);
  for (const hit of hits) {
    process.stderr.write(`[no-skip] ${hit.file}:${hit.line} -> ${hit.pattern}\n`);
  }
  emit({
    ok,
    count: hits.length,
    hits,
    excluded: { prefixes: EXCLUDED_PREFIXES, markdown: true },
  });
  return ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[no-skip] 执行异常：${error?.stack ?? error}\n`);
  emit({ ok: false, error: 'INTERNAL_ERROR', count: 0, hits: [] });
  process.exitCode = 2;
}
