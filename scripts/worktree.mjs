#!/usr/bin/env node
/**
 * scripts/worktree.mjs —— 任务工作树封装：一个任务一个 worktree，固定 /tmp/<slug>
 * 分支固定 work/<slug>（基于 origin/main），避免并行会话互相踩文件。
 * 失败清理：目录已存在 → WORKTREE_PATH_EXISTS；分支已存在 → BRANCH_EXISTS；add 失败 → 清理半成品目录。
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE_DIR = '/tmp';
const BASE_REF = 'origin/main';
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const USAGE = `用法：node scripts/worktree.mjs <add|list|remove> <slug> | --self-test | --help
  add <slug>      创建 /tmp/<slug>，分支 work/<slug>（基于 origin/main）
  list            列出本仓库全部 worktree
  remove <slug>   强制移除 /tmp/<slug>（分支保留，按提示手动删）
  --self-test     临时仓库验证 add / 重复创建报错 / remove`;

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

/** 路径归一：macOS 的 /tmp 是 /private/tmp 软链，git 返回规范路径 */
function canonical(target) {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

const samePath = (left, right) => canonical(left) === canonical(right);
function listWorktrees(root) {
  return git(root, ['worktree', 'list', '--porcelain'])
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => {
      const [pathLine, ...rest] = block.split('\n');
      const branchLine = rest.find((line) => line.startsWith('branch '));
      return { path: pathLine.slice(9), branch: branchLine ? branchLine.slice(7) : '(detached)' };
    });
}

function addWorktree(root, slug, baseDir = BASE_DIR) {
  if (!SLUG_PATTERN.test(slug)) fail('INVALID_SLUG', `slug 只允许小写字母/数字/连字符：${slug}`);
  const target = path.join(baseDir, slug);
  const branch = `work/${slug}`;
  if (existsSync(target))
    fail('WORKTREE_PATH_EXISTS', `目标目录已存在：${target}（先执行 remove ${slug}）`);
  if (listWorktrees(root).some((entry) => samePath(entry.path, target)))
    fail('WORKTREE_REGISTERED', `已登记：${target}`);
  if (git(root, ['branch', '--list', branch])) fail('BRANCH_EXISTS', `分支已存在：${branch}`);
  try {
    git(root, ['worktree', 'add', '-b', branch, target, BASE_REF]);
  } catch (error) {
    if (existsSync(target)) rmSync(target, { recursive: true, force: true });
    fail('WORKTREE_ADD_FAILED', `创建失败，已清理 ${target}：${error.message}`);
  }
  return { slug, path: target, branch, baseRef: BASE_REF };
}

function removeWorktree(root, slug, baseDir = BASE_DIR) {
  const target = path.join(baseDir, slug);
  if (!listWorktrees(root).some((entry) => samePath(entry.path, target)))
    fail('WORKTREE_NOT_FOUND', `未登记：${target}`);
  // 不使用强制删除：工作树有未提交改动时由 git 拒绝，避免误删他人工作
  git(root, ['worktree', 'remove', target]);
  git(root, ['worktree', 'prune']);
  return { slug, removed: target, note: `分支 work/${slug} 仍保留：git branch -D work/${slug}` };
}
/** 自测：在临时仓库内验证创建、重复创建报错、移除 */
function selfTest() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'worktree-selftest-'));
  const base = path.join(root, 'trees');
  try {
    git(root, ['init', '-q']);
    git(root, ['config', 'user.email', 'sam@example.com']);
    git(root, ['config', 'user.name', 'Sam']);
    writeFileSync(path.join(root, 'README.md'), 'selftest\n', 'utf8');
    git(root, ['add', 'README.md']);
    git(root, ['commit', '-q', '-m', 'chore: selftest base']);
    git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const created = addWorktree(root, 'demo', base);
    const listed = listWorktrees(root).some((entry) => samePath(entry.path, created.path));
    let duplicate = null;
    try {
      addWorktree(root, 'demo', base);
    } catch (error) {
      duplicate = error.code;
    }
    removeWorktree(root, 'demo', base);
    const removed = !existsSync(created.path);
    const ok = listed && duplicate === 'WORKTREE_PATH_EXISTS' && removed;
    if (!ok) process.stderr.write(`[worktree] 自测失败 listed=${listed} duplicate=${duplicate}\n`);
    return {
      ok,
      positive: { expectedListed: true, actualListed: listed },
      duplicateCreate: { expectedError: 'WORKTREE_PATH_EXISTS', actualError: duplicate },
      remove: { expectedGone: true, actualGone: removed },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function main() {
  const [command, slug, ...extra] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(`${USAGE}\n`);
    return command ? 0 : 2;
  }
  if (command === '--self-test') {
    const result = selfTest();
    process.stderr.write(
      `[worktree] 自测 ok=${result.ok} duplicate=${result.duplicateCreate.actualError}\n`,
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  try {
    if (command === 'list') {
      process.stdout.write(
        `${JSON.stringify({ mode: 'list', entries: listWorktrees(process.cwd()) }, null, 2)}\n`,
      );
      return 0;
    }
    if (!['add', 'remove'].includes(command) || !slug || extra.length > 0) {
      process.stderr.write(`参数不合法：${process.argv.slice(2).join(' ')}\n${USAGE}\n`);
      return 2;
    }
    const result =
      command === 'add' ? addWorktree(process.cwd(), slug) : removeWorktree(process.cwd(), slug);
    process.stdout.write(`${JSON.stringify({ mode: command, ...result }, null, 2)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`[worktree] ${error.code ?? 'ERROR'}: ${error.message}\n`);
    return 1;
  }
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[worktree] 执行异常：${error?.stack ?? error}\n`);
  process.exitCode = 2;
}
