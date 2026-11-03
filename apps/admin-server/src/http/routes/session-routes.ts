/**
 * 会话端点 `GET /me`。
 * 返回的 user/org/licenses 全部来自数据库；前端不再自己拼身份。
 * 作者：Sam（@sam）
 */
import { HttpProblem } from '../errors.js';
import type { HandlerResult, RequestContext, RouteDef } from '../types.js';

async function handleSession(ctx: RequestContext): Promise<HandlerResult> {
  // 本端点的授权客体就是「本人会话」：只要能取到会话即可读，
  // 不需要任何资源角色——否则无角色的普通用户连页面都进不去。
  const session = ctx.session;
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
  { id: 'session', method: 'GET', path: '/me', auth: true, handler: handleSession },
];
