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
import { departmentSubtreeIds, getOrg } from '../../db/repository.js';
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
async function visibleDeptIds(
  ctx: RequestContext,
  scope: 'all' | 'dept' | 'self',
): Promise<Set<string> | null> {
  if (scope !== 'dept') return null;
  const session = requireSession(ctx);
  return new Set(await departmentSubtreeIds(ctx.db, session.user.primaryDeptId));
}

/**
 * 成员可见范围（`/admin/members` 与快照必须**同一套**）：
 * self=仅本人；dept=主部门子树；all=不裁剪。
 */
async function memberScope(
  ctx: RequestContext,
  session: RequestSession,
  scope: 'all' | 'dept' | 'self',
): Promise<{ onlyUserId: string | null; deptIds: Set<string> | null }> {
  if (scope === 'self') return { onlyUserId: session.user.userId, deptIds: null };
  return {
    onlyUserId: null,
    deptIds: await visibleDeptIds(ctx, scope),
  };
}

/** 快照里的部门同样裁剪：self=本人所属部门；dept=子树；all=全量 */
async function snapshotDeptIds(
  ctx: RequestContext,
  session: RequestSession,
  scope: 'all' | 'dept' | 'self',
): Promise<Set<string> | null> {
  if (scope === 'all') return null;
  if (scope === 'dept') return visibleDeptIds(ctx, scope);
  const own = session.user.deptIds.length > 0 ? session.user.deptIds : [session.user.primaryDeptId];
  return new Set(own);
}

async function handleDepartments(ctx: RequestContext): Promise<{ status: number; body: unknown }> {
  const decision = await requireAccess(ctx, 'dept', 'read');
  const session = requireSession(ctx);
  const scope = await scopeOf(ctx.db, session, decision);
  return { status: 200, body: await buildDepartmentTree(ctx.db, await visibleDeptIds(ctx, scope)) };
}

async function handleMembers(ctx: RequestContext): Promise<{ status: number; body: unknown }> {
  const session = requireSession(ctx);
  const decision = await requireAccess(ctx, 'member', 'read');
  const query = parseWith(MemberQuerySchema, queryToObject(ctx.url), '成员查询');
  const scope = await scopeOf(ctx.db, session, decision);
  const visible = await memberScope(ctx, session, scope);
  const page = await queryMembers(ctx.db, {
    q: query.q,
    deptId: query.deptId,
    role: query.role,
    status: query.status,
    cursor: query.cursor,
    limit: query.limit,
    visibleDeptIds: visible.deptIds,
    onlyUserId: visible.onlyUserId,
  });
  return { status: 200, body: page };
}

async function handleSnapshot(ctx: RequestContext): Promise<{ status: number; body: unknown }> {
  const session = requireSession(ctx);
  // 目录结构按 dept 读权判定（组织名等元数据在 /me 已对本人可见）；
  // 成员明细另由 member:read 判定——ADM-DEPT 对 org 无权限，但本部门快照必须可读
  await requireAccess(ctx, 'dept', 'read');
  const org = await getOrg(ctx.db);
  if (!org) throw new HttpProblem('SERVICE_BUSY', '组织数据尚未同步');

  // 快照与 `/admin/members` 用同一套成员范围，避免「列表 1 人、快照 10 人」的越权
  const memberDecision = await requireAccess(ctx, 'member', 'read');
  const scope = await scopeOf(ctx.db, session, memberDecision);
  const visible = await memberScope(ctx, session, scope);
  const page = await queryMembers(ctx.db, {
    limit: 100,
    visibleDeptIds: visible.deptIds,
    onlyUserId: visible.onlyUserId,
  });
  const members = page.items;

  await recordAudit(ctx.db, ctx.traceId, {
    actorId: session.user.userId,
    actorName: session.user.name,
    actorRole: session.user.roles[0] ?? 'ANON',
    orgId: org.orgId,
    action: 'org.snapshot',
    actionLabel: '组织快照读取',
    targetType: 'org',
    targetId: org.orgId,
    targetLabel: org.name,
    result: 'allow',
    detail: `读取钉钉组织快照，成员 ${members.length} 人（范围 ${scope}）`,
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
      departments: await buildDepartmentTree(ctx.db, await snapshotDeptIds(ctx, session, scope)),
      members,
      syncedAt: org.syncedAt,
    },
  };
}

async function handlePackages(ctx: RequestContext): Promise<{ status: number; body: unknown }> {
  await requireAccess(ctx, 'package', 'read');
  const query = parseWith(PackageQuerySchema, queryToObject(ctx.url), '包查询');
  const all = await queryPackages(ctx.db, {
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

async function handleTemplates(ctx: RequestContext): Promise<{ status: number; body: unknown }> {
  await requireAccess(ctx, 'template', 'read');
  const query = parseWith(TemplateQuerySchema, queryToObject(ctx.url), '模板查询');
  return {
    status: 200,
    body: await queryTemplates(ctx.db, { q: query.q, category: query.category }),
  };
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
