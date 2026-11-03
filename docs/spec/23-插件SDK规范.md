# 23 插件 SDK 规范

> 文档编号：23
> 版本：v0.2
> 状态：待评审（与 `04-技术架构方案.md` ADR-006 对齐；v0.2 定死 `signature.json` 必填性与规范化口径）
> 作者：Sam（@sam）
> 日期：2026-11-02
> 首期边界（D-04 已定）：仅 JS/TS 插件；独立进程（Extension Host）+ 能力代理（Capability Broker）+ 签名校验；**不做** JS `vm` 沙箱、不暴露 `fs/net/child_process`、不允许插件在渲染进程执行代码。

---

## 0. 术语与包标识

| 术语 | 定义 |
|---|---|
| 插件（Plugin） | 带可执行代码（`main.js`）的扩展包，包后缀 `.trplug`（zip） |
| 能力代理（Capability Broker） | 扩展宿主内的唯一资源出口，按权限点校验并审计 |
| 权限点（Permission） | 可声明、可授权、可拒绝的最小能力单元，形如 `file.read.workspace` |
| 宿主（Host） | 客户端的 Extension Host 进程 |
| 信任链 | 发布者密钥 → 包签名 → 市场签名 → 企业信任根 |

包标识：`id` 采用反向域名 `com.<org>.<name>`，全局唯一，发布后不可变更；`version` 为语义化版本，发布后不可覆盖。

---

## 1. 包结构

```
<plugin>.trplug（zip，存储不压缩目录层级，解压后根为 package/）
├── manifest.json            # 必需，UTF-8，无 BOM，≤ 200KB
├── main.js                  # 必需（entry 指向），单文件或 ESM bundle
├── assets/
│   ├── icon.png             # 必需，128×128，PNG，≤ 256KB
│   ├── screenshots/         # 可选，最多 5 张，1280×800，PNG/JPG
├── locales/
│   ├── zh-CN.json           # 可选
│   └── en-US.json
├── signature.json           # 必需，见 §6
├── LICENSE                  # 必需，纯文本
├── CHANGELOG.md             # 可选，上架必填
└── README.md                # 可选
```

禁止项：不得包含 `.node` 原生模块、`.exe/.dll/.so/.dylib`、安装脚本（`postinstall`）、混淆代码、远程动态加载代码（`eval`/`new Function`/远程 `import`）。

| 限制 | 值 | 超限后果 |
|---|---|---|
| 包大小 | ≤ 20MB（解压后 ≤ 60MB） | 拒绝安装 |
| 文件数 | ≤ 2000 | 拒绝安装 |
| 路径深度 | ≤ 8 | 拒绝安装 |
| 单文件 | ≤ 5MB（`main.js` ≤ 3MB） | 拒绝安装 |
| 路径字符 | 禁止 `..`、绝对路径、NTFS 保留名、控制字符 | 拒绝安装 |

---

## 2. manifest.json 字段定义

### 2.1 顶层字段

| 字段 | 类型 | 必填 | 默认 | 约束 | 校验失败后果 |
|---|---|---|---|---|---|
| `schemaVersion` | string | 是 | — | 固定 `"1.0"` | 拒绝安装（`PKG-001`） |
| `id` | string | 是 | — | `^[a-z][a-z0-9.]{5,64}$`，含至少 2 个点段 | 拒绝 |
| `name` | string | 是 | — | `^[a-z0-9-]{3,48}$`，全局唯一 | 拒绝 |
| `displayName` | object | 是 | — | 见 §2.2 本地化对象 | 拒绝 |
| `description` | object | 是 | — | 每个语言 ≤ 200 字符 | 拒绝 |
| `version` | string | 是 | — | 严格 semver `x.y.z[-pre]` | 拒绝 |
| `publisher` | object | 是 | — | 见 §2.3 | 拒绝 |
| `engine` | object | 是 | — | 见 §2.4 | 拒绝（不兼容） |
| `entry` | string | 是 | — | 相对路径，必须以 `.js` 结尾，且在包内 | 拒绝 |
| `activationEvents` | string[] | 是 | — | 见 §2.5，至少 1 项 | 拒绝 |
| `permissions` | string[] | 是 | — | 见 §3，未声明的 API 调用一律拒绝 | 拒绝（未知权限） |
| `contributes` | object | 否 | `{}` | 见 §2.6 | 逐项忽略并警告 |
| `capabilities` | object | 否 | `{}` | `{ "worker": bool, "webview": bool }` | 越界能力拒绝 |
| `integrity` | object | 是 | — | `{ "algorithm": "sha256", "hash": "<hex>" }`，覆盖除 `manifest.json` 与 `signature.json` 外全部文件（排除 manifest 自身以防哈希自指，`digest` 才是含 manifest 的最终签名对象） | 拒绝 |
| `icon` | string | 是 | — | `assets/icon.png` | 使用默认图标并警告 |
| `license` | string | 是 | — | SPDX 标识 | 拒绝 |
| `repository` | string | 否 | — | https URL | 忽略 |
| `homepage` | string | 否 | — | https URL | 忽略 |
| `keywords` | string[] | 否 | `[]` | ≤ 10 个，每个 ≤ 20 字符 | 忽略超出部分 |
| `categories` | string[] | 否 | `[]` | 枚举 `tooling/theme/language/integration/office/security` | 忽略未知值 |
| `locales` | string[] | 否 | `["zh-CN"]` | 必须包含 `zh-CN` | 拒绝 |
| `limits` | object | 否 | 见 §2.7 | 只能**收紧**不能放宽 | 超限按默认值 |
| `dependencies` | object | 否 | `{}` | 插件 ID → semver range；最多 8 个 | 解析失败拒绝 |
| `network` | object | 否 | `{ "allowDomains": [] }` | 域名精确或 `*.` 前缀通配 | 未列域名请求拒绝 |
| `deprecated` | boolean | 否 | `false` | 仅市场侧可置 | 忽略 |
| `signature` | object | 是 | — | 与 `signature.json` 一致，见 §6 | 拒绝 |

> **manifest 按 `kind` 分支（v0.13 登记）**：本节字段表与 `PluginManifestSchema`（`packages/extension-host/src/manifest.ts:12` 的 `PACKAGE_ID_PATTERN = /^pc\.plugin\.[a-z0-9-]+$/`、`manifest.ts:36-37` 强制 `entry` 为顶层 `.js`、`commands ≥ 1`）**只适用于 `kind=plugin`**。`kind=skill` / `kind=template` 的 `id` 为 `pc.<type>.<domain>.<name>`，且**不含** `entry`/`commands`/`permissions`/`activationEvents`；安装层必须按 `kind` 选择 schema，不得把所有包塞进 `PluginManifestSchema`（否则 `pc.skill.official-doc.draft` 会因“前缀 + 段内点号 + 缺 entry/commands”被拒，实测 6/6 FAIL）。skill 与 template 的 manifest 字段分别见 spec/24 §2.5.2、spec/26 §2.3.1。

### 2.2 本地化对象

所有面向用户的字符串必须为对象 `{ "zh-CN": "...", "en-US": "..." }`；`zh-CN` 必填；缺失语言回退 `zh-CN`；禁止字符串拼接型文案（需完整句式 + `{0}` 占位）。

### 2.3 `publisher` 对象

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 市场注册的发布者 ID |
| `name` | string | 是 | 展示名 |
| `keyId` | string | 是 | 签名密钥指纹（SHA-256 前 16 位） |
| `contact` | string | 否 | 企业内联系人（邮箱/工号） |

### 2.4 `engine` 对象

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `client` | string | 是 | 客户端版本 range，如 `>=2.1.0 <3.0.0` |
| `api` | string | 是 | 插件 API 版本，首期固定 `1.0` |
| `platform` | string[] | 否 | `["darwin","win32"]`，默认双平台 |

不满足 range 时：市场禁用安装按钮；已安装则标记“不兼容”，停止激活但保留数据。

### 2.5 `activationEvents` 枚举

| 值 | 触发 |
|---|---|
| `onStartup` | 宿主启动后（延迟 ≤ 2s 加载） |
| `onCommand:<commandId>` | 用户执行该命令 |
| `onView:<viewId>` | 打开该视图 |
| `onLanguage:<languageId>` | 打开对应语言文件 |
| `onWorkspaceTrusted` | 工作区被信任 |
| `onAgentTool:<toolName>` | Agent 调用该工具 |
| `onTemplateApply` | 模板应用完成后 |
| `onUri` | 深链唤起 |

禁止 `*` 全量激活；`onStartup` 单插件激活预算 300ms，超时延后并记录。

### 2.6 `contributes` 结构

| 键 | 说明 | 限制 |
|---|---|---|
| `commands` | `[{ command, title(本地化), category, icon? }]` | ≤ 20；命令 ID 必须 `plugin.<id>.<name>` 前缀 |
| `menus` | `{ "editor/context": [...], "explorer/context": [...] }` | 仅允许登记的白名单菜单位置 |
| `keybindings` | `[{ command, key, when }]` | ≤ 10；必须走冲突检测，不得覆盖系统键 |
| `configuration` | JSON Schema 形式的设置项 | ≤ 15 项；键名 `plugin.<id>.<key>` |
| `views` | 侧栏/面板视图声明 | ≤ 3；容器仅 `explorer`/`aux`/`tool` |
| `statusBar` | 状态栏项 | ≤ 1 |
| `chatTools` | Agent 工具声明（名称、描述、入参 schema） | ≤ 5；执行必须经能力代理 |
| `themes` | 主题贡献（仅颜色 token） | 必须通过对比度校验 |
| `languages` | 语法/语言 ID 声明 | 首期仅只读高亮，不含 LSP |

`contributes` 只声明“能力入口”，**不授予**运行权限；运行仍需 `permissions` + 用户授权。

### 2.7 `limits` 默认值

| 键 | 默认 | 可收紧至 |
|---|---|---|
| `maxMemoryMB` | 512 | ≥ 128 |
| `maxCpuPercent` | 25 | ≥ 5 |
| `maxCallPerSecond` | 50 | ≥ 5 |
| `maxOpenFiles` | 200 | ≥ 10 |
| `maxRuntimeMs` | 30000（单次工具调用） | ≥ 1000 |
| `maxLogBytesPerDay` | 20MB | ≥ 1MB |

---

## 3. 权限点清单

> 授权方式：`install`（安装时逐项确认）/ `runtime`（每次调用弹审批）/ `policy`（企业策略决定，用户不可放宽）。
> 拒绝后果：指“未授权但尝试调用”时的行为，全部**拒绝 + 审计**，不得静默降级。

| 权限点 | 风险 | 授权方式 | 说明 | 拒绝后果 |
|---|---|---|---|---|
| `file.read.workspace` | R0 | install | 读工作区内文件（不含 `.git` 内部对象、密钥文件） | 调用返回 `BR-403`；插件该功能不可用；界面提示“缺少读权限” |
| `file.write.workspace` | R1 | install + runtime | 写工作区文件；必须走代理 + checkpoint | `BR-403`；任务暂停等待用户授权；不产生半写文件 |
| `file.delete.workspace` | R1 | install + runtime | 删除文件/目录（递归需二次确认） | `BR-403`；删除按钮禁用并说明 |
| `file.read.outside` | R3 | policy（默认拒绝） | 读工作区外路径；首期**不开放** | `BR-403`；记录越权尝试审计 |
| `search.workspace` | R0 | install | 文件名/内容检索 | `BR-403`；搜索降级为不可用 |
| `terminal.exec` | R2 | install + runtime | 执行命令；必须走命令审批与危险规则 | `BR-403`；命令不执行；Agent 收到 denied |
| `terminal.read` | R1 | install | 读取终端输出 | `BR-403`；无法引用输出 |
| `network.http` | R3 | install + policy（域名白名单） | 仅 `network.allowDomains` 内域名 | `BR-451`；请求不发出；DNS 不解析 |
| `network.websocket` | R3 | install + policy | 仅白名单域名 | `BR-451` |
| `secret.read` | R3 | policy（默认拒绝） | 只返回短期引用（`secretRef`），永不返回明文 | `BR-403`；无法读取密钥 |
| `secret.write` | R3 | policy（默认拒绝） | 首期不开放插件写入密钥 | `BR-403` |
| `ui.commands` | R0 | install | 注册命令/菜单 | 命令不注册；`contributes` 项被忽略 |
| `ui.views` | R1 | install | 声明视图容器 | 视图不渲染 |
| `ui.notifications` | R1 | install | 发通知（限频 3 条/分钟） | `BR-429`；通知不展示 |
| `ui.statusBar` | R0 | install | 状态栏项 | 不展示 |
| `ui.webview` | R2 | install + policy | 受限 WebView（无 Node、无 preload、CSP 限制） | WebView 空白并提示 |
| `agent.tool.register` | R2 | install + runtime | 向 Agent 注册工具 | 工具不出现；Agent 不调用 |
| `agent.context.write` | R1 | install | 向当前会话追加上下文（限 2000 token/次） | `BR-403`；上下文不变 |
| `mcp.call` | R2 | install + runtime | 调用已连接的 MCP 工具 | `BR-403` |
| `template.read` | R1 | install + policy（密级） | 读取有权限的模板 | `BR-403`；列表不展示 |
| `clipboard.read` | R2 | runtime | 读剪贴板 | `BR-403` |
| `clipboard.write` | R1 | install | 写剪贴板 | `BR-403` |
| `workspace.config` | R1 | install | 读写插件自身配置（命名空间隔离） | `BR-403` |
| `log.write` | R0 | 默认授予 | 写插件日志（自动脱敏） | 仅丢弃日志，不影响功能 |

### 3.1 权限与策略关系

| 场景 | 结果 |
|---|---|
| 企业策略禁止权限 X | 安装时该项灰化不可勾选；如需该权限，安装按钮禁用并说明策略 |
| 插件声明未使用权限 | 允许；运行时审计提示“声明未使用” |
| 运行时调用未声明权限 | `BR-403` + 审计“越权尝试” + 连续 3 次则禁用插件 |
| 权限升级（新版本新增） | 必须重新确认，未确认不回滚版本（保持旧版） |

---

## 4. 生命周期钩子

| 钩子 | 触发时机 | 超时 | 失败后果 | 可否异步 |
|---|---|---|---|---|
| `onInstall(ctx)` | 解压完成、权限确认后、激活前 | 10s | 安装回滚，删除已解压目录 | 是 |
| `onActivate(ctx)` | 命中 `activationEvents` | 5s（`onStartup` 300ms 预算内） | 标记“激活失败”，不阻塞其他插件 | 是 |
| `onDeactivate(reason)` | 禁用、升级、退出、崩溃恢复前 | 3s | 强制结束进程 | 是 |
| `onUninstall(ctx)` | 用户确认卸载后 | 5s | 继续强制清理，记录未清理项 | 是 |
| `onUpgrade(fromVersion, toVersion)` | 新版本激活前 | 10s | 升级回滚到旧版 | 是 |
| `onDowngrade(fromVersion, toVersion)` | 降级前 | 10s | 取消降级并提示 | 是 |
| `onConfigChange(changedKeys)` | 插件配置变更 | 2s | 记录警告，不阻塞 | 是 |
| `onWorkspaceTrust(granted)` | 工作区信任状态变化 | 2s | 默认视为未信任 | 否 |
| `onBeforeFileWrite(path)` | 代理写文件前 | 1s | 返回 veto 则取消写 | 同步 |

`reason` 枚举：`user_disabled` / `upgrade` / `shutdown` / `crash` / `policy_revoke` / `uninstall`。

钩子约束：
- 钩子内不得发起网络请求（`onInstall/onActivate` 除外，且受白名单）。
- 钩子抛异常必须带 `code`，宿主记录后继续生命周期。
- `onUninstall` 不得阻止卸载；只能做数据导出提示。

---

## 5. 沙箱边界与能力代理协议

### 5.1 运行时边界

| 项 | 规则 |
|---|---|
| 进程 | 每个宿主最多 1 个共享 Extension Host；高风险插件可要求独立宿主（P1） |
| 模块 | 仅可 `require` 宿主注入的 `@pine/plugin-api`；`fs/net/child_process/worker_threads/vm` 一律不可用（`require` 抛 `BR-001`） |
| 全局 | 无 `process.env`（除 `PINE_PLUGIN_ID`/`PINE_PLUGIN_VERSION`）；无 `process.binding` |
| 网络 | 未声明 `network.http` 时无 DNS/无 socket；声明后仅代理出口 |
| 文件 | 只能通过代理；代理做路径规范化、根目录校验、符号链接不跟随 |
| 渲染进程 | 插件代码永不在渲染进程执行；UI 通过声明式 API 或受限 WebView |
| 内存 | 超过 `maxMemoryMB` 触发 GC，二次超限终止进程并标记 |
| 超时 | 单次代理调用超过 `maxRuntimeMs` 返回 `BR-408` 并终止该调用 |
| 崩溃 | 宿主崩溃只影响插件功能；主窗口不受影响；连续 3 次崩溃自动禁用 |

### 5.2 协议形态

- 传输：宿主进程与主进程之间使用 **MessagePort + JSON-RPC 2.0**（非 HTTP，非 stdio 明文）。
- 每条请求必须带 `meta`：`{ pluginId, version, traceId, taskId?, deadlineMs }`。
- 主进程侧再次校验权限（**双端校验**：宿主先校验，主进程按策略再校验）。

请求/响应示例（协议示意，非实现代码）：

```
→ { "jsonrpc":"2.0", "id":"r-1", "method":"broker.fs.read",
    "params":{ "path":"src/index.ts", "encoding":"utf-8", "maxBytes":1048576 },
    "meta":{ "pluginId":"com.acme.formatter", "traceId":"t-9f2", "deadlineMs":5000 } }
← { "jsonrpc":"2.0", "id":"r-1", "result":{ "content":"...", "size":1234, "hash":"sha256:..." } }
← { "jsonrpc":"2.0", "id":"r-1", "error":{ "code":"BR-403", "message":"permission denied: file.read.workspace", "data":{ "permission":"file.read.workspace" } } }
```

### 5.3 代理方法清单

| 方法 | 权限点 | 请求参数 | 响应 | 配额/限制 |
|---|---|---|---|---|
| `broker.fs.read` | file.read.workspace | path, encoding, maxBytes | content, size, hash | 单次 ≤ 20MB |
| `broker.fs.write` | file.write.workspace | path, content, encoding, createCheckpoint | hash, checkpointId | 必须原子写；单次 ≤ 20MB |
| `broker.fs.delete` | file.delete.workspace | path, recursive, confirmToken | deleted[] | 递归需 confirmToken |
| `broker.fs.list` | file.read.workspace | path, depth, includeIgnored | entries[] | depth ≤ 5，条目 ≤ 5000 |
| `broker.fs.stat` | file.read.workspace | path | type, size, mtime, hash | — |
| `broker.search.grep` | search.workspace | pattern, glob, maxResults | matches[] | 结果 ≤ 500 |
| `broker.search.files` | search.workspace | query, maxResults | paths[] | 结果 ≤ 500 |
| `broker.terminal.exec` | terminal.exec | command, cwd, timeoutMs, background | exitCode, stdoutTail, stderrTail, taskId | 并发 ≤ 3；危险规则强制审批 |
| `broker.terminal.read` | terminal.read | taskId, maxBytes | output | 单次 ≤ 1MB |
| `broker.net.fetch` | network.http | url, method, headers, body, timeoutMs | status, headers, bodyTail | 仅白名单域名；5 req/s |
| `broker.secret.resolve` | secret.read | alias | secretRef（不透明） | 仅短期引用，5 分钟失效 |
| `broker.ui.command.execute` | ui.commands | commandId, args | result | 仅限已注册命令 |
| `broker.ui.notify` | ui.notifications | level, messageKey, params | delivered | 3 条/分钟 |
| `broker.ui.statusBar.set` | ui.statusBar | text, icon, tooltipKey | ok | 单条 |
| `broker.webview.create` | ui.webview | viewId, htmlSize, cspProfile | handle | CSP `default-src 'none'` |
| `broker.agent.registerTool` | agent.tool.register | name, descriptionKey, inputSchema | toolId | ≤ 5；schema 校验 |
| `broker.agent.appendContext` | agent.context.write | sessionId, text, tokens | accepted | ≤ 2000 token/次 |
| `broker.mcp.call` | mcp.call | serverId, tool, args | result | 走 MCP 审批链 |
| `broker.template.read` | template.read | templateId, version | metadata, files[] | 密级校验 |
| `broker.clipboard.read` | clipboard.read | format | text | 每次审批 |
| `broker.clipboard.write` | clipboard.write | text | ok | ≤ 1MB |
| `broker.config.get` | workspace.config | key | value | 仅 `plugin.<id>.*` |
| `broker.config.set` | workspace.config | key, value | ok | 仅 `plugin.<id>.*` |
| `broker.log.write` | log.write | level, message, fields | ok | 自动脱敏 |

### 5.4 代理错误码

| 码 | HTTP 类比 | 含义 | 插件应做 |
|---|---|---|---|
| `BR-001` | 403 | 使用了禁止模块/全局 | 停止该功能，提示不兼容 |
| `BR-002` | 400 | 参数 schema 校验失败 | 修正参数 |
| `BR-403` | 403 | 权限未授予 | 提示用户授权或降级功能 |
| `BR-404` | 404 | 路径/对象不存在 | 提示用户 |
| `BR-408` | 408 | 超时 | 可重试一次 |
| `BR-429` | 429 | 配额/频率超限 | 退避 |
| `BR-451` | 451 | 域名不在白名单（策略拦截） | 提示管理员 |
| `BR-500` | 500 | 宿主内部错误 | 上报 + 重试一次 |
| `BR-503` | 503 | 宿主未就绪/正在升级 | 等待 |

所有 `BR-403/451` 必须写审计（含插件 ID、权限点、traceId、结果），不含被访问内容。

---

## 6. 签名与校验流程

### 6.1 密钥与层级

| 层级 | 机制 |
|---|---|
| 发布者密钥 | Ed25519；私钥离线保存；公钥注册到市场（`keyId`） |
| 包签名 | 对**规范化 JSON 载荷**（含 `schemaVersion` / `algorithm` / `keyId` / `digest` 等，见 §6.2）签名，写入 `signature.json`；**不直接签 `digest` 字符串** |
| 市场签名 | 市场对“包哈希 + 版本 + 审核状态”再签名 |
| 企业信任根 | 企业配置可信市场公钥/发布者白名单 |
| 撤销 | 撤销列表按 `packageId + version + hash` 命中即拒绝 |

### 6.2 `signature.json` 结构

| 字段 | 类型 | 必填 | 缺失/非法后果 |
|---|---|---|---|
| `schemaVersion` | number | **必填**，当前固定 `1` | 缺或非 1 → `PKG-003`，结构非法，拒绝安装 |
| `algorithm` | string | **必填**，固定 `ed25519` | 缺或其他值 → `PKG-006` |
| `keyId` | string | **必填** | 缺或**不在信任环中** → `PKG-006`（无法定位公钥，等于无法验签） |
| `digest` | string | **必填**，`sha256:<hex>` | 缺或格式错 → `PKG-005` |
| `signature` | string | **必填**，base64 | 缺 → `PKG-006` |
| `signedAt` | string | **市场分发必填；私有离线安装可缺省** | 缺省 → 载荷省略该键，私有离线验签照常、审计缺签署时间；市场分发时市场侧拒收（`PKG-003`） |
| `manifestHash` | string | **市场分发必填；私有离线安装可缺省** | 缺省 → 载荷省略该键，客户端验签不受影响（`digest` 已覆盖 manifest 原文）；市场 `package_version` 需要它，缺则市场侧拒收 |
| `marketSignature` | object | **条件必填**：市场/企业通道必填 | 缺 → `PKG-007`；仅私有离线包可缺 |

**最小可验签集 = `schemaVersion / algorithm / keyId / digest / signature`**（与 `packages/extension-host/src/signature.ts` 的 `SignatureFileSchema` 一致）；其余三项是审计与分发所需，不参与客户端最小验签判定。

**签名对象 = 规范化 JSON 载荷，不是 `digest` 原串（v0.3 写死）**：验签方按下述固定字段重建载荷，再用 `keyId` 对应公钥验 `signature`。理由：只签 `digest` 字符串会让 `keyId`、`algorithm`、`schemaVersion` 游离在签名之外——攻击者可把 `keyId` 换成自己的公钥、或降级 `algorithm`，而签名仍“通过”。这五个字段必须全部进入载荷，签名才真正与元数据绑定。

**两套规范化口径必须分开（v0.13 写死）**：

1. **签名载荷 JSON**（字段固定为 `{schemaVersion, algorithm, keyId, digest, manifestHash, signedAt}`，**不得增删**）按键按字典序排序、去空白、数字不加引号、UTF-8、换行统一 `\n` 后再签——它由签名方临时构造，规范化是为了跨语言可复现。私有离线包缺省 `manifestHash` / `signedAt` 时，载荷中**省略该键**（不得写空串、`null` 或 0）。
2. **进入 `digest` / `integrity` 的文件**（含 `manifest.json`）一律用 **zip 内原始字节**，**不做任何 JSON 规范化**。`digest` 必须是“交付物字节”的纯函数：验签只看 zip 内容，不依赖解析器；若对 manifest 先规范化，安装器解析出的对象与签名时构造的对象一旦在重复键、数字格式、Unicode 转义上有差异，就会出现“哈希相同、语义不同”。
3. `manifestHash` = `"sha256:" + hex(sha256(manifest 原始字节))`，同样不规范化。

> **字段名与覆盖范围以规范为准（v0.13 修正）**：本表统一用 `digest`；`contentHash` / `payloadHash` 为废弃别名，不得再用。`packages/extension-host/src/signature.ts` 已按整包算序实现：`digest` 仅排除 `signature.json`（`sha256:<hex>`），`integrity.hash` 排除 `manifest.json` 与 `signature.json`（裸 64 位 hex），`manifestHash` 按 `manifest.json` 原始字节计算；文件按字节原文入哈希、不做 JSON 规范化，spec/47 §2.5 的“代码缺口”登记已消除。

#### 6.2.1 `digest` 算序规则与免签清单（v0.13 裁定：整包覆盖）

| 项 | 规则 |
|---|---|
| 覆盖范围 | zip 内**全部普通文件**；遍历按相对路径的 UTF-8 字节序**升序** |
| 免签清单 | **仅 `signature.json` 自身** |
| `keys/` 是否放行 | **不放行**（理由见下） |
| 空目录 | **不计入**：zip 目录条目、空目录一律不进哈希 |
| 单项计算 | `sha256(relPath + "\0" + 文件内容)`；清单项写作 `relPath + "\0" + <hex> + "\n"` |
| 文件入哈希方式 | **原始字节，不规范化**：不对 `manifest.json` 键排序、不去空白、不重写换行（理由见 §6.2 第 2 条） |
| `integrity` 与 `digest` | `integrity.hash` 只覆盖**内容文件子集**（排除 `manifest.json` 与 `signature.json`），行格式与本表完全相同；`digest` 覆盖**含 `manifest.json`** 的全部文件 |
| 终值 | `digest = "sha256:" + hex(sha256(全部清单项按序拼接))` |
| 拒绝情形 | 符号链接／硬链接、`..` 或绝对路径、仅大小写不同的重复路径 → `PKG-001` 拒绝安装 |

**为什么路径必须进哈希**：只算内容会让"换名同内容"与"同内容多份"产生相同 `digest`——攻击者可把 `SKILL.md` 改名或新增一份同名内容文件而不改变签名。路径入哈希后，增、删、改名任一动作都会改变 `digest`。

**为什么 `keys/` 不放行**：包内公钥/证书若免签，攻击者可同时替换信任材料与签名，使校验自洽；发布者公钥必须来自宿主信任库（`config-loader.ts`），不得随包分发。若业务确需随包证书，应把证书作为**被签对象**参与 `digest`，而不是列入免签。

#### 6.2.2 信任环文件结构（v0.3 写死）

打包器 `--trust-ring <path>` 与客户端 `config-loader.ts` 读的是**同一个 JSON**：

```json
{ "pc-market-pack-test": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n" }
```

| 规则 | 内容 |
|---|---|
| 顶层形态 | **平铺映射**：顶层对象，键 = `keyId`，值 = SPKI 格式 PEM 公钥字符串。**不得**使用 `keys: [...]` 数组或 `{keys:{...}}` 嵌套——两套形态必然导致“打包器能读、客户端读不到”的解析分裂 |
| `keyId` 约束 | 与 `signature.json.keyId` **同一口径**：非空字符串、大小写敏感、不含空白（`signature.ts` 的 `SignatureFileSchema` 只要求非空）。本规范**不另立正则**；若后续为 `keyId` 立正则，只在 §6.2 一处定义，信任环直接复用 |
| 公钥格式 | SPKI（`-----BEGIN PUBLIC KEY-----`），不得用 PKCS#1（`BEGIN RSA PUBLIC KEY`）或裸 base64 |
| 只读性 | **只读**：打包器、安装器、CLI 均不得回写；仓库内信任环是**离线登记的历史公钥**，追加新公钥须走变更流程，不得由工具自动写入 |
| 校验规则 | `signature.keyId` 在信任环中查不到 → `PKG-006`（`signature.ts:27-33` 按 `trustedKeys[keyId]` 直接取，缺失即拒绝） |
| 轮换 | 旧 `keyId` 保留至其签发的包全部过期；吊销走撤销列表（§6.3 步骤 7），**不得从信任环物理删除**（删除会让历史包的验签结论不可复现） |

#### 6.2.3 验签与完整性比对的顺序（v0.3 写死）

1. 用 `signature.json` 中**声明的** `schemaVersion / algorithm / keyId / digest / manifestHash / signedAt` 重建规范化载荷，用 `keyId` 对应公钥验 Ed25519。
2. **验签通过后**，才拿**实算**的 `digest` 与 `integrity.hash` 与声明值比对；不一致 → `PKG-005`。
3. 因此篡改包内容时，**正确结果是两段报错**（`integrity.hash` 不符 + `digest` 不符），**Ed25519 通过是正确行为**，不是漏检。

**职责分开**：签名保护的是**声明字段本身**（谁签了哪个 `digest`、用哪把钥匙、什么算法），不是内容的实算值；“内容 ↔ 声明值”的绑定由完整性比对完成。两者职责分开，不得合并为一次判定。

**禁止用实算值重建载荷验签**。理由有两条：

- 会掩盖“声明值未被签名”这类攻击——改了 `signature.json.digest` 而实算值恰好被替换成新内容时，用实算值重建载荷会让签名“自洽通过”；
- 篡改内容时会误报成“签名损坏”，把**完整性问题**（`PKG-005`）和**密钥/签名问题**（`PKG-006`）混为一谈，排障方向被带偏。

排障对照：篡改内容 → 验签 PASS + `PKG-005`；`keyId` 不在环 → `PKG-006`；改动 `signature.json` 声明字段 → 验签 FAIL（`PKG-006`）。

### 6.3 安装校验步骤（缺一即拒绝）

| 步骤 | 校验 | 失败码 | 失败处理 |
|---|---|---|---|
| 1 | zip 完整性、路径安全、大小限制 | `PKG-001/002` | 拒绝，不落盘 |
| 2 | `manifest.json` schema 校验 | `PKG-003` | 拒绝 |
| 3 | `engine.client` 与客户端版本兼容 | `PKG-004` | 拒绝（提示版本） |
| 4 | 发布者签名验证：用**声明字段**重建规范化载荷，Ed25519 + 公钥 + keyId | `PKG-006` | 拒绝 |
| 5 | 验签通过后，重算 `digest` 与 `integrity.hash` 并比对**声明值** | `PKG-005` | 拒绝（疑似篡改） |
| 6 | 市场签名验证（审核状态必须 `approved/published`） | `PKG-007` | 拒绝 |
| 7 | 撤销列表检查（在线拉取或离线快照） | `PKG-008` | 拒绝（fail-closed） |
| 8 | 权限与企业策略比对 | `PKG-009` | 拒绝或降权安装 |
| 9 | 依赖解析（版本、循环） | `PKG-010` | 拒绝 |
| 10 | 扫描结果（病毒/危险 API）必须为 `pass` | `PKG-011` | 拒绝 |

**步骤 4 必须早于步骤 5**：先按声明值验签，再比对实算值。篡改包内容时步骤 4 通过、步骤 5 报 `PKG-005`，**这是正确行为**（见 §6.2.3）。

离线包（`.trplug` 导入）：步骤 1–7、9、10 完全相同；撤销列表使用最近一次成功同步的离线快照，快照超过 7 天则提示“撤销信息过期”，企业策略可要求强制在线校验。

校验结果必须写入本地 `plugin_installs.signature_status`，枚举：`verified` / `unsigned` / `invalid` / `revoked` / `unknown`。

---

## 7. 版本、升级与降级

| 规则 | 内容 |
|---|---|
| 版本格式 | 严格 semver；预发布版本仅企业内测通道可见 |
| 不可覆盖 | 同一 `id + version + hash` 不可重新上传；同版本不同内容视为新版本并拒绝 |
| 升级前置 | 校验新版本签名、权限 diff、依赖、兼容性；失败保持旧版运行 |
| 原子升级 | 下载到临时目录 → 校验 → 原子替换 → `onUpgrade` → 激活；任一步失败回滚旧目录 |
| 回滚保留 | 本地保留上一可用版本（≤ 1 个），用于自动回滚；用户手动回滚需确认 |
| 权限新增 | 必须重新确认；用户拒绝则**保持旧版**，不卸载 |
| 降级 | 仅允许到仍被市场保留的版本；降级不得绕过签名与撤销检查；降级后数据 schema 需兼容，否则提示“数据不兼容” |
| 自动更新 | 默认只检查不自动安装；企业可强制自动安装安全更新 |
| 强制禁用 | 收到撤销/强制禁用指令后：停止激活 → 提示 → 提供卸载；离线在下次联网生效 |

升级失败回滚判定：`onUpgrade` 抛错、激活超时、激活后 10s 内崩溃 3 次。

---

## 8. 卸载与残留清理

| 清理对象 | 路径/位置 | 是否默认删除 | 说明 |
|---|---|---|---|
| 插件代码 | `<data>/plugins/<id>/<version>/` | 是 | 全部版本目录 |
| 插件数据 | `<data>/plugin-data/<id>/` | 是（可勾选保留） | 用户可选择“保留数据以便重装” |
| 缓存 | `<data>/plugin-cache/<id>/` | 是 | 包含 WebView 缓存、临时文件 |
| 配置 | 设置库中 `plugin.<id>.*` | 是（可勾选保留） | 保留时下次安装继承 |
| 命令/菜单/视图 | 注册表 | 是 | 立即注销 |
| 密钥引用 | 系统安全存储中的 `secretRef` | 是 | 仅撤销引用，不删除用户密钥本体 |
| 权限记录 | 本地安装记录 | 是 | 审计保留（不含内容） |
| 日志 | `<data>/logs/plugin/<id>.log` | 否（保留 7 天） | 便于排障 |

残留扫描：卸载后 24 小时内后台扫描上述目录，发现残留则提示并提供“清理残留”；审计记录清理结果。

卸载后若仍有 Agent 工具引用该插件，必须同时撤销工具注册，避免“工具存在但不可用”的死入口。

---

## 9. 开发者本地调试

| 步骤 | 操作 | 说明 |
|---|---|---|
| 1 | 注册开发者身份 | 企业开发者组（R-04），获取 `publisherId` 与开发密钥 |
| 2 | 生成密钥对 | `pine-plugin keygen --out ./keys`（私钥仅本地，权限 600） |
| 3 | 初始化工程 | 目录结构见 §1；`manifest.json` 填 `engine.client` 为本地客户端版本 |
| 4 | 启动开发宿主 | 客户端 `--plugin-dev=<path> --allow-unsigned-dev`；仅开发模式允许未签名 |
| 5 | 安装到开发宿主 | 侧载（sideload），显示“开发模式”黄色徽标；不得出现在正式市场 |
| 6 | 热重载 | 修改 `main.js` 后 `plugin.reload`；宿主重启 ≤ 2s；状态尽量保留 |
| 7 | 能力代理调试 | 打开“插件调试面板”：请求/响应、耗时、权限命中、拒绝原因（脱敏） |
| 8 | 权限模拟 | 可勾选/取消权限点，验证 `BR-403` 分支 |
| 9 | 打包 | `pine-plugin pack` 生成 `.trplug` + `digest` |
| 10 | 本地校验 | `pine-plugin verify` 执行 §6.3 步骤 1–7（市场签名用开发根） |
| 11 | 提交审核 | 上传市场，进入 `draft → submitted → scanning` |

约束：开发模式侧载包**不得**在生产客户端安装；`--allow-unsigned-dev` 在正式构建中移除（构建期检查）；开发日志默认脱敏，需显式 `--plugin-dev-verbose` 才输出参数（仍不含文件内容）。

---

## 10. 验收要点

| 编号 | 验收点 |
|---|---|
| AC-23-01 | manifest 全部必填字段缺失均有唯一错误码，且安装被拒 |
| AC-23-02 | 插件内 `require('fs'/'net'/'child_process')` 100% 抛 `BR-001` |
| AC-23-03 | 未声明权限的代理调用 100% 返回 `BR-403` 并产生审计 |
| AC-23-04 | 篡改任一字节的包 100% 拒绝：步骤 5 的 `integrity.hash` / `digest` 比对报 `PKG-005`，步骤 4 验签**应通过**（两段报错，不得要求 Ed25519 失败） |
| AC-23-05 | 撤销列表不可达时 fail-closed（拒绝安装/停止加载） |
| AC-23-06 | 升级失败自动回滚旧版本，功能不中断 |
| AC-23-07 | 新版本新增权限未确认时保持旧版，不出现“半升级” |
| AC-23-08 | 卸载后代码/缓存/注册项清理完整，残留扫描 0 命中 |
| AC-23-09 | 宿主崩溃不影响主窗口，连续 3 次崩溃自动禁用 |
| AC-23-10 | 单次代理调用超时返回 `BR-408` 且调用被终止 |
| AC-23-11 | 网络请求仅白名单域名可达，DNS 不外泄 |
| AC-23-12 | 开发侧载包无法在生产构建安装（构建期断言） |
| AC-23-13 | WebView 无 Node/preload，CSP `default-src 'none'` 生效 |
| AC-23-14 | 插件工具注册与卸载同步，无死入口 |

---

## 11. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 包结构、manifest 全字段、权限点、代理协议、签名与生命周期 | Sam（@sam） |
| v0.2 | 2026-11-04 | §6.2 逐字段定必填/可选与缺失后果（最小可验签集 5 项）；拆开“签名载荷 JSON 规范化”与“文件按原始字节入哈希”两套口径；§6.2.1 明确 `integrity` 子集与 `digest` 的差异、manifest 不规范化 | Sam（@sam） |
