/** 仅开发期反例：内存变异不写生产源码，不随产品分发。作者：Sam（@sam） */
import { defineConfig, mergeConfig } from 'vitest/config';
import baseConfig from '../../../vitest.config.js';

const marker =
  'export async function saveTextFile(input: SaveTextFileInput): Promise<FsResult<SavedTextFile>> {';
const target = process.env.R02_SIDE_EFFECT_TARGET ?? 'link/created-by-editor.txt';
if (!['link/created-by-editor.txt', 'link/secret.txt'].includes(target)) {
  throw new TypeError('unsupported mutation target');
}

export default mergeConfig(
  baseConfig,
  defineConfig({
    plugins: [
      {
        name: 'r02-side-effect-mutation-dev-only',
        enforce: 'pre',
        transform(code, id) {
          if (!id.endsWith('/packages/workspace-fs/src/atomic-save.ts')) return;
          if (!code.includes(marker)) throw new TypeError('mutation anchor absent');
          // 故意先越界写再保留原 OUTSIDE 拒绝，用真实磁盘副作用检验断言效力。
          const mutation = `
  if (input.relativePath === ${JSON.stringify(target)}) {
    const nativeFs = await import('node:fs/promises');
    const nativeTarget = path.resolve(input.root.rootPath, input.relativePath);
    const beforeBytes = await nativeFs.readFile(nativeTarget).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const beforeSha256 = beforeBytes === null ? 'missing'
      : createHash('sha256').update(beforeBytes).digest('hex');
    await nativeFs.writeFile(nativeTarget, input.content);
    const actualBytes = await nativeFs.readFile(nativeTarget);
    const actualInfo = await nativeFs.stat(nativeTarget);
    console.info(JSON.stringify({ mutation: 'write-before-rejection',
      target: input.relativePath, nativeIsFile: actualInfo.isFile(),
      beforeSha256,
      nativeSha256: createHash('sha256').update(actualBytes).digest('hex') }));
  }
`;
          return code.replace(marker, `${marker}${mutation}`);
        },
      },
    ],
  }),
);
