import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default configWithAliases();

function configWithAliases() {
  return defineConfig({
    resolve: {
      alias: {
        '@aster/model-provider': path.resolve('packages/model-provider/src/index.ts'),
        '@aster/identity-client': path.resolve('packages/identity-client/src/index.ts'),
        '@aster/contracts': path.resolve('packages/contracts/src/index.ts'),
        '@aster/settings': path.resolve('packages/settings/src/index.ts'),
      },
    },
    test: { environment: 'node', include: ['test/acceptance-r2/**/*.test.ts'], hookTimeout: 30000 },
  });
}
