import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@aster/contracts': path.resolve('packages/contracts/src/index.ts'),
      '@aster/agent-runtime': path.resolve('packages/agent-runtime/src/index.ts'),
    },
  },
  test: { environment: 'node', include: ['test/acceptance/**/*.test.ts'] },
});
