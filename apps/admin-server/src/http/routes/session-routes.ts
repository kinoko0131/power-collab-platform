/**
 * 会话端点 `GET /me`。
 * 返回的 user/org/licenses 全部来自数据库；前端不再自己拼身份。
 * 作者：Sam（@sam）
 */
import { HttpProblem } from '../errors.js';
import { loadMemberSession } from '../session.js';
import type { HandlerResult, RequestContext, RouteDef } from '../types.js';

/** Authorization 头只接受单个 Bearer 值；数组/其他形态一律视为缺失 */
function bearerOf(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() || null;
}

/**
 * 桌面端不带后台 Cookie，只持身份网关 access token。
 * 这里向网关复核 token 后取 userId，再复用后台同一套成员/许可读取。
 */
async function resolveBearerUserId(ctx: RequestContext): Promise<string> {
  const token = bearerOf(ctx.req.headers.authorization);
  // 没有 Bearer 就是未登录：先 401，避免把畸形 Cookie 误报成 5xx
  if (token === null) throw new HttpProblem('UNAUTHENTICATED', '缺少 Bearer access token');
  const base = ctx.config.idpBaseUrl;
  if (base === undefined) {
    throw new HttpProblem('SERVICE_BUSY', '未配置身份网关地址，无法复核桌面端会话');
  }

  let response: Response;
  try {
    response = await fetch(`${base}/auth/session`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new HttpProblem('SERVICE_BUSY', '身份网关不可达');
  }
  if (response.status !== 200) {
    throw new HttpProblem('UNAUTHENTICATED', 'access token 无效或已过期');
  }
  let body: { readonly user?: { readonly userId?: unknown } };
  try {
    body = (await response.json()) as { readonly user?: { readonly userId?: unknown } };
  } catch {
    throw new HttpProblem('SERVICE_BUSY', '身份网关响应不是合法 JSON');
  }
  const userId = body.user?.userId;
  if (typeof userId !== 'string' || userId === '') {
    throw new HttpProblem('UNAUTHENTICATED', '身份网关未返回可用用户');
  }
  return userId;
}

async function handleSession(ctx: RequestContext): Promise<HandlerResult> {
  // 本端点的授权客体就是「本人会话」：只要能取到会话即可读，
  // 不需要任何资源角色——否则无角色的普通用户连页面都进不去。
  const session =
    ctx.session ??
    (await (async () => {
      const userId = await resolveBearerUserId(ctx);
      return loadMemberSession(ctx.db, userId, '', new Date().toISOString());
    })());
  if (!session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  return {
    status: 200,
    body: {
      user: session.user,
      org: session.org,
      licenses: session.licenses,
      loginAt: session.loginAt,
    },
  };
}

export const sessionRoutes: RouteDef[] = [
  // auth:false：Cookie 会话与桌面端 Bearer 都允许；无凭证时 handler 内统一 401
  { id: 'session', method: 'GET', path: '/me', auth: false, handler: handleSession },
];
