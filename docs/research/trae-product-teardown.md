# Trae 产品深度拆解报告（PRD 原始输入）

> 作者：Sam @sam
> 调研日期：2026-11-02
> 目标：为"1:1 复刻 Trae"的自研 Agent 产品提供穷举式产品拆解，不含任何代码实现建议。
> 取证基线：本机安装 **Trae CN 3.4.13**（`/Applications/Trae CN.app`，Electron 39.2.7，底层 VS Code 1.107.1），并交叉核对官方文档（docs.trae.ai / docs.trae.cn / trae.ai / trae.cn）与第三方评测。

---

## 0. 证据与可信度约定

| 编号 | 证据来源 | 类型 | 说明 |
|---|---|---|---|
| E1 | 本机安装包 `/Applications/Trae CN.app/Contents/Resources/app`（product.json、workbench JS/CSS、内置扩展 package.json） | 一手·可复现 | 直接反编译字符串/配置，非猜测 |
| E2 | 本机用户数据 `~/Library/Application Support/Trae CN/User/settings.json`、`~/.trae-cn/` | 一手·可复现 | 反映真实生效的配置键与目录 |
| E3 | 官方文档：规则 https://docs.trae.ai/ide/rules | 一手·已直读 | 本次抓取正文 |
| E4 | 官方文档：中国版套餐与计费 https://docs.trae.cn/ide_plans-and-billing | 一手·已直读 | 本次抓取正文 |
| E5 | 官方更新日志 https://docs.trae.ai/ide/changelog | 一手·已直读 | 本次抓取正文（含 v3.5.x–v3.6.x） |
| E6 | 官方文档：中国版内置模型 https://docs.trae.cn/ide_models | 一手·已直读 | 本次抓取正文 |
| E7 | 官方文档：SOLO 模式 https://docs.trae.ai/ide/solo-mode | 一手·检索引述 | 由检索代理引述，未逐字复核 |
| E8 | 官方文档：快捷键 https://docs.trae.ai/ide/keyboard-shortcuts | 一手·检索引述 | 同上 |
| E9 | 官方博客：https://www.trae.ai/blog/product_solo、/product_new_look | 一手·检索引述 | 同上 |
| E10 | 第三方实测：DataCamp、界面新闻、36氪/硅星人、官方论坛 forum.trae.cn | 二手 | 仅用于体验类描述 |
| E11 | 官方文档：对话/上下文压缩/@符号/工具面板/MCP/记忆 https://docs.trae.cn/ide_chat、/ide_context-compaction、docs.trae.ai/ide/number-sign、/ide/tool-panels、/ide/add-mcp-servers、/ide/memories | 一手·检索引述 | 同上 |
| E12 | 内置主题 `extensions/theme-icube/themes/*.json` | 一手·可复现 | 真实色值 |
| E13 | `workbench.desktop.main.css` 中的设计令牌与组件类名 | 一手·可复现 | 圆角/字体/品牌色 |

**可信度标签**：
- `已验证`：本次直接读取安装包或官方页面正文，可复现。
- `高置信`：≥2 个独立来源一致，或安装包内存在明确实现痕迹。
- `待确认`：单一来源 / 产品命名推断 / 未实测。

**重要前提（版本错位）**：官网更新日志最新为 **v3.6.x**（2026-10），本机 CN 客户端为 **3.4.13**。两者功能集合不完全一致，本报告凡涉及"未在 3.4.13 包内找到证据"的能力，均标注来源为官方文档而非客户端实测。**这不是矛盾，而是版本代差。**

---

## 1. 产品形态与定位

### 1.1 产品本质（第一性结论）

Trae 不是"模型套壳编辑器"，而是 **"VS Code 分支 + 远程模型编排 + 以 Agent 为中心的多形态工作台"**。其护城河由四块工程能力构成：上下文工程（规则/记忆/@引用/压缩）、工具编排（读写文件/终端/浏览器/Computer Use）、变更审阅（diff 逐块接受 + 快照回退）、多形态工作台（IDE / SOLO / Agent 窗口）。模型能力本身可替换（E6 显示中国版以 Seed/GLM/DeepSeek/Kimi/Qwen 为主）。

### 1.2 形态谱系（四种，而非两种）

| 形态 | 定义 | 证据 | 可信度 |
|---|---|---|---|
| **IDE 模式** | 编辑器为中心，AI 以侧边对话/行内对话/补全方式介入 | E1 `xb={IDE,SOLO,IDE_TO_SOLO,SOLO_TO_IDE}`；E7 | 已验证 |
| **SOLO 模式（IDE 内）** | AI 主导，三栏：任务列表 / 对话 / 工具面板 | E7；E1 `Ot` 枚举 | 已验证 |
| **SOLO Lite（独立轻窗口）** | 更轻的独立窗口，独立 workbench 包 `workbench.desktop.main.solo-lite.js`（11.7MB）与 `solo-lite.css`，设置命名空间 `AI.soloLite.*` | E1；E2 `AI.soloLite.messageQueue.mode` | 高置信（实现证据充分，产品对外命名待确认） |
| **Agent 窗口（v3.6.0 起）** | 以 Agent 为中心的全局工作台，跨项目调度多智能体，汇总云端/定时任务与产物 | E5 原文 | 已验证（文档），**本机 3.4.13 未包含** |

### 1.3 IDE vs SOLO 的能力边界

| 维度 | IDE 模式 | SOLO 模式 |
|---|---|---|
| 主导权 | 人主导，AI 辅助 | AI 主导，人审阅 |
| 主界面 | 活动栏 + 编辑器 + 底部面板 + 右侧 AI 面板 | 左任务列表 + 中对话 + 右工具面板 |
| 代码呈现 | 原生编辑器 + Tab / 多标签 | 工具面板中的 `solo_ide_app`（IDE 应用页签） |
| 产物形态 | 文件变更 | 文件 + 浏览器预览 + 文档 + 部署 |
| 典型任务 | 局部修改、补全、解释 | 从 0 建站、跨文件改造、多智能体协作 |
| 审批模型 | 编辑审阅（accept/reject） | 工具调用审批 + 自动接受编辑（可配置） |
| 证据 | E1/E7/E10 | E1/E7/E11 |

**能力边界（官方口径）**：SOLO「以 AI 为主导，自动规划并执行从需求理解、代码生成、测试，到成果预览和部署的全流程」（E7）。IDE 模式保留完整 VS Code 能力（调试、Git、扩展市场），SOLO 侧则用工具面板替代传统 IDE 布局。

### 1.4 模式切换方式

- 入口：**左上角标题栏的模式切换按钮**。E7 原文：「使用界面左上角的模式切换按钮，将 TRAE 的模式切换至 SOLO」；英文博客「Just one switch on the top left…」（E9）。
- 实现：命令 `trae.solo.mode.toggle`（E1，`trae_ids` 第 84 项）；标题栏类名 `.solo-mode .titlebar .icube-mode-tab`；埋点 `tab_toggle_click`、`top_bar_settings_click`（E1）。
- 切换有动画状态：`xb.IDE_TO_SOLO / SOLO_TO_IDE`（E1），标题栏还有三档缩放 `soloTitlebarScaleContext = MINI/MIDDLE/LARGE`（E1）。
- **结论**：模式切换不是"打开一个面板"，而是**工作台布局整体换壳 + 过渡动画**，这是复刻时最容易低估的点。

---

## 2. 信息架构

### 2.1 IDE 模式窗口分区

| 区域 | 承载内容 | 证据 | 可信度 |
|---|---|---|---|
| 顶部标题栏 | 窗口控制、**模式切换 Tab**、顶部设置入口 | E1 CSS `.icube-mode-tab`；E1 埋点 `TopBarSettingsClick` | 已验证 |
| 左侧活动栏 | 资源管理器/搜索/源代码管理/扩展等 VS Code 视图容器 | E1（VS Code 1.107.1 底座）；E10 | 高置信 |
| 左侧侧边栏 | 文件树、搜索、SCM、扩展市场 | 同上 | 高置信 |
| 中央编辑器区 | 多标签编辑器、diff 编辑器、Markdown 预览、多文件编辑（`icubeMultiEdit`） | E1 `contrib/icubeMultiEdit` | 已验证 |
| 底部面板 | 终端 / 输出 / 问题 / 调试 | VS Code 底座 | 高置信 |
| **右侧 AI 面板** | 主对话面板、历史会话、上下文引用、模型选择 | E7/E11「主对话面板位于 TRAE 右侧」 | 高置信 |
| 状态栏 | 账户/积分、索引/知识状态、语言、Git 分支（分支图标用品牌绿） | E1 CSS `.tab-branch-icon` 用 `--vscode-icube--text-text-brand` | 高置信 |

> **未实测**：由于本机未授予终端"屏幕录制"权限，无法对 3.4.13 实机截图；上表"右侧 AI 面板"位置来自官方文档与第三方一致描述，非像素级实测。

### 2.2 SOLO 模式三栏

官方定义：从左到右为**任务管理面板 / AI 对话面板 / 工具面板**（E7）。工具面板按需展开编辑器、文档、浏览器、终端。

包内枚举给出了工具面板**全部页签类型**（E1，`Ot`）：

| 枚举值 | 页签 | 说明 |
|---|---|---|
| `solo_empty` | 空态 | 无工具时的占位 |
| `solo_ide_app` | IDE 应用 | 唯一被视为"编辑器"的页签（`isSoloEditor`） |
| `solo_browser` | 浏览器 | 内置浏览器预览 |
| `solo_side_chat` | 侧边对话 | 对话副面板 |
| `solo_terminal` | 终端 | 智能终端 |
| `solo_doc` | 文档 | Doc 视图（`.trae/documents`） |
| `solo_diff_view` | 变更视图 | diff 审阅 |
| `solo_supabase` | Supabase | 数据后端集成（可独立窗口，E5） |
| `solo_figma` | Figma | 设计稿接入 |
| `solo_canvas` | 画布 | 可视化画布 |
| `solo_design_library` | 设计库 | 设计资产 |
| `solo_deepwiki` | DeepWiki | 代码库文档化 |
| `solo_integration` | 集成 | 第三方集成 |
| `solo_custom_agent` | 自定义智能体 | 多智能体 |
| `solo_agent_extension` | Agent 扩展 | 扩展型智能体 |
| `solo_marketplace` | 市场 | 插件/技能市场 |
| `solo_settings` | 设置 | 面板内设置 |
| `solo_lark_doc` | 飞书文档 | 办公集成 |

判断逻辑（E1）：`isSoloExtendTool(x) = x !== IDE_APP && x !== EMPTY`；说明"IDE 应用页签"与"扩展工具页签"在布局与生命周期上是两类对象。

### 2.3 面板折叠/拖拽/分屏规则

- VS Code 底座天然支持：视图容器拖拽换位、编辑器组分割、面板最大化/折叠、侧边栏宽度拖拽。
- Trae 专有面板是否支持**自由拖拽成浮动窗口**：包内存在 `trae.floatingChat.enabled`、`floatingChat.panelType`、`floatingChat.size`、`floatingChat.buttonIcon`（默认 `traebao`），说明**侧边对话可切换为悬浮形态**（E1）。是否可拖到任意区域：**待确认**。
- SOLO 工具面板：`soloModeTabCountContext`、`icube.soloLite.closeActiveToolPanelTab`（关闭当前工具页签）证明其为**多页签容器**；页签数量与宽度联动（`soloModeTabCountContext`）——**高置信推断：页签越多，单页签越窄**，具体阈值**待实测**。

---

## 3. 功能模块清单（模块级穷举）

> 详细逐项矩阵见 `features-matrix.csv`，本节给模块级结论与关键证据。

### 3.1 Chat 体系（4 种对话载体）

| 载体 | 入口 | 证据 | 可信度 |
|---|---|---|---|
| 侧边对话（Side Chat） | 右侧 AI 面板；`Cmd/Ctrl + U` | E8/E11 | 高置信 |
| 行内对话（Inline Chat） | 选中代码后 `Cmd/Ctrl + I` | E8 | 高置信 |
| 悬浮对话（Floating Chat） | 设置项 `trae.floatingChat.enabled` + 自定义 `shortcut` | E1 | 已验证（存在），快捷键值**待确认** |
| SOLO 对话 | SOLO 中栏 | E7 | 已验证 |

- 历史会话：官方入口"右上角历史会话"（E11）；支持 **Fork Chat（创建会话副本）**（E11，官方论坛/文档）。
- 多会话并行：IDE 侧边多标签；SOLO 左侧任务列表**每个任务独立上下文与 To-Do List**（E10 社区实测原文：「每个任务都有独立的上下文和 To-Do List」）。
- 消息队列：`AI.soloLite.messageQueue.mode`，枚举 `queue | steer`，默认 `queue`。含义（E1 原文）：「Controls the default follow-up behavior when AI is running: queue messages or steer the current run.」——即"排队等待"或"插话引导当前运行"。
- 主动提问：`AI.agent.v2.ide.proactiveQuestioning`、`AI.agent.v2.solo.proactiveQuestioning`，默认 true（E1）。
- 行内翻译：`AI.soloLite.inlineTranslation.enable`，默认 true，「hover-to-translate on AI messages」（E1）。

### 3.2 代码补全：品牌名 **Cue**

包内证据（E1）：`trae.acceptAllEdits`、`trae.selectNextEditRecommend`（标题 `Cue-Pro Select Next`）、`trae.selectPrevEditRecommend`、`trae.ide.cue.*`、`trae.tab.enableCueFlow`、`trae.tab.enableCueIntent`、`trae.tab.enableSmartEdit`、`trae.tab.enableAutoImport`、`trae.tab.enableAutoRename`、`trae.tab.enableAutoCompletion`、`trae.tab.cueSuggestFirst`、`trae.tab.snoozeSecs`。

官方文案：`Cue (context understanding engine)`；「暂时关闭 cue 编辑建议，可随时重新恢复」（E1 nls）。
能力分层（高置信推断）：
1. **Tab 补全**（inline completion）；
2. **Cue Flow**：多行/连续修改建议，可 `selectNext/Prev` 切换；
3. **Cue Intent**：修改点预测与跳转（"下一步该改哪里"）；
4. **SmartEdit**：智能编辑动作；
5. **AutoImport / AutoRename**：自动导入、智能重命名（E5 v2.0.10）。

快捷键（E1 `ai-completion` 扩展 package.json 原文）：`Tab` 接受全部编辑；`Shift+Tab` 接受下一行；`Cmd/Ctrl+Right` 接受单词；`Escape` 关闭建议。
另有 `Cue-Pro` 为企业版能力：`Cue-Pro is not available for your current enterprise plan.`（E1）。

### 3.3 Builder

- 历史：Builder / Builder with MCP 曾是独立智能体，**v3.5.56 合并为 Agent**，SOLO Coder 更名 SOLO Agent（E5 原文）。
- 因此 3.4.13 时代仍可能保留 Builder 入口，但 v3.6 已收敛为统一 Agent。复刻建议：**按"Agent + 场景模板"建模，而非为 Builder 单开一套运行时**。

### 3.4 终端智能

- 设置项：`trae.terminal.maxAIInstance`、`trae.terminal.disableInjectAIPrompt`、`trae.terminal.disableSafeRemoveAlias`、`trae.terminal.launchTimeout`、`trae.terminal.maxCachedTerminals`（E1）。
- 含义推断：终端内可并发多个 AI 实例、可关闭注入的 AI 提示、禁用"安全删除别名"（rm 保护）——**高置信**。
- 命令审批：`AI.toolcall.v2.command.mode`（分 `ide / solo / soloMtc / scheduledTask` 四个场景），另有 `allowList / denyList`（E1；E2 实测用户配置 `["cd","git"]`）。

### 3.5 浏览器预览 / 网页操作

- 独立二进制 `modules/browser-bridge/browser-bridge`（1.38MB，含 VERSION 文件）（E1）。
- 设置：`AI.agent.v2.browserAutomation` 枚举 `off | browserTab | chrome`，默认 `browserTab`；`browserAutoScreenshot` 默认 true（动作后自动截图进对话）；`browserPictureInPicture` 默认 true（浮窗预览）；`browserRecordReplayEnabled`（录制回放）（E1）。
- 预览权限：`trae.preview.permission`、`trae.preview.navigationPermission`；E2 中用户实际配置了 `solo-remote-file:` 授权（E2）。
- 工具族命名：`BrowserNavigate/BrowserClick/BrowserType/BrowserScroll/BrowserSearch/BrowserTakeScreenshot/BrowserConsoleMessages/BrowserNetworkRequests/BrowserFillFormField/BrowserEvaluateScript/BrowserGetBoundingBox/BrowserSelectOption/BrowserHandleDialog/BrowserHandOver`（E1 agent 库字符串）。**说明 Trae 自建了一套浏览器工具协议，而非简单外链 preview。**

### 3.6 Doc / 文档

- SOLO Doc 页签（`solo_doc`）+ `.trae/documents`（E1）。
- SOLO 中打开 Markdown 默认进入**可实时编辑的预览视图**（E5，v3.5.47 段）。
- Mermaid 在 SOLO DocView 中渲染（E5）。
- 另有 `.trae/specs`（E1）用于 Spec 模式产物（E5：v3.5.31 Spec 模式 + `/plan`、`/spec` 指令）。

### 3.7 MCP

- 三类入口（E11）：内置 MCP 市场一键添加、手动 JSON、**项目级 MCP**（`.trae/mcp.json`，需先开启"启用项目级 MCP"开关）。
- 传输：stdio / SSE / Streamable HTTP；支持 `${workspaceFolder}` 变量与超时环境变量（E11）。
- OAuth：完整授权/运行/调用/解除授权（E5 v3.5.51）；包内 `trae.mcp.oauth.port`、`oauth.fileStoragePath`（E1）。
- 企业/个人差异：`trae.mcp.beta.enableWorkspaceMcp`、`trae.mcp.enableWorkspaceMcp`（E1）——**workspace 级 MCP 在包内存在，但对外术语为"项目级"**。
- 内置 MCP 扩展 `byted-solo.builtin-mcp` 还注册了 **Computer Use / Record Replay** 命令（`icube.computerUse.*`、`icube.recordReplay.*`、`icube.common.commands.computerUse.captureWindow`）（E1）——说明 Computer Use 通过内置 MCP 暴露给 Agent。

### 3.8 Agent 工具集（工具能力面）

由包内字符串与设置项可确认的工具域（E1）：

| 工具域 | 具体能力 | 证据 |
|---|---|---|
| 文件读 | 读文件、按行范围读、读目录树 | `Read`, `LS`, `Glob`（E1 agent 库；`checkpoint.sh` 示例提到 Grep/LS/Write） |
| 文件写 | 写文件、编辑、删除、重命名 | 错误串「File modified since it was read. Read it again before editing.」/「Access denied. Edit operations are restricted to the working directory.」 |
| 检索 | Grep/正则搜索、语义/相似代码、代码索引（CKG） | `modules/ckg`（port 50000）、`testGetGrepSearchTool`、`testGetSimilarCode` |
| 终端 | 执行命令、开终端、命令轮询、后台任务 | `AI.agent.shellOpenTerminal`、`shellExecIdleTimeout`、`background` 命令任务中心（E5） |
| 浏览器 | 见 3.5 | E1 |
| 桌面 | Computer Use（截屏、坐标空间、UI 树动作、审批模式） | `AI.ide.computerUse.enable`、`coordinateSpace`、`uiTreeActionExcludeList`、`screenshotMode` |
| 截图 | Appshots：快捷键 `AI.appshots.shortcut` + 提示音 `hotkeySoundEnabled` | E1 |
| 任务 | Todo 列表（`todo_write`）、任务折叠 `AI.task.autoFold` | E1；DB 表 `todo_list` |
| 代码执行 | Code Mode / Exec 工具，沙箱内写并运行代码 | `AI.soloLite.codeAsTool.enable` 原文：「Enable Code Mode (Exec tool) in Solo Lite, allowing AI agent to write and execute code in sandbox.」 |
| 记忆 | 用户画像/项目记忆读写 | `~/.trae-cn/memory/**`（E2） |
| 知识 | 远程知识库 | `AI.knowledges.remoteServiceBaseUrl`、`debugPanelEnabled` |
| 技能 | SKILL.md 加载与执行 | `AI.skills.enableAgentsDir`（`.agents/skills`） |

### 3.9 上下文引用（@）

- 官方 @ 菜单：File / Folder / Doc / Past Chats / Rule / Agent / Problems（E11）。
- v3.6.1-3.6.4 起改为**统一 @ 菜单**，可按类别浏览与搜索（E5 原文）。
- 代码块与终端输出：选中后"添加到对话"（E11 工具面板）。
- 隐式上下文：活动编辑器可自动作为上下文（VS Code Chat 设置 `chat.implicitContext`，E1 nls 中文："允许自动将活动编辑器用作指定聊天位置的聊天上下文"）。
- 移除附件：聚焦附件按 `Delete/Backspace`（E1 nls）。

### 3.10 图片与截图输入

- 图片：拖拽/粘贴/上传（E11）。
- 截图：Appshots（`AI.appshots`，独立于 Computer Use 的快速截图入口），需要屏幕录制与辅助功能权限（E1 nls：「Appshots need Screen Recording permission for SOLO Computer Use.」）。

### 3.11 模型选择器与上下文占用

- 模型选择器位于**输入框右下角**（E6 原文）。
- 上下文占用：每轮结束后底部显示"模型可用的上下文窗口，以及本轮对话的上下文使用率"，旁有"压缩"按钮（E11）。
- Auto 模式：系统按速度/性能/资源自动选模型；**开启 Auto 后不调用自定义模型**（E11 auto-mode）。

---

## 4. Agent 流程细节

### 4.1 一次任务的端到端链路（综合 E1/E5/E11）

```
用户输入
  → 上下文装配（隐式活动文件 + @引用 + 规则(4种生效) + AGENTS/CLAUDE + 记忆 + 技能）
  → 意图判定（问答 or 任务；是否需主动提问）
  → 计划（可选：/plan、/spec；生成 TODO 列表）
  → 工具调用循环（读→搜→改→跑→验），工具卡片流式展示
  → 变更落盘（写文件 / 执行命令 / 浏览器动作）
  → diff 审阅（逐块接受/拒绝；整文件 Cmd+Enter / Cmd+Backspace）
  → 快照与回退（每个可回退节点写 snapshot + revertible 标记）
  → 完成摘要 + 通知（音效/横幅/菜单栏图标）
```

### 4.2 工具调用展示

- 每类事件在对话中成为独立卡片（E10 DataCamp 原文：「Each event…appears as a distinct element, making it easy to follow the Builder's process」）。
- 包内可见卡片相关状态：`AgentExtensionTool`、`input_schema`、`RuntimeEnvironment`、`Launch terminal failed with timeout error.` 等（E1）——即工具卡需展示**参数 schema、运行环境、耗时/超时**。

### 4.3 diff 预览与接受/拒绝

| 粒度 | 操作 | 证据 |
|---|---|---|
| 整个变更块/文件 | 接受 `Cmd/Ctrl + Enter`；拒绝 `Cmd/Ctrl + Backspace` | E11 |
| 单处变更点 | `^Y`（Control+Y） | E11 |
| Cue 建议 | `Tab` 接受 / `Esc` 关闭；`Shift+Tab` 接受下一行 | E1 |
| 全部编辑 | `trae.acceptAllEdits` 命令 | E1 |

- 审阅模式：`AI.toolcall.reviewMode.ide/solo`，枚举 `default | latest | skip`（E1）——对应"每条都审 / 只看最新 / 跳过审阅"。
- 自动接受：SOLO 编辑器工具中文档写明"代码生成完毕后将被自动接受"，再用"查看变更"审阅（E11）。这是体验分水岭：**IDE 模式默认逐块审，SOLO 默认自动接受+事后审**。

### 4.4 Checkpoint / 回滚

- 对外文案：**"回退"**，官方明确「侧边对话仅支持回退至最近 10 轮会话内」；消息悬浮后点回退图标，弹窗列出受影响文件（E11）。**没有名为 checkpoint 的按钮**（重要：复刻时不要生造 UI 名）。
- 底层实现（E1）：
  - Agent 原生进程 `modules/ai-agent`，socket `40005`；
  - `DB_PATH=$ICUBE_MODULAR_DATA_DIR/ai-agent/database.db`；
  - `FILE_BASE_DIR=$ICUBE_MODULAR_DATA_DIR/ai-agent/snapshot`（**文件级快照目录**）；
  - 数据库字段：`revertible`、`history_todo_list`、`merged_todo_list, hash` —— 说明可回退节点与 TODO 快照一起持久化。
- 语义差异：**"回退"= 回退文件 + 回退对话上下文**，不是单纯 git 操作。第三方 bug 报告印证：用户"中止回答后回退"，右侧对话上下文被清空（E10 forum 463121）——说明回退与上下文快照强耦合。

### 4.5 中断、继续、重试

- 中断：停止按钮；`AI.task.customInterruptSound` 存在专属"中断"提示音（E1）。
- 继续：消息队列 `queue`（排队）/ `steer`（插话引导），默认 queue（E1）。
- 重试：模型失败可退积分（E4：「请求因底层模型报错或死循环而失败」支持退还）；工具层错误串覆盖：文件被外部修改需重读、命令超时、终端 profile 探测失败等（E1）。
- 失败恢复：`AI.soloOne.finishCollectStrategy` 枚举 `toolcall_type | file_suffix`（按工具调用类型或文件后缀收集"完成产物"）——说明"任务完成"判定是可配置的启发式。

### 4.6 多步计划（TODO）

- 数据库存在 `todo_list` / `history_todo_list`（E1）；任务卡可折叠（`AI.task.autoFold` 默认 true）。
- 官方：SOLO Plan 模式生成 `plan.md`，确认后逐项执行；已完成任务折叠为摘要（E11）。
- 写入门控：包内校验器字符串 `todoWriteCalls`、`todoWriteAllowed: false`（E1）——存在**是否允许 Agent 写 TODO 的策略开关**。

### 4.7 长任务与并发

- 云端任务 + 定时任务（E5 v3.6.0）；套餐限制**云端任务并行数 2/10/10/20**（E4，Lite/Pro/Pro+/Ultra）。
- 本地：多会话并行（侧边多标签 / SOLO 多任务卡）。
- 后台命令：v3.6.1「优化后台命令任务中心，已手动关闭或不可用的命令自动停止轮询」（E5）。
- 并发上限设置：`trae.terminal.maxAIInstance`、`resourceUsageReportThreshold`（资源占用过高触发堆快照上传诊断，E1 nls）。

---

## 5. 交互与状态

### 5.1 已知快捷键（仅列有证据的）

| 动作 | macOS | Windows | 来源 | 可信度 |
|---|---|---|---|---|
| 打开侧边 AI 对话 | `Command + U` | `Ctrl + U` | E8 | 高置信 |
| 打开行内 AI 对话 | `Command + I` | `Ctrl + I` | E8 | 高置信 |
| 接受整文件变更 | `Command + Enter` | `Ctrl + Enter` | E11 | 高置信 |
| 拒绝整文件变更 | `Command + Backspace` | `Ctrl + Backspace` | E11 | 高置信 |
| 单处变更接受 | `Control + Y`（`^Y`） | — | E11 | 高置信 |
| Cue 接受 / 关闭 | `Tab` / `Esc` | 同 | E1 | 已验证 |
| Cue 接受下一行 | `Shift + Tab` | 同 | E1 | 已验证 |
| Cue 接受单词 | `Command + Right` | `Ctrl + Right` | E1 | 已验证 |
| SOLO 工具面板 | `Option + Command + /` | `Ctrl + Alt + /` | E8 | 高置信 |
| AI 生成 Commit Message | `Command + G` | `Ctrl + G` | E5（v0.3.5） | 中置信 |
| 打开文件快照 | 命令面板 `Open File Snapshot` | 同 | E1 nls | 已验证（命令存在） |

**未证实**：Builder 独立唤起键、悬浮对话默认快捷键、Appshots 默认快捷键（均为可配置项，值未在包内明文出现）。

### 5.2 状态与反馈

| 状态 | 表现 | 证据 |
|---|---|---|
| 空态 | SOLO 工具面板 `solo_empty`；对话空态引导 | E1 |
| 加载态 | 流式输出 + 工具卡进度；终端启动超时提示 | E1 |
| 错误态 | 工具级错误串（文件只读/外部修改/权限拒绝/命令不存在/MCP 未就绪） | E1 |
| 阻塞态 | 等待审批（命令/文件/Computer Use/MCP） | E1 |
| 完成态 | 完成音效 + 结束横幅 + 菜单栏图标 | `AI.task.endSound`、`endBanner`、`showMenuBarIcon` |
| 中断态 | 专属中断音效 | `AI.task.customInterruptSound` |
| 等待用户 | 专属等待音效 | `AI.task.customWaitingSound` |

### 5.3 权限申请弹窗

- 命令执行：`AI.toolcall.confirmMode`（`autoRun | default`）+ 按场景 `command.mode` + allow/deny 列表 + **自动批准规则**（nls：「已添加自动批准规则 {0}」「已通过规则 {0} 自动审批」「已通过规则 {0} 拒绝自动审批」）（E1）。
- 文件操作：`AI.toolcall.v2.fileOp.mode` + `allowPaths`（E1）。
- MCP：`mcp.autoRun`（每个场景独立：ide/solo/soloMtc/scheduledTask）（E1）。
- 桌面控制：`AI.ide.computerUse.appApprovalMode`（枚举 `need_approval | full_access`）+ 已批准应用列表 `listApprovedApps / removeApprovedApp`（E1）。
- 系统权限（macOS TCC）：屏幕录制、辅助功能；`windowCapture.checkPermissions / openPermissionSettings`（E1）。

### 5.4 其他交互

- 拖拽上传：文档支持拖拽/粘贴图片（E11）；文件拖入输入框**未实测**。
- 右键菜单：VS Code 原生菜单（含"添加到对话"）；Trae 专有右键项**待确认**。
- 通知：`trae.notification.enableAccountNotifications / FeedbackAndSurveys / OffersAndPromotions / TipsAndSuggestions`（E1）。

---

## 6. 设置体系

### 6.1 账户与登录（中国版）

手机号、抖音账号、苹果账号、稀土掘金账号（E11 引述；**未在本机实测登录页**）。签到入口：点击头像 → 菜单"签到"（E4 原文）。

### 6.2 模型与 Provider

| 配置项 | 说明 | 证据 |
|---|---|---|
| 预设服务商 | TRAE 预设服务商 + 模型列表，填 API Key 即可 | E6 |
| 自定义配置 | API 格式（OpenAI Chat Completions / Anthropic Messages）、请求地址（完整 URL 或 Base URL）、模型 ID、鉴权信息 | E6/E11 |
| 高级参数 | 上下文窗口、工具调用轮数、思考模式、Temperature/TopP/TopK | E11 |
| Auto 模式 | 自动选内置模型；开启后不调用自定义模型 | E11 |
| 自定义模型计费 | **不消耗积分** | E4 原文 |

### 6.3 Agent 行为配置（真实键名，E1/E2）

```
AI.toolcall.confirmMode                     autoRun | default
AI.toolcall.reviewMode.ide / .solo           default | latest | skip
AI.toolcall.v2.command.mode                  按场景(ide/solo/soloMtc/scheduledTask)
AI.toolcall.v2.command.allowList / denyList
AI.toolcall.v2.fileOp.mode / allowPaths
AI.toolcall.v2.<scene>.mcp.autoRun
AI.soloLite.messageQueue.mode                queue | steer
AI.task.autoFold / endSound / endBanner / showMenuBarIcon
AI.task.customCompleteSound / customInterruptSound / customWaitingSound
AI.agent.v2.ide.proactiveQuestioning         boolean
AI.agent.v2.solo.proactiveQuestioning        boolean
AI.agent.v2.browserAutomation                off | browserTab | chrome
AI.agent.v2.browserAutoScreenshot            boolean
AI.agent.v2.browserPictureInPicture           boolean
AI.agent.v2.browserRecordReplayEnabled        auto | off
AI.soloLite.codeAsTool.enable                 boolean（沙箱内写并执行代码）
AI.soloLite.inlineTranslation.enable          boolean
AI.ide.computerUse.enable / appApprovalMode / screenshotMode / coordinateSpace
AI.rules.importAgentsMd                      默认 true
AI.rules.importClaudeMd                      默认 false
AI.skills.enableAgentsDir                    默认 true（.agents/skills）
AI.task.autoFold                             默认 true
```
（以上默认值均来自 E1 配置 schema；`AI.toolcall.v2.command.allowList` 在 E2 中实测被设为 `["cd","git"]`）

### 6.4 编辑器 / 网络 / 遥测

- 编辑器：VS Code 全量设置（`editor.fontSize`、`formatOnSave`、`autoSave`、`files.exclude` 等，product.json `commonlyUsedSettings` 11 项）。
- 代理：`trae.network.proxy.mode`、`proxy.manual.proxy`、`proxy.manual.noProxy`、`network.certificate`、`network.setEnableCaStore`（E1）。
- 遥测：product.json `enableTelemetry`；通知细分开关（E1）。
- 诊断：`trae.system.diagnosis`、`resourceUsageReportThreshold`（内存过高采集堆快照，可取消）（E1 nls）。

---

## 7. 规则与记忆

### 7.1 规则（已验证，E2+E3）

| 项 | 事实 |
|---|---|
| 全局规则目录（文档） | macOS/Linux `~/.trae/user_rules`；Windows `%userprofile%/.trae/user_rules` |
| 全局规则目录（**CN 实测**） | `~/.trae-cn/user_rules.md` 与 `~/.trae-cn/user_rules/`（因 `product.json dataFolderName=".trae-cn"`） |
| 项目规则 | `<项目>/.trae/rules/*.md`（也支持 `.trae-cn/rules/`，E1 路径判断同时匹配两者） |
| 4 种生效方式 | 始终生效（`alwaysApply:true`）、指定文件（`globs`）、智能（`description` 语义匹配）、手动（`@Rule`） |
| 优先级 | 「@Rule 的优先级最高」；`AGENTS.md` 与 `.trae/rules` 的优先级官方未说明 |
| 嵌套 | 递归读取，最多 **3 层**（E1 常量 `t=3` 与 E3 一致） |
| 子目录规则 | 任意子目录下 `.trae/rules/`，当提及/读取该目录文件时自动生效 |
| Commit 规则 | `scene: git_message` 字段，专属生成规则（E3/E5） |
| 兼容文件 | `AGENTS.md`（默认导入）、`CLAUDE.md` / `CLAUDE.local.md`（默认不导入），需在"设置 > 规则与记忆 > 导入设置"开开关（E1/E3） |
| 规则源类型 | 包内枚举 `Dm = { trae, agents, claude }`——即三套规则源并列加载（E1） |

### 7.2 记忆（E2+E11）

```
~/.trae-cn/memory/
├── user_profile.md                     # 跨项目用户画像
└── projects/
    └── <project-path-slug>/
        ├── YYYYMMDD/
        │   ├── topics.md               # 主题级摘要
        │   └── session_memory_<id>.jsonl  # 会话级明细
        └── project_memory.md           # 项目级规则/约束
```
- 官方：全局 `~/.trae/memory/user_profile.md`、项目 `~/.trae/memory/projects/{project_path}/project_memory.md`；「记忆数据存储于本地，无法跨电脑共享」（E11）。
- **CN 实际根目录同样是 `~/.trae-cn`**（E2，已在本机验证存在 `memory/projects` 与 `user_profile.md`）。
- `memory-config.json`、`builtin_skills/`、`skills/` 并列（E2）——记忆、技能同属"用户级资产"。

### 7.3 上下文压缩

- 仅适用于内置 Agent（E11）。
- 触发：超过上下文窗口自动压缩；也可点"压缩"手动触发；新会话清空旧上下文（E11）。
- 相关设置/字符串：`AI.chat.uriQuery.maxLength`（URI 查询截断）、`AI.chat.uriQuery.maxDisplayLines`；包内 `compact`/`context` 相关多语言文案（E1）。
- 未证实：压缩算法（摘要 vs 结构化裁剪）、保留比例、压缩后是否可回看原文。

---

## 8. 账号与商业化（中国版，E4 已直读）

### 8.1 套餐

| | Lite | Pro | Pro+ | Ultra |
|---|---|---|---|---|
| 单月 | ¥49 | ¥99 | ¥239 | ¥699 |
| 连续包月 | ¥45（首月 ¥39） | ¥89（首月 ¥69） | ¥219 | ¥629 |
| 有效期 | 31 天 | 31 天 | 31 天 | 31 天 |
| 积分/月 | 2000 | 4000 | 12000 | 40000 |
| 云端任务并行上限 | 2 | 10 | 10 | 20 |
| 新模型优先体验 | / | / | / | ✅ |
| Seed 模型福利 | Seed-2.1-Turbo / Seed-Code 2.5 折 | 同 | 同 | 同 |

- 免费用户积分：每月登录 500、注册一次性 2000、每日签到 100、邀请各 500。
- 会员签到 200/日。
- 增购：1000 积分 = ¥50，档位 1000/2000/3000/5000/10000/20000，31 天有效。
- 消耗规则：**仅调用内置模型消耗积分**；自定义模型不计费；多类积分优先消耗最短有效期，同期奖励积分优先。
- 退还：仅"底层模型报错或死循环"退还；本地错误（如磁盘满）不退。
- 支付：抖音支付、支付宝、微信（连续包月不支持微信）。
- 不支持降级；同档位单月转连续包月可退余额（前提未开票）。

### 8.2 企业与团队

- 企业版分基础/团队/旗舰；支持人员、席位、用量管理与 OAuth2.0 SSO（E11，**未直读，中置信**）。
- 企业能力痕迹：`Cue-Pro is not available for your current enterprise plan.`（E1）证明按套餐做功能门控。
- 国际版按 Token 计费（Free/Lite/Pro/Pro+/Ultra），与 CN 积分体系不同（E11，**中置信**）。

---

## 9. 视觉与设计规范（真实取色，E12/E13）

### 9.1 品牌与主色

| 令牌 | 值 | 用途 |
|---|---|---|
| `icube--text-text-brand` | **#32F08C** | 品牌绿：模式切换 Tab、分支图标、强调文字 |
| `icube--text-text-brand-hover` | **#0FDC78** | 品牌绿 hover |
| `icube--bg-bg-brand` | #32F08C | 品牌背景 |
| `icube--bg-bg-brand-disabled` | #32F08C33 | 禁用态（20% 透明度） |

官方博客称主色为 **Intelligent Green**，品牌符号 **Pixel Pal**：5×7 像素网格、45° 旋转的双像素"眼睛"（E9）。

### 9.2 明暗主题（三套预设：Dark / Deep Blue / Light，E11）

| 语义 | Dark（默认） | Deep Blue | Light |
|---|---|---|---|
| 编辑器背景 | #1A1B1D | #181D27 | #FFFFFF |
| 活动栏/标题栏 | #222427 | #232A35 | #EDEFF2 |
| 前景文字 | #D1D3DB | #D1D3DB | #31353A |
| 链接 | #DADDE5 | #DADDE5 | #006AB1 |

**Solo Lite** 专属背景：`icube.lite.colorBg1=#25252D`、`colorBg2=#1D1C23`（E12）——轻量窗口比 IDE 更暗、更"沉浸"。

### 9.3 语义色

| 语义 | 值 |
|---|---|
| Success | #33C192（hover #5ED4AD，active #27B082） |
| Error | #F65A5A（hover #F86262，active #AD2020） |
| Warning | #DC8730（hover #F1A03F，active #C0701D） |
| 中性文字层级 | #D1D3DB（主）/ #9599A6（次）/ #666B75（弱） |
| 信息蓝 | #3579FF（链接/选中） |
| Diff 切换按钮 | #8D7AFF |

背景阶梯：`bg1 #1A1B1D` → `bg2 #222427` → `bg3 #2A2D31` → `bg4 #262626`；悬浮按钮 `#E0E2F2` + 5%/8%/12% 透明度三档。

### 9.4 圆角 / 字体 / 间距

- 圆角分布（E13 统计）：4px 最常用（160 次），其次 2px（73）、6px（59）、3px（56）、5px（43）、8px（19）；12px 用于胶囊按钮（`border-radius:12px;background:#32f08c1f`）。
- 字体：UI 继承系统；代码 `--monaco-monospace-font` 与 **JetBrains Mono**（E13）；多文件编辑有独立 `--multiEdit-family`。
- 间距：官方描述 2.0 改版为「tighter grids and more intentional whitespace」（E9）；具体数值**未实测**。

### 9.5 组件样式与动效

- 模式切换 Tab：`background:#32f08c1f`，hover 加深；`.not-allowed` 时降到 `#32f08c0f`（E13）。
- 悬浮窗按钮 `.icube-open-solo-lite-window-button`：12px 圆角 + 品牌绿 12% 底 + 品牌绿文字（E13）。
- 动效：模式切换存在 `IDE→SOLO / SOLO→IDE` 过渡状态与标题栏三档缩放（E1）；具体时长/缓动**未实测**。
- 骨架屏、Toast、Tab、输入框组件规范：**未实测**（Trae 对话 UI 由远程/内置 web 资源渲染，未在安装包内找到独立组件 CSS）。

> **截图说明**：尝试以窗口 ID 定向截取（`screencapture -x -l 1393`）失败，系统返回 "could not create image from window"，判定为**终端进程缺少屏幕录制权限**。本报告不含实机截图，相关 UI 结论均以文档/包内证据为准并标注置信度。截图目录 `assets/` 为空。

---

## 10. 版本演进（E5 已验证节选）

> 说明：CN 客户端与"全新 TRAE"版本号不同步；下表以官方更新日志为准，标注功能而非承诺版本号一致。

| 时间 | 版本 | 关键节点 |
|---|---|---|
| 2025-04-22 | CN v0.5.1 | 合并 Chat 与 Builder 面板；内置 MCP 市场；个人/项目规则 |
| 2025-06-05 | CN v0.6.1 | MCP 市场接入火山引擎，100+ Server；Streamable HTTP |
| 2025-06-11 | CN v0.6.2 | 上线 **Cue** 智能编程工具：多行修改、修改点预测与跳转 |
| 2025-07-18 | CN v2.0.0 | **SOLO 模式**（等待名单）、SOLO Builder 端到端 |
| 2025-08-08 | CN v2.0.10 | Cue 智能导入/重命名；浏览器多标签 |
| 2025-09-02 | 国际 v2.3.0 | IDE 模式新增 **Max mode** |
| 2025-11 | — | SOLO GA |
| 2026-01-06 | v3.5.18 | AGENTS.md / CLAUDE.md / CLAUDE.local.md 入上下文；规则 4 种生效方式 |
| 2026-01-13 | v3.5.21 | 技能上线；**记忆功能（Beta）** |
| 2026-01-23 | v3.5.24/25 | 项目级 MCP；全局/项目技能 |
| 2026-02-12 | v3.5.31 | SOLO Coder 新增 **Spec 模式**；移除 Plan 开关，改 `/plan` `/spec` |
| 2026-04-14 | v3.5.51 | 规则 3 层嵌套 + 子目录规则；MCP 全 OAuth；自定义模型可配请求 URL |
| 2026-05-08 | v3.5.56 | **Builder / Builder with MCP 合并为 Agent；SOLO Coder 更名 SOLO Agent** |
| 2026-06-10 | v3.5.66 | Hooks 上线 |
| 2026-06-17 | v3.5.67 | TRAE Enterprise；`.trae/agents` 子智能体 |
| 2026-06-23 | v3.5.69/70 | 仅保留内置 `Chat` 与 `Agent` 两类智能体 |
| 2026-09-20 | v3.5.9x | Marketplace 插件市场 |
| 2026-10-08 | v3.6.0 | **Agent 窗口**：跨项目多智能体、云端任务、定时任务、产物汇总；与 IDE 窗口自由切换+数据同步 |
| 2026-10-15 | v3.6.1–3.6.4 | 统一 @ 上下文菜单；TraeWork→TRAE 数据迁移；HTML Artifact 富预览分享 |

**稳定 vs 实验**：
- 稳定：Chat/Agent、Cue、规则、MCP、模型切换、终端、diff 审阅、回退。
- 实验/灰度：记忆（Beta）、Hooks、Chronicle、Computer Use、Appshots、Code Mode(Exec)、Solo Lite、Agent 窗口、Design 模式（仅营销页提及，**未证实**）。

---

## 11. 结论：复刻难点 Top 5

1. **多形态工作台与状态同步**：IDE / SOLO / Solo Lite / Agent 窗口四套壳，共用同一套会话与文件状态；模式切换带布局动画与标题栏三档缩放。复刻若只做"一个侧边栏"，产品形态即失真。
2. **Agent 运行时闭环**：工具调用 → 审批 → 落盘 → diff 逐块审阅 → 文件快照 → 回退（最近 10 轮），且"回退"同时回退文件与对话上下文。这是最容易做成"看起来像、用起来断"的部分。
3. **上下文工程**：4 种规则生效方式 + 3 层嵌套 + 子目录规则 + AGENTS/CLAUDE 双源 + 记忆（用户/项目/会话三级）+ 自动压缩 + 统一 @ 菜单。任何一环缺失都会导致"改错文件/忘约束"。
4. **模型与计费抽象**：内置模型 + 自定义 Provider（OpenAI/Anthropic 双协议）+ Auto 模式 + 积分口径 + 云端并行配额；计费只对内置模型生效，退款规则绑定失败类型。
5. **系统级集成与权限**：终端 AI、浏览器工具协议、Computer Use、Appshots 都要穿透 macOS TCC（屏幕录制/辅助功能）与命令 allow/deny 策略；策略必须"可解释"（用户实测最大抱怨就是"配了自动运行仍频繁确认"）。

---

## 12. 来源清单

1. 本机安装包 `/Applications/Trae CN.app`（Trae CN 3.4.13，product.json / workbench / extensions / modules）— E1
2. 本机用户数据 `~/Library/Application Support/Trae CN/User/settings.json`、`~/.trae-cn/` — E2
3. 规则（官方）— https://docs.trae.ai/ide/rules — E3
4. 套餐与计费（中国版，官方）— https://docs.trae.cn/ide_plans-and-billing — E4
5. 更新日志（官方）— https://docs.trae.ai/ide/changelog — E5
6. 内置模型 & 自定义模型（中国版，官方）— https://docs.trae.cn/ide_models — E6
7. SOLO 模式（官方）— https://docs.trae.ai/ide/solo-mode — E7
8. 快捷键（官方）— https://docs.trae.ai/ide/keyboard-shortcuts — E8
9. 官方博客 — https://www.trae.ai/blog/product_solo ；https://www.trae.ai/blog/product_new_look — E9
10. 第三方/社区 — https://www.datacamp.com/tutorial/trae-ai ；https://www.jiemian.com/article/12884241.html ；https://m.36kr.com/p/3848227262649350 ；https://forum.trae.cn — E10
11. 官方文档组 — https://docs.trae.cn/ide_chat ；https://docs.trae.cn/ide_context-compaction ；https://docs.trae.ai/ide/number-sign ；https://docs.trae.ai/ide/tool-panels ；https://docs.trae.ai/ide/add-mcp-servers ；https://docs.trae.ai/ide/memories — E11
12. 内置主题 `extensions/theme-icube/themes/*.json` — E12
13. `out/vs/workbench/workbench.desktop.main.css` — E13
