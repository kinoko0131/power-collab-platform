/**
 * 桌面端市场审计上报（M1）。
 *
 * 桌面端主进程在安装/调用/文件快照完成后，带当前 access token 上报到这里；
 * 后台不信任请求体里的身份字段，而是**向身份网关复核 token**，取回真实用户与组织后再落链。
 * 这样 actor_id/org_id 来自网关会话（如 u-1001），而不是脚本或前端自报。
 *
 * 作者：Sam（@sam）
 */
import { MarketAuditEventWriteSchema } from '@aster/contracts';
import type { MarketAuditActor } from './audit-routes.js';
import { recordMarketAuditEvent } from './audit-routes.js';
import { HttpProblem } from '../errors.js';
import { parseWith } from '../query.js';
import type { HandlerResult, RequestContext, RouteDef } from '../types.js';

interface GatewaySessionBody {
  readonly user?: { readonly userId?: unknown; readonly displayName?: unknown };
  readonly roles?: unknown;
  readonly orgId?: unknown;
}

/** Authorization 头只接受单个 Bearer 值；数组/其他形态一律视为缺失 */
function bearerOf(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() || null;
}

/** 向网关 `/auth/session` 复核 token；网关返回的身份字段才是落链依据 */
async function resolveActor(ctx: RequestContext): Promise<MarketAuditActor> {
  const base = ctx.config.idpBaseUrl;
  if (base === undefined) {
    throw new HttpProblem('SERVICE_BUSY', '未配置身份网关地址，无法复核桌面端会话');
  }
  const token = bearerOf(ctx.req.headers.authorization);
  if (token === null) {
    throw new HttpProblem('UNAUTHENTICATED', '缺少 Bearer access token');
  }

  let response: Response;
  try {
    response = await fetch(`${base}/auth/session`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new HttpProblem('SERVICE_BUSY', '身份网关不可达，审计未落库');
  }
  // 网关对无效/过期/已吊销令牌统一返回 401，这里不区分，避免泄露令牌状态
  if (response.status !== 200) {
    throw new HttpProblem('UNAUTHENTICATED', 'access token 无效或已过期');
  }

  let body: GatewaySessionBody;
  try {
    body = (await response.json()) as GatewaySessionBody;
  } catch {
    throw new HttpProblem('SERVICE_BUSY', '身份网关响应不是合法 JSON');
  }
  const userId = body.user?.userId;
  const orgId = body.orgId;
  if (typeof userId !== 'string' || userId === '' || typeof orgId !== 'string' || orgId === '') {
    throw new HttpProblem('UNAUTHENTICATED', '身份网关未返回可用的用户或组织');
  }
  const displayName = body.user?.displayName;
  const roles = Array.isArray(body.roles)
    ? body.roles.filter((role): role is string => typeof role === 'string' && role !== '')
    : [];
  return {
    actorId: userId,
    actorName: typeof displayName === 'string' && displayName !== '' ? displayName : userId,
    actorRole: roles[0] ?? 'USER',
    orgId,
  };
}

async function handleMarketAuditWrite(ctx: RequestContext): Promise<HandlerResult> {
  const input = parseWith(MarketAuditEventWriteSchema, ctx.body, '市场审计上报');
  const actor = await resolveActor(ctx);
  await recordMarketAuditEvent(ctx.db, ctx.traceId, input, actor);
  return { status: 200, body: { ok: true } };
}

export const marketAuditRoutes: RouteDef[] = [
  {
    id: 'marketAuditWrite',
    method: 'POST',
    path: '/market/audit/events',
    // 该端点不走后台 Cookie 会话：桌面端持网关 access token，由 handler 内部复核
    auth: false,
    handler: handleMarketAuditWrite,
  },
];
