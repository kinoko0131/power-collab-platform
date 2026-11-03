/**
 * 审计查询 / 导出 / 前端补记。
 * 三个端点都要求服务端权限：查询要 audit 读权，导出要 report 导出权（C/F），
 * 且导出声明的角色必须是当前会话真实持有的角色——否则「用一个高权角色名导出」就是绕过。
 * 作者：Sam（@sam）
 */
import {
  AuditEventWriteSchema,
  AuditExportQuerySchema,
  AuditQuerySchema,
  type AuditEvent,
  type AuditQuery,
} from '@aster/contracts';
import { allAuditRows, queryAuditRows } from '../../db/audit-repository.js';
import type { AuditChainRow } from '../../domain/audit-chain.js';
import { verifyChain } from '../../domain/audit-chain.js';
import { authorize } from '../../domain/policy.js';
import { recordAudit } from '../audit-writer.js';
import { HttpProblem } from '../errors.js';
import { denyAccess, requireAccess, scopeOf } from '../guard.js';
import { parseWith, queryToObject } from '../query.js';
import type { HandlerResult, RequestContext, RouteDef } from '../types.js';

function toEvent(row: AuditChainRow): AuditEvent {
  const event: AuditEvent = {
    eventId: row.eventId,
    at: row.at,
    actor: {
      id: row.actorId,
      name: row.actorName,
      role: row.actorRole as AuditEvent['actor']['role'],
    },
    orgId: row.orgId,
    action: row.action,
    actionLabel: row.actionLabel,
    targetType: row.targetType,
    targetId: row.targetId,
    targetLabel: row.targetLabel,
    result: row.result,
    detail: row.detail,
    traceId: row.traceId,
    prevHash: row.prevHash,
    hash: row.hash,
  };
  return event;
}

function handleList(ctx: RequestContext): HandlerResult {
  const decision = requireAccess(ctx, 'audit', 'read');
  const session = ctx.session;
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  const query = parseWith(AuditQuerySchema, queryToObject(ctx.url), '审计查询');
  // self 范围（普通用户）只能看自己的操作；范围收窄由服务端强制注入 actorId，前端无法绕过
  const effective: AuditQuery =
    scopeOf(ctx.db, session, decision) === 'self'
      ? { ...query, actorId: session.user.userId }
      : query;
  const page = queryAuditRows(ctx.db, effective);
  const chain = verifyChain(allAuditRows(ctx.db));
  return {
    status: 200,
    body: {
      items: page.rows.map(toEvent),
      nextCursor: page.nextCursor,
      chainValid: chain.valid,
      ...(chain.brokenAt === null ? {} : { chainBrokenAt: chain.brokenAt }),
      snapshotAt: new Date().toISOString(),
    },
  };
}

const CSV_HEADER = [
  'eventId',
  'at',
  'actorId',
  'actorName',
  'actorRole',
  'action',
  'actionLabel',
  'targetType',
  'targetId',
  'targetLabel',
  'result',
  'detail',
  'traceId',
  'prevHash',
  'hash',
];

function csvCell(value: string): string {
  // CSV 注入防护：以 = + - @ 开头的单元格加前导单引号，避免被表格软件当公式执行
  const guarded = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function toCsv(rows: readonly AuditChainRow[]): string {
  const lines = rows.map((row) =>
    [
      row.eventId,
      row.at,
      row.actorId,
      row.actorName,
      row.actorRole,
      row.action,
      row.actionLabel,
      row.targetType,
      row.targetId,
      row.targetLabel,
      row.result,
      row.detail,
      row.traceId,
      row.prevHash,
      row.hash,
    ]
      .map(csvCell)
      .join(','),
  );
  return [CSV_HEADER.map(csvCell).join(','), ...lines].join('\n');
}

function handleExport(ctx: RequestContext): HandlerResult {
  const query = parseWith(AuditExportQuerySchema, queryToObject(ctx.url), '导出查询');
  const session = ctx.session;
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');

  // 声明角色必须真实持有；且该角色自身就要够导出权，不能用别的角色「借道」
  if (!session.user.roles.includes(query.role)) {
    denyAccess(
      ctx,
      'report',
      'export',
      `导出声明的角色 ${query.role} 不属于当前会话（实际持有 ${session.user.roles.join(',') || '(无)'}）`,
    );
  }
  if (!authorize([query.role], 'report', 'export').allowed) {
    denyAccess(ctx, 'report', 'export', `角色 ${query.role} 不具备审计导出权限（需要 C 或 F）`);
  }
  requireAccess(ctx, 'report', 'export');

  const auditQuery: AuditQuery = {
    from: query.from,
    to: query.to,
    actorId: query.actorId,
    action: query.action,
    result: query.result,
    limit: 500,
  };
  const rows = queryAuditRows(ctx.db, auditQuery).rows;
  const csv = toCsv(rows);
  const filename = `audit-${new Date().toISOString().slice(0, 10)}.csv`;

  recordAudit(ctx.db, ctx.traceId, {
    actorId: session.user.userId,
    actorName: session.user.name,
    actorRole: query.role,
    orgId: session.org.orgId,
    action: 'audit.export',
    actionLabel: '审计导出',
    targetType: 'audit',
    targetId: 'export',
    targetLabel: '审计事件导出',
    result: 'allow',
    detail: `用途：${query.purpose}；导出 ${rows.length} 条；声明角色 ${query.role}`,
  });

  return { status: 200, body: { filename, csv, rowCount: rows.length, traceId: ctx.traceId } };
}

function handleWrite(ctx: RequestContext): HandlerResult {
  const input = parseWith(AuditEventWriteSchema, ctx.body, '审计补记');
  const session = ctx.session;
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  recordAudit(ctx.db, ctx.traceId, {
    actorId: session.user.userId,
    actorName: session.user.name,
    actorRole: session.user.roles[0] ?? 'ANON',
    orgId: session.org.orgId,
    action: input.action,
    actionLabel: '前端上报的路由拦截',
    targetType: 'route',
    targetId: input.route,
    targetLabel: input.route,
    result: input.result,
    detail: `前端路由守卫上报（端点 ${ctx.url.pathname}）`,
  });
  return { status: 200, body: { ok: true } };
}

export const auditRoutes: RouteDef[] = [
  { id: 'auditList', method: 'GET', path: '/admin/audit', auth: true, handler: handleList },
  {
    id: 'auditExport',
    method: 'GET',
    path: '/admin/audit/export',
    auth: true,
    handler: handleExport,
  },
  {
    id: 'auditEventWrite',
    method: 'POST',
    path: '/admin/audit/events',
    auth: true,
    handler: handleWrite,
  },
];
