/**
 * 认证与路由守卫。
 * Mock 登录仅在「非生产构建 + VITE_ADMIN_MOCK_AUTH=1」时可用；生产构建中该分支为常量 false，
 * 构建产物不含绕过路径。无会话访问受保护路由一律跳转登录并写入审计。
 * 作者：Sam（@sam）
 */
import type { Session } from '../api/types';

/** P0 治理路由：无会话时全部必须跳登录 */
export const PROTECTED_ROUTES = [
  '/workbench',
  '/members',
  '/entitlements',
  '/matrix',
  '/plugins',
  '/skills',
  '/templates',
  '/audit',
] as const;

export const LOGIN_ROUTE = '/login';

export interface GuardDecision {
  allowed: boolean;
  /** 需要跳转时为目标路由；允许访问时为 null */
  redirectTo: string | null;
  /** 是否必须写一条未认证访问审计 */
  audit: boolean;
}

export function isProtectedRoute(route: string): boolean {
  return (PROTECTED_ROUTES as readonly string[]).includes(route);
}

/** 纯函数：便于对 8 条路由逐一做未认证访问用例 */
export function guardRoute(route: string, hasSession: boolean): GuardDecision {
  if (hasSession) return { allowed: true, redirectTo: null, audit: false };
  if (isProtectedRoute(route)) {
    return { allowed: false, redirectTo: LOGIN_ROUTE, audit: true };
  }
  return { allowed: true, redirectTo: null, audit: false };
}

interface MockAuthEnv {
  DEV: boolean;
  VITE_ADMIN_MOCK_AUTH?: string;
}

/** 显式开关 + 非生产构建，二者缺一不可 */
export function isMockAuthEnabled(env: MockAuthEnv): boolean {
  return env.DEV === true && env.VITE_ADMIN_MOCK_AUTH === '1';
}

/**
 * 构建期常量：Vite 在生产构建把 import.meta.env.DEV 静态替换为 false，
 * 因此该表达式恒为 false，Rollup 可删除 Mock 登录分支，产物中无绕过路径。
 */
export const MOCK_AUTH_ENABLED: boolean =
  import.meta.env.DEV && import.meta.env.VITE_ADMIN_MOCK_AUTH === '1';

export type AuthenticatedHandler = (session: Session) => void;
