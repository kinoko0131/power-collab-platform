/**
 * 路由守卫与 Mock 登录开关用例：8 条受保护路由未认证必须跳登录并留审计。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  LOGIN_ROUTE,
  MOCK_AUTH_ENABLED,
  PROTECTED_ROUTES,
  guardRoute,
  isMockAuthEnabled,
} from './guard';
import { MockAdminApi } from '../api/mock/mockApi';

describe('未认证路由守卫', () => {
  it.each([...PROTECTED_ROUTES])('无会话访问 %s 跳转登录并要求审计', (route) => {
    const decision = guardRoute(route, false);
    expect(decision.allowed).toBe(false);
    expect(decision.redirectTo).toBe(LOGIN_ROUTE);
    expect(decision.audit).toBe(true);
  });

  it('有会话时受保护路由放行', () => {
    for (const route of PROTECTED_ROUTES) {
      expect(guardRoute(route, true)).toEqual({ allowed: true, redirectTo: null, audit: false });
    }
  });

  it('登录页在无会话时允许访问，不重复写审计', () => {
    expect(guardRoute(LOGIN_ROUTE, false)).toEqual({
      allowed: true,
      redirectTo: null,
      audit: false,
    });
  });
});

describe('未认证审计留痕', () => {
  it('logAuthEvent 写入 auth.guard 且链仍有效', async () => {
    const api = new MockAdminApi();
    const before = (await api.listAudit({ limit: 100 })).items.length;
    await api.logAuthEvent({ route: '/audit', at: '2026-11-03T10:00:00+08:00' });
    const page = await api.listAudit({ limit: 100 });
    expect(page.items.length).toBe(before + 1);
    const latest = page.items[0];
    expect(latest?.action).toBe('auth.guard');
    expect(latest?.result).toBe('deny');
    expect(latest?.actor.role).toBe('ANON');
    expect(latest?.targetId).toBe('/audit');
    expect(page.chainValid).toBe(true);
  });
});

describe('Mock 登录开关', () => {
  it('生产构建即使配置开关也不启用', () => {
    expect(isMockAuthEnabled({ DEV: false, VITE_ADMIN_MOCK_AUTH: '1' })).toBe(false);
  });

  it('非生产构建但未显式开启时禁用', () => {
    expect(isMockAuthEnabled({ DEV: true })).toBe(false);
    expect(isMockAuthEnabled({ DEV: true, VITE_ADMIN_MOCK_AUTH: '0' })).toBe(false);
  });

  it('非生产构建 + 显式开启才启用', () => {
    expect(isMockAuthEnabled({ DEV: true, VITE_ADMIN_MOCK_AUTH: '1' })).toBe(true);
  });

  it('测试环境默认不启用（未注入 VITE_ADMIN_MOCK_AUTH）', () => {
    expect(MOCK_AUTH_ENABLED).toBe(false);
  });
});
