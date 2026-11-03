#!/usr/bin/env node
/**
 * 独立复算审计哈希链：**只读导出的 CSV**，不连数据库、不 import 服务端代码。
 * 这是「导出即证据」的判据——验收方拿到 CSV 就能自己算，不必回头查库补字段。
 *
 * 用法：node scripts/verify-audit-csv.mjs <audit.csv>   （传 `-` 从 stdin 读）
 * 输出：{"chainValid":true|false,"brokenAt":null|"evt_...","reason":...,"checked":N}
 * 退出码：0=链完整；1=断链或格式错误。导出 CSV 的列名就是脚本的唯一输入契约。
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** 创世前驱：与服务端同一定义（64 个 0） */
const GENESIS_HASH = '0'.repeat(64);

/** 规范化字段顺序：必须与服务端 audit-chain.ts 的 canonical() 完全一致 */
const CANONICAL_FIELDS = [
  'eventId',
  'at',
  'actorId',
  'actorName',
  'actorRole',
  'orgId',
  'action',
  'actionLabel',
  'targetType',
  'targetId',
  'targetLabel',
  'result',
  'detail',
  'traceId',
];

/** RFC4180 解析：支持引号包裹、"" 转义、字段内逗号与换行 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/\r\n/g, '\n');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((item) => item.length > 1 || (item[0] ?? '').trim().length > 0);
}

/**
 * 还原被 CSV 注入防护改写的单元格：导出时以 = + - @ 开头的值会被加前导单引号。
 * 复算必须用原值，否则带这类前缀的字段会「看起来断链」。
 */
function unguard(cell) {
  return /^'[=+\-@]/.test(cell) ? cell.slice(1) : cell;
}

function canonical(row) {
  return JSON.stringify(CANONICAL_FIELDS.map((field) => row[field]));
}

function computeHash(prevHash, row) {
  return createHash('sha256')
    .update(prevHash)
    .update('\u001e')
    .update(canonical(row))
    .digest('hex');
}

function toRecord(header, cells) {
  const record = {};
  for (let i = 0; i < header.length; i += 1) {
    record[header[i]] = unguard(cells[i] ?? '');
  }
  return record;
}

function verify(text) {
  const table = parseCsv(text);
  if (table.length === 0)
    return { chainValid: false, brokenAt: null, reason: 'empty-csv', checked: 0 };
  const header = table[0].map((cell) => unguard(cell).trim());
  const required = ['seq', ...CANONICAL_FIELDS, 'prevHash', 'hash'];
  const missing = required.filter((name) => !header.includes(name));
  if (missing.length > 0) {
    return {
      chainValid: false,
      brokenAt: null,
      reason: `missing-columns:${missing.join(',')}`,
      checked: 0,
    };
  }

  let previous = GENESIS_HASH;
  let lastSeq = -Infinity;
  const rows = table.slice(1).map((cells) => toRecord(header, cells));
  for (const [index, row] of rows.entries()) {
    const seq = Number.parseInt(row['seq'], 10);
    if (!Number.isInteger(seq) || seq <= lastSeq) {
      return {
        chainValid: false,
        brokenAt: row['eventId'] ?? null,
        reason: 'seq-not-ascending',
        checked: index,
      };
    }
    if (row['prevHash'] !== previous) {
      return {
        chainValid: false,
        brokenAt: row['eventId'] ?? null,
        reason: 'prev-hash-mismatch',
        checked: index,
      };
    }
    if (computeHash(row['prevHash'], row) !== row['hash']) {
      return {
        chainValid: false,
        brokenAt: row['eventId'] ?? null,
        reason: 'hash-mismatch',
        checked: index,
      };
    }
    previous = row['hash'];
    lastSeq = seq;
  }
  return { chainValid: true, brokenAt: null, reason: 'ok', checked: rows.length };
}

const target = process.argv[2];
if (target === undefined) {
  process.stderr.write(
    '用法：node scripts/verify-audit-csv.mjs <audit.csv>（或传 - 从 stdin 读）\n',
  );
  process.exit(1);
}
const text = target === '-' ? readFileSync(0, 'utf8') : readFileSync(target, 'utf8');
const result = verify(text);
process.stdout.write(`${JSON.stringify(result)}\n`);
process.exit(result.chainValid ? 0 : 1);
