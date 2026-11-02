#!/usr/bin/env node
/**
 * gate:scope —— 变更范围 ⊆ claim 写路径 校验门禁
 *
 * 规范依据：docs/spec/16 §8.1.7 #6 / docs/spec/33 §1.3、§3.1 / docs/spec/35 §6
 * 用途：读取 claim 的 paths.write[]，对指定 diff 的变更文件逐条判定是否在授权写路径内，越界必须为 0。
 * 参数：
 *   --claim <claim.json>   可选（覆盖项），claim 文件路径；缺省自动读取
 *                          `reports/M0-T04/<最新 runId>/claim.json`（B-08：claim 随提交交付，干净克隆可直接复现）
 *   --diff <base..head>    可选，git diff 区间；缺省时取工作区相对 HEAD 的变更 + 未跟踪文件
 *   --help                 打印用法并退出 0
 * 输出：stdout 仅一份 JSON：
 *   { ok, claimPath, claimSource, changed:[...], outOfScope:[...], inScope:[...] }
 * 退出码：0 无越界；1 存在越界；2 参数/环境错误（claim 缺失、JSON 非法、git 失败等）。
 *
 * glob 口径：支持 `**`、`*`、`?`；`a/b/` 视为目录前缀，无通配符的路径同时按精确文件与目录前缀匹配
 * （spec/33 §1.2 的 claim 示例即用目录形态）。路径统一按仓库根相对路径（posix 分隔符）比较。
 *
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLAIM_DIR = path.join(ROOT, 'reports', 'M0-T04');
const USAGE = `用法：node scripts/gates/scope.mjs [--claim <claim.json>] [--diff <base..head>]

参数：
  --claim <path>  可选覆盖项，claim JSON 文件；缺省读取 reports/M0-T04/<最新 runId>/claim.json
  --diff <range>  可选，git diff 区间；缺省用工作区变更 + 未跟踪文件
  --help          打印本用法并退出 0

输出：{ ok, claimPath, claimSource, changed, outOfScope, inScope }
退出码：0 无越界；1 有越界；2 参数/环境错误。`;

/**
 * 缺省 claim 位置：reports/M0-T04 下按 runId 字典序最大的 run 目录。
 * runId 以 UTC 时间戳开头，字典序最大即最新一次交付，避免依赖未提交的 ops/ 目录。
 */
function resolveDefaultClaim() {
  if (!existsSync(CLAIM_DIR)) return null;
  const runs = readdirSync(CLAIM_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(path.join(CLAIM_DIR, name, 'claim.json')))
    .sort();
  if (runs.length === 0) return null;
  return path.join(CLAIM_DIR, runs[runs.length - 1], 'claim.json');
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function failEnv(message, claimPath = null, claimSource = null) {
  process.stderr.write(`[scope] ${message}\n`);
  emit({
    ok: false,
    error: 'ENV_ERROR',
    message,
    claimPath,
    claimSource,
    changed: [],
    outOfScope: [],
    inScope: [],
  });
  return 2;
}

/** 统一成仓库相对的 posix 路径（去掉前导 ./ 与多余斜杠） */
function normalizeRepoPath(value) {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把 claim 的 glob/前缀路径编译为正则；非法空路径返回 null */
function compilePattern(pattern) {
  const normalized = normalizeRepoPath(String(pattern).trim());
  if (normalized === '' || normalized === '.') return null;

  const trimmed = normalized.replace(/\/+$/, '');
  const hasWildcard = /[*?]/.test(trimmed);
  const trailingSlash = normalized.endsWith('/');

  if (!hasWildcard) {
    // 无通配符：精确匹配文件，或作为目录前缀匹配其下全部文件
    const escaped = escapeRegExp(trimmed);
    return new RegExp(`^${escaped}$|^${escaped}/.+$`);
  }

  let source = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '*') {
      if (trimmed[i + 1] === '*') {
        i += 1;
        if (trimmed[i + 1] === '/') {
          i += 1;
          source += '(?:[^/]+/)*';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += escapeRegExp(ch);
    }
  }
  // 目录前缀形态额外允许“目录本身”被匹配
  return new RegExp(`^${source}${trailingSlash ? '/.+' : ''}$`);
}

/** 兼容 claim.paths.write 与顶层 paths.write（另兼容报告 schema 的 pathsWrite 别名） */
function extractWritePaths(claim) {
  const candidates = [
    claim?.claim?.paths?.write,
    claim?.paths?.write,
    claim?.claim?.pathsWrite,
    claim?.pathsWrite,
  ];
  const hit = candidates.find((candidate) => Array.isArray(candidate));
  if (!hit) return null;
  return hit.filter((item) => typeof item === 'string' && item.trim() !== '');
}

function git(args) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** 取 git 变更路径；--diff 模式按 ACMR 过滤（不看删除），缺省模式合并工作区变更与未跟踪文件 */
function collectChangedPaths(diffRange) {
  if (diffRange) {
    const output = git(['diff', '--name-only', '--diff-filter=ACMR', '-z', diffRange]);
    return splitNul(output);
  }

  const changed = splitNul(git(['diff', '--name-only', '-z', 'HEAD']));
  // ls-files --others 逐文件列出未跟踪文件，避免 status 把整个未跟踪目录折叠成一条
  const untracked = splitNul(git(['ls-files', '--others', '--exclude-standard', '-z']));
  changed.push(...untracked);
  return changed;
}

function splitNul(output) {
  return output.split('\0').filter(Boolean);
}

function parseArgs(argv) {
  const options = { claim: null, diff: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--claim' || arg === '--diff') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) return { error: `${arg} 缺少取值` };
      options[arg === '--claim' ? 'claim' : 'diff'] = value;
      i += 1;
    } else if (arg.startsWith('--claim=')) {
      options.claim = arg.slice('--claim='.length);
    } else if (arg.startsWith('--diff=')) {
      options.diff = arg.slice('--diff='.length);
    } else {
      return { error: `未知参数：${arg}` };
    }
  }
  return options;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const options = parseArgs(args);
  if (options.error) return failEnv(options.error);

  // --claim 为覆盖项；缺省从受控路径取最新交付的 claim.json（B-08）
  const claimSource = options.claim ? 'explicit' : 'default';
  const claimPath = options.claim
    ? path.resolve(process.cwd(), options.claim)
    : resolveDefaultClaim();
  if (!claimPath) {
    return failEnv(
      '未提供 --claim，且未找到 reports/M0-T04/<runId>/claim.json（claim 必须随提交交付）',
      null,
      claimSource,
    );
  }
  const displayPath = path.relative(ROOT, claimPath) || claimPath;
  if (!existsSync(claimPath))
    return failEnv(`claim 文件不存在：${claimPath}`, displayPath, claimSource);

  let claim;
  try {
    claim = JSON.parse(readFileSync(claimPath, 'utf8'));
  } catch (error) {
    return failEnv(`claim 不是合法 JSON：${error.message}`, displayPath, claimSource);
  }

  const writePaths = extractWritePaths(claim);
  if (writePaths === null)
    return failEnv('claim 缺少 paths.write[]（或顶层 paths.write[]）', displayPath, claimSource);
  if (writePaths.length === 0)
    return failEnv('claim 的 paths.write[] 为空', displayPath, claimSource);

  const matchers = writePaths.map(compilePattern).filter((regex) => regex !== null);
  if (matchers.length !== writePaths.length) {
    process.stderr.write('[scope] 存在空路径声明，已忽略；请核对 claim\n');
  }

  let changed;
  try {
    changed = collectChangedPaths(options.diff);
  } catch (error) {
    return failEnv(
      `git 取变更失败：${error?.stderr?.toString?.() ?? error.message}`,
      displayPath,
      claimSource,
    );
  }

  const changedPaths = [...new Set(changed.map(normalizeRepoPath).filter(Boolean))].sort();
  const inScope = [];
  const outOfScope = [];
  for (const file of changedPaths) {
    const covered = matchers.some((regex) => regex.test(file));
    (covered ? inScope : outOfScope).push(file);
  }

  const ok = outOfScope.length === 0;
  process.stderr.write(
    `[scope] 变更 ${changedPaths.length} 个，范围内 ${inScope.length} 个，越界 ${outOfScope.length} 个\n`,
  );
  for (const file of outOfScope) process.stderr.write(`[scope] 越界：${file}\n`);

  emit({ ok, claimPath: displayPath, claimSource, changed: changedPaths, outOfScope, inScope });
  return ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[scope] 执行异常：${error?.stack ?? error}\n`);
  emit({
    ok: false,
    error: 'INTERNAL_ERROR',
    message: String(error?.message ?? error),
    claimPath: null,
    claimSource: null,
    changed: [],
    outOfScope: [],
    inScope: [],
  });
  process.exitCode = 2;
}
