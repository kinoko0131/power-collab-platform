/**
 * 组织目录与市场清单端点。
 * `/admin/departments`、`/admin/members`、`/market/packages`、`/templates` 四条此前只在前端
 * 硬编码调用，现已进契约；服务端按契约同一 schema 返回。
 * `/admin/dingtalk/snapshot` 收敛为契约形状 `{org, departments, members, syncedAt}`，
 * 不再返回 Mock 服务的 `{orgVersion, counts, org[], dept}`。
 * 作者：Sam（@sam）
 */
import { MemberQuerySchema, PackageQuerySchema, TemplateQuerySchema } from '@aster/contracts';
import { queryPackages, queryTemplates } from '../../db/catalog-repository.js';
import { departmentSubtreeIds, getOrg, listMembers, toMember } from '../../db/repository.js';
import { buildDepartmentTree, queryMembers } from '../../domain/directory.js';
import { recordAudit } from '../audit-writer.js';
import { HttpProblem } from '../errors.js';
import { requireAccess, scopeOf } from '../guard.js';
import { parseWith, queryToObject } from '../query.js';
import type { RequestContext, RequestSession, RouteDef } from '../types.js';

function requireSession(ctx: RequestContext): RequestSession {
  if (!ctx.session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  return ctx.session;
}

/** dept 范围时返回「本人主部门子树」；all 范围返回 null（不裁剪） */
function visibleDeptIds(ctx: RequestContext, scope: 'all' | 'dept' | 'self'): Set<string> | null {
  if (scope !== 'dept') return null;
  const session = requireSession(ctx);
  return new Set(departmentSubtreeIds(ctx.db, session.user.primaryDeptId));
}

function handleDepartments(ctx: RequestContext): { status: number; body: unknown } {
  const decision = requireAccess(ctx, 'dept', 'read');
  const scope = scopeOf(ctx.db, requireSession(ctx), decision);
  return { status: 200, body: buildDepartmentTree(ctx.db, visibleDeptIds(ctx, scope)) };
}

function handleMembers(ctx: RequestContext): { status: number; body: unknown } {
  const session = requireSession(ctx);
  const decision = requireAccess(ctx, 'member', 'read');
  const query = parseWith(MemberQuerySchema, queryToObject(ctx.url), '成员查询');
  const scope = scopeOf(ctx.db, session, decision);
  const page = queryMembers(ctx.db, {
    q: query.q,
    deptId: query.deptId,
    role: query.role,
    status: query.status,
    cursor: query.cursor,
    limit: query.limit,
    visibleDeptIds: visibleDeptIds(ctx, scope),
    onlyUserId: scope === 'self' ? session.user.userId : null,
  });
  return { status: 200, body: page };
}

function handleSnapshot(ctx: RequestContext): { status: number; body: unknown } {
  requireAccess(ctx, 'org', 'read');
  const org = getOrg(ctx.db);
  if (!org) throw new HttpProblem('SERVICE_BUSY', '组织数据尚未同步');
  const members = listMembers(ctx.db).map((row) => toMember(ctx.db, row));
  recordAudit(ctx.db, ctx.traceId, {
    actorId: requireSession(ctx).user.userId,
    actorName: requireSession(ctx).user.name,
    actorRole: requireSession(ctx).user.roles[0] ?? 'ANON',
    orgId: org.orgId,
    action: 'org.snapshot',
    actionLabel: '组织快照读取',
    targetType: 'org',
    targetId: org.orgId,
    targetLabel: org.name,
    result: 'allow',
    detail: `读取钉钉组织快照，成员 ${members.length} 人`,
  });
  return {
    status: 200,
    body: {
      org: {
        orgId: org.orgId,
        name: org.name,
        status: org.status,
        includeChildren: org.includeChildren !== 0,
        syncedAt: org.syncedAt,
        syncDelaySeconds: org.syncDelaySeconds,
      },
      departments: buildDepartmentTree(ctx.db, null),
      members,
      syncedAt: org.syncedAt,
    },
  };
}

function handlePackages(ctx: RequestContext): { status: number; body: unknown } {
  requireAccess(ctx, 'package', 'read');
  const query = parseWith(PackageQuerySchema, queryToObject(ctx.url), '包查询');
  const all = queryPackages(ctx.db, {
    type: query.type,
    q: query.q,
    status: query.status,
    category: query.category,
  });
  const limit = query.limit ?? 20;
  const offset = query.cursor === undefined ? 0 : Number.parseInt(query.cursor, 10);
  const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
  const items = all.slice(start, start + limit);
  const next = start + items.length;
  return {
    status: 200,
    body: { items, total: all.length, nextCursor: next < all.length ? String(next) : null },
  };
}

function handleTemplates(ctx: RequestContext): { status: number; body: unknown } {
  requireAccess(ctx, 'template', 'read');
  const query = parseWith(TemplateQuerySchema, queryToObject(ctx.url), '模板查询');
  return { status: 200, body: queryTemplates(ctx.db, { q: query.q, category: query.category }) };
}

export const directoryRoutes: RouteDef[] = [
  {
    id: 'dingtalkSnapshot',
    method: 'GET',
    path: '/admin/dingtalk/snapshot',
    auth: true,
    handler: handleSnapshot,
  },
  {
    id: 'departments',
    method: 'GET',
    path: '/admin/departments',
    auth: true,
    handler: handleDepartments,
  },
  { id: 'members', method: 'GET', path: '/admin/members', auth: true, handler: handleMembers },
  { id: 'packages', method: 'GET', path: '/market/packages', auth: true, handler: handlePackages },
  { id: 'templates', method: 'GET', path: '/templates', auth: true, handler: handleTemplates },
];
