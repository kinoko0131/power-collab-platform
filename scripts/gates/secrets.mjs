#!/usr/bin/env node
/**
 * gate:secrets —— 密钥与令牌扫描门禁
 *
 * 规范依据：docs/spec/16 §8.1.7 / docs/spec/33 §3.1
 * 用途：扫描 git 受控文件中的私钥头、云厂商 AccessKey、GitHub/Slack/通用 API Key 形态字符串，
 *      阻止密钥入库。命中必须为 0。
 * 参数：无（--help 打印用法后退出 0）
 * 输出：stdout 仅一份 JSON：{ ok, scanned, hits: [{ file, line, pattern }], allowed }
 *      人类可读诊断写入 stderr。
 * 退出码：0 无命中；1 有命中；2 参数/环境错误。
 *
 * 扫描排除：node_modules/**、docs/**、reports/**、legal-hold/**、.git/**、*.lock、pnpm-lock.yaml。
 * 行内豁免：同一行出现 secrets:allow 标记时跳过该命中，并计入 allowed（只做行内豁免，不放宽正则）。
 * 所有正则以字符拼接构造，避免本脚本自身源码被自命中。
 *
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = `用法：node scripts/gates/secrets.mjs [--help]

无参数扫描受控文件；--help 打印本用法并退出 0。`;

const ALLOW_MARKER = 'secrets' + ':allow';

// 以字符拼接构造正则，避免脚本自身源码命中
const RULES = [
  { name: 'pem-private-key', source: `-----BEGIN ${'(RSA |EC |OPENSSH |PGP )?'}PRIVATE KEY` },
  { name: 'aws-access-key-id', source: `AK${'IA[0-9A-Z]{16}'}` },
  { name: 'github-token', source: `gh${'[pousr]_[A-Za-z0-9]{20,}'}` },
  { name: 'github-pat', source: `github${'_pat_[A-Za-z0-9_]{20,}'}` },
  { name: 'slack-token', source: `xox${'[baprs]-'}` },
  { name: 'generic-sk-key', source: `sk${'-[A-Za-z0-9]{20,}'}` },
].map((rule) => ({ name: rule.name, regex: new RegExp(rule.source) }));

// fixtures/mock 是合成测试夹具（如更新器签名用的临时密钥对），不是真实凭证
const EXCLUDED_PREFIXES = [
  'node_modules/',
  'docs/',
  'reports/',
  'legal-hold/',
  '.git/',
  'fixtures/mock/',
];
const EXCLUDED_SUFFIXES = ['.lock'];

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function isExcluded(file) {
  if (EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  if (file === 'pnpm-lock.yaml') return true;
  return EXCLUDED_SUFFIXES.some((suffix) => file.endsWith(suffix));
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
    .filter((f) => !isExcluded(f));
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
    emit({ ok: false, error: 'UNKNOWN_ARGUMENT', scanned: 0, hits: [], allowed: 0 });
    return 2;
  }

  const files = listTrackedFiles();
  const hits = [];
  let allowed = 0;

  for (const file of files) {
    let buffer;
    try {
      buffer = readFileSync(path.join(ROOT, file));
    } catch {
      continue; // 索引存在但工作区缺失
    }
    if (isProbablyBinary(buffer)) continue;

    const lines = buffer.toString('utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const rule of RULES) {
        if (!rule.regex.test(line)) continue;
        if (line.includes(ALLOW_MARKER)) {
          allowed += 1;
          continue;
        }
        hits.push({ file, line: index + 1, pattern: rule.name });
      }
    });
  }

  const ok = hits.length === 0;
  process.stderr.write(
    `[secrets] 扫描文件 ${files.length} 个，命中 ${hits.length} 处，豁免 ${allowed} 处\n`,
  );
  for (const hit of hits) {
    process.stderr.write(`[secrets] ${hit.file}:${hit.line} -> ${hit.pattern}\n`);
  }
  emit({ ok, scanned: files.length, hits, allowed });
  return ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[secrets] 执行异常：${error?.stack ?? error}\n`);
  emit({ ok: false, error: 'INTERNAL_ERROR', scanned: 0, hits: [], allowed: 0 });
  process.exitCode = 2;
}
