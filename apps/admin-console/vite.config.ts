import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

/**
 * 管理后台构建配置。
 * ui-kit 当前只发布 token CSS（无组件包入口），通过别名只读引用，避免复制一份色值。
 * N-02：生产构建若显式要求 mock，直接在构建期报错（fail-closed），不产出可写内存的包。
 * 作者：Sam（@sam）
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  if (mode === 'production' && env['VITE_ADMIN_API_MODE'] === 'mock') {
    throw new Error(
      '生产构建禁止 VITE_ADMIN_API_MODE=mock：Mock 数据源仅允许开发环境使用（构建期 fail-closed）',
    );
  }

  return {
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
      // 生产包不附带 sourcemap，避免源码与 Mock 字样进入交付产物
      sourcemap: false,
    },
  };
});
