/**
 * 审计事件写入与查询（Postgres）。
 * 成功与拒绝都要落链：拒绝事件与成功事件使用同一张表、同一条哈希链，
 * 因此「查不到谁被拦了」不再可能——除非整链被篡改（而那会被 chainValid 检出）。
 *
 * 并发（本轮核心风险点）：两条并发写入若拿到同一个 seq，审计链即失效。
 * 这里用三层防护：
 * 1. `pg_advisory_xact_lock`：事务级命名锁，把全链写入串行化；空表也有锁，
 *    不依赖「链尾行一定存在」；
 * 2. 链尾行 `SELECT ... FOR UPDATE`：对真正的链尾行再加一层行级互斥
 *    （即使未来去掉命名锁，同一 chain 的写入仍不会并行读同一 prevHash）；
 * 3. seq 显式写入 `MAX(seq)+1` + 主键唯一兜底：漏网并发会因唯一冲突报错并重试，
 *    绝不会悄悄写出重号。seq 因此连续、无空洞（IDENTITY 回滚跳号的问题被绕开）。
 * 作者：Sam（@sam）
 */
import type { Pool } from 'pg';
import type { AuditQuery } from '@aster/contracts';
import {
  GENESIS_HASH,
  computeHash,
  type AuditChainRow,
  type AuditWriteInput,
} from '../domain/audit-chain.js';
import { execute, queryAll, queryOne, withTransaction, type Queryable } from './sql.js';

/** 审计链命名锁的固定 key（同一实例内全局唯一；不同库各自独立） */
export const AUDIT_CHAIN_LOCK_KEY = 5_704_001;

/** 唯一冲突重试次数：正常路径走不到这里，仅作为漏网并发的兜底 */
const MAX_ATTEMPTS = 3;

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

// Postgres 会把未加引号的别名折叠成小写，camelCase 列名必须用双引号包住
const COLUMNS = `seq, event_id AS "eventId", at, actor_id AS "actorId", actor_name AS "actorName",
  actor_role AS "actorRole", org_id AS "orgId", action, action_label AS "actionLabel",
  target_type AS "targetType", target_id AS "targetId", target_label AS "targetLabel",
  result, detail, trace_id AS "traceId", prev_hash AS "prevHash", hash`;

export async function lastHash(db: Queryable): Promise<string> {
  const row = await queryOne<{ hash: string }>(
    db,
    'SELECT hash FROM audit_event ORDER BY seq DESC LIMIT 1',
  );
  return row?.hash ?? GENESIS_HASH;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

async function appendAuditOnce(pool: Pool, input: AuditWriteInput): Promise<AuditChainRow> {
  return withTransaction(pool, async (client) => {
    // ① 事务级命名锁：全链写入串行化，事务提交/回滚时自动释放
    await client.query('SELECT pg_advisory_xact_lock($1)', [AUDIT_CHAIN_LOCK_KEY]);

    // ② 链尾行行锁：读出 prevHash 与 seq，后面按 MAX+1 显式写入
    const tail = await queryOne<{ seq: number; hash: string }>(
      client,
      'SELECT seq, hash FROM audit_event ORDER BY seq DESC LIMIT 1 FOR UPDATE',
    );
    const prevHash = tail?.hash ?? GENESIS_HASH;
    const nextSeq = (tail?.seq ?? 0) + 1;
    const hash = computeHash(prevHash, input);

    await execute(
      client,
      `INSERT INTO audit_event (seq, event_id, at, actor_id, actor_name, actor_role, org_id, action,
         action_label, target_type, target_id, target_label, result, detail, trace_id, prev_hash, hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        nextSeq,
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
      ],
    );

    const inserted = await queryOne<AuditRow>(
      client,
      `SELECT ${COLUMNS} FROM audit_event WHERE event_id = $1`,
      [input.eventId],
    );
    if (!inserted) throw new Error('审计事件写入后未能读回');
    return inserted;
  });
}

/**
 * 追加一条事件。读链尾与插入在同一事务内完成；
 * 唯一冲突（seq 重号或 eventId 重复）时整事务重来，最多 3 次。
 */
export async function appendAudit(pool: Pool, input: AuditWriteInput): Promise<AuditChainRow> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await appendAuditOnce(pool, input);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      lastError = error;
    }
  }
  throw new Error(`审计事件写入连续 ${MAX_ATTEMPTS} 次唯一冲突，已放弃：${String(lastError)}`);
}

/** 全量链（校验用），按 seq 升序 */
export async function allAuditRows(db: Queryable): Promise<AuditChainRow[]> {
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
export async function listAuditRows(
  db: Queryable,
  query: AuditQuery,
  allowedActorIds: AuditActorScope = null,
): Promise<AuditChainRow[]> {
  const all = await allAuditRows(db);
  return all.filter((row) => matches(row, query) && inScope(row, allowedActorIds));
}

export interface AuditPageRows {
  readonly rows: AuditRow[];
  readonly total: number;
  readonly nextCursor: string | null;
}

/** 游标为不透明偏移量；过滤后的总数单独返回，前端不再用当页长度推断 */
export async function queryAuditRows(
  db: Queryable,
  query: AuditQuery,
  allowedActorIds: AuditActorScope = null,
): Promise<AuditPageRows> {
  const limit = query.limit ?? 50;
  const offset = query.cursor === undefined ? 0 : Number.parseInt(query.cursor, 10);
  const filtered = await listAuditRows(db, query, allowedActorIds);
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
