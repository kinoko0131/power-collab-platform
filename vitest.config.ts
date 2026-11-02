import path from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * 单元/契约/安全共用一套 Node 环境配置；
 * 覆盖率只统计本模块真实可测的实现文件，避免用空目录稀释分母。
 * 别名与 tsconfig.base.json 的 paths 对齐，测试不得使用跨包相对路径。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@aster/contracts': path.resolve('packages/contracts/src/index.ts'),
      '@aster/agent-runtime': path.resolve('packages/agent-runtime/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'test/unit/**/*.test.ts',
      'test/contract/**/*.test.ts',
      'test/security/**/*.test.ts',
      'packages/**/*.test.ts',
      'apps/desktop/src/**/*.test.ts',
    ],
    // 显式排除 node_modules：自定义 exclude 会覆盖 Vitest 默认排除项，
    // 否则依赖包（如 zod）自带的测试文件会被误收集。
    exclude: ['**/node_modules/**', 'apps/desktop/src/e2e/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'packages/contracts/src/**/*.ts',
        'packages/agent-runtime/src/**/*.ts',
        'apps/desktop/src/main/lifecycle/logger.ts',
        'apps/desktop/src/main/lifecycle/agent-supervisor.ts',
        'apps/desktop/src/preload/api.ts',
        'apps/desktop/src/main/ipc/guard.ts',
      ],
      exclude: ['**/*.test.ts', '**/index.ts', '**/public-api.ts'],
    },
  },
});
