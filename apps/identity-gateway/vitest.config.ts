import { defineConfig } from 'vitest/config';

/**
 * 身份网关自带测试配置。
 * 根 vitest 配置的 include 未覆盖 apps/identity-gateway（该文件不归本任务所有），
 * 因此这里只收集本应用的测试；不得据此放宽任何全局阈值。
 * 作者：Sam（@sam）
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['{src,test}/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // 测试共享同一个 idp schema，必须串行执行，避免互相清表
    fileParallelism: false,
  },
});
