/**
 * 审计查询 / 导出 / 前端补记。
 * - 查询：要 audit 读权；数据范围（all/dept/self）由服务端按 actor 部门子树裁剪；
 * - 导出：**同时**要 audit 读权与 report 导出权，任一 deny 即 403，且声明角色必须真实持有；
 * - 补记：属写操作，按 audit:approve（W 及以上）判定，普通成员不能自行灌记录。
 * 作者：Sam（@sam）
 */
import {
  AuditEventWriteSchema,
  AuditExportQuerySchema,
  AuditQuerySchema,
  type AuditEvent,
  type AuditEventWrite,
  type AuditQuery,
} from '@aster/contracts';
import { allAuditRows, listAuditRows, queryAuditRows } from '../../db/audit-repository.js';
import type { AuditChainRow } from '../../domain/audit-chain.js';
import { verifyChain } from '../../domain/audit-chain.js';
import { authorize } from '../../domain/policy.js';
import { recordAudit } from '../audit-writer.js';
import { HttpProblem } from '../errors.js';
import { denyAccess, requireAccess, scopeOf, visibleActorIds } from '../guard.js';
import { parseWith, queryToObject } from '../query.js';
import type { HandlerResult, RequestContext, RouteDef } from '../types.js';

/** 未认证不是「没有数据」：与 UNAUTHENTICATED 一起构成 401 的唯一出口 */
function requireSession(ctx: RequestContext): NonNullable<RequestContext['session']> {
  if (!ctx.session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  return ctx.session;
}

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

/**
 * 市场审计的字段映射（安装 / 文件快照 / 调用三条）。
 * 后台 Cookie 会话与桌面端 access token 上报共用这一份实现，避免两条路径写出不同格式。
 */
export type MarketAuditWrite = Exclude<AuditEventWrite, { action: 'auth.guard' }>;

export interface MarketAuditActor {
  readonly actorId: string;
  readonly actorName: string;
  readonly actorRole: string;
  readonly orgId: string;
}

export async function recordMarketAuditEvent(
  db: RequestContext['db'],
  traceId: string,
  input: MarketAuditWrite,
  actor: MarketAuditActor,
): Promise<void> {
  const target = { ...actor, result: input.result } as const;
  if (input.action === 'market.install') {
    await recordAudit(db, traceId, {
      ...target,
      action: 'market.install',
      actionLabel: '插件安装',
      targetType: 'plugin',
      targetId: input.packageId,
      targetLabel: `${input.packageId}@${input.version}`,
      detail: `验签通过：keyId=${input.keyId}；digest=${input.digest}`,
    });
    return;
  }
  if (input.action === 'market.file.snapshot') {
    await recordAudit(db, traceId, {
      ...target,
      action: 'market.file.snapshot',
      actionLabel: '插件文件快照',
      targetType: 'plugin',
      targetId: input.packageId,
      targetLabel: `${input.packageId} 文件快照`,
      detail: `invokeId=${input.invokeId}；sha256=${input.sha256}；bytes=${input.bytes}`,
    });
    return;
  }
  await recordAudit(db, traceId, {
    ...target,
    action: 'market.invoke',
    actionLabel: '插件调用',
    targetType: 'plugin',
    targetId: input.packageId,
    targetLabel: `${input.packageId}#${input.commandId}`,
    detail: `invokeId=${input.invokeId}；durationMs=${input.durationMs}`,
  });
}

async function handleList(ctx: RequestContext): Promise<HandlerResult> {
  const decision = await requireAccess(ctx, 'audit', 'read');
  const session = requireSession(ctx);
  const query = parseWith(AuditQuerySchema, queryToObject(ctx.url), '审计查询');
  // 范围收窄由服务端按 actor 部门子树强制注入，前端参数无法绕过
  const scope = await scopeOf(ctx.db, session, decision);
  const page = await queryAuditRows(ctx.db, query, await visibleActorIds(ctx.db, session, scope));
  const chain = verifyChain(await allAuditRows(ctx.db));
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

/**
 * 导出列 = 独立复算链所需的全部字段：`seq` 定序、`orgId` 参与规范化哈希，
 * 缺任一列都必须回头查库，导出文件就不再是「可独立验证的证据」。
 */
const CSV_HEADER = [
  'seq',
  'eventId',
  'orgId',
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
      String(row.seq),
      row.eventId,
      row.orgId,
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

async function handleExport(ctx: RequestContext): Promise<HandlerResult> {
  const query = parseWith(AuditExportQuerySchema, queryToObject(ctx.url), '导出查询');
  const session = requireSession(ctx);

  // 导出 = audit 读 + report 导出，两条都要过；任一 deny 都不得出 CSV
  const auditDecision = await requireAccess(ctx, 'audit', 'read');
  // 声明角色必须真实持有；且该角色自身就要够导出权，不能用别的角色「借道」
  if (!session.user.roles.includes(query.role)) {
    await denyAccess(
      ctx,
      'report',
      'export',
      `导出声明的角色 ${query.role} 不属于当前会话（实际持有 ${session.user.roles.join(',') || '(无)'}）`,
    );
  }
  if (!authorize([query.role], 'report', 'export').allowed) {
    await denyAccess(
      ctx,
      'report',
      'export',
      `角色 ${query.role} 不具备审计导出权限（需要 C 或 F）`,
    );
  }
  await requireAccess(ctx, 'report', 'export');

  const auditQuery: AuditQuery = {
    from: query.from,
    to: query.to,
    actorId: query.actorId,
    action: query.action,
    result: query.result,
  };
  // 升序 + 全量：导出文件必须能按行序独立复算哈希链
  const rows = await listAuditRows(
    ctx.db,
    auditQuery,
    await visibleActorIds(ctx.db, session, await scopeOf(ctx.db, session, auditDecision)),
  );
  const csv = toCsv(rows);
  const filename = `audit-${new Date().toISOString().slice(0, 10)}.csv`;

  await recordAudit(ctx.db, ctx.traceId, {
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

async function handleWrite(ctx: RequestContext): Promise<HandlerResult> {
  const session = requireSession(ctx);
  // 许可 deny(audit) 一票否决；矩阵里 audit 只有读级别，故以「全量审计范围」作为写入门槛：
  // 写入会污染全组织证据链，ADM-DEPT（dept）与 ADM-USER（self）不得写
  const decision = await requireAccess(ctx, 'audit', 'read');
  if (decision.scope !== 'all') {
    await denyAccess(
      ctx,
      'audit',
      'approve',
      `审计写入需要全量审计范围，当前范围 ${decision.scope}（持有 ${session.user.roles.join(',') || '(无)'}）`,
    );
  }
  const input = parseWith(AuditEventWriteSchema, ctx.body, '审计补记');
  if (input.action === 'auth.guard') {
    await recordAudit(ctx.db, ctx.traceId, {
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

  // M1 市场事件：动作、目标与关键摘要写入证据链，管理后台审计页可直接检索
  await recordMarketAuditEvent(ctx.db, ctx.traceId, input, {
    actorId: session.user.userId,
    actorName: session.user.name,
    actorRole: session.user.roles[0] ?? 'ANON',
    orgId: session.org.orgId,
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
