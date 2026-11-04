/**
 * 路由表与契约对齐校验。
 * 启动即校验：任何一条契约端点在服务端缺失、或 method/path 与契约不同，进程直接起不来。
 * 这是「路径与方法逐字一致」的机器保证，而不是文档承诺。
 * 作者：Sam（@sam）
 */
import { ADMIN_ENDPOINTS } from '@aster/contracts';
import { auditRoutes } from './routes/audit-routes.js';
import { authRoutes } from './routes/auth-routes.js';
import { directoryRoutes } from './routes/directory-routes.js';
import { directoryWriteRoutes } from './routes/directory-write-routes.js';
import { entitlementRoutes } from './routes/entitlement-routes.js';
import { marketAuditRoutes } from './routes/market-audit-routes.js';
import { sessionRoutes } from './routes/session-routes.js';
import { updateRoutes } from './routes/update-routes.js';
import type { RouteDef } from './types.js';

/** 契约路径的公共前缀，与前端 DEFAULT_BASE_URL 的 `/api/v1` 一致 */
export const API_PREFIX = '/api/v1';

export function buildRoutes(): RouteDef[] {
  return [
    ...sessionRoutes,
    ...entitlementRoutes,
    ...auditRoutes,
    ...marketAuditRoutes,
    ...directoryRoutes,
    ...directoryWriteRoutes,
    ...authRoutes,
    ...updateRoutes,
  ];
}

export function assertContractAlignment(routes: readonly RouteDef[]): void {
  for (const route of routes) {
    if (route.id === null) continue;
    const contract = ADMIN_ENDPOINTS.find((endpoint) => endpoint.id === route.id);
    if (!contract) throw new Error(`服务端路由 ${route.id} 在契约中不存在`);
    if (contract.method !== route.method || contract.path !== route.path) {
      throw new Error(
        `路由与契约不一致：${route.id} 服务端 ${route.method} ${route.path}，契约 ${contract.method} ${contract.path}`,
      );
    }
  }
  for (const endpoint of ADMIN_ENDPOINTS) {
    if (!routes.some((route) => route.id === endpoint.id)) {
      throw new Error(
        `契约端点 ${endpoint.id}（${endpoint.method} ${endpoint.path}）在服务端未实现`,
      );
    }
  }
}

export interface RouteMatch {
  readonly route: RouteDef;
  readonly params: Record<string, string>;
}

function segmentsOf(path: string): string[] {
  return path.split('/').filter((part) => part.length > 0);
}

/** 精确匹配 + `{param}` 占位符；不做前缀/通配匹配，避免出现契约外可达路径 */
export function matchRoute(
  routes: readonly RouteDef[],
  method: string,
  path: string,
): RouteMatch | 'method-mismatch' | null {
  const wanted = segmentsOf(path);
  let methodMatched = false;
  for (const route of routes) {
    const pattern = segmentsOf(route.path);
    if (pattern.length !== wanted.length) continue;
    const params: Record<string, string> = {};
    const matched = pattern.every((part, index) => {
      const actual = wanted[index] ?? '';
      if (part.startsWith('{') && part.endsWith('}')) {
        params[part.slice(1, -1)] = decodeURIComponent(actual);
        return actual.length > 0;
      }
      return part === actual;
    });
    if (!matched) continue;
    methodMatched = true;
    if (route.method === method) return { route, params };
  }
  return methodMatched ? 'method-mismatch' : null;
}
