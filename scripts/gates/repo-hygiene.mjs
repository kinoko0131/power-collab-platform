#!/usr/bin/env node
/**
 * gate:repo-hygiene —— 仓库整洁度门禁（防止目录冗余与智能体上下文爆炸）
 *
 * 规范依据：docs/规范/仓库结构与文件生命周期.md
 * 检查项：
 *   1. 根目录文件白名单：白名单之外的文件一律报错；
 *   2. 禁止入库 *.log / *.tmp / *.bak / *.orig：
 *      例外仅限验收证据包（reports/<模块>/<轮次>/logs/、docs/acceptance/<模块>/<轮次>/logs/）；
 *   3. docs/ 每层必须有 README 索引（缺失报错），并列出同层子项（漏列告警）；
 *   4. 单文档超过 800 行给告警（不阻断）；
 *   5. 既未被任何文件引用、也未被索引的 docs 文档给告警。
 *
 * 现状：已接入 g0（2026-11-03），并同步 config/gates.manifest.json 与 CI；超 800 行告警按规范 §8 保留，不得调高阈值消除。
 *
 * 输出：人类可读诊断到 stdout；退出码 0 = 无错误，1 = 存在错误，2 = 参数/环境错误。
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAX_DOC_LINES = 800;
const MAX_SCAN_BYTES = 512 * 1024;

const errors = [];
const warnings = [];

/** 根目录白名单：只允许仓库级配置、入口文档与工具链清单 */
const ROOT_FILES_OK = new Set([
  '.gitattributes',
  '.gitignore',
  '.npmrc',
  '.nvmrc',
  '.prettierignore',
  '.prettierrc.json',
  'AGENTS.md',
  'README.md',
  'CHANGELOG.md',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'tsconfig.node.json',
  'tsconfig.renderer.json',
  'turbo.json',
  'eslint.config.js',
  'tests.lock.json',
  'vitest.config.ts',
  'vitest.e2e.config.ts',
  // spec/51 §6.1 裁决 A：验收套独立 runner 配置（pnpm test:acceptance 的收集面），
  // 与 vitest.config/e2e 同级注册；已入 gates.manifest 的 test:acceptance 行纳管。
  'vitest.acceptance.config.ts',
]);

/** 禁止入库的临时产物扩展名 */
const ARTIFACT_RE = /\.(log|tmp|bak|orig)$/i;
/** 证据包日志例外：验收证据必须可追溯，按 docs/legal 的归档要求保留 */
const EVIDENCE_LOG_RES = [/^reports\/.+\/logs\//, /^docs\/acceptance\/.+\/logs\//];
/** 参与“被引用”检索的文本扩展名 */
const TEXT_EXTS = new Set([
  '.md',
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.yml',
  '.yaml',
  '.sql',
  '.sh',
  '.txt',
  '.template',
  '.html',
  '.css',
  '.snap',
]);

function git(args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function abs(rel) {
  return path.join(ROOT, rel);
}

function readText(rel) {
  return readFileSync(abs(rel), 'utf8');
}

function lineCount(rel) {
  const text = readText(rel);
  return text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

function isEvidenceLog(rel) {
  return EVIDENCE_LOG_RES.some((re) => re.test(rel));
}

function checkRootWhitelist(tracked, untracked) {
  const rootPaths = new Set();
  for (const rel of tracked) if (!rel.includes('/')) rootPaths.add(rel);
  for (const rel of untracked) if (!rel.includes('/')) rootPaths.add(rel);
  for (const rel of [...rootPaths].sort()) {
    if (!ROOT_FILES_OK.has(rel)) errors.push(`根目录出现白名单之外的文件：${rel}`);
  }
}

function checkArtifacts(tracked) {
  for (const rel of tracked) {
    if (ARTIFACT_RE.test(rel) && !isEvidenceLog(rel)) {
      errors.push(`禁止入库的临时产物：${rel}`);
    }
  }
}

/** 收集 docs 下一级目录（含 docs 本身），只要求“有跟踪文件”的目录建索引 */
function docsIndexDirs(tracked) {
  const dirs = new Set(['docs']);
  for (const rel of tracked) {
    if (!rel.startsWith('docs/')) continue;
    const parts = rel.split('/');
    if (parts.length >= 3) dirs.add(`docs/${parts[1]}`);
  }
  return [...dirs].sort();
}

function listChildren(tracked, dir) {
  const children = new Set();
  const prefix = `${dir}/`;
  for (const rel of tracked) {
    if (!rel.startsWith(prefix)) continue;
    const rest = rel.slice(prefix.length);
    const head = rest.split('/')[0];
    if (head === 'README.md' || head === '.gitkeep') continue;
    children.add(head);
  }
  return [...children].sort();
}

function checkDocsIndexes(tracked) {
  for (const dir of docsIndexDirs(tracked)) {
    const indexRel = `${dir}/README.md`;
    if (!existsSync(abs(indexRel))) {
      errors.push(`缺少目录索引：${indexRel}`);
      continue;
    }
    const text = readText(indexRel);
    const missing = listChildren(tracked, dir).filter((child) => {
      const stem = child.endsWith('.md') ? child.slice(0, -3) : child;
      return !text.includes(child) && !text.includes(stem);
    });
    if (missing.length > 0) {
      warnings.push(`${indexRel} 未列出同层子项（${missing.length}）：${missing.join('、')}`);
    }
  }
}

function checkLongDocs(tracked) {
  const docs = tracked.filter((rel) => rel.startsWith('docs/') && rel.endsWith('.md'));
  for (const rel of docs) {
    if (rel.startsWith('docs/acceptance/')) continue;
    const lines = lineCount(rel);
    if (lines > MAX_DOC_LINES) {
      warnings.push(`文档超过 ${MAX_DOC_LINES} 行（${lines}）：${rel}（建议按章拆分或补目录）`);
    }
  }
}

/** 构建“全仓文本语料”，用于判断文档是否被其他文件提到（逐个文件保存，便于排除自身） */
function buildCorpus(tracked) {
  const entries = [];
  for (const rel of tracked) {
    // 证据报告与规范正文不构成“文档被引用”：排除 reports/ 与 docs/规范/，
    // 避免体检报告、规范待办清单自己把孤立文档“引用”成已引用
    if (rel.startsWith('reports/') || rel.startsWith('docs/规范/')) continue;
    if (!TEXT_EXTS.has(path.extname(rel))) continue;
    const full = abs(rel);
    let size;
    try {
      size = statSync(full).size;
    } catch {
      continue;
    }
    if (size === 0 || size > MAX_SCAN_BYTES) continue;
    entries.push({ rel, text: readText(rel) });
  }
  return entries;
}

function checkOrphans(tracked) {
  const docs = tracked.filter(
    (rel) => rel.startsWith('docs/') && rel.endsWith('.md') && !rel.startsWith('docs/acceptance/'),
  );
  const corpus = buildCorpus(tracked);
  for (const rel of docs) {
    const stem = path.basename(rel, '.md');
    // 排除文档自身，避免“自己的标题”把自己算成被引用
    const referenced = corpus.some((entry) => entry.rel !== rel && entry.text.includes(stem));
    if (!referenced) {
      warnings.push(`未被引用且未被索引：${rel}`);
    }
  }
}

function main() {
  if (process.argv.includes('--help')) {
    console.log('用法：node scripts/gates/repo-hygiene.mjs [--help]');
    console.log('检查仓库整洁度（根目录白名单、临时产物、目录索引、文档规模与孤立文档）。');
    return;
  }

  let tracked;
  let untracked;
  try {
    tracked = git(['ls-files', '-z']).split('\0').filter(Boolean);
    untracked = git(['status', '--porcelain', '-z', '--untracked-files=all'])
      .split('\0')
      .filter((entry) => entry.startsWith('?? '))
      .map((entry) => entry.slice(3));
  } catch (error) {
    console.error(`无法读取 git 状态：${error.message}`);
    process.exit(2);
  }

  checkRootWhitelist(tracked, untracked);
  checkArtifacts(tracked);
  checkDocsIndexes(tracked);
  checkLongDocs(tracked);
  checkOrphans(tracked);

  console.log('仓库整洁度检查（gate:repo-hygiene）');
  console.log('规范：docs/规范/仓库结构与文件生命周期.md');
  console.log('');

  const sections = [
    ['错误：根目录白名单', errors.filter((line) => line.startsWith('根目录'))],
    ['错误：临时产物入库', errors.filter((line) => line.startsWith('禁止入库'))],
    ['错误：目录索引缺失', errors.filter((line) => line.startsWith('缺少目录索引'))],
    ['告警：索引未列出子项', warnings.filter((line) => line.includes('未列出同层子项'))],
    ['告警：文档超过 800 行', warnings.filter((line) => line.includes('文档超过'))],
    ['告警：孤立文档', warnings.filter((line) => line.includes('未被引用'))],
  ];

  for (const [title, lines] of sections) {
    console.log(`[${title}] ${lines.length} 项`);
    for (const line of lines) console.log(`  - ${line}`);
  }

  console.log('');
  console.log(
    `结果：错误 ${errors.length} 项，告警 ${warnings.length} 项 —— ${errors.length > 0 ? '未通过' : '通过（含告警）'}`,
  );
  process.exitCode = errors.length > 0 ? 1 : 0;
}

main();
