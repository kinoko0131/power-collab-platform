#!/usr/bin/env node
/**
 * gate:renderer-assets —— 渲染层产物完整性门禁
 *
 * 背景：styles.css 若被原样复制，@import 的相对路径在仓库树内可达、但 dist/安装包脱离仓库后全部失效，
 * 页面会退化为裸 HTML。本门禁断言构建产物中的样式已内联且覆盖主要布局选择器。
 *
 * 检查项：
 *   1. dist/renderer/styles.css 唯一 `.pc-*` 选择器 ≥ 300；
 *   2. pc-composer / pc-sidebar / pc-hero / pc-msg 各 ≥ 1；
 *   3. dist/renderer/index.html 引用的本地样式文件存在且非空；
 *   4. 产物样式不得残留 @import（必须构建期内联）。
 *
 * 参数：--help 打印用法后退出 0。
 * 输出：人类可读诊断到 stdout。
 * 退出码：0 通过；1 断言失败；2 dist 不存在（需先构建）。
 * 作者：Sam（@sam）
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = path.join(ROOT, 'apps/desktop/dist');
const STYLES = path.join(DIST, 'renderer/styles.css');
const INDEX_HTML = path.join(DIST, 'renderer/index.html');
const MIN_UNIQUE_PC = 300;
// 按“功能族”匹配：源码实际使用 .pc-chat__composer（不存在字面量 .pc-composer），
// 因此用 .pc-*composer* 形式覆盖 composer 及其派生类，其余三个同样按功能族断言。
const REQUIRED_FEATURES = ['composer', 'sidebar', 'hero', 'msg'];

if (process.argv.includes('--help')) {
  console.log(`用法：node scripts/gates/renderer-assets.mjs

需先构建渲染层产物：pnpm build:desktop
通过条件：styles.css 唯一 .pc-* 选择器 >= ${MIN_UNIQUE_PC}，
且 ${REQUIRED_FEATURES.map((f) => `pc-*${f}*`).join(' / ')} 各 >= 1，index.html 引用的样式文件存在且非空，样式内无 @import。`);
  process.exit(0);
}

if (!existsSync(DIST)) {
  console.error('[gate:renderer-assets] dist 不存在，需先构建：pnpm build:desktop');
  process.exit(2);
}

const errors = [];

function readText(file, label) {
  if (!existsSync(file)) {
    errors.push(`${label} 缺失：${path.relative(ROOT, file)}`);
    return null;
  }
  const info = statSync(file);
  if (!info.isFile() || info.size === 0) {
    errors.push(`${label} 为空文件：${path.relative(ROOT, file)}`);
    return null;
  }
  return readFileSync(file, 'utf8');
}

const css = readText(STYLES, 'styles.css');
const html = readText(INDEX_HTML, 'index.html');

let uniquePc = 0;
if (css !== null) {
  const selectors = new Set(css.match(/\.pc-[A-Za-z0-9_-]+/g) ?? []);
  uniquePc = selectors.size;
  console.log(
    `[gate:renderer-assets] styles.css ${statSync(STYLES).size} bytes，唯一 .pc-* 选择器 ${uniquePc}`,
  );
  if (uniquePc < MIN_UNIQUE_PC) {
    errors.push(`唯一 .pc-* 选择器 ${uniquePc} < ${MIN_UNIQUE_PC}，样式未完整内联`);
  }

  for (const feature of REQUIRED_FEATURES) {
    const pattern = new RegExp(`\\.pc-[A-Za-z0-9_-]*${feature}[A-Za-z0-9_-]*`, 'g');
    const matched = [...new Set(css.match(pattern) ?? [])];
    console.log(
      `[gate:renderer-assets] 特征 ${feature} 命中 ${matched.length}：${matched.slice(0, 3).join(', ')}`,
    );
    if (matched.length < 1) {
      errors.push(`缺少必需选择器特征 .pc-*${feature}*`);
    }
  }

  const importCount = (css.match(/@import\b/gi) ?? []).length;
  console.log(`[gate:renderer-assets] 残留 @import ${importCount}`);
  if (importCount > 0) {
    errors.push(`产物 styles.css 残留 ${importCount} 条 @import，未内联`);
  }
}

if (html !== null) {
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
  const stylesheets = linkTags.filter((tag) => /\brel\s*=\s*["']?stylesheet["']?/i.test(tag));
  if (stylesheets.length === 0) {
    errors.push('index.html 未引用任何 stylesheet');
  }

  for (const tag of stylesheets) {
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!hrefMatch) {
      errors.push(`index.html 样式引用缺少 href：${tag}`);
      continue;
    }
    const href = hrefMatch[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
      errors.push(`index.html 引用了非本地样式：${href}`);
      continue;
    }
    const cleanHref = href.split('?')[0].split('#')[0];
    const resolved = cleanHref.startsWith('/')
      ? path.join(DIST, cleanHref)
      : path.resolve(path.dirname(INDEX_HTML), cleanHref);
    if (!existsSync(resolved) || !statSync(resolved).isFile() || statSync(resolved).size === 0) {
      errors.push(`index.html 引用的样式不存在或为空：${href}`);
    } else {
      console.log(
        `[gate:renderer-assets] index.html 样式 ${href} -> ${statSync(resolved).size} bytes`,
      );
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`[gate:renderer-assets] ERROR ${error}`);
  }
  process.exit(1);
}

console.log('[gate:renderer-assets] PASS');
process.exit(0);
