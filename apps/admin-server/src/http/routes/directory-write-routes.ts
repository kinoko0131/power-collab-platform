/**
 * 人员目录与市场包的写端点（E6 缺陷修复：三页各 1 次真实读写）。
 *
 * 为什么是 POST：本服务路由与契约只支持 GET/POST（spec/45 内部 RPC 风格），
 * 「更新型」动作用 `/status`、`/roles`、`/disable` 子资源表达，不引入 PATCH。
 * 权限一律走 requireAccess（与读侧同一矩阵：member 写=approve 档，package 写=approve 档，
 * 即 ADM-DEPT 仅本部门子树可改人，ADM-SUPER 才能动包）；每个成功写入在同一请求内落审计；
 * 每个请求体过 Zod。5 条端点已全部登记进 packages/contracts 的 ADMIN_ENDPOINTS
 * （E6 收尾：契约注册后 id 不再置 null），路由启动校验（router.ts assertContractAlignment）
 * 会逐条核对 method/path 与契约一致。
 * 作者：Sam（@sam）
 */
import {
  AuditNoteCreateSchema,
  MemberCreateSchema,
  MemberRolesUpdateSchema,
  PackageCreateSchema,
  type AdminRole,
} from '@aster/contracts';
import {
  departmentSubtreeIds,
  getDepartment,
  getMemberRow,
  memberDeptIds,
  rolesOf,
  toMember,
} from '../../db/repository.js';
import { listPackages } from '../../db/catalog-repository.js';
import { execute, withTransaction } from '../../db/sql.js';
import { roleRank } from '../../domain/policy.js';
import { recordAudit, sessionActor } from '../audit-writer.js';
import { HttpProblem } from '../errors.js';
import { denyAccess, requireAccess, scopeOf } from '../guard.js';
import { parseWith } from '../query.js';
import type { HandlerResult, RequestContext, RequestSession, RouteDef } from '../types.js';

function sessionOf(ctx: RequestContext): RequestSession {
  if (!ctx.session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  return ctx.session;
}

function nowIso(): string {
  return new Date().toISOString();
}

function auditDetail(before: unknown, after: unknown): string {
  return JSON.stringify({ before, after });
}

/**
 * 写范围裁剪（member 写与读同源）：
 * dept 范围的审批者只能动「本部门子树」里的人/部门；self 不可能到达 approve。
 */
async function assertDeptWritable(
  ctx: RequestContext,
  session: RequestSession,
  deptIds: readonly string[],
  reason: string,
): Promise<void> {
  const subtree = new Set(await departmentSubtreeIds(ctx.db, session.user.primaryDeptId));
  if (!deptIds.some((deptId) => subtree.has(deptId))) {
    await denyAccess(ctx, 'member', 'approve', `${reason}：目标部门不在本人子树内`);
  }
}

async function createMemberHandler(ctx: RequestContext): Promise<HandlerResult> {
  const session = sessionOf(ctx);
  const decision = await requireAccess(ctx, 'member', 'approve');
  const input = parseWith(MemberCreateSchema, ctx.body, '新建成员');
  const scope = await scopeOf(ctx.db, session, decision);
  if (scope === 'dept') await assertDeptWritable(ctx, session, [input.deptId], '新建成员');
  if ((await getDepartment(ctx.db, input.deptId)) === null) {
    throw new HttpProblem('NOT_FOUND', `部门不存在：${input.deptId}`);
  }
  if ((await getMemberRow(ctx.db, input.userId)) !== null) {
    throw new HttpProblem('INVALID_REQUEST', '成员已存在，不能重复创建');
  }
  const now = nowIso();
  await withTransaction(ctx.db, async (client) => {
    await execute(
      client,
      `INSERT INTO member (user_id, person_id, org_id, name, title, primary_dept_id,
         status, joined_at, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8)`,
      [
        input.userId,
        input.userId,
        session.org.orgId,
        input.name,
        input.title ?? '',
        input.deptId,
        now,
        now,
      ],
    );
    await execute(
      client,
      'INSERT INTO member_dept (user_id, dept_id, is_primary) VALUES ($1, $2, 1)',
      [input.userId, input.deptId],
    );
  });
  const row = await getMemberRow(ctx.db, input.userId);
  if (row === null) throw new HttpProblem('SERVICE_BUSY', '成员写入后不可读，请重试');
  await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'member.create',
    actionLabel: '新建成员',
    targetType: 'member',
    targetId: input.userId,
    targetLabel: input.name,
    result: 'allow',
    detail: auditDetail(null, row),
  });
  return { status: 201, body: await toMember(ctx.db, row) };
}

/**
 * 角色绑定的原子替换：读旧值 → 删旧 bindings → 插新 bindings → 回写同步时间，
 * 四步必须在同一事务内，避免中途失败留下「半套角色」这种不可审计的中间态。
 * 返回变更前角色，供审计行记 before/after。
 */
async function replaceRoleBindings(
  ctx: RequestContext,
  session: RequestSession,
  userId: string,
  targets: readonly AdminRole[],
): Promise<string[]> {
  const before = await rolesOf(ctx.db, userId);
  const now = nowIso();
  await withTransaction(ctx.db, async (client) => {
    await execute(client, 'DELETE FROM role_binding WHERE user_id = $1', [userId]);
    for (const role of targets) {
      await execute(
        client,
        'INSERT INTO role_binding (user_id, role, org_id, granted_at) VALUES ($1, $2, $3, $4)',
        [userId, role, session.org.orgId, now],
      );
    }
    await execute(client, 'UPDATE member SET last_synced_at = $2 WHERE user_id = $1', [
      userId,
      now,
    ]);
  });
  return before;
}

async function assignRolesHandler(ctx: RequestContext): Promise<HandlerResult> {
  const session = sessionOf(ctx);
  const decision = await requireAccess(ctx, 'member', 'approve');
  const userId = ctx.params['userId'] ?? '';
  const input = parseWith(MemberRolesUpdateSchema, ctx.body, '成员角色调整');
  if (userId === session.user.userId) {
    await denyAccess(
      ctx,
      'member',
      'approve',
      '不能修改本人的后台角色（防自提权/自锁）',
      'SCOPE_DENIED',
    );
  }
  const row = await getMemberRow(ctx.db, userId);
  if (row === null) throw new HttpProblem('NOT_FOUND', `成员不存在：${userId}`);
  const scope = await scopeOf(ctx.db, session, decision);
  if (scope === 'dept') {
    await assertDeptWritable(ctx, session, await memberDeptIds(ctx.db, userId), '调整成员角色');
  }
  // 越级防护：不能授予「等级高于本人所持最高角色」的角色，与审批越级同一口径
  const actorRank = Math.max(...session.user.roles.map((role) => roleRank(role)));
  const targets = [...new Set(input.roles)];
  for (const role of targets) {
    if (roleRank(role) > actorRank) {
      await denyAccess(
        ctx,
        'member',
        'approve',
        `角色越级：不得授予高于本人等级的角色 ${role}`,
        'ROLE_ESCALATION_DENIED',
      );
    }
  }
  const before = await replaceRoleBindings(ctx, session, userId, targets);
  await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'member.roles.update',
    actionLabel: '调整成员角色',
    targetType: 'member',
    targetId: userId,
    targetLabel: row.name,
    result: 'allow',
    detail: `${input.reason}；${auditDetail(before, targets)}`,
  });
  const fresh = await getMemberRow(ctx.db, userId);
  if (fresh === null) throw new HttpProblem('SERVICE_BUSY', '角色调整结果不可读，请重试');
  return { status: 200, body: await toMember(ctx.db, fresh) };
}

async function createPackageHandler(ctx: RequestContext): Promise<HandlerResult> {
  const session = sessionOf(ctx);
  await requireAccess(ctx, 'package', 'approve');
  const input = parseWith(PackageCreateSchema, ctx.body, '上架市场包');
  if ((await listPackages(ctx.db)).some((item) => item.packageId === input.packageId)) {
    throw new HttpProblem('INVALID_REQUEST', '包 ID 已存在，不能重复上架');
  }
  const now = nowIso();
  await execute(
    ctx.db,
    `INSERT INTO package (package_id, type, display_name_zh, display_name_en, summary_zh, summary_en,
       latest_version, publisher_id, publisher_name, publisher_verified, classification, downloads,
       rating, updated_at, status, tags, compatible, category, signature_status, signature_key_id,
       visibility_scope, dept_ids, roles, source)
     VALUES ($1, $2, $3, NULL, $4, NULL, $5, $6, $7, 0, 'internal', 0, 0, $8, 'published', '[]', 1,
       $9, 'unsigned', 'key-pending', 'org', '[]', '[]', NULL)`,
    [
      input.packageId,
      input.type,
      input.displayNameZh,
      input.summaryZh,
      input.latestVersion,
      session.user.userId,
      session.user.name,
      now,
      input.category,
    ],
  );
  const created = (await listPackages(ctx.db)).find((item) => item.packageId === input.packageId);
  if (created === undefined) throw new HttpProblem('SERVICE_BUSY', '包写入后不可读，请重试');
  await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'market.package.create',
    actionLabel: '上架市场包',
    targetType: 'package',
    targetId: input.packageId,
    targetLabel: input.displayNameZh,
    result: 'allow',
    detail: auditDetail(null, created),
  });
  return { status: 201, body: created };
}

async function disablePackageHandler(ctx: RequestContext): Promise<HandlerResult> {
  const session = sessionOf(ctx);
  await requireAccess(ctx, 'package', 'approve');
  const packageId = ctx.params['packageId'] ?? '';
  const before = (await listPackages(ctx.db)).find((item) => item.packageId === packageId);
  if (before === undefined) throw new HttpProblem('NOT_FOUND', `市场包不存在：${packageId}`);
  await execute(
    ctx.db,
    `UPDATE package SET status = 'deprecated', updated_at = $2 WHERE package_id = $1`,
    [packageId, nowIso()],
  );
  const after = (await listPackages(ctx.db)).find((item) => item.packageId === packageId);
  await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'market.package.disable',
    actionLabel: '下架市场包',
    targetType: 'package',
    targetId: packageId,
    targetLabel: before.displayName['zh-CN'] ?? packageId,
    result: 'allow',
    detail: auditDetail(before.status, after?.status ?? 'deprecated'),
  });
  return { status: 200, body: after ?? { packageId, status: 'deprecated' } };
}

/**
 * 审计页的人工留痕写入（替代此前只在 DEV_MOCK_MODE 下的「篡改演示」按钮，AGENTS §13.3）。
 * 授权走 report:approve（审计资源的矩阵没有任何写档，人工补记属于「报表」高危动作，
 * 与导出同族）；写入复用同一条哈希链审计器，绝不改历史行。
 */
async function addAuditNoteHandler(ctx: RequestContext): Promise<HandlerResult> {
  const session = sessionOf(ctx);
  await requireAccess(ctx, 'report', 'approve');
  const input = parseWith(AuditNoteCreateSchema, ctx.body, '审计批注');
  const eventId = await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'audit.note',
    actionLabel: '记录审计批注',
    targetType: 'audit',
    targetId: ctx.traceId,
    targetLabel: '人工审计批注',
    result: 'allow',
    detail: input.note,
  });
  return { status: 200, body: { ok: true, eventId } };
}

export const directoryWriteRoutes: RouteDef[] = [
  {
    id: 'createMember',
    method: 'POST',
    path: '/admin/members',
    auth: true,
    handler: createMemberHandler,
  },
  {
    id: 'updateMemberRoles',
    method: 'POST',
    path: '/admin/members/{userId}/roles',
    auth: true,
    handler: assignRolesHandler,
  },
  {
    id: 'createPackage',
    method: 'POST',
    path: '/market/packages',
    auth: true,
    handler: createPackageHandler,
  },
  {
    id: 'disablePackage',
    method: 'POST',
    path: '/market/packages/{packageId}/disable',
    auth: true,
    handler: disablePackageHandler,
  },
  {
    id: 'addAuditNote',
    method: 'POST',
    path: '/admin/audit/notes',
    auth: true,
    handler: addAuditNoteHandler,
  },
];
