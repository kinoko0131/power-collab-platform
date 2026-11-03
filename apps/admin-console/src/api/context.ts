/**
 * 应用级 API 容器。页面通过 useAdminApi 取数，不直接依赖 mock。
 * 作者：Sam（@sam）
 */
import { createContext, useContext } from 'react';
import type { AdminApi } from './types';

export const AdminApiContext = createContext<AdminApi | null>(null);

export function useAdminApi(): AdminApi {
  const api = useContext(AdminApiContext);
  if (!api) throw new Error('AdminApiContext 未初始化');
  return api;
}
