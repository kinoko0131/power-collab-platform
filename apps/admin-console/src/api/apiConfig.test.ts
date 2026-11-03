/**
 * API 配置解析矩阵用例（N-02）。
 * 目标：证明生产构建默认 http、Mock 仅 DEV+flag 可用、其余情况 fail-closed。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { resolveApiConfig, type ApiEnv } from './index';

const DEV_ENV: ApiEnv = { DEV: true };
const PROD_ENV: ApiEnv = { DEV: false };

describe('resolveApiConfig（N-02 fail-closed）', () => {
  it('生产构建未设置模式时默认 http，不默认 Mock', () => {
    const config = resolveApiConfig(PROD_ENV);
    expect(config.mode).toBe('http');
    expect(config.baseUrl).toBe('http://127.0.0.1:8787/api/v1');
  });

  it('生产构建显式 http 时使用自定义 baseUrl', () => {
    const config = resolveApiConfig({
      DEV: false,
      VITE_ADMIN_API_MODE: 'http',
      VITE_ADMIN_API_BASE_URL: 'https://api.powercollab.example/admin',
    });
    expect(config.mode).toBe('http');
    expect(config.baseUrl).toBe('https://api.powercollab.example/admin');
  });

  it('生产构建显式 mock 必须抛错（不得产出可写内存的包）', () => {
    expect(() => resolveApiConfig({ DEV: false, VITE_ADMIN_API_MODE: 'mock' })).toThrow(
      /禁止 Mock 数据源/,
    );
  });

  it('DEV 且 flag=mock 时才允许 Mock', () => {
    const config = resolveApiConfig({ DEV: true, VITE_ADMIN_API_MODE: 'mock' });
    expect(config.mode).toBe('mock');
  });

  it('DEV 未设置 flag 时默认 http（不无门槛放行 Mock）', () => {
    expect(resolveApiConfig(DEV_ENV).mode).toBe('http');
  });

  it('未知取值必须抛错，避免静默回落', () => {
    expect(() => resolveApiConfig({ DEV: true, VITE_ADMIN_API_MODE: 'memory' })).toThrow(
      /未知的 VITE_ADMIN_API_MODE/,
    );
  });
});
