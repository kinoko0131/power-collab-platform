/**
 * 入口：装配 token、API 容器、Toast 与后台外壳。
 * 作者：Sam（@sam）
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@powercollab/ui-kit/tokens/theme-light.css';
import '@powercollab/ui-kit/tokens/motion.css';
import './styles/foundation.css';
import './styles/app.css';
import { AdminApiContext } from './api/context';
import { createAdminApi, resolveApiConfig } from './api';
import { ToastProvider } from './components/Toast';
import { App } from './App';

const api = createAdminApi(resolveApiConfig(import.meta.env));
const container = document.getElementById('root');
if (!container) throw new Error('缺少 #root 容器');

createRoot(container).render(
  <StrictMode>
    <AdminApiContext.Provider value={api}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </AdminApiContext.Provider>
  </StrictMode>,
);
