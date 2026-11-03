/**
 * 端点路径与契约的一致性守卫。
 * 为什么放在测试而非产物：契约包依赖 zod，进 React 产物会多带一份校验库。
 * 这里把前端实际使用的每条路径与方法，逐条对照 ADMIN_ENDPOINTS 断言，
 * 任何一方改动而另一方未同步都会让用例失败——从而杜绝「契约外偷偷调用」。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_ENDPOINTS } from '@aster/contracts';
import { ADMIN_PATHS, DECISION_PATH_TEMPLATE, decisionPath } from './endpoints';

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

  it('契约端点共 13 条，前端未使用的只有数据面写入端点 POST /market/audit/events', () => {
    expect(ADMIN_ENDPOINTS).toHaveLength(13);
    // 逐条列出前端未使用的端点名，避免以后只改数字而漏掉新增端点
    const unused = ADMIN_ENDPOINTS.filter(
      (endpoint) => !USED.some((used) => used.id === endpoint.id),
    );
    expect(unused.map((endpoint) => `${endpoint.id} ${endpoint.method} ${endpoint.path}`)).toEqual([
      'marketAuditWrite POST /market/audit/events',
    ]);
  });

  it('路径参数按契约模板编码，含斜杠的 id 不会破坏路由', () => {
    expect(decisionPath('REQ/01')).toBe('/admin/entitlements/REQ%2F01/decision');
  });
});
