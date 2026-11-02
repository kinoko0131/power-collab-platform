import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * 管理后台构建配置。
 * ui-kit 当前只发布 token CSS（无组件包入口），通过别名只读引用，避免复制一份色值。
 * 作者：Sam（@sam）
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@powercollab/ui-kit/tokens': fileURLToPath(
        new URL('../../packages/ui-kit/src/tokens', import.meta.url),
      ),
    },
  },
  server: {
    port: 5174,
  },
  preview: {
    port: 4174,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
