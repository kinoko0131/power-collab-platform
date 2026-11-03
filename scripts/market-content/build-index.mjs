#!/usr/bin/env node
/**
 * 生成市场索引（dist/market-content/market-index.json）。
 *
 * 索引字段只取契约里已存在的市场条目字段（packageId/name/version/summary/
 * requiredLicense），并额外输出 `id` 与 `kind` 供内容侧定位；
 * **契约没有的字段不改 schema，只在 stdout 与 JSON 的 `contractGaps` 里回报缺口。**
 *
 * 产物不写进 `docs/`：生成物落 `dist/`，避免每次打包改动被版本库跟踪的文档。
 * 时间戳不隐式取当前时间，需要时用 `--as-of <ISO-8601>` 显式传入。
 *
 * 作者：Sam（@sam）
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAssets } from './validate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'dist', 'market-content', 'market-index.json');
const MARKET_CONTRACT = path.join(ROOT, 'packages', 'contracts', 'src', 'ipc', 'market.ts');
const ADMIN_CONTRACT = path.join(ROOT, 'packages', 'contracts', 'src', 'admin-catalog.ts');

function relOf(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

/** 在契约的 MarketItemSchema 段内定位字段声明；缺失返回 null，命中返回行号 */
function marketSchemaRange(text) {
  const start = text.indexOf('export const MarketItemSchema');
  const end = text.indexOf('export const marketList');
  if (start === -1 || end === -1 || end < start) return null;
  const startLine = text.slice(0, start).split('\n').length;
  const endLine = text.slice(0, end).split('\n').length;
  return { block: text.slice(start, end), startLine, endLine };
}

function findMarketField(text, field) {
  const range = marketSchemaRange(text);
  if (range === null) return null;
  const offset = range.block.search(new RegExp(`^\\s*${field}\\s*:`, 'mu'));
  if (offset === -1) return null;
  return range.startLine + range.block.slice(0, offset).split('\n').length - 1;
}

function collectContractGaps() {
  const gaps = [];
  const marketText = readFileSync(MARKET_CONTRACT, 'utf8');
  const contractRel = relOf(MARKET_CONTRACT);
  const range = marketSchemaRange(marketText);
  const missingAt =
    range === null
      ? `${contractRel} MarketItemSchema`
      : `${contractRel}:${range.startLine}-${range.endLine}`;
  const checks = [
    ['kind', '条目类型无法在 IPC 层区分；索引下发时会被 schema 剥掉'],
    ['requiredLicense', '许可键无法随列表下发'],
    ['commands', '已安装条目的命令列表无法随列表下发'],
  ];
  for (const [field, missingReason] of checks) {
    const line = findMarketField(marketText, field);
    gaps.push({
      field,
      present: line !== null,
      at: line === null ? missingAt : `${contractRel}:${line}`,
      note: line === null ? `缺失：${missingReason}` : '已声明',
    });
  }
  const adminText = readFileSync(ADMIN_CONTRACT, 'utf8');
  const typeEnum = /PackageTypeSchema\s*=\s*z\.enum\(\[([^\]]+)\]\)/u.exec(adminText);
  const kinds =
    typeEnum === null ? [] : typeEnum[1].split(',').map((item) => item.trim().replace(/'/g, ''));
  gaps.push({
    field: 'PackageTypeSchema',
    present: kinds.includes('template'),
    at: `${relOf(ADMIN_CONTRACT)} PackageTypeSchema`,
    note: kinds.includes('template')
      ? '已支持 template'
      : '缺失 template：模板类资产无法进入管理端包列表契约',
  });
  gaps.push({
    field: 'type-vs-kind',
    present: false,
    at: `${relOf(ADMIN_CONTRACT)} PackageTypeSchema / MarketItemSchema`,
    note: '同一语义两套字段名：管理端叫 type，内容与网关叫 kind',
  });
  return gaps;
}

function main() {
  const outIndex = process.argv.indexOf('--out');
  const out = outIndex === -1 ? DEFAULT_OUT : path.resolve(process.argv[outIndex + 1] ?? '');
  const asOfIndex = process.argv.indexOf('--as-of');
  const asOf = asOfIndex === -1 ? undefined : process.argv[asOfIndex + 1];
  if (asOfIndex !== -1 && (typeof asOf !== 'string' || Number.isNaN(Date.parse(asOf)))) {
    throw new Error('--as-of 需要 ISO-8601 时间，例如 2026-11-04T00:00:00Z');
  }
  const assets = loadAssets();
  const duplicate = new Set();
  const items = [];

  for (const asset of assets) {
    const { item } = asset;
    if (typeof item['id'] !== 'string' || items.some((entry) => entry.id === item['id'])) {
      duplicate.add(item['id'] ?? asset.rel);
      continue;
    }
    items.push({
      id: item['id'],
      packageId: item['packageId'],
      kind: item['kind'],
      name: item['name'],
      version: item['version'],
      summary: item['summary'],
      ...(typeof item['requiredLicense'] === 'string'
        ? { requiredLicense: item['requiredLicense'] }
        : {}),
    });
  }
  items.sort((left, right) =>
    Buffer.compare(Buffer.from(String(left.id), 'utf8'), Buffer.from(String(right.id), 'utf8')),
  );

  const contractGaps = collectContractGaps();
  const index = {
    schemaVersion: 1,
    source: 'docs/market-content/v1',
    ...(asOf === undefined ? {} : { generatedAt: new Date(asOf).toISOString() }),
    count: items.length,
    contractGaps,
    items,
  };
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(index, null, 2)}\n`, 'utf8');

  process.stdout.write(`索引已写入 ${relOf(out)}：${items.length} 条\n`);
  if (duplicate.size > 0) {
    process.stdout.write(`跳过重复或缺失 id：${[...duplicate].join('、')}\n`);
  }
  process.stdout.write('\n契约缺口（不改 schema，仅回报）：\n');
  for (const gap of contractGaps) {
    process.stdout.write(
      `${gap.present ? 'OK  ' : 'GAP '} ${gap.field.padEnd(18)} ${gap.at} — ${gap.note}\n`,
    );
  }
}

main();
