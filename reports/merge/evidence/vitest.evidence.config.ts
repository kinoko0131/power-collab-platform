/**
 * 证据脚本专用 vitest 配置：只收集 reports/merge/evidence 下的用例，不改动仓库根配置。
 * 作者：Sam（@sam）
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['reports/merge/evidence/**/*.test.ts'],
    environment: 'node',
    reporters: ['default'],
  },
});
