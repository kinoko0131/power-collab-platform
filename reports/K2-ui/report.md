# K2 桌面端产品界面 · 交付说明

> 作者：Sam（@sam）｜分支 `feat/product-ui`｜worktree `/tmp/product-ui`

## 1. 用户打开应用后能走完的完整路径

**一句话**：在空状态输入「把设置页接到 DeepSeek」→ 发送 → 消息流出现（用户气泡 + 助手流式文本）→ 右侧任务面板出现计划与步骤 → 点「批准计划」后按 D-37-01 自动推进到下一道 L0 → 弹出审批卡（300s 倒计时环 + 90s 软提醒，只有「拒绝 / 允许一次」）→ 允许一次 → 产出 3 个文件的 diff → 点「应用变更」→ 步骤收口到完成态（W-SETTLED），可继续对话。

> **口径修正（2026-11-03）**：以上完整路径是在 `?demo=1` 预览适配器上跑通的，只证明 **UI 通过**；生产通道的四步 `runStep / applyDiff / revertDiff / loadTask` 仍是 missing，**链路缺失**。生产态现在固定 `createUnavailableGateway()`，不再用 demo 数据冒充可用。详见 §13 与 `contract-requests.md` §4。

整条链路不是写死 UI：全部经过 `machine.ts` reducer 与 `controller.ts`，截图前的走查用真实点击（Playwright）驱动。

## 2. 第一屏现在长什么样

纯白主区、大留白、发丝线分隔（2026-11-03 修复后实测，1440×900）：

- 左侧 **300px** 侧栏（`#F5F5F5` 底 + 1px `#F0F0F0` 右边线，均落在 token `--pc-sidebar-bg/--pc-sidebar-line`），首行品牌「电力协作平台 + 本地版」，其下「新建任务」32px 胶囊 + `⌘N`，5 项主入口 + 3 项页面入口（各 32px 高、**14px 字、16px 图标、36px 节距**、6px 圆角），「项目」分区标题 + 4 个 16px 线性图标。
- 主区居中：**34px/600** 标题 `#111827`，顶边实测 **y=534.6（59.4%）**，下距 **65px** 是 **799px** 宽、**155px** 高（实测 155.4）的 composer（1px `#E6E8EB`、12px 圆角、`0 1px 2px rgba(0,0,0,.04)`）。
- composer 两段：上段工作区行**已移入卡片内**（文件夹图标 + 路径 + 右箭头，可点击换目录）；下段 1px 分隔线，左「+」、权限（橙点 + 完全访问/标准/只读）、模型（logo + 名称），右麦克风 + **32px / r10** 发送键（颜色 `--pc-send-bg` = `--pn-brand-primary` `#1569B1` 蓝色系，**未引入参考图绿色**）。
- 下方 **29px 高、gap 11px、r14.5** 的 4 个快捷胶囊；页面底部留白约 57px，按参考收敛。
- 左上角仅一个 24px 返回箭头，没有粗重顶栏。

## 3. 页面清单

| 页面 | 实现文件 | 说明 |
| --- | --- | --- |
| PG-WORKBENCH | `views/pages.ts` + `views/empty-state.ts` + `views/conversation-view.ts` + `views/task-panel-view.ts` | 会话列表 + 对话主区 + 300px 任务面板（计划/步骤/工具调用时间线/预授权撤销） |
| PG-CHAT | `views/plan-card.ts` + `views/approval-card.ts` | 计划卡、审批卡、流式文本、六态切换 |
| PG-DIFF | `views/diff-view.ts` | 280px 文件栏 + 逐文件 diff（hunk 接受/拒绝）+ 应用/回退 |
| PG-TERMINAL | `views/terminal-view.ts` | 只读命令输出 + 取消 |
| PG-SETTINGS | `views/settings-view.ts` + `settings-client.ts` | DeepSeek Key/私有化端点/插件与 Skills/主题与动效 |
| 命令面板 | `views/palette.ts` | `⌘K` 六条动作，可执行 |
| 只读面板 | `views/pages.ts` | 插件市场 / 自动化 / 模板库 / 我的产物 |

## 4. 六态实现方式

`machine.ts` 的 `toWorkState(task)` 把运行时 11 态投影为 `W-DRAFT / W-PLAN / W-RUN / W-GATE / W-HOLD / W-SETTLED`，视图只消费投影，不各自判断：

- **D-37-01**：`plan.approved` 后 `advance()` 自动把下一步置 running 并 `pump()` 连续执行，直到遇到审批/变更/失败/完成才停。测试覆盖「批准 → s1 running → s1 done → s2 running」。
- **D-37-02**：`approval.decided{scope:'task'}` 写入 `preauth`（`PREAUTH_WINDOW_MS = 1_800_000`，可 `preauth.revoked` 撤销，`new.task` 清空不继承）。
- **审批窗口**：`APPROVAL_WINDOW_MS = 300_000`、`APPROVAL_SOFT_REMIND_MS = 90_000`，来自 `spec/12 §5.6`；卡片只读 `expiresAt`，`formatClock` 用 `Math.floor` 保证初始显示 `05:00`；超时由 `controller.tick` 写成 `denied(timeout)`。
- 点击「应用变更」前必须有 `checkpointId`，缺失时按钮禁用并显示原因（`spec/12 §5.4`）。

## 5. 参考截图元素 → 实现（数值对齐）

| 参考元素 | 实现（组件/类） | 尺寸与颜色 |
| --- | --- | --- |
| 左侧栏宽度 | `.pc-app` grid（`styles/app.css:156`） | **`300px`**；侧栏 `padding: 10px 12px 0` |
| 侧栏品牌行 | `sidebar.ts:131` `.pc-brandrow` | 32px 高；产品名 13px/600 + 「本地版」10px 徽标 |
| 侧栏底色 + 分隔 | `.pc-sidebar`（`app.css:191-192`） | `var(--pc-sidebar-bg)=#F5F5F5` + `1px solid var(--pc-sidebar-line)=#F0F0F0` |
| 新建任务胶囊 + 快捷键 | `sidebar.ts` `.pc-newtask` | 高 `32px`、圆角 `8px`、底 `#F7F8FA`、1px `#E6E8EB`、字 `12px`；快捷键 `⌘N` 11px `#6B7280` |
| 导航项 | `sidebar.ts` `.pc-navlist__item` | 高 `32px`、**节距 `36px`（gap 4px）**、圆角 `6px`、**图标 `16px`、字 `14px`**、hover `#F5F6F8`、过渡 `120ms` |
| 项目分区标题 + 4 图标 | `sidebar.ts` `.pc-projects__head` | 标题 12px `#6B7280`；图标按钮 18px，hover 底 `#F5F6F8` |
| 项目行 / 会话行 | `.pc-project` / `.pc-session` | 高 28px、字 13px、图标 14px；选中底 `#F5F6F8`（无彩色块） |
| 空状态标题 | `empty-state.ts` `.pc-hero__title` | **`34px / 600 / #111827`**，顶边 y=534.6（59.4%），下距 **`65px`** |
| composer 容器 | `composer.ts` `.pc-prompt` | **宽 `799px`、高 `155px`（实测 155.4）**、`1px #E6E8EB`、圆角 `12px`、阴影 `0 1px 2px rgba(0,0,0,.04)` |
| composer 上下文行 | `.pc-prompt__context` | **卡片内可点击行**：文件夹 14px + 路径 12px + 右箭头；无路径时显示「本地工作区 · 未选择会话」 |
| 内部分隔线 | `.pc-prompt__bar` | `1px #F0F2F4`（`--pc-border-soft`） |
| 「+」按钮 | `.pc-iconbtn` | 24px 方形、圆角 6px、hover `#F5F6F8` |
| 权限选择器 | `.pc-picker__button` | 橙点 `6px` `#D97706` + 13px 文字 + 12px 箭头 |
| 模型选择器 | `.pc-picker`（第二组） | 小 logo 14px + 13px 文字 + 12px 箭头 |
| 麦克风 | `.pc-iconbtn` + 提示 | 24px；点击弹「语音输入尚未启用，本轮请使用键盘输入。」 |
| 发送按钮 | `.pc-send`（`workbench.css:286`） | **`32px`、圆角 `10px`**、`--pc-send-bg=--pn-brand-primary #1569B1`（**蓝，不用参考图绿**）、图标 16px、白箭头；hover 用 `--pn-brand-deep #05427E`、active `scale(.98)`、禁用 opacity .34 |
| 工作区行 | `composer.ts:75` `.pc-prompt__context` | **已移入 composer 卡内**；文件夹图标 14px + 路径 + 右箭头，点击换目录，选后实测显示 `/work/grid-console` |
| 快捷胶囊 | `.pc-quick__pill` | **高 `29px`、gap `11px`、圆角 `14.5px`**、1px `#E6E8EB`、字 `12px`、hover 底 `#FAFBFC` + 描边 `#D8DCE1` |
| 顶部返回箭头 | `.pc-sidebar__back` | `24px`，无文字 |
| 面板切换 | `.pc-app__main > section` | 淡入 + `8px` 位移，`160ms`；`prefers-reduced-motion` 由 `motion.css` 归零 |
| 审批时间环 | `approval-card.ts` `.pc-ring` | `56px` 环，2px 描边，主色进度，中心 `mm:ss` |
| diff 文件栏 | `.pc-diff` grid | `280px + 1fr`；选中行左侧 `2px #2A5C96` |
| 终端输出 | `.pc-terminal__output` | 底 `#FAFBFC`、等宽 `12px`、`padding: 14px 28px` |
| 设置表单 | `.pc-settings__form` | `max-width: 760px` 单列、发丝线分节 |

产品名统一为「电力协作平台」，未复制参考产品的品牌标识、专有文案与图标资产；图标全部为包内自绘 1.5px 线性 SVG。

## 6. 控件可用性表

| 控件 | 触发行为 | 依赖通道 | 当前状态 |
| --- | --- | --- | --- |
| 新建任务 / `⌘N` | 建会话、清空对话、焦点落输入器、新会话置顶 | `aster.v1.session.create` → 失败时本地建草稿 | 可用（demo 走通；生产等待 K1） |
| 导航 5 项 | 真切换视图（工作台/插件/自动化/模板/产物） | 无（纯前端） | 可用 |
| 页面 3 项（变更/终端/设置） | 真切换视图 | 无 | 可用 |
| 项目区「新建」 | 原生目录选择 → 加入项目列表 | `aster.v1.workspace.pickFolder` | UI 通过 / 链路缺失；生产未装配时提示原因 |
| 项目区「筛选」 | 按名称过滤项目行（即时） | 无 | 可用 |
| 项目区「刷新」 | 重新拉取项目列表 | `aster.v1.project.list` | UI 通过 / 链路缺失；失败显示错误态 |
| 项目区「收起」 | 折叠/展开项目区，160ms 过渡 | 无 | 可用 |
| 项目行点击 | 设为当前工作区并加载该会话列表 | `aster.v1.session.list` | UI 通过 / 链路缺失 |
| 项目箭头展开 | 展开该项目的会话历史 | `aster.v1.session.list` | UI 通过 / 链路缺失 |
| 会话行点击 | 恢复消息/计划/状态 | `aster.v1.session.load`（桩 `loadTask`） | **UI 通过 / 链路缺失**；生产明确返回 `ASTER-IPC-UNIMPLEMENTED` |
| composer 输入 | 空文本发送禁用（hover tooltip 说明原因），有文本可发 | 无 | 可用 |
| `Enter` / `⌘Enter` 发送；`Shift+Enter` 换行 | 发送或换行 | `aster.v1.agent.send` | UI 通过 / 链路缺失 |
| 发送中「停止」 | 中止当前回合 | `aster.v1.agent.cancel` | UI 通过 / 链路缺失 |
| 「+」附件 | 原生文件选择 → chip，可单个移除 | `aster.v1.workspace.pickFolder` 同族文件选择 | UI 通过 / 链路缺失；未装配给可读原因 |
| 权限三档 | 下拉选择，带说明，下一次发送携带 | 无（随 `agent.send` 上送） | 可用 |
| 模型下拉 | 来自 `model.list`，切换持久化到本机偏好 | `aster.v1.model.list` | UI 通过 / 链路缺失 |
| 麦克风 | 点击明确提示未启用 | 无（语音未接入） | 明确禁用 + 可见提示 |
| 工作区「本地」 | 原生目录选择，标题/路径更新，下次会话使用该目录 | `aster.v1.workspace.pickFolder` | UI 通过 / 链路缺失 |
| 快捷胶囊 ×4 | 填入提示词模板并聚焦，不直接发送 | 无 | 可用 |
| 计划「批准 / 调整」 | 批准后自动推进；调整保留草稿 | `aster.v1.agent.approve` | UI 通过 / 链路缺失 |
| 审批「拒绝 / 允许一次 / 任务级」 | 决策；R3 仅拒绝/一次；300s 超时按拒绝 | `aster.v1.agent.approve` | UI 通过 / 链路缺失 |
| 预授权「撤销」 | 清空 preauth | 无（本地 reducer + 决策记录） | 可用 |
| diff「应用变更」 | 调 apply_patch 语义，无 checkpoint 禁用 | `aster.v1.agent.applyDiff`（桩 `applyDiff`） | **UI 通过 / 链路缺失** |
| diff「回退」 | 以 checkpoint 为锚回退 | `aster.v1.agent.revertDiff`（桩 `revertDiff`） | **UI 通过 / 链路缺失** |
| diff hunk 接受/拒绝 | 逐块决策并回传 | 同上 | UI 通过 / 链路缺失 |
| 终端「取消命令」 | 中止命令 | `aster.v1.agent.cancel` | UI 通过 / 链路缺失 |
| 设置保存 | `settings.save` 写密钥引用，回显 `keyRef` | 既有 `settings.get/save` | 可用（preload 注入即生效） |
| 插件/Skills/主题/动效 | 立即写本机偏好（`data-pc-motion`） | 无 | 可用 |
| `⌘K` 命令面板 | 6 条动作，回车执行 | 视动作而定 | 可用 |
| `Esc` | 关浮层/退出面板焦点，焦点回原处 | 无 | 可用 |

不存在「仅样式、无行为」的条目；不可用项均给出可见原因，不静默吞掉。

> **状态口径**：本表所有「UI 通过 / 链路缺失」表示交互与状态机已在 `?demo=1` 下验证通过，但真实 `window.aster.v1` 通道尚未提供对应方法；生产态固定走 `createUnavailableGateway()`，界面显示可读原因。不得把这些条目当成真实链路已通过。四个永久桩的签名见 `contract-requests.md` §4。

## 7. 主动删掉的装饰

1. 装饰性渐变与彩色空状态插画（第一版 hero 背景全部移除）。
2. 彩色徽标/标签墙 → 改成「小圆点 + 中性文字」。
3. 卡片套卡片与多重阴影 → 单层 1px 发丝线；全站只保留 composer 的 `0 1px 2px`。
4. 大于 16px 的大圆角堆叠 → 统一 8px / 12px 两档。
5. 常驻骨架屏 shimmer → 仅在列表加载时挂 `pn-motion-skeleton`，结束后移除。
6. hero 下方「预览数据」提示 → 收到侧栏页脚，作为数据源状态标识。
7. 选中导航项的蓝色底/蓝色图标 → 中性 `#F5F6F8` 底，唯一强调是主色按钮与焦点环。
8. 彩色统计卡、渐变标题栏（五页统一纯白页头 + 底部发丝线）。

## 8. 证据

截图（1440×900 逻辑分辨率，deviceScaleFactor=2，实际 2880×1800）：

| 文件 | 场景 |
| --- | --- |
| `reports/K2-ui/screenshots/workbench-empty.png` | 空状态工作台（首屏） |
| `reports/K2-ui/screenshots/chat-plan.png` | 对话 + 计划 |
| `reports/K2-ui/screenshots/approval.png` | 审批卡片（05:00 倒计时环） |
| `reports/K2-ui/screenshots/diff.png` | 变更审阅 |
| `reports/K2-ui/screenshots/settings.png` | 设置 |
| `reports/K2-ui/screenshots/login-default.png` | 登录页默认态（标记 96px，无进度环） |
| `reports/K2-ui/screenshots/login-entry-mid.png` | 登录入场中间帧（t=120ms，`scale 0.9978` / `opacity 0.946`） |
| `reports/K2-ui/screenshots/login-reduced-motion.png` | `prefers-reduced-motion: reduce`（全程静止） |
| `reports/K2-ui/screenshots/hero.png` | 首屏：28px 标记在标题上方 |
| `reports/K2-ui/screenshots/empty-state.png` | 空状态：「我的产物」唯一图形是 28px 标记 |
| `reports/K2-ui/screenshots/loading.png` | 加载态：描边进度环绕 logo，logo 不旋转 |

状态序列：`reports/K2-ui/states/` 下 `empty / typing / streaming / chat-plan-state / approval-state / diff-state / completed / permission-menu / palette`。

5 张主截图 sha256 互不相同（`ddd0883…`、`031ff45…`、`823864c…`、`f3c4c3b…`、`8324cc9…`）。state 序列中 `empty / chat-plan-state / approval-state / diff-state` 与对应主截图为同一帧，故哈希相同——它们用于「状态顺序」而非「互异证明」。

## 9. 测试

- **干净检出实测（2026-11-03）**：`rsync` 排除 `node_modules/.git/dist` 后 `pnpm install --frozen-lockfile --offline` → `pnpm test:unit`：**85 个文件 / 767 条全部通过，exit 0**。`apps/desktop` 已声明 `jsdom@25.0.1`，不再依赖仓库外的 `/tmp/k2-tools/jsdom`。
- **与验收方 49 files / 503 tests 的差异说明**：49/503 是 `844dcb6`（合并 `origin/main` 之前）的数字；当前 PR 分支已包含 `34c7ecc` 合并 `origin/main@46a46d1`，main 带来额外测试文件，故干净检出为 85/767。两者都是 exit 0；本分支没有新增测试文件。
- K2 新增 **69 条**：
  - `machine.test.ts` 22 条（六态投影、D-37-01 自动推进、300/90/30min 常量、软提醒边界、超时、预授权撤销与不继承）
  - `composer.test.ts` 11 条（空文本禁用 + tooltip、Enter/Shift+Enter、停止、附件增删、权限三档说明、模型、麦克风、审批期禁用、工作区、快捷胶囊）
  - `sidebar.test.ts` 7 条（5 项导航、`⌘N`、项目区 4 图标、筛选、展开、会话恢复、收起）
  - `approval-card.test.ts` 6 条（默认焦点拒绝、once/task、R3 限制、05:00 环、90s 软提醒、超时禁用）
  - `pages.test.ts` 13 条（diff 渲染/切文件/hunk/应用/回退/空态、终端渲染/取消、设置保存/偏好、命令面板、工作台与任务面板、只读面板）
  - `login.test.ts` 3 条（96px 标记与 i18n、进入按钮回调、加载态只显示外圈进度环且表单隐藏）
  - `flow.test.ts` 7 条（整链；拒绝；任务级预授权 30 分钟 + 撤销 + 不继承；回退；超时；发送在途停止；通道不可用错误态）
- 整链测试真实经过 `WorkbenchController` + `reducer`（`FakeGateway` 只替换宿主 I/O）。
- 未新建 `vitest.config.ts`（`spec/35` SC-4），复用仓库现有配置；jsdom 通过文件首行 `@vitest-environment jsdom` 指定。

## 10. 门禁退出码

| 门禁 | 退出码 | 说明 |
| --- | --- | --- |
| `typecheck` | 0 | node + renderer 两个 tsconfig 均通过 |
| `lint` | 0 | 0 error |
| `format:check` | 0 | 全仓通过 |
| `test:unit` | **0** | 干净检出 **85 files / 767 tests passed**（含 admin-console；jsdom 由 `apps/desktop/package.json` 声明） |
| `gate:secrets` | 0 | 扫描 458 个文件，0 命中 |
| `gate:no-skip` | 0 | 0 处 skip/only |
| `gate:scope` | 0 | 提交后按 claim 校验：本轮文件全部在 claim 内；`docs/acceptance/K2-UI/` 为验收方外部写入，**未纳入提交** |
| `gate:tests-lock` | **1** | 如实报告：`locked=23 checked=139 drift=120`（当前分支含 `origin/main@46a46d1`，锁未重签）。**未签、未改 `tests.lock.json`** |

## 11. 边界遵守

- 只改 `apps/desktop/src/renderer/**`、`packages/ui-kit/**`、`apps/desktop/build/**`（图标资源，`git add -f`）、`docs/spec/21` 的 B-01–B-04 段、`apps/desktop/package.json` 与 `pnpm-lock.yaml`（仅新增 `jsdom@25.0.1` devDependency）、`reports/K2-ui/**`。
- 未改 `main/**`、`preload/**`、`packages/contracts/**`、根配置；`tests.lock.json` **未签未改**。
- 新增/引用通道名严格按 K1 的 `aster.v1.*`，未自造 IPC 名；缺失时按契约返回 `ASTER-IPC-UNIMPLEMENTED` 并在界面显示可读原因。生产态不再走 demo 兜底。

## 12. 品牌 logo 接入（本轮）

**基线**：已 `git merge --no-edit origin/main`，`origin/main = 46a46d1`。合并后核对 `packages/contracts/src/ipc/registry.ts`：`IPC_CHANNELS` 仍为 **16 条**，用户所说的 K1「27 条通道」**并未出现在当前 main**；因此本轮没有新增/对接任何通道，登录页也不依赖通道（纯渲染层静态页面）。

### 12.1 取色：逐像素统计，不凭感觉命名

源文件：用户提供的透明背景 PNG（831×646，RGBA8）。统计口径：

- **标记区**：裁掉下方 wordmark（公司中英文名），只统计圆形标记范围内的不透明像素，共 **147,992 px**。
- 量化方式：按 4 bit/通道归并后按出现频次排序，下表同时给出量化色与精确色。
- 对比度：WCAG 2.x 相对亮度公式，背景 `#FFFFFF`。

| 精确色 | 量化色 | 频次（px） | 面积占比 | 白底对比度 | 判定 |
| --- | --- | --- | --- | --- | --- |
| `#FEFEFE` | `#FFFFFF` | 44,888 | 30.33% | 1.01:1 | 负形留白，不做填充色 |
| `#05427E` | `#084080` | 15,110 | 10.21% | **10.06:1** | 达标，可承载文字 |
| `#065097` | `#085098` | 5,146 | 3.48% | 8.07:1 | 达标 |
| `#267FC1` | `#2880C0` | 4,502 | 3.04% | 4.30:1 | **不达标**（差 0.2） |
| `#0655A1` | `#0858A0` | 4,301 | 2.91% | 7.44:1 | 达标 |
| `#2E89C9` | `#3088C8` | 4,040 | 2.73% | 3.79:1 | 仅图形 |
| `#47A0D9` | `#48A0D8` | 3,626 | 2.45% | 2.88:1 | 仅图形 |
| `#054888` | `#084888` | 2,993 | 2.02% | 9.17:1 | 达标 |
| `#064D91` | `#084C90` | 2,960 | 2.00% | 8.47:1 | 达标 |
| `#3592D0` | `#3890D0` | 2,752 | 1.86% | 3.40:1 | 仅图形 |
| `#1569B1` | `#1868B0` | 2,734 | 1.85% | **5.70:1** | 达标，可承载文字 |
| `#3995D2` | `#3894D0` | 2,615 | 1.77% | 3.28:1 | 仅图形 |
| `#3E9AD5` | `#4098D4` | 2,615 | 1.77% | 3.09:1 | 仅图形 |
| `#0E60AA` | `#1060A8` | 2,600 | 1.76% | 6.42:1 | 达标 |
| `#68A73D`（叶） | `#68A83C` | 1,774 | 1.20% | 2.92:1 | 仅图形 |
| `#A0C548`（叶） | `#A0C848` | 1,494 | 1.01% | 1.99:1 | 仅图形 |
| `#98C146`（叶） | `#98C044` | 1,332 | 0.90% | 2.02:1 | 仅图形 |
| `#A7C94A`（叶） | `#A8C848` | 1,169 | 0.79% | 1.94:1 | 仅图形 |

渐变采样（沿左上→右下对角线取 5 点）：`#2E89C9` → `#267FC1` → `#1569B1` → `#0E60AA` → `#05427E`；白色负形（闪电与弧线）贯穿其间。

整图另统计到 wordmark 黑 `#332C2B`（占整图 26.03%，白底 13.67:1）——**公司名文字不进入产品 UI**，只保留在安装包与「关于」页。

### 12.2 结论与 token 映射

- **主色即渐变**：标记没有单一"主色"，是从 `#2E89C9` 到 `#05427E` 的对角渐变；能代表品牌、又满足 AA 的两端是 `#1569B1`（5.70:1）与 `#05427E`（10.06:1）。
- **亮端不可用于文字**：`#2E89C9`（3.79:1）、`#47A0D9`（2.88:1）、叶片 `#68A73D`（2.92:1）均 <4.5:1，按约定只做图形/标记/图标。
- **主按钮不变**：文字与主按钮继续用 `#2A5C96`（`--pn-color-brand`，6.84:1）。不为了"统一"把按钮改成 logo 亮端，也不把 `#05427E` 提升为新的按钮色（会让现有 5 页全部改色且收益为零）。
- **`#267FC1` 是边界值**：4.30:1，差 0.2 不达标，因此没有进 token 表。

| Token | Light | Dark | 角色 | 实测 |
| --- | --- | --- | --- | --- |
| `--pn-brand-deep` | `#05427E` | `#05427E` | 最深蓝 / 单色小标记 | 白底 10.06:1；深色底 1.63:1（只许放浅底板上） |
| `--pn-brand-primary` | `#1569B1` | `#47A0D9` | 主蓝 / 图形描边 | 白底 5.70:1；深色卡片 5.70:1 |
| `--pn-brand-light` | `#47A0D9` | `#8FB3DA` | 渐变高光 | 2.88:1 / 7.52:1，**仅图形** |
| `--pn-brand-leaf` | `#68A73D` | `#A0C548` | 叶片点缀 | 2.92:1 / 8.25:1，**仅图形** |
| `--pn-brand-surface` | `#EAF3FB` | `#EAF3FB` | 应用图标底板（派生） | 白底 1.12:1，只作底 |
| `--pn-brand-line` | `#05427E33` | `#47A0D933` | 标记容器描边 | 装饰 |
| `--pn-brand-gradient-start` | `#2E89C9` | `#2E89C9` | 渐变亮端 | 3.79:1，**仅图形** |
| `--pn-brand-gradient-end` | `#05427E` | `#05427E` | 渐变暗端 | 10.06:1 |

落地文件：`packages/ui-kit/src/tokens/theme-light.css`（1.2b 段）、`theme-dark.css`（主题块 + `prefers-color-scheme` 块）、`tokens.md` §3.1。

### 12.3 几何语言 → 可复用的 3 条规则

从标记本身读出的比例（非描摹）：

1. **同心圆**：外轮廓是正圆，内部所有负形都裁在圆内，没有外凸。可呼应：进度环、圆形图标底板、发送键（32px / r10）必须与所在容器同心；环与标记边缘净空 ≥24px。
2. **细负形 + 大留白**：白色负形（闪电竖线、右侧三条弧）宽度约为直径的 1/8，其余是整块蓝。可呼应：界面线性图标统一 1.5px 描边、图标内留白 ≥ 图标框的 30%；正文不塞满，保持大留白。
3. **单向收束弧**：右侧弧线自左下向右上收束（约 30° 上扬），叶片弧与圆底相切。可呼应：只允许在"进度/流动"语义里出现**单条同向弧**（进度环的 3/4 弧），不做多弧拼接。

**绝对不可以**：把标记拆成碎片当装饰（叶片做角标、闪电做按钮图标、弧线做分隔线）；按原样描摹重绘做 loading 旋转体；把 logo 当骨架屏图案；在文字里嵌入 logo 字形；给标记加阴影、外发光、描边、改色。

规范已写入 `docs/spec/21` §9.2.1（L-01–L-08）：最小尺寸、留白 ≥0.25×高度、禁止拉伸/改色/阴影、低对比底禁用、禁止拆解、动效与加载约束。

### 12.4 落地：登录 / 首屏 / 空状态 / 加载

| 场景 | 实现 | 实测 |
| --- | --- | --- |
| 登录页 | `views/login-view.ts` + `styles/login.css`；`?screen=login` | 标记 96×96px，外框 176px 保证 ≥24px 净空 |
| 入场 | `pc-logo-in`：`scale(.96)→1` + 透明度，240ms `cubic-bezier(.2,.8,.2,1)` | 120ms 中间帧：`matrix(0.9978)` / `opacity 0.946`（该曲线在 50% 时间点已完成 95%，属预期） |
| 静止微呼吸 | `pc-logo-breathe`：`scale 1→1.02→1`，96px 上最大位移 **1.92px**，延迟 240ms，`1` 次不循环 | 1.2s 后 `playState=running` 数 **0**，终态 `matrix(1)` / `opacity 1` |
| 降级 | `prefers-reduced-motion: reduce` 与 `[data-pc-motion="reduced"]` 均 `animation: none !important` | `animationName=none`、`transform=none`、动画对象 **0** |
| 首屏 | `empty-state.ts` 在标题上方插入 28px 标记（唯一图形，无插画叠加） | 28×28px，与标题间距 20px，hero 内 `<img>` 数 **1** |
| 空状态 | 「我的产物」空态用 28px 标记，替换原线性图标 | 面板内 `img` 1 / `svg` 0 |
| 加载态 | `?screen=loading`；描边进度环（`r=72`、3/4 弧）绕 logo，环转、logo 不转；无 shimmer | 环 `animationName=pc-ring-rotate`，logo 无 rotate，薄进度条未采用（只保留环，避免双重指示） |

登录页「进入工作区」真实可点：点击后进入加载态，最短 600ms，再挂载工作台；加载期间表单隐藏、焦点移到 `role=status` 文案。

入口：`index.html?screen=login`（`?screen=loading` 只用于核对加载态）。默认启动仍直接进入工作台——本地端没有可用的登录通道，强制每次启动点一次「进入工作区」是无谓摩擦；若产品决定把登录作为默认首屏，只需把 `boot.ts` 的 `screenName()` 分支改成无条件进入，不需要改其它文件。

### 12.5 应用图标（只改资源，未打包）

| 文件 | 实际尺寸 | 说明 |
| --- | --- | --- |
| `apps/desktop/build/icon.png` | 1024×1024 | `#EAF3FB` 圆角方（squircle，半径 22.37%），标记占画布 80%，四周 10% 留白 |
| `apps/desktop/build/icons/icon-16.png` | 16×16 | 同轮廓比例，未改色 |
| `apps/desktop/build/icons/icon-32.png` | 32×32 | 同上 |
| `apps/desktop/build/icons/icon-64.png` | 64×64 | 同上 |
| `apps/desktop/build/icon.icns` | 10 档 iconset | `iconutil -c icns` 生成，378,104 B |

尺寸用小尺寸用 4×4 超采样做面积平均下采样（不是直接缩图），因此 16/32 不会出现锯齿跳变；轮廓宽高比锁定 1:1。未运行 `electron-builder` / `dist:mac`。

> 注：仓库 `.gitignore` 第 5 行含 `build/`，图标资源用 `git add -f` 显式纳入，未改 `.gitignore`。

### 12.6 没有用 logo 的地方（明确说明）

| 位置 | 为什么不用 |
| --- | --- |
| 左侧栏（顶部、导航、项目区） | 侧栏是高频操作区，标记常驻会持续争夺注意力；此处信息密度高，28px 标记在 300px 宽侧栏里只能挤在标题旁，净空不足 0.25×。品牌行只用文字，不放标记 |
| 消息气泡 / 助手头像 | 标记代表产品，不代表发言人；放进气泡等于把品牌当成「助手头像」，会让用户在对话里误认身份 |
| 按钮内（发送键、主按钮、图标按钮） | 按钮内已有明确动作语义（箭头、文字），再放标记既重复又抢焦点；规范 L-06 也禁止拆用标记 |
| 任务面板 / diff / 终端页头 | 这些页以「内容 + 状态」为主，标记出现在每个页头会变成无意义装饰；只在空状态出现一次 |
| 模型选择器 | 显示的是模型名（DeepSeek Chat），不是产品品牌，混入产品标记会误导 |
| 加载骨架屏 | L-08 明确禁止 logo 做 shimmer / 旋转；骨架屏只保留中性灰块 |

## 13. 2026-11-03 独立验收 PENDING-FIX 整改记录

### 13.1 A 类硬伤

| 项 | 修了什么 | 文件:行号 | 实测 |
| --- | --- | --- | --- |
| A1 jsdom | 把 `jsdom@25.0.1` 写入 desktop devDependencies 并同步 lockfile，删除仓库根手工 symlink | `apps/desktop/package.json:21`；`pnpm-lock.yaml:74-77` | 干净检出 `pnpm install --frozen-lockfile --offline` 后 **85 files / 767 tests / exit 0** |
| A2 超时收口 | `timeoutApproval` 由 `executing` 改为 `failed` 并写 summary；`tick` 到期**先** `gateway.decideApproval(..., 'denied', 'once')`，再本地 `clock`；已决行保留；自动 ticker 改走 `tick` | `machine.ts:316-323`、`controller.ts:196-205`、`controller.ts:398` | Playwright 实测：`runtimeStatus=failed`、`approvals=[{decision:'denied',reason:'timeout'}]`、`pending=null`、`summary=审批超时，本轮已结束。` |
| A3 权限持久化 | 新增 `aster.ui.permission` 读写；构造时恢复，`setPermission` 时写入；支持注入 `persistPermission` 便于测试 | `controller.ts:33`、`:38`、`:58-72`、`:398`、`:611-625` | 切「完全访问」→ reload → 仍为 `full`，`localStorage=full` |
| A4 无障碍 | `.pc-skip` 去掉过渡，`:focus/:focus-visible` 置 `top:8px`；命令面板 box 级 Tab 监听，Tab/Shift+Tab 都回到输入框 | `app.css:135-151`；`palette.ts:73-79` | skip 聚焦矩形 `[12, 8, 87, 34.8]`、`top=8px`、可见；⌘K 后连续 6 次 Tab 全部 `INPUT .pc-palette__input`、`inDialog=true` |
| A5 配色 | `.pc-plan__state` 由 `--pc-amber #D97706` 改为 `--pc-amber-text #B45309` | `plan-approval.css:29-33`；`app.css:18-19` | 白底对比度 **3.19:1 → 5.02:1**（11px 小字达标） |

### 13.2 B 类视觉对齐（before → after，1440×900 实测）

| 项 | before | after |
| --- | --- | --- |
| 侧栏宽度 | 264px | **300px**（`app.css:156`） |
| 侧栏底色 / 发丝线 | `#FCFCFD` / `#E6E8EB` | **`#F5F5F5` / `#F0F0F0`**，落在 `--pc-sidebar-bg/--pc-sidebar-line` token |
| 侧栏品牌行 | 无 | **新增 32px 品牌行**：产品名 13px/600 + 「本地版」10px 徽标（`sidebar.ts:131-137`） |
| 导航 | 32px 行、icon 14、字 13、gap 1 | **icon 16、字 14、gap 4 → 节距 36**（实测 32 高 + 4 gap） |
| 标题 | 32px、y≈34.7%、下距 28px | **34px、y=534.6（59.4%）、下距 65px** |
| composer | 680px 宽 | **799×155**（实测 799×155.4，`workbench.css:42,57-59`） |
| 工作区行 | 卡片外独立一行「本地 ▾」 | **移入卡片内**：文件夹 + 路径 + 右箭头，点击换目录；实测选后显示 `/work/grid-console`（`composer.ts:75`、`empty-state.ts:43`） |
| 快捷胶囊 | 32px / r8 / gap8 | **29px / r14.5 / gap11**（`workbench.css:414-425`） |
| 发送键 | 36px 正圆 `#2A5C96` | **32px / r10**，颜色 `--pc-send-bg = --pn-brand-primary #1569B1`；**未引入参考图绿色**（`workbench.css:286-296`） |
| 底部留白 | 内容偏上 | 整体按 59.4% 下移，底部留白约 **57px** |

### 13.3 C 类：撤掉 demo 兜底，四个桩如实标注

- `boot.ts:56-59`：生产态固定 `createUnavailableGateway()`；只有显式 `?demo=1` 才挂 demo。`isDemo()` 不再读取 `window.__K2_DEMO__`（`boot.ts:99-103`）。
- 生产首屏实测：`window.aster.v1 === null`，界面显示「宿主通道未装配」；没有任何 demo 数据。
- `contract-requests.md` 新增 §4：四个桩的通道签名、请求/响应形状、`StepOutcome`、`TaskView` 必填字段，以及缺失的 `step / approval / diff` 事件联合类型和超时配合。
- 本报告所有依赖 demo 的「通过」已改为 **UI 通过 / 链路缺失**（§1、§6），不伪造真实成功路径。

| 桩 | 待接通道 | 当前行为 |
| --- | --- | --- |
| `runStep` | `aster.v1.agent.runStep` → `StepOutcome` | 返回 `ASTER-IPC-UNIMPLEMENTED` |
| `applyDiff` | `aster.v1.agent.applyDiff` | 同上；无 `checkpointId` 时按钮本就禁用 |
| `revertDiff` | `aster.v1.agent.revertDiff` | 同上 |
| `loadTask` | `aster.v1.session.load` → `TaskView` | 同上；会话恢复读内存/demo 的问题保留 |

### 13.4 D 类：没有碰的东西

- `tests.lock.json` 未签未改；本分支实测 `gate:tests-lock --verify` **exit 1、locked=23 checked=139 drift=120**。与用户口述的 51 不同，原因是当前分支已合并 `origin/main@46a46d1`，测试文件基数更大；以本报告数字为准，待集成方统一重签。
- `gate:scope` 不传 `--diff` 时 `changed=[]` 仍 `ok:true` 的空洞通过未修，归集成方；本轮门禁脚本未改。
- 验收方在 `docs/acceptance/K2-UI/2026-11-03-844dcb6/` 下写入的 verdict 与 17 张证据截图是外部产物，**未纳入提交**；其涉及的登录页/加载态/双主题 token 已是 PR #15 既有内容，未重写。
- 未跑打包，未改 `main/**`、`preload/**`、`packages/contracts/**`、根配置。

### 13.5 仍待上游

1. **K1 27 条通道**（PR #14）合入；当前 `origin/main` 的 `IPC_CHANNELS` 仍 16 条。
2. 四个桩按 `contract-requests.md` §4 接线，并补 `step / approval / diff` 事件；接线后生产态才从 `createUnavailableGateway()` 切到真实 gateway。
3. 集成方重签 `tests.lock.json`，并修 `gate:scope` 的空洞通过。
4. 真实宿主的超时幂等（以 `approvalRequestId` 去重）与最终状态回传。
