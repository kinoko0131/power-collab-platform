/**
 * 审计链：哈希由服务端唯一计算，前端 mock 的那套只作演示。
 * 链式哈希 = sha256(prevHash + 规范化字段串)，任何一条被改写都会让其自身与后续哈希对不上。
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';

/** 创世前驱哈希：64 个 0，保证首条事件也参与链式校验 */
export const GENESIS_HASH = '0'.repeat(64);

export interface AuditWriteInput {
  readonly eventId: string;
  readonly at: string;
  readonly actorId: string;
  readonly actorName: string;
  readonly actorRole: string;
  readonly orgId: string;
  readonly action: string;
  readonly actionLabel: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly result: 'allow' | 'deny';
  readonly detail: string;
  readonly traceId: string;
}

export interface AuditChainRow extends AuditWriteInput {
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
}

/**
 * 规范化串：用 JSON 数组而非分隔符拼接，避免字段内容里出现分隔符导致的歧义。
 * 字段顺序是链的一部分，调整顺序等于换算法，必须同步数据迁移。
 */
function canonical(input: AuditWriteInput): string {
  return JSON.stringify([
    input.eventId,
    input.at,
    input.actorId,
    input.actorName,
    input.actorRole,
    input.orgId,
    input.action,
    input.actionLabel,
    input.targetType,
    input.targetId,
    input.targetLabel,
    input.result,
    input.detail,
    input.traceId,
  ]);
}

export function computeHash(prevHash: string, input: AuditWriteInput): string {
  return createHash('sha256')
    .update(prevHash)
    .update('\u001e')
    .update(canonical(input))
    .digest('hex');
}

export interface ChainVerification {
  readonly valid: boolean;
  readonly brokenAt: string | null;
  readonly checked: number;
}

/** 按 seq 升序校验；prevHash 断链或自身 hash 被改都会判定为断点 */
export function verifyChain(rows: readonly AuditChainRow[]): ChainVerification {
  let previous = GENESIS_HASH;
  for (const row of rows) {
    if (row.prevHash !== previous)
      return { valid: false, brokenAt: row.eventId, checked: rows.length };
    if (computeHash(row.prevHash, row) !== row.hash) {
      return { valid: false, brokenAt: row.eventId, checked: rows.length };
    }
    previous = row.hash;
  }
  return { valid: true, brokenAt: null, checked: rows.length };
}
