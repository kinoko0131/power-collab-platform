/**
 * API 装配点：mock / http 只在这里切换，且 Mock 仅在开发环境可用（fail-closed）。
 * 后端到位后设置 VITE_ADMIN_API_MODE=http 与 VITE_ADMIN_API_BASE_URL，即可零页面改动切真实。
 *
 * N-02 规则：
 * - 生产构建默认 http，绝不默认 Mock；
 * - mock 仅在 DEV && VITE_ADMIN_API_MODE=mock 时允许；
 * - 非 DEV 显式 mock、或取值未知 → 抛错，不静默回落到 Mock。
 * 作者：Sam（@sam）
 */
import { HttpAdminApi } from './http/httpApi';
import { DependencyRegistry, HttpDingTalkDirectory } from './registry';
import type { AdminApi } from './types';

export type ApiMode = 'mock' | 'http';

export interface ApiEnv {
  DEV: boolean;
  VITE_ADMIN_API_MODE?: string;
  VITE_ADMIN_API_BASE_URL?: string;
}

export interface ApiConfig {
  mode: ApiMode;
  baseUrl: string;
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:8787/api/v1';

/** 构建期常量：生产构建里 import.meta.env.DEV 被静态替换为 false，可用于剔除 Mock 分支 */
export const DEV_MOCK_MODE: boolean =
  import.meta.env.DEV && import.meta.env.VITE_ADMIN_API_MODE === 'mock';

/** 解析 API 配置（纯函数，便于覆盖 生产/DEV/flag 组合矩阵） */
export function resolveApiConfig(env: ApiEnv): ApiConfig {
  const requested = env.VITE_ADMIN_API_MODE?.trim() ?? '';
  const baseUrl = env.VITE_ADMIN_API_BASE_URL?.trim() || DEFAULT_BASE_URL;

  if (requested === '' || requested === 'http') return { mode: 'http', baseUrl };

  if (requested === 'mock') {
    if (!env.DEV) {
      throw new Error(
        '生产构建禁止 Mock 数据源：VITE_ADMIN_API_MODE=mock 仅允许在开发环境使用（fail-closed）',
      );
    }
    return { mode: 'mock', baseUrl };
  }

  throw new Error(`未知的 VITE_ADMIN_API_MODE：${requested}（只允许 http / mock）`);
}

/**
 * 装配 AdminApi。
 * Mock 数据源走动态 import 且被 DEV 常量包裹：生产构建时该分支不可达，
 * Rollup 直接删除，产物中不会出现 mock 数据模块。
 */
export async function loadAdminApi(config: ApiConfig): Promise<AdminApi> {
  if (config.mode === 'http') {
    DependencyRegistry.register('dingtalk.directory', new HttpDingTalkDirectory(config.baseUrl));
    return new HttpAdminApi(config.baseUrl);
  }

  // 运行期双保险：即使配置被伪造，生产环境也不加载 Mock
  if (!import.meta.env.DEV) {
    throw new Error('生产运行时禁止加载 Mock 数据源（fail-closed）');
  }
  const { MockAdminApi } = await import('./mock/mockApi');
  return new MockAdminApi();
}
