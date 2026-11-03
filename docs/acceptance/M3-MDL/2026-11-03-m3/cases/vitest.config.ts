import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['.accept-m3/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
  },
});
