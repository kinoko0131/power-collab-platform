/**
 * API 装配点：mock / http 只在这里切换。
 * 后端到位后设置 VITE_ADMIN_API_MODE=http 与 VITE_ADMIN_API_BASE_URL，即可零页面改动切真实。
 * 作者：Sam（@sam）
 */
import { HttpAdminApi } from './http/httpApi';
import { MockAdminApi } from './mock/mockApi';
import { DependencyRegistry, HttpDingTalkDirectory, MockDingTalkDirectory } from './registry';
import type { AdminApi } from './types';

export type ApiMode = 'mock' | 'http';

export interface ApiConfig {
  mode: ApiMode;
  baseUrl: string;
}

export function resolveApiConfig(env: ImportMetaEnv): ApiConfig {
  const mode: ApiMode = env.VITE_ADMIN_API_MODE === 'http' ? 'http' : 'mock';
  const baseUrl = env.VITE_ADMIN_API_BASE_URL ?? 'http://127.0.0.1:8787/api/v1';
  return { mode, baseUrl };
}

export function createAdminApi(config: ApiConfig): AdminApi {
  DependencyRegistry.register(
    'dingtalk.directory',
    config.mode === 'http'
      ? new HttpDingTalkDirectory(config.baseUrl)
      : new MockDingTalkDirectory(),
  );
  return config.mode === 'http' ? new HttpAdminApi(config.baseUrl) : new MockAdminApi();
}

export { MockAdminApi };
