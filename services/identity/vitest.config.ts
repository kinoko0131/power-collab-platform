import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * services/identity 自有测试配置：根 vitest include 目前只覆盖 test/**、packages/**、
 * apps/desktop/src/**，未包含 services/**（已登记到 reports/M3-MDL 的 contract-requests）。
 */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
  },
});
