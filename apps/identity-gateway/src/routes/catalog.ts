/**
 * 组织全量同步与市场内容下发。
 *
 * 两个接口都要求有效 access token；市场内容按调用者身份与当前许可过滤，
 * 无许可条目不会出现在响应里。
 *
 * 作者：Sam（@sam）
 */
import { authenticate, sendJson } from '../http.js';
import type { RouteHandler } from '../http.js';
import { loadOrgSnapshot, listMarketItems } from '../org.js';

export const orgSyncHandler: RouteHandler = async (ctx, req, res) => {
  const session = await authenticate(ctx, req);
  const snapshot = await loadOrgSnapshot(ctx.pool, session.orgId, session.userId);
  sendJson(res, 200, {
    ...snapshot,
    requester: session.userId,
    serverTime: ctx.clock.now().toISOString(),
  });
};

function marketHandler(kind: 'plugin' | 'skill'): RouteHandler {
  return async (ctx, req, res) => {
    const session = await authenticate(ctx, req);
    const market = await listMarketItems(ctx.pool, kind, session.orgId, session.userId);
    sendJson(res, 200, {
      kind,
      total: market.items.length,
      items: market.items,
      entitlements: market.entitlements,
      requester: session.userId,
    });
  };
}

export const marketPluginsHandler = marketHandler('plugin');
export const marketSkillsHandler = marketHandler('skill');
