# K5 打包产物与卫生检查报告

> 作者：Sam（@sam） ｜ 日期：2026-11-03 ｜ 分支：`feat/packaging` ｜ PR：#10
> 构建机：macOS arm64 ｜ 命令：`pnpm dist:mac`

## 1. 产物

| 产物 | 路径 | 体积 | SHA-256 |
|---|---|---|---|
| DMG | `apps/desktop/release/PowerCollab-0.1.0-arm64.dmg` | 101 MB | `d275ed67700a30d2818f99cc8aa3471ac2beb503092c0b3f5a892686037ef5ed` |
| ZIP | `apps/desktop/release/PowerCollab-0.1.0-arm64.zip` | 97 MB | `5df48c67d8465df9e1e21fbd2ca9058bc454bc71bef5744f95faad05bccf92f5` |

`pnpm dist:mac` 退出码 0；签名状态为 `skipped macOS code signing reason=identity explicitly is set to null`。

## 2. 产品显示名一致性

| 项 | 值 | 证据 |
|---|---|---|
| 窗口标题（运行时抓取） | `电力协作平台` | Playwright `win.title()` |
| 渲染页主标题 | `电力协作平台` | `dist/renderer/index.html` |
| 主进程 `BrowserWindow.title` | `电力协作平台` | `apps/desktop/src/main/window.ts` |
| 关于面板 `applicationName` | `电力协作平台` | `app.setAboutPanelOptions` |
| Dock / Finder 名称 | `电力协作平台` | `CFBundleName` / `CFBundleDisplayName` |
| npm scope | `@aster/*` | 仅内部包名，未改 |

运行时页面文本：

```text
TITLE=电力协作平台
BODY=电力协作平台 | M0 安全基座自检 | 应用状态 | 版本 | 0.1.0（0.1.0） | 健康状态 | ok | Agent 状态 | ready | 重启次数 | 0 | Agent 往返 | Ping Agent | 尚未调用
```

## 3. Info.plist 校验

| 键 | 值 |
|---|---|
| `CFBundleIdentifier` | `com.powercollab.desktop` |
| `CFBundleName` | `电力协作平台` |
| `CFBundleDisplayName` | `电力协作平台` |
| `CFBundleExecutable` | `电力协作平台` |
| `CFBundleShortVersionString` | `0.1.0` |
| `CFBundleVersion` | `0.1.0` |

`CFBundleIdentifier` 与 `electron-builder.config.cjs` 的 `appId=com.powercollab.desktop` 一致。

## 4. app.asar 卫生检查

解包命令：

```bash
node node_modules/.pnpm/@electron+asar@3.4.1/node_modules/@electron/asar/bin/asar.js \
  extract "apps/desktop/release/mac-arm64/电力协作平台.app/Contents/Resources/app.asar" \
  /tmp/asar-final
# EXTRACT_EXIT=0
```

### 4.1 文件清单摘要

`app.asar` 体积 536 KB，文件总数 **7**，无 `node_modules` 目录：

```text
dist/main/index.js
dist/preload/index.js
dist/renderer/index.html
dist/renderer/renderer.js
dist/renderer/styles.css
dist/workers/agent/index.js
package.json
```

asar 内 `package.json` 不含 `dependencies` / `devDependencies`：

```json
{
  "name": "@aster/desktop",
  "version": "0.1.0",
  "private": true,
  "productName": "电力协作平台",
  "author": "Sam (@sam)",
  "description": "电力协作平台桌面客户端（Electron 唯一可执行壳）",
  "main": "dist/main/index.js"
}
```

### 4.2 禁用文件检查

```bash
find /tmp/asar-final -type f \( \
  -name ".env*" -o -name "*.key" -o -name "*.pem" -o -name "*.p12" -o -name "*.pfx" \
  -o -name "*.test.*" -o -name "*.spec.*" -o -path "*/__tests__/*" \
  -o -path "*/reports/*" -o -path "*/docs/*" -o -path "*/fixtures/*" -o -path "*/node_modules/*" \
\)
# FORBIDDEN_FIND_EXIT=0；命中数 HITS=0

test -d /tmp/asar-final/node_modules
# NODE_MODULES_DIR_EXISTS_EXIT=1（目录不存在）
```

结论：`.env`、`*.key`/`*.pem`、`reports/**`、`docs/**`、`fixtures/**`、测试文件、`node_modules`（含 devDependencies）**全部 0 命中**。

> 修复说明：原先 workspace 依赖会把 `packages/*/src/*.test.ts` 复制进 asar。已将 `@aster/agent-runtime`、`@aster/contracts`、`zod` 改为 `devDependencies`（dist 由 esbuild 打包自包含），并显式排除 `node_modules`，复查后 asar 仅剩 7 个运行时文件。

### 4.3 明文密钥 / 令牌扫描

```bash
grep -rInE 'AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{16,}|sk_live_[A-Za-z0-9]{10,}|xoxb-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}|Bearer [A-Za-z0-9._-]{20,}' /tmp/asar-final
# SECRET_GREP_EXIT=1；命中数 HITS=0
```

覆盖：AWS Access Key、GitHub token（`ghp_`/`github_pat_`/`gho_`/`ghs_`）、OpenAI/Anthropic 风格 `sk-`、Stripe `sk_live_`、Slack `xoxb-`、Google API Key、PEM 私钥块、JWT、长 Bearer Token。另检索仓库内常见测试密钥样例（`sk-`/`ghp_`/`AKIA`/`fake token`），仓库中未发现可复用的测试值，故无额外样例可命中。

结论：asar 内**无明文密钥或令牌**（`grep` 退出码 1 表示无匹配）。

## 5. 启动验证

从 DMG 挂载复制到独立目录后启动：

```bash
hdiutil attach PowerCollab-0.1.0-arm64.dmg -nobrowse -quiet
cp -R "/Volumes/电力协作平台 PowerCollab/电力协作平台.app" /tmp/PowerCollab-installed/
node /tmp/check-installed2.cjs
# LAUNCH_EXIT=0
```

窗口标题 `电力协作平台`，健康状态 `ok`，Agent 状态 `ready`。

## 6. 命令与退出码汇总

| 命令 | 退出码 |
|---|---|
| `pnpm install --no-frozen-lockfile`（依赖分类变更后更新锁文件） | 0 |
| `pnpm dist:mac` | 0 |
| `pnpm run pack` | 0 |
| asar `extract` | 0 |
| 禁用文件 `find` | 0（命中 0） |
| `test -d node_modules`（asar 内） | 1（不存在） |
| 密钥前缀 `grep` | 1（无匹配） |
| Playwright 启动 | 0 |

## 7. 备注

- 未签名（`identity: null`）产物在本机可直接启动；下载分发后首次打开需按 `docs/install.md` §4 放行。
- DMG / ZIP 文件名保持英文 `PowerCollab-<version>-<arch>`；显示名、Dock 名、关于面板均为「电力协作平台」。
- `tests.lock.json` 未改动、未签名。
