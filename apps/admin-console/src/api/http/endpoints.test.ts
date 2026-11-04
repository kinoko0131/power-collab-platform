/**
 * 端点路径与契约的一致性守卫。
 * 为什么放在测试而非产物：契约包依赖 zod，进 React 产物会多带一份校验库。
 * 这里把前端实际使用的每条路径与方法，逐条对照 ADMIN_ENDPOINTS 断言，
 * 任何一方改动而另一方未同步都会让用例失败——从而杜绝「契约外偷偷调用」。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_ENDPOINTS } from '@aster/contracts';
import {
  ADMIN_PATHS,
  DECISION_PATH_TEMPLATE,
  MEMBER_ROLES_PATH_TEMPLATE,
  PACKAGE_DISABLE_PATH_TEMPLATE,
  UPDATE_CHANNEL_PATH_TEMPLATE,
  YANK_RELEASE_PATH_TEMPLATE,
  decisionPath,
  updateChannelPath,
  yankReleasePath,
} from './endpoints';

const USED = [
  { id: 'session', method: 'GET', path: ADMIN_PATHS.session },
  { id: 'entitlementRequests', method: 'GET', path: ADMIN_PATHS.entitlementRequests },
  { id: 'entitlementGrants', method: 'GET', path: ADMIN_PATHS.entitlementGrants },
  { id: 'decideEntitlement', method: 'POST', path: DECISION_PATH_TEMPLATE },
  { id: 'auditList', method: 'GET', path: ADMIN_PATHS.auditList },
  { id: 'auditExport', method: 'GET', path: ADMIN_PATHS.auditExport },
  { id: 'auditEventWrite', method: 'POST', path: ADMIN_PATHS.auditEventWrite },
  { id: 'dingtalkSnapshot', method: 'GET', path: ADMIN_PATHS.dingtalkSnapshot },
  { id: 'departments', method: 'GET', path: ADMIN_PATHS.departments },
  { id: 'members', method: 'GET', path: ADMIN_PATHS.members },
  { id: 'packages', method: 'GET', path: ADMIN_PATHS.packages },
  { id: 'templates', method: 'GET', path: ADMIN_PATHS.templates },
  { id: 'updateChannels', method: 'GET', path: ADMIN_PATHS.updateChannels },
  { id: 'createUpdateChannel', method: 'POST', path: ADMIN_PATHS.updateChannels },
  { id: 'updateUpdateChannel', method: 'POST', path: UPDATE_CHANNEL_PATH_TEMPLATE },
  { id: 'updateReleases', method: 'GET', path: ADMIN_PATHS.updateReleases },
  { id: 'publishUpdateRelease', method: 'POST', path: ADMIN_PATHS.updateReleases },
  { id: 'yankUpdateRelease', method: 'POST', path: YANK_RELEASE_PATH_TEMPLATE },
  { id: 'createMember', method: 'POST', path: ADMIN_PATHS.members },
  { id: 'updateMemberRoles', method: 'POST', path: MEMBER_ROLES_PATH_TEMPLATE },
  { id: 'createPackage', method: 'POST', path: ADMIN_PATHS.packages },
  { id: 'disablePackage', method: 'POST', path: PACKAGE_DISABLE_PATH_TEMPLATE },
  { id: 'addAuditNote', method: 'POST', path: ADMIN_PATHS.auditNote },
] as const;

describe('前端端点与契约一致性', () => {
  it('每条前端路径都能在 ADMIN_ENDPOINTS 找到同 id、同 method、同 path 的条目', () => {
    for (const used of USED) {
      const contract = ADMIN_ENDPOINTS.find((endpoint) => endpoint.id === used.id);
      expect(contract, `契约缺少端点：${used.id}`).toBeDefined();
      expect(contract?.method).toBe(used.method);
      expect(contract?.path).toBe(used.path);
    }
  });

  it('契约端点共 25 条，前端未使用的是数据面写入与桌面客户端清单端点', () => {
    expect(ADMIN_ENDPOINTS).toHaveLength(25);
    // 逐条列出前端未使用的端点名，避免以后只改数字而漏掉新增端点
    const unused = ADMIN_ENDPOINTS.filter(
      (endpoint) => !USED.some((used) => used.id === endpoint.id),
    );
    expect(unused.map((endpoint) => `${endpoint.id} ${endpoint.method} ${endpoint.path}`)).toEqual([
      'marketAuditWrite POST /market/audit/events',
      'updateManifest GET /updates/{platform}/{arch}/{channel}/manifest.json',
    ]);
  });

  it('路径参数按契约模板编码，含斜杠的 id 不会破坏路由', () => {
    expect(decisionPath('REQ/01')).toBe('/admin/entitlements/REQ%2F01/decision');
    expect(updateChannelPath('chan/01')).toBe('/admin/updates/channels/chan%2F01');
    expect(yankReleasePath('rel/01')).toBe('/admin/updates/releases/rel%2F01/yank');
  });
});
