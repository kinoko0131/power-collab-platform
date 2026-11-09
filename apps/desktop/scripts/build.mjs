/**
 * 桌面壳构建脚本（esbuild）。
 *
 * 五个入口：main / preload / agent worker 以 Node + CJS 打包（electron 外置），
 * renderer JS 以浏览器 IIFE 打包；styles.css 作为独立 CSS 入口参与 esbuild bundle，
 * 由 esbuild 内联全部 @import（含跨包 ui-kit token），其余静态 HTML 直接复制到 dist/renderer。
 * 所有路径均基于脚本自身位置解析，不依赖调用时的 cwd。
 *
 * 作者：Sam（@sam）
 */
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isExclusionRequested,
  simulationExclusionPlugin,
} from './esbuild-simulation-exclusion.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(appRoot, '../..');
const distDir = path.join(appRoot, 'dist');

/** 版本唯一真相在根 package.json；构建期注入，避免运行期 app path 不含清单时回落到 Electron 版本 */
const rootManifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));

/**
 * 出包构建（ASTER_EXCLUDE_SIMULATION=1）剥离仿真实现；未设置时保持开发态可跑 mock。
 * AGENTS.md §13.3 要求"仿真代码从发布产物排除"，落点在构建依赖图而不是运行期分支。
 */
const excludeSimulation = isExclusionRequested(process.env);
const nodePlugins = excludeSimulation ? [simulationExclusionPlugin(appRoot)] : [];
globalThis.console.log(
  `[build] 仿真剥离=${excludeSimulation ? 'ON（发布产物不含仿真实现）' : 'OFF（开发态 bundle）'}`,
);

const nodeBuildOptions = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  plugins: nodePlugins,
  define: {
    __APP_VERSION__: JSON.stringify(rootManifest.version),
  },
};

const rendererBuildOptions = {
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  // 仅显式开发构建注入 apiKey 输入；默认生产构建为 false
  define: {
    __ASTER_DEV_BUILD__: JSON.stringify(process.env.ASTER_BUILD_PROFILE === 'development'),
  },
};

// CSS 入口必须走 bundle：esbuild 会把 @import（含跨包 ui-kit token）内联成单文件，
// 避免 dist/asar 脱离仓库树后相对 @import 全部失效
const cssBuildOptions = {
  bundle: true,
  target: 'es2022',
};

const entries = [
  { entry: 'src/main/index.ts', outfile: 'dist/main/index.js', options: nodeBuildOptions },
  { entry: 'src/preload/index.ts', outfile: 'dist/preload/index.js', options: nodeBuildOptions },
  {
    entry: 'src/workers/agent/index.ts',
    outfile: 'dist/workers/agent/index.js',
    options: nodeBuildOptions,
  },
  {
    entry: 'src/renderer/index.ts',
    outfile: 'dist/renderer/renderer.js',
    options: rendererBuildOptions,
  },
  {
    entry: 'src/renderer/styles.css',
    outfile: 'dist/renderer/styles.css',
    options: cssBuildOptions,
  },
];

const staticAssets = [{ source: 'src/renderer/index.html', target: 'dist/renderer/index.html' }];

/**
 * 插件沙箱 worker 必须是独立文件：它要作为子进程入口 fork，
 * 不能被打进 main bundle。与 main/index.js 同目录，运行时按 __dirname 解析。
 * 作者：Sam（@sam）
 */
const sandboxWorkerSource = path.join(repoRoot, 'packages/extension-host/src/sandbox-worker.cjs');
const sandboxWorkerTarget = 'dist/main/sandbox-worker.cjs';

/**
 * 外部依赖清单必须落在 app root（`app.getAppPath()` 之下），不能只留在仓库根：
 * 打包后 `app.getAppPath()/config/...` 才是真实路径，缺失会触发 fail-closed。
 * 目标放在 dist 之外，保证 bundled 与 `electron dist/main/index.js` 解析到同一文件。
 */
const appRootAssets = [
  {
    source: path.join(repoRoot, 'config', 'external-deps.manifest.json'),
    target: 'config/external-deps.manifest.json',
  },
];

async function reportArtifacts(artifacts) {
  for (const artifact of artifacts) {
    const info = await stat(artifact);
    globalThis.console.log(`${path.relative(appRoot, artifact)}  ${info.size} bytes`);
  }
}

async function buildAll() {
  // 只清理本包 dist，不触碰 dist 之外的任何文件
  await rm(distDir, { recursive: true, force: true });

  const artifacts = [];

  for (const item of entries) {
    const entryPath = path.join(appRoot, item.entry);
    const outfilePath = path.join(appRoot, item.outfile);
    await build({ ...item.options, entryPoints: [entryPath], outfile: outfilePath });
    artifacts.push(outfilePath);
  }

  for (const asset of staticAssets) {
    const targetPath = path.join(appRoot, asset.target);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await copyFile(path.join(appRoot, asset.source), targetPath);
    artifacts.push(targetPath);
  }

  // 沙箱 worker 原样复制（纯 CJS，无第三方依赖，不参与 bundle）
  const sandboxTargetPath = path.join(appRoot, sandboxWorkerTarget);
  await mkdir(path.dirname(sandboxTargetPath), { recursive: true });
  await copyFile(sandboxWorkerSource, sandboxTargetPath);
  artifacts.push(sandboxTargetPath);

  // 仓库根的 config/ 复制到 app root，供运行时按 app.getAppPath() 解析
  for (const asset of appRootAssets) {
    const targetPath = path.join(appRoot, asset.target);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await copyFile(asset.source, targetPath);
    artifacts.push(targetPath);
  }

  // 本地开发/验收的信任锚：写入 fixtures 里的测试公钥（绝不进生产信任链）。
  // electron-builder 的 extraResources 只复制清单、不复制 resources/，安装包内不含该文件。
  const keyringPath = path.join(appRoot, 'config', 'resources', 'update-keyring.json');
  const testPublicKey = await readFile(
    path.join(repoRoot, 'fixtures', 'mock', 'updater', 'keys', 'test-ed25519.pub.pem'),
    'utf8',
  );
  await mkdir(path.dirname(keyringPath), { recursive: true });
  await writeFile(
    keyringPath,
    `${JSON.stringify({ keys: [{ keyId: 'test-2026-a', publicKeyPem: testPublicKey }] }, null, 2)}\n`,
    'utf8',
  );
  artifacts.push(keyringPath);

  await reportArtifacts(artifacts);
}

buildAll().catch((error) => {
  globalThis.console.error(
    '[build] failed:',
    error instanceof Error ? error.message : String(error),
  );
  globalThis.process.exitCode = 1;
});
