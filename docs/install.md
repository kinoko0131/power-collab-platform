# 安装与首次运行

> 文档编号：install ｜ 版本：v0.1 ｜ 作者：Sam（@sam） ｜ 日期：2026-11-03
> 适用产物：`PowerCollab-<version>-<arch>.dmg` / `PowerCollab-<version>-<arch>.zip`
> 打包配置：`apps/desktop/electron-builder.config.cjs`；构建入口：根 `package.json` 的 `dist:mac` / `pack`

## 1. 前置条件

| 项 | 要求 |
|---|---|
| 系统 | macOS 12 及以上（当前本机构建为 arm64；x64 需在对应架构上构建） |
| 磁盘 | 安装包约 100 MB，安装后应用约 250 MB |
| 权限 | 首次打开需在「系统设置 → 隐私与安全性」放行（未签名产物） |

## 2. 安装步骤

### 2.1 使用 DMG（推荐）

1. 双击 `PowerCollab-<version>-<arch>.dmg` 挂载。
2. 将「电力协作平台.app」拖入 `Applications`（安装卷内已提供快捷方式）。
3. 在「访达 → 应用程序」中双击启动。
4. 首次启动若被 Gatekeeper 拦截，按第 4 节处理。

### 2.2 使用 ZIP

1. 解压 `PowerCollab-<version>-<arch>.zip`。
2. 将解压出的「电力协作平台.app」移动到 `Applications`。
3. 首次启动若被拦截，按第 4 节处理。

### 2.3 校验产物（可选）

```bash
shasum -a 256 PowerCollab-<version>-<arch>.dmg
```

产物同时生成 `.blockmap`，用于后续增量更新；校验和以发布记录为准。

## 3. 首次运行

启动后进入现有桌面壳页面，展示版本、健康状态、Agent 状态与 Ping 往返。

本基线尚未合入登录页（K2）；登录、工作区与模型设置页在 K2/K3 合入后提供。当前可通过「Agent 状态 = ready」与「健康状态 = ok」确认主进程、渲染进程与 Agent 子进程均已就绪。

## 4. Gatekeeper 与未签名产物

本机无 Apple Developer ID 证书时，打包配置将 `mac.identity` 设为 `null`，产物为**未签名**（非公证）版本。直接双击可能提示「无法验证开发者」或「已损坏」。

### 4.1 常规放行

1. 在「访达」中右键点击应用 →「打开」→ 在弹窗中再次选择「打开」。
2. 或在「系统设置 → 隐私与安全性」底部选择「仍要打开」。

### 4.2 命令行放行（仅限可信内网来源）

```bash
# 移除下载隔离属性（把路径替换为实际安装位置）
xattr -dr com.apple.quarantine "/Applications/电力协作平台.app"
```

### 4.3 验证签名状态

```bash
codesign -dv "/Applications/电力协作平台.app"
spctl --assess --type execute "/Applications/电力协作平台.app"
```

未签名阶段 `codesign -dv` 显示 `Signature=adhoc`；`codesign --verify --deep --strict` 报 `code has no resources but signature indicates they must be present`，`spctl` 返回拒绝，均属预期行为，不代表产物损坏。本地构建且未加隔离属性的产物可直接启动。正式发布必须使用 Developer ID 签名 + 公证 + staple（见 `docs/spec/16` §7）。

## 5. 数据目录

应用使用 Electron 默认用户数据目录：

| 内容 | 路径 |
|---|---|
| 用户数据（配置、缓存、Chromium 配置） | `~/Library/Application Support/电力协作平台/` |
| 应用本体 | `/Applications/电力协作平台.app` |

目录名取自 `apps/desktop/package.json` 的 `productName`。工作区文件本身保存在用户选择的项目目录，不在上述数据目录内。

## 6. 模型 API Key 配置

> 当前基线（K3 未合入）尚未提供模型设置页面，以下为按规范预留的配置位置。

- **应用内入口（K3 合入后）**：设置 → 模型服务 → 添加端点 → 填写 API Key。
- **存储位置**：只写系统钥匙串，不写任何配置文件。按 `docs/spec/10` §6.1 与 `docs/spec/14`：钥匙串服务名 `com.aster.desktop`，条目 `model.key.<endpointId>`。
- **禁止**：把 Key 写入 `.env`、工作区文件、日志、遥测或诊断包；仓库与安装包内不得出现明文 Key。

钥匙串条目可通过「钥匙串访问」查看与删除；删除后对应端点立即不可用。

## 7. 卸载

1. 退出应用（菜单「退出」或 `Cmd+Q`）。
2. 将 `/Applications/电力协作平台.app` 拖入废纸篓。
3. 删除用户数据：

```bash
rm -rf "$HOME/Library/Application Support/电力协作平台"
```

4. 如需彻底清理，打开「钥匙串访问」删除服务名 `com.aster.desktop` 下的相关条目；卸载不会自动删除钥匙串条目。

## 8. 本地构建产物

```bash
pnpm install --frozen-lockfile
pnpm run pack      # dir 模式，快速验证，输出 apps/desktop/release/mac-<arch>/
pnpm dist:mac      # 产出 dmg + zip，输出 apps/desktop/release/
```

`apps/desktop/release/` 已在 `.gitignore` 中排除，不提交构建产物。

签名开关（可选）：

```bash
CSC_LINK=/path/to/developer-id.p12 \
CSC_KEY_PASSWORD='<password>' \
pnpm dist:mac
```

提供上述变量后，electron-builder 自动导入证书并启用签名；未提供时保持 `identity: null`。公证与 staple 尚未接入，接入后需同步更新 `docs/spec/16` 的发布检查单。
