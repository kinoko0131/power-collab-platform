/* eslint-disable @typescript-eslint/no-require-imports, no-undef -- CJS 配置文件必须用 require/__dirname */
/* global process, module */
/**
 * electron-builder 打包配置（K5：可安装产物）。
 *
 * 签名策略：未提供 CSC_LINK 时 identity 固定为 null（跳过签名，产物仍可本地安装）；
 * 提供 CSC_LINK / CSC_KEY_PASSWORD 后交由 electron-builder 自动导入证书并发现身份。
 * 作者：Sam（@sam）
 */
const hasSigningCertificate =
  typeof process.env.CSC_LINK === 'string' && process.env.CSC_LINK.trim() !== '';

// 更新源 URL 唯一来源：config/external-deps.manifest.json（生产构建可用环境变量覆盖）
const fs = require('node:fs');
const path = require('node:path');
const externalDeps = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../config/external-deps.manifest.json'), 'utf8'),
);
const updaterDep = externalDeps.deps.find((dep) => dep.depId === 'updater');
if (updaterDep === undefined) {
  throw new Error('external-deps.manifest.json 缺少 updater 条目');
}
const updateBaseUrl = process.env.ASTER_UPDATE_BASE_URL || updaterDep.baseUrl;

const mac = {
  category: 'public.app-category.developer-tools',
  icon: 'build/icon.icns',
  target: ['dmg', 'zip'],
  // 未签名阶段关闭强化运行时；接入 Developer ID 后需改为 true 并补充 entitlements
  hardenedRuntime: false,
};

// identity 必须显式 null 才能阻止 electron-builder 自动抓取本机可能存在的证书
if (!hasSigningCertificate) {
  mac.identity = null;
}

module.exports = {
  appId: 'com.powercollab.desktop',
  // Finder / 启动台显示名；产物文件名统一用英文 PowerCollab，避免路径中出现中文分隔符
  productName: '电力协作平台',
  artifactName: 'PowerCollab-${version}-${arch}.${ext}',
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  // dist 已由 esbuild 打成自包含产物：显式排除 node_modules，避免把第三方源码、测试文件与 devDependencies 带进安装包
  files: ['dist/**/*', 'package.json', '!**/node_modules/**/*'],
  extraResources: [
    { from: '../../config/external-deps.manifest.json', to: 'config/external-deps.manifest.json' },
  ],
  // 更新走 zip（dmg 只供人工安装）；generic 源指向企业内网，不硬编码
  publish: [
    {
      provider: 'generic',
      url: updateBaseUrl,
      channel: updaterDep.channel || 'stable',
    },
  ],
  npmRebuild: false,
  mac,
  dmg: {
    title: '电力协作平台 PowerCollab',
  },
};
