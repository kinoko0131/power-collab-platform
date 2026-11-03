/**
 * 审计事件写入与查询。
 * 成功与拒绝都要落链：拒绝事件与成功事件使用同一张表、同一条哈希链，
 * 因此「查不到谁被拦了」不再可能——除非整链被篡改（而那会被 chainValid 检出）。
 * 作者：Sam（@sam）
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AuditQuery } from '@aster/contracts';
import {
  GENESIS_HASH,
  computeHash,
  type AuditChainRow,
  type AuditWriteInput,
} from '../domain/audit-chain.js';
import { queryAll, queryOne } from './sql.js';

interface AuditRow {
  readonly seq: number;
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
  readonly prevHash: string;
  readonly hash: string;
}

const COLUMNS = `seq, event_id AS eventId, at, actor_id AS actorId, actor_name AS actorName,
  actor_role AS actorRole, org_id AS orgId, action, action_label AS actionLabel,
  target_type AS targetType, target_id AS targetId, target_label AS targetLabel,
  result, detail, trace_id AS traceId, prev_hash AS prevHash, hash`;

export function lastHash(db: DatabaseSync): string {
  const row = queryOne<{ hash: string }>(
    db,
    'SELECT hash FROM audit_event ORDER BY seq DESC LIMIT 1',
  );
  return row?.hash ?? GENESIS_HASH;
}

/**
 * 追加一条事件。读链尾与插入必须在同一事务内，否则并发写会出现两条事件共用同一 prevHash。
 */
export function appendAudit(db: DatabaseSync, input: AuditWriteInput): AuditChainRow {
  db.exec('BEGIN IMMEDIATE');
  try {
    const prevHash = lastHash(db);
    const hash = computeHash(prevHash, input);
    db.prepare(
      `INSERT INTO audit_event (event_id, at, actor_id, actor_name, actor_role, org_id, action,
         action_label, target_type, target_id, target_label, result, detail, trace_id, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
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
      prevHash,
      hash,
    );
    const inserted = queryOne<AuditRow>(
      db,
      `SELECT ${COLUMNS} FROM audit_event WHERE event_id = ?`,
      [input.eventId],
    );
    db.exec('COMMIT');
    if (!inserted) throw new Error('审计事件写入后未能读回');
    return inserted;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 全量链（校验用），按 seq 升序 */
export function allAuditRows(db: DatabaseSync): AuditChainRow[] {
  return queryAll<AuditRow>(db, `SELECT ${COLUMNS} FROM audit_event ORDER BY seq ASC`);
}

function matches(row: AuditRow, query: AuditQuery): boolean {
  if (query.actorId !== undefined && row.actorId !== query.actorId) return false;
  if (query.action !== undefined && row.action !== query.action) return false;
  if (query.result !== undefined && row.result !== query.result) return false;
  if (query.from !== undefined && row.at < query.from) return false;
  if (query.to !== undefined && row.at > query.to) return false;
  return true;
}

/** null=不裁剪（all 范围）；否则只保留这些 actor 的事件（self/dept 范围） */
export type AuditActorScope = ReadonlySet<string> | null;

function inScope(row: AuditRow, allowedActorIds: AuditActorScope): boolean {
  return allowedActorIds === null || allowedActorIds.has(row.actorId);
}

/**
 * 按 seq **升序**返回全部匹配行（不分页）。
 * 导出与「只读 CSV 独立复算」都需要升序 + 完整链字段，不能复用列表的倒序分页结果。
 */
export function listAuditRows(
  db: DatabaseSync,
  query: AuditQuery,
  allowedActorIds: AuditActorScope = null,
): AuditChainRow[] {
  return allAuditRows(db).filter((row) => matches(row, query) && inScope(row, allowedActorIds));
}

export interface AuditPageRows {
  readonly rows: AuditRow[];
  readonly total: number;
  readonly nextCursor: string | null;
}

/** 游标为不透明偏移量；过滤后的总数单独返回，前端不再用当页长度推断 */
export function queryAuditRows(
  db: DatabaseSync,
  query: AuditQuery,
  allowedActorIds: AuditActorScope = null,
): AuditPageRows {
  const limit = query.limit ?? 50;
  const offset = query.cursor === undefined ? 0 : Number.parseInt(query.cursor, 10);
  const filtered = listAuditRows(db, query, allowedActorIds);
  // 审计列表按时间倒序展示；链校验仍按 seq 升序，两者互不影响
  const ordered = [...filtered].reverse();
  const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
  const rows = ordered.slice(start, start + limit);
  const nextOffset = start + rows.length;
  return {
    rows,
    total: filtered.length,
    nextCursor: nextOffset < ordered.length ? String(nextOffset) : null,
  };
}
