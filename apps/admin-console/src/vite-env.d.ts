/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** mock | http；生产构建默认 http，mock 仅 DEV + 显式 mock 可用（N-02 fail-closed） */
  readonly VITE_ADMIN_API_MODE?: 'mock' | 'http';
  /** 真实后端 API 根地址 */
  readonly VITE_ADMIN_API_BASE_URL?: string;
  /** 置为 1 且非生产构建时才启用 Mock 登录（演示专用） */
  readonly VITE_ADMIN_MOCK_AUTH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
