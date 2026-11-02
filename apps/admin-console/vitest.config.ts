import { fileURLToPath, URL } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import rootConfig from '../../vitest.config';

/**
 * 复用根 vitest 配置（环境、别名、覆盖率阈值全部继承），仅补充本应用的测试收集范围。
 * 不新增任何阈值；厂内根配置纳入 apps/admin-console 后可直接删除本文件。
 * 作者：Sam（@sam）
 */
export default mergeConfig(
  rootConfig,
  defineConfig({
    resolve: {
      alias: {
        '@powercollab/ui-kit/tokens': fileURLToPath(
          new URL('../../packages/ui-kit/src/tokens', import.meta.url),
        ),
      },
    },
    test: {
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
      exclude: ['**/node_modules/**'],
    },
  }),
);
