/* eslint-disable @typescript-eslint/no-require-imports, no-undef -- CJS 配置文件必须用 require/__dirname */
/* global process, module */
/**
 * electron-builder 打包配置（K5：可安装产物）。
 *
 * 签名策略：未提供 CSC_LINK 时 identity 固定为 null（跳过签名，产物仍可本地安装）；
 * 提供 CSC_LINK / CSC_KEY_PASSWORD 后交由 electron-builder 自动导入证书并发现身份。
 * Windows 与 macOS 同口径：无证书时产出"未签名 NSIS 包"，且未签名状态必须在构建输出里可见。
 * 作者：Sam（@sam）
 */
const hasSigningCertificate =
  typeof process.env.CSC_LINK === 'string' && process.env.CSC_LINK.trim() !== '';
// Windows 证书另有 WIN_CSC_LINK 专用变量（优先于 CSC_LINK），两都不存在时保持未签名
const hasWindowsSigningCertificate =
  hasSigningCertificate ||
  (typeof process.env.WIN_CSC_LINK === 'string' && process.env.WIN_CSC_LINK.trim() !== '');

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

/**
 * Windows 打包（E0「能安装」的 Windows 侧实装）。
 *
 * 与 mac 一致的"未签名是配置出来的、不是漏掉的"：
 * - v25 的 Windows 签名只读取 win.certificateFile / win.signtoolOptions.* / CSC_LINK(WIN_CSC_LINK)；
 *   这些都不存在时，app-builder-lib 打印 "no signing info identified, signing is skipped" 并产出未签名包，
 *   与 mac 的 identity: null 语义等价（本仓库没有任何证书环境变量，spec/31 凭证清单里签名证书为未解除卡点）。
 * - forceCodeSigning 显式写 false 而不是省略：现在要的是"未签名也能出包"，
 *   真证书到位后把它改成 true，未签名构建就从"静默通过"变成"直接失败"，
 *   避免出现"以为签了、其实没签"的发布事故。
 * - 交叉构建代价（待实测）：在非 Windows 机器上出 NSIS 需要 winCodeSign 工具链与 Wine，
 *   本机（macOS）不跑 dist:win，因此 Windows 侧只有"配置实装"，安装实测一律记 DEFERRED（spec/51 §4.3 E0 约束 3）。
 */
const win = {
  // 内网办公机现状为 x64；arm64 PC 到位后在此追加，不在构建脚本里做架构猜测
  target: [{ target: 'nsis', arch: ['x64'] }],
  // 仓库只有 1024px PNG 源图、没有 .ico 资产：由 electron-builder 打包时转换出多尺寸 ICO。
  // 转换是否成立只在真实 Windows 构建中可验证，故此处标注待实测；若失败必须补 build/icon.ico 而不是删图标
  icon: 'build/icon.png',
  // per-user 安装（见 nsis.perMachine）不需要提权，保持 asInvoker，避免卸载时残留 HKLM 侧记录
  requestedExecutionLevel: 'asInvoker',
  forceCodeSigning: false,
};

/**
 * NSIS 安装包（唯一 Windows 目标）。
 *
 * 关键取舍都服务于 E0 的"装得起 + 删得净"：
 * - oneClick: false + 可改目录：内网机器配置差异大，静默一键安装会把安装位置变成用户不知道的黑盒，
 *   卸载后无从核对残留。
 * - perMachine: false（per-user）：默认落 %LOCALAPPDATA%\Programs\电力协作平台，
 *   不要求管理员权限、不写 HKLM 卸载表；per-machine 会在 Program Files 与机器级注册表留痕，
 *   受控终端上既装不起也更难删净。
 * - deleteAppDataOnUninstall: false：卸载永远不清用户数据/日志/缓存，与"写操作永不直落盘"同源纪律；
 *   保留下来的这部分正是 E0 残留白名单里唯一的合法项，由 scripts/gates/install-residual.mjs 逐条核对。
 * - guid 固定：NSIS 的升级/卸载按 GUID 匹配注册表项，缺省时由 productName 派生；
 *   产品名（中文）一旦调整就会生成新 GUID，旧安装项再也删不掉，直接表现为"卸载残留"。
 */
const nsis = {
  oneClick: false,
  allowToChangeInstallationDirectory: true,
  perMachine: false,
  deleteAppDataOnUninstall: false,
  createDesktopShortcut: true,
  createStartMenuShortcut: true,
  shortcutName: '电力协作平台',
  guid: 'e155ba92-53d7-4845-a266-ac1939aa48bf',
};

// 未签名状态必须在构建输出里可见：验收档与录屏里都能直接看到"UNSIGNED"字样，
// 不得把"未签名能装"表述为"签名链路已通"（spec/51 §4.3 E0 约束 2）
const signingState =
  hasSigningCertificate || hasWindowsSigningCertificate
    ? '已检测到证书环境变量，交由 electron-builder 签名（证书只以引用出现，不打印任何证书内容）'
    : 'UNSIGNED 未签名：mac identity=null，win 无证书且 forceCodeSigning=false（判"装得起"，不判"签名可信"）';
process.stderr.write(`[electron-builder.config] 签名状态：${signingState}\n`);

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
  win,
  nsis,
  dmg: {
    title: '电力协作平台 PowerCollab',
  },
};
