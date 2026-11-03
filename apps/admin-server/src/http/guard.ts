/**
 * 授权守卫：每个需要权限的路由都必须经过这里，没有第二条放行路径。
 * 判定顺序是「许可 deny 一票否决 → 角色矩阵」：先看有没有被显式拉黑，再看角色够不够。
 * 拒绝一律写审计，并返回 403 + 明确错误码，且**不出参任何业务数据**。
 * 作者：Sam（@sam）
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AdminErrorCode } from '@aster/contracts';
import type {
  AccessDecision,
  AdminResource,
  AdminActionName,
  DataScope,
} from '../domain/policy.js';
import { authorize, licenseDeniedFor } from '../domain/policy.js';
import { departmentSubtreeIds } from '../db/repository.js';
import { recordAudit, sessionActor } from './audit-writer.js';
import { HttpProblem } from './errors.js';
import type { RequestContext, RequestSession } from './types.js';

function requireSession(ctx: RequestContext): RequestSession {
  if (!ctx.session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  return ctx.session;
}

/** 供路由在「已通过角色校验，但业务前置条件不满足」时复用：审计 + 抛出，绝不返回数据 */
export function denyAccess(
  ctx: RequestContext,
  resource: AdminResource,
  action: AdminActionName,
  detail: string,
  code: AdminErrorCode = 'SCOPE_DENIED',
): never {
  const session = requireSession(ctx);
  recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'authz.reject',
    actionLabel: '授权拒绝',
    targetType: 'endpoint',
    targetId: ctx.url.pathname,
    targetLabel: `${resource}:${action}`,
    result: 'deny',
    detail,
  });
  throw new HttpProblem(code, detail);
}

/**
 * 服务端权威授权。命中 deny 许可时直接拒绝（不是返回空列表）：
 * 「没有数据」与「无权访问」必须是两种可区分的响应。
 */
export function requireAccess(
  ctx: RequestContext,
  resource: AdminResource,
  action: AdminActionName,
): AccessDecision {
  const session = requireSession(ctx);
  const roles = session.user.roles;

  const deniedLicense = licenseDeniedFor(session.licenses, resource);
  if (deniedLicense) {
    denyAccess(
      ctx,
      resource,
      action,
      `许可被显式拒绝（effect=deny，资源 ${resource}）：${deniedLicense.reason ?? deniedLicense.label}`,
    );
  }

  const decision = authorize(roles, resource, action);
  if (!decision.allowed) {
    denyAccess(
      ctx,
      resource,
      action,
      `角色不足：持有 ${roles.join(',') || '(无)'}，动作 ${action} 在资源 ${resource} 上不被允许`,
    );
  }
  return decision;
}

/**
 * 数据范围：all=全量；dept=本部门子树；self=仅本人（返回空集合表示按用户过滤）。
 */
export function scopeOf(
  db: DatabaseSync,
  session: RequestSession,
  decision: AccessDecision,
): DataScope {
  if (decision.scope === 'dept') {
    const subtree = departmentSubtreeIds(db, session.user.primaryDeptId);
    if (subtree.length === 0) return 'self';
  }
  return decision.scope;
}

export function visibleDeptIds(
  db: DatabaseSync,
  session: RequestSession,
  decision: AccessDecision,
): Set<string> | null {
  if (decision.scope !== 'dept') return null;
  return new Set(departmentSubtreeIds(db, session.user.primaryDeptId));
}
