/**
 * 审计写入的唯一入口。
 * 三条纪律：① eventId/at 由服务端生成；② 拒绝事件必须写；③ 任何写失败都要向上抛，
 * 不允许「审计写失败但请求照常成功」。
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuditWriteInput } from '../domain/audit-chain.js';
import { appendAudit } from '../db/audit-repository.js';
import type { RequestSession } from './types.js';

export interface AuditEntry {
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
}

export async function recordAudit(db: Pool, traceId: string, entry: AuditEntry): Promise<string> {
  const eventId = `evt_${randomUUID()}`;
  const input: AuditWriteInput = { eventId, at: new Date().toISOString(), traceId, ...entry };
  await appendAudit(db, input);
  return eventId;
}

export function sessionActor(
  session: RequestSession | null,
  fallbackOrgId: string,
): {
  actorId: string;
  actorName: string;
  actorRole: string;
  orgId: string;
} {
  if (!session) {
    return { actorId: 'anon', actorName: '未认证访问', actorRole: 'ANON', orgId: fallbackOrgId };
  }
  return {
    actorId: session.user.userId,
    actorName: session.user.name,
    // 审计里记「实际使用的角色」；多角色时取第一个（其余角色体现在 viaRoles 的 detail 中）
    actorRole: session.user.roles[0] ?? 'ANON',
    orgId: session.org.orgId,
  };
}

/** 未认证拦截：actor 记为 ANON，被拒原因写进 detail */
export async function recordUnauthenticated(
  db: Pool,
  traceId: string,
  path: string,
  orgId: string,
): Promise<void> {
  await recordAudit(db, traceId, {
    ...sessionActor(null, orgId),
    action: 'auth.guard',
    actionLabel: '未认证访问拦截',
    targetType: 'endpoint',
    targetId: path,
    targetLabel: path,
    result: 'deny',
    detail: '缺少有效会话（Cookie 无 sid 或会话已过期/撤销）',
  });
}
