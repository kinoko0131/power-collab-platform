import { defineConfig } from 'vitest/config';

/**
 * E2E 需要真实 Electron 窗口与 utility 进程，串行执行以免互相抢占单实例锁。
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['apps/desktop/src/e2e/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
