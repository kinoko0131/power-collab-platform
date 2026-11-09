# 安装与首次运行

> 文档编号：install ｜ 版本：v0.2 ｜ 作者：Sam（@sam） ｜ 日期：2026-11-09
> 适用产物：`PowerCollab-<version>-<arch>.dmg` / `.zip`（macOS）、Windows `nsis/x64` 安装程序
> 打包配置：`apps/desktop/electron-builder.config.cjs`；构建入口：根 `package.json` 的 `dist:mac` / `dist:win` / `pack`
> **出口状态**：E0「能安装」当前为 `DEFERRED`——macOS 曾有本地实跑取证，但干净机「安装→启动→卸载残留 diff」、Windows 实机与未签名/未公证标注尚未完成（spec/51 §4.3 E0）。本文是操作说明，不构成验收结论。

## 1. 前置条件

| 项 | 要求 |
|---|---|
| 系统 | macOS 12 及以上（本机构建为 arm64；x64 需在对应架构上构建）；Windows `nsis/x64` 已配置但**无实机验证** |
| 磁盘 | 安装包约 100 MB，安装后应用约 250 MB |
| 权限 | 首次打开需在「系统设置 → 隐私与安全性」放行（未签名产物） |
| 凭证 | 无真实钉钉/模型凭证时，仅开发态产物可走契约级仿真回放；**发布态产物已剥离仿真实现**（见 §8.1） |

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

启动后进入登录页（`apps/desktop/src/renderer/features/auth/`）；无真实钉钉凭证时，开发态产物可走契约级仿真完成设备码/扫码链路回放，发布态产物则必须配置真实凭证。登录后进入工作台（会话、计划、审批卡、diff、设置、六态）。

工作区与模型配置页面已提供：`apps/desktop/src/renderer/features/workbench/views/settings-model-page.ts`、`settings-view.ts`。可通过「Agent 状态 = ready」与「健康状态 = ok」确认主进程、渲染进程与 Agent 子进程均已就绪。

> 旧版手册中「K2/K3 未合入，尚无登录页与模型设置页」的表述已失效；对应页面与测试均已入库。真实租户凭证的 `G-REAL` 全套验证仍为 `DEFERRED`（`AGENTS.md` §13.6）。

## 4. Gatekeeper 与未签名产物

本机无 Apple Developer ID 证书时，打包配置将 `mac.identity` 设为 `null`，产物为**未签名**（非公证）版本。直接双击可能提示「无法验证开发者」或「已损坏」。

### 4.1 首次打开被 Gatekeeper 拦截时

双击后若提示「无法验证开发者」「Apple 无法检查其是否包含恶意软件」或「已损坏」，按以下任一方式放行：

1. **右键打开**：在「访达」中右键（或按住 Control 点击）应用图标 →「打开」→ 在弹窗中再次选择「打开」。此后系统会记住该应用。
2. **系统设置允许**：打开「系统设置 → 隐私与安全性」，在页面底部找到被拦截的应用提示，点击「仍要打开」，输入管理员密码确认。
3. 若上述入口没有出现提示，先尝试启动一次，再回到「隐私与安全性」页面查看。

> 仅对可信来源（本项目自行构建或内网分发）的产物执行放行；来源不明的安装包不要绕过 Gatekeeper。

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

应用使用 Electron 默认用户数据目录，**与 `.app` 放在哪里无关**：

| 版本 / 内容 | 应用路径 | 数据目录 |
|---|---|---|
| 已签名发布版 | `/Applications/电力协作平台.app` | `~/Library/Application Support/电力协作平台/` |
| 未签名版（本机 `dist:mac` 构建或内网分发） | 任意位置，如 `apps/desktop/release/mac-arm64/电力协作平台.app` | 同上，仍为 `~/Library/Application Support/电力协作平台/` |
| Chromium 配置、缓存与本地状态 | — | 上述目录内的 `Cache/`、`Code Cache/`、`Local Storage/` 等子目录 |

目录名取自 `apps/desktop/electron-builder.config.cjs` 的 `productName`（电力协作平台；`appId=com.powercollab.desktop`），修改产品名会导致数据目录切换。工作区文件本身保存在用户选择的项目目录，不在上述数据目录内。

## 6. 模型 API Key 配置

> 模型设置页面已提供；真实凭证的连通性/鉴权/能力探测/计量准确性验证仍为 `DEFERRED`。

- **应用内入口**：设置 → 模型服务 → 添加端点 → 填写 API Key（代码落点 `settings-model-page.ts`，写路径经 `settings/src/policy-gate.ts` 守卫）。
- **存储位置**：只写系统钥匙串，不写任何配置文件。按 `docs/spec/10` §6.1 与 `docs/spec/14`：钥匙串服务名 `com.aster.desktop`，条目 `model.key.<endpointId>`。
- **禁止**：把 Key 写入 `.env`、工作区文件、日志、遥测或诊断包；仓库与安装包内不得出现明文 Key。

钥匙串条目可通过「钥匙串访问」查看与删除；删除后对应端点立即不可用。

## 7. 卸载

1. 退出应用（菜单「电力协作平台 → 退出」、`Cmd+Q`，或活动监视器中结束进程）。
2. 将 `/Applications/电力协作平台.app` 拖入废纸篓（未签名版本若放在其他目录，同样删除该 `.app`）。
3. 删除用户数据与残留：

```bash
# 用户数据（配置、缓存、Chromium 配置）
rm -rf "$HOME/Library/Application Support/电力协作平台"
# Chromium / AppKit 残留（存在则删除，不存在不报错）
rm -rf "$HOME/Library/Caches/电力协作平台"
rm -rf "$HOME/Library/Saved Application State/com.powercollab.desktop.savedState"
rm -f  "$HOME/Library/Preferences/com.powercollab.desktop.plist"
rm -rf "$HOME/Library/Logs/电力协作平台"
```

4. 若要“彻底卸载”，还需清理钥匙串：打开「钥匙串访问」删除服务名 `com.aster.desktop` 下的相关条目；卸载不会自动删除钥匙串条目。工作区中的项目文件不会被删除，如需删除请另行手动处理。

## 8. 本地构建产物

```bash
pnpm install --frozen-lockfile
pnpm run pack      # dir 模式，快速验证，输出 apps/desktop/release/mac-<arch>/
pnpm dist:mac      # 产出 dmg + zip，输出 apps/desktop/release/
pnpm dist:win      # 产出 Windows nsis/x64 安装程序（无实机验证）
```

`apps/desktop/release/` 已在 `.gitignore` 中排除，不提交构建产物。

### 8.1 发布态仿真剥离（构建者必读）

`pack` / `dist:mac` / `dist:win` 均以 `ASTER_EXCLUDE_SIMULATION=1` 重建 bundle，并在 `electron-builder` 之前执行 `node ../../scripts/gates/simulation-exclusion-guard.mjs`；**漏剥离即出不了包**。判定口径与取证见 `AGENTS.md` §13.3、`scripts/gates/simulation-exclusion-guard.mjs`、`reports/exit/artifacts/simulation-exclusion-2026-11-05/`。

开发态 `dist`（`pnpm dev:desktop` 或 `pnpm build`）允许含仿真实现，**不得作为发布产物或安全结论依据**。安装包级复核由发布负责人执行：

```bash
node scripts/gates/package-hygiene.mjs --require-simulation-exclusion --bundle <.app>
```

签名开关（可选）：

```bash
CSC_LINK=/path/to/developer-id.p12 \
CSC_KEY_PASSWORD='<password>' \
pnpm dist:mac
```

提供上述变量后，electron-builder 自动导入证书并启用签名；未提供时保持 `identity: null`。公证与 staple 尚未接入，接入后需同步更新 `docs/spec/16` 的发布检查单。
