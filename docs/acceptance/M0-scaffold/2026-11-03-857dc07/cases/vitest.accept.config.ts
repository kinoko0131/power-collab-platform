/**
 * 验收反例执行配置（仅用于隔离工作树内的 `.accept/` 临时目录，不属于实现代码）。
 * 复制位置：`<repo>/.accept/vitest.accept.config.ts`
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  root: REPO_ROOT,
  resolve: {
    alias: {
      '@aster/contracts': path.join(REPO_ROOT, 'packages/contracts/src/index.ts'),
      '@aster/agent-runtime': path.join(REPO_ROOT, 'packages/agent-runtime/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['.accept/cases/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    testTimeout: 40_000,
    hookTimeout: 40_000,
  },
});
