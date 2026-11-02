/**
 * 验收用例的独立 vitest 配置：只收集验收目录复制进来的用例，
 * 不修改实现方的 vitest.config.ts，也不参与实现方门禁。
 *
 * 作者：验收代理（Sam @sam）
 */
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@aster/contracts': path.resolve('packages/contracts/src/index.ts'),
      '@aster/agent-runtime': path.resolve('packages/agent-runtime/src/index.ts'),
      // 让被测实现里的 electron 依赖指向验收替身，避免启动真实窗口
      electron: path.resolve('.accept/electron-stub.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['.accept/cases/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
  },
});
