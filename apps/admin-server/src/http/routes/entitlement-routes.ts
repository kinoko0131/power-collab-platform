/**
 * 许可申请 / 生效实例 / 审批决策。
 * 审批的六道前置全部在服务端：角色、许可 deny、自报身份一致性、自审冲突、角色越级、部门范围。
 * 任何一道不过都直接 403 且不返回数据，并把拒绝原因写进审计链。
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import {
  EntitlementDecisionRequestSchema,
  EntitlementDecisionResponseSchema,
  EntitlementGrantSchema,
  EntitlementRequestsQuerySchema,
} from '@aster/contracts';
import {
  applyDecision,
  getRequest,
  listGrants,
  listRequests,
  toGrant,
  toRequest,
  type NewGrant,
  type RequestRow,
} from '../../db/entitlement-repository.js';
import { departmentSubtreeIds } from '../../db/repository.js';
import { roleRank, type DataScope } from '../../domain/policy.js';
import { recordAudit } from '../audit-writer.js';
import { HttpProblem } from '../errors.js';
import { denyAccess, requireAccess, scopeOf } from '../guard.js';
import { parseWith, queryToObject } from '../query.js';
import type { HandlerResult, RequestContext, RouteDef } from '../types.js';

async function assertActorIsSession(
  ctx: RequestContext,
  actorId: string,
  actorName: string,
): Promise<void> {
  const session = ctx.session;
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  // 契约要求请求体带 actorId/actorName，但只用于「比对」：不一致说明客户端试图冒充
  if (actorId !== session.user.userId || actorName !== session.user.name) {
    await denyAccess(
      ctx,
      'entitlement',
      'approve',
      `请求体声明的审批人与会话身份不一致（${actorId} vs ${session.user.userId}）`,
    );
  }
}

async function assertCanDecide(
  ctx: RequestContext,
  row: RequestRow,
  scope: DataScope,
): Promise<void> {
  const session = ctx.session;
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  if (row.status !== 'pending') {
    throw new HttpProblem(
      'INVALID_REQUEST',
      `申请 ${row.requestId} 已是 ${row.status} 状态，不能重复审批`,
    );
  }
  if (row.applicantUserId === session.user.userId) {
    // 自审冲突：契约有独立错误码，不能降级成普通 403
    await denyAccess(
      ctx,
      'entitlement',
      'approve',
      `自审冲突：申请人是审批人本人（${row.requestId}）`,
      'APPROVAL_SELF_DENIED',
    );
  }
  const myRank = Math.max(...session.user.roles.map((role) => roleRank(role)), 0);
  if (roleRank(row.requiredRole) > myRank) {
    await denyAccess(
      ctx,
      'entitlement',
      'approve',
      `角色越级：该申请需要 ${row.requiredRole}，当前最高角色等级不足以审批`,
      'ROLE_ESCALATION_DENIED',
    );
  }
  if (scope === 'dept') {
    const subtree = new Set(await departmentSubtreeIds(ctx.db, session.user.primaryDeptId));
    if (!subtree.has(row.applicantDeptId)) {
      await denyAccess(
        ctx,
        'entitlement',
        'approve',
        `超出部门范围：申请部门 ${row.applicantDeptId} 不在本部门子树内`,
      );
    }
  }
}

async function decide(ctx: RequestContext, requestId: string): Promise<HandlerResult> {
  const rawBody = (ctx.body ?? {}) as Record<string, unknown>;
  const reason = typeof rawBody['reason'] === 'string' ? rawBody['reason'].trim() : '';
  if (reason.length < 5) throw new HttpProblem('REASON_REQUIRED', '审批理由至少 5 个字');

  const input = parseWith(EntitlementDecisionRequestSchema, rawBody, '决策请求');
  if (input.requestId !== requestId) {
    throw new HttpProblem(
      'INVALID_REQUEST',
      `请求体 requestId（${input.requestId}）与路径参数（${requestId}）不一致`,
    );
  }

  const decision = await requireAccess(ctx, 'entitlement', 'approve');
  const session = ctx.session;
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  const row = await getRequest(ctx.db, requestId);
  if (!row) throw new HttpProblem('NOT_FOUND', `申请不存在：${requestId}`);

  await assertActorIsSession(ctx, input.actorId, input.actorName);
  await assertCanDecide(ctx, row, await scopeOf(ctx.db, session, decision));

  const now = new Date();
  const effectiveAt = now.toISOString();
  const status = input.decision === 'allow' ? 'approved' : 'denied';
  // 入库 DTO 与响应 DTO 是两个形状：NewGrant 用顶层 orgId/deptIds，
  // 契约回执要求 effect='allow' + 嵌套 scope（与 listGrants 的 toGrant 同形）。
  // 此前把入库 DTO 直接当回执发出，批准响应会被自身 schema 拒绝（ADR-033）。
  const newGrant: NewGrant | null =
    input.decision === 'allow'
      ? {
          grantId: `grant_${randomUUID()}`,
          requestId,
          userId: row.applicantUserId,
          userName: row.applicantName,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          resourceLabel: row.resourceLabel,
          orgId: session.org.orgId,
          deptIds: [row.applicantDeptId],
          grantedAt: effectiveAt,
          expiresAt: new Date(now.getTime() + 180 * 24 * 3600 * 1000).toISOString(),
          grantedBy: session.user.userId,
        }
      : null;
  // 确定性部分在业务提交前就过一遍契约：宁可拒绝本次决策，也不能「已落库却发不出合法回执」。
  const responseGrant =
    newGrant === null
      ? null
      : EntitlementGrantSchema.parse({
          grantId: newGrant.grantId,
          requestId: newGrant.requestId,
          userId: newGrant.userId,
          userName: newGrant.userName,
          resourceType: newGrant.resourceType,
          resourceId: newGrant.resourceId,
          resourceLabel: newGrant.resourceLabel,
          effect: 'allow',
          scope: { orgId: newGrant.orgId, deptIds: [...newGrant.deptIds] },
          grantedAt: newGrant.grantedAt,
          expiresAt: newGrant.expiresAt,
          grantedBy: newGrant.grantedBy,
        });
  // 仅批准时落用户级 allow 许可：/me 读取的是 license 而不是 grant
  const license =
    input.decision === 'allow'
      ? {
          licenseId: `lic-${requestId}`,
          userId: row.applicantUserId,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          label: row.resourceLabel,
          reason: `审批通过：${reason}`,
        }
      : null;

  await applyDecision(ctx.db, requestId, status, newGrant, license);

  const auditEventId = await recordAudit(ctx.db, ctx.traceId, {
    actorId: session.user.userId,
    actorName: session.user.name,
    actorRole: session.user.roles[0] ?? 'ANON',
    orgId: session.org.orgId,
    action: 'entitlement.decide',
    actionLabel: '许可审批',
    targetType: 'entitlement_request',
    targetId: requestId,
    targetLabel: row.resourceLabel,
    result: input.decision,
    detail: `${input.decision === 'allow' ? '批准' : '拒绝'}：${reason}${license ? `；许可 ${license.licenseId} allow` : ''}`,
  });

  // 完整回执（含 status ⇔ grant 关联）经唯一契约校验后才发出：
  // 非法形状宁可让本次请求失败，也不能让前端把违约成功体当作「审批已生效」（ADR-033）。
  const body = EntitlementDecisionResponseSchema.parse({
    requestId,
    status,
    effectiveAt,
    auditEventId,
    grant: responseGrant,
  });
  return { status: 200, body };
}

async function scopeFilter(
  ctx: RequestContext,
  decision: Awaited<ReturnType<typeof requireAccess>>,
): Promise<{
  visible: Set<string> | null;
  onlyUserId: string | null;
}> {
  const session = ctx.session;
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  const scope = await scopeOf(ctx.db, session, decision);
  if (scope === 'all') return { visible: null, onlyUserId: null };
  if (scope === 'dept') {
    return {
      visible: new Set(await departmentSubtreeIds(ctx.db, session.user.primaryDeptId)),
      onlyUserId: null,
    };
  }
  return { visible: null, onlyUserId: session.user.userId };
}

async function listRequestsHandler(ctx: RequestContext): Promise<HandlerResult> {
  const decision = await requireAccess(ctx, 'entitlement', 'read');
  const query = parseWith(EntitlementRequestsQuerySchema, queryToObject(ctx.url), '申请查询');
  const { visible, onlyUserId } = await scopeFilter(ctx, decision);
  const rows = (await listRequests(ctx.db)).filter((row) => {
    if (onlyUserId !== null) return row.applicantUserId === onlyUserId;
    if (visible !== null) return visible.has(row.applicantDeptId);
    return true;
  });
  const items = rows
    .map(toRequest)
    .filter((item) => (query.status === undefined ? true : item.status === query.status));
  return { status: 200, body: items };
}

async function listGrantsHandler(ctx: RequestContext): Promise<HandlerResult> {
  const decision = await requireAccess(ctx, 'entitlement', 'read');
  const { visible, onlyUserId } = await scopeFilter(ctx, decision);
  const rows = (await listGrants(ctx.db)).filter((row) => {
    if (onlyUserId !== null) return row.userId === onlyUserId;
    if (visible !== null) return [...visible].some((deptId) => row.deptIdsJson.includes(deptId));
    return true;
  });
  return { status: 200, body: rows.map(toGrant) };
}

export const entitlementRoutes: RouteDef[] = [
  {
    id: 'entitlementRequests',
    method: 'GET',
    path: '/admin/entitlements/requests',
    auth: true,
    handler: listRequestsHandler,
  },
  {
    id: 'entitlementGrants',
    method: 'GET',
    path: '/admin/entitlements/grants',
    auth: true,
    handler: listGrantsHandler,
  },
  {
    id: 'decideEntitlement',
    method: 'POST',
    path: '/admin/entitlements/{requestId}/decision',
    auth: true,
    handler: (ctx) => decide(ctx, ctx.params['requestId'] ?? ''),
  },
];
