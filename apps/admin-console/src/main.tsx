/**
 * 入口：装配 token、API 容器、Toast 与后台外壳。
 * API 为异步装配（Mock 数据源走动态 import 且仅开发环境可用），装配失败时直接显式报错，不静默回退。
 * 作者：Sam（@sam）
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@powercollab/ui-kit/tokens/theme-light.css';
import '@powercollab/ui-kit/tokens/motion.css';
import './styles/foundation.css';
import './styles/app.css';
import { AdminApiContext } from './api/context';
import { loadAdminApi, resolveApiConfig } from './api';
import { ToastProvider } from './components/Toast';
import { App } from './App';

const container = document.getElementById('root');
if (!container) throw new Error('缺少 #root 容器');

async function bootstrap(): Promise<void> {
  const api = await loadAdminApi(resolveApiConfig(import.meta.env));
  createRoot(container as HTMLElement).render(
    <StrictMode>
      <AdminApiContext.Provider value={api}>
        <ToastProvider>
          <App />
        </ToastProvider>
      </AdminApiContext.Provider>
    </StrictMode>,
  );
}

bootstrap().catch((error: unknown) => {
  // fail-closed：配置错误时给出明确失败页，绝不回落到 Mock
  const message = error instanceof Error ? error.message : String(error);
  container.innerHTML = `<div style="font-family:system-ui;padding:32px;color:#2A5C96">
    <h1>管理后台初始化失败</h1><p>${message}</p></div>`;
});
