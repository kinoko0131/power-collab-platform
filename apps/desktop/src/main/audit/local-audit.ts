/**
 * 桌面端本地审计日志的哈希链写入与导出校验。
 *
 * 设计要点：
 * - 每条记录在写入时就计算 hash，并把 prevHash/hash 一起落盘；导出时只做复核，
 *   不从文件内容现算整链（否则篡改后仍会「自洽通过」，失去防篡改意义）。
 * - 规范化串使用稳定的 key 排序 + \u001e 分隔，与后台审计链的格式保持同一思路。
 * - 不读取、不落盘任何模型密钥；导出只搬运审计记录本身。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 链首前序哈希：64 个 0，长度与 sha256 hex 一致 */
export const AUDIT_GENESIS_HASH = '0'.repeat(64);

export interface ChainedRecord {
  seq: number;
  prevHash: string;
  hash: string;
  [key: string]: unknown;
}

export interface ChainError {
  line: number;
  code:
    | 'INVALID_JSON'
    | 'MISSING_CHAIN_FIELDS'
    | 'SEQ_MISMATCH'
    | 'PREV_HASH_MISMATCH'
    | 'HASH_MISMATCH';
  message: string;
  eventId: string | null;
}

export interface ChainVerification {
  readonly valid: boolean;
  readonly total: number;
  readonly error: ChainError | null;
  readonly records: ChainedRecord[];
  readonly lastHash: string;
}

export interface AuditSource {
  /** 导出文件名与说明中使用的人类可读标签，例如 market */
  readonly label: string;
  readonly path: string;
}

export interface ExportOptions {
  readonly sources: readonly AuditSource[];
  readonly outDir: string;
  readonly exportedAt?: Date;
  readonly appVersion?: string;
}

export interface ExportResult {
  readonly files: string[];
  readonly recordCount: number;
  readonly verifiedAt: string;
}

export class AuditChainError extends Error {
  public readonly detail: ChainError;

  public constructor(source: AuditSource, detail: ChainError) {
    super(formatChainError(source, detail));
    this.name = 'AuditChainError';
    this.detail = detail;
  }
}

function formatChainError(source: AuditSource, detail: ChainError): string {
  const event = detail.eventId ? `，eventId=${detail.eventId}` : '';
  return `哈希链校验失败：${source.label} 第 ${detail.line} 行${event}，${detail.message}。未导出任何文件。`;
}

/** 稳定序列化：对象 key 排序、数组按序、undefined 字段忽略 */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

/** 记录哈希：prevHash + 0x1E + 规范化后的负载（不含 hash/prevHash 自身） */
export function computeRecordHash(prevHash: string, payload: Record<string, unknown>): string {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'hash' || key === 'prevHash') continue;
    rest[key] = value;
  }
  return createHash('sha256')
    .update(`${prevHash}\u001e${canonical(rest)}`)
    .digest('hex');
}

function readTail(filePath: string): { seq: number; hash: string } {
  if (!existsSync(filePath)) return { seq: 0, hash: AUDIT_GENESIS_HASH };
  const lines = readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0);
  const last = lines[lines.length - 1];
  if (!last) return { seq: 0, hash: AUDIT_GENESIS_HASH };
  try {
    const parsed = JSON.parse(last) as Record<string, unknown>;
    const seq = parsed['seq'];
    const hash = parsed['hash'];
    if (typeof seq === 'number' && typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)) {
      return { seq, hash };
    }
  } catch {
    // 尾行损坏时从链首重新开始；后续导出会明确报出断裂位置
  }
  return { seq: 0, hash: AUDIT_GENESIS_HASH };
}

/**
 * 追加一条带链字段的记录。同步写盘，避免并发审计事件互相覆盖 prevHash。
 * 返回落盘记录，调用方可用于日志或测试断言。
 */
export function appendChainedJsonl(
  filePath: string,
  payload: Record<string, unknown>,
): ChainedRecord {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tail = readTail(filePath);
  const seq = tail.seq + 1;
  const prevHash = tail.hash;
  const record: ChainedRecord = { ...payload, seq, prevHash, hash: '' };
  record.hash = computeRecordHash(prevHash, record);
  appendFileSync(filePath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  return record;
}

/** 供桌面 host 注入的审计 sink：与旧 JSONL sink 形状一致，但多写链字段 */
export function createChainedJsonlAuditSink(filePath: string): (event: object) => void {
  return (event) => {
    appendChainedJsonl(filePath, event as Record<string, unknown>);
  };
}

/** 逐行复算：行号从 1 开始，返回首个失败点 */
export function verifyAuditFile(filePath: string): ChainVerification {
  const records: ChainedRecord[] = [];
  if (!existsSync(filePath)) {
    return {
      valid: true,
      total: 0,
      error: null,
      records,
      lastHash: AUDIT_GENESIS_HASH,
    };
  }
  const lines = readFileSync(filePath, 'utf8').split('\n');
  let expectedPrev = AUDIT_GENESIS_HASH;
  let lineNumber = 0;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    lineNumber += 1;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      const error: ChainError = {
        line: lineNumber,
        code: 'INVALID_JSON',
        message: '该行不是合法 JSON，疑似被篡改',
        eventId: null,
      };
      return { valid: false, total: records.length, error, records, lastHash: expectedPrev };
    }
    const seq = parsed['seq'];
    const prevHash = parsed['prevHash'];
    const hash = parsed['hash'];
    const eventId = typeof parsed['eventId'] === 'string' ? parsed['eventId'] : null;
    if (typeof seq !== 'number' || typeof prevHash !== 'string' || typeof hash !== 'string') {
      const error: ChainError = {
        line: lineNumber,
        code: 'MISSING_CHAIN_FIELDS',
        message: '缺少 seq/prevHash/hash，无法校验（旧格式或记录被改写）',
        eventId,
      };
      return { valid: false, total: records.length, error, records, lastHash: expectedPrev };
    }
    if (seq !== lineNumber) {
      const error: ChainError = {
        line: lineNumber,
        code: 'SEQ_MISMATCH',
        message: `seq=${seq} 与行号 ${lineNumber} 不一致，疑似插入或删除记录`,
        eventId,
      };
      return { valid: false, total: records.length, error, records, lastHash: expectedPrev };
    }
    if (prevHash !== expectedPrev) {
      const error: ChainError = {
        line: lineNumber,
        code: 'PREV_HASH_MISMATCH',
        message: `prevHash=${prevHash} 与上一条 hash=${expectedPrev} 不匹配，疑似篡改`,
        eventId,
      };
      return { valid: false, total: records.length, error, records, lastHash: expectedPrev };
    }
    if (computeRecordHash(prevHash, parsed) !== hash) {
      const error: ChainError = {
        line: lineNumber,
        code: 'HASH_MISMATCH',
        message: `hash=${hash} 与重算结果不一致，记录内容已被修改`,
        eventId,
      };
      return { valid: false, total: records.length, error, records, lastHash: expectedPrev };
    }
    records.push(parsed as ChainedRecord);
    expectedPrev = hash;
  }
  return {
    valid: true,
    total: records.length,
    error: null,
    records,
    lastHash: expectedPrev,
  };
}

const SECRET_KEY_PATTERN =
  /^(apikey|secret|secretkey|clientsecret|token|accesstoken|refreshtoken|password|authorization|bearer|credential|credentials)$/;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** 导出前最后一道闸：任何疑似密钥字段都拒绝导出，宁可失败也不落明文 */
function findSecretField(value: unknown, path: string): string | null {
  if (value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findSecretField(value[index], `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path ? `${path}.${key}` : key;
    if (SECRET_KEY_PATTERN.test(normalizeKey(key))) return childPath;
    const found = findSecretField(child, childPath);
    if (found) return found;
  }
  return null;
}

function stampOf(date: Date): string {
  // 使用 UTC，保证导出的文件名在不同时区机器上可复现
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

function safeLabel(label: string): string {
  return label.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function verificationNote(
  exportedAt: string,
  appVersion: string,
  sources: Array<{ source: AuditSource; total: number; lastHash: string }>,
): string {
  const rows = sources
    .map(
      (item) =>
        `- ${item.source.label}：${item.total} 条；链头 ${item.lastHash === AUDIT_GENESIS_HASH ? '（空链）' : item.lastHash}`,
    )
    .join('\n');
  return `# 审计导出校验说明

- 导出时间：${exportedAt}
- 应用版本：${appVersion}
- 来源与条数：
${rows}

## 哈希链算法

每条记录包含 seq、prevHash、hash 三个字段。hash = SHA-256(prevHash + "\\u001e" + 规范化记录)，
规范化记录为去掉 hash/prevHash 后的稳定 JSON：对象 key 按字典序排序、数组保持原序、undefined 字段忽略。
第一条记录的 prevHash 为 64 个 0（链首）。校验时逐行重算并与文件中的 hash 比对，同时检查
prevHash 是否等于上一条的 hash、seq 是否等于行号。

## 复核方式

\`\`\`bash
pnpm --filter @aster/desktop audit:export -- --verify <本目录中的 .jsonl 文件>
\`\`\`

任一行被修改、插入或删除，复核都会以非 0 退出码报出首个断裂行号。导出文件不包含模型密钥或令牌。
`;
}

/**
 * 校验全部来源后导出 JSONL 与校验说明。
 * 任一来源校验失败即抛 AuditChainError，且不写任何文件（避免把坏链当证据交出去）。
 */
export function exportAuditBundle(options: ExportOptions): ExportResult {
  const verified: Array<{ source: AuditSource; verification: ChainVerification }> = [];
  for (const source of options.sources) {
    const verification = verifyAuditFile(source.path);
    if (!verification.valid && verification.error) {
      throw new AuditChainError(source, verification.error);
    }
    verified.push({ source, verification });
  }

  // 先做密钥字段扫描，再创建目录，保证拒绝时磁盘上不留任何导出物
  for (const item of verified) {
    for (let index = 0; index < item.verification.records.length; index += 1) {
      const record = item.verification.records[index];
      const secret = record ? findSecretField(record, '') : null;
      if (secret) {
        throw new Error(
          `导出被拒绝：${item.source.label} 第 ${index + 1} 行包含疑似密钥字段 ${secret}，不会导出明文密钥。`,
        );
      }
    }
  }

  const exportedDate = options.exportedAt ?? new Date();
  const exportedAt = exportedDate.toISOString();
  const stamp = stampOf(exportedDate);
  const appVersion = options.appVersion ?? 'unknown';
  mkdirSync(options.outDir, { recursive: true, mode: 0o700 });

  const files: string[] = [];
  let recordCount = 0;
  const noteSources: Array<{ source: AuditSource; total: number; lastHash: string }> = [];
  for (const item of verified) {
    noteSources.push({
      source: item.source,
      total: item.verification.total,
      lastHash: item.verification.lastHash,
    });
    recordCount += item.verification.total;
    if (item.verification.total === 0) continue;
    const filePath = join(options.outDir, `audit-${stamp}-${safeLabel(item.source.label)}.jsonl`);
    const body = item.verification.records.map((record) => JSON.stringify(record)).join('\n');
    writeFileSync(filePath, `${body}\n`, { mode: 0o600 });
    files.push(filePath);
  }
  const notePath = join(options.outDir, `audit-${stamp}-verify.md`);
  writeFileSync(notePath, verificationNote(exportedAt, appVersion, noteSources), { mode: 0o600 });
  files.push(notePath);

  return { files, recordCount, verifiedAt: exportedAt };
}
