# K2 桌面端产品界面 · 交付说明

> 作者：Sam（@sam）｜分支 `feat/product-ui`｜worktree `/tmp/product-ui`

## 1. 用户打开应用后能走完的完整路径

**一句话**：在空状态输入「把设置页接到 DeepSeek」→ 发送 → 消息流出现（用户气泡 + 助手流式文本）→ 右侧任务面板出现计划与步骤 → 点「批准计划」后按 D-37-01 自动推进到下一道 L0 → 弹出审批卡（300s 倒计时环 + 90s 软提醒，只有「拒绝 / 允许一次」）→ 允许一次 → 产出 3 个文件的 diff → 点「应用变更」→ 步骤收口到完成态（W-SETTLED），可继续对话。

整条链路不是写死 UI：全部经过 `machine.ts` reducer 与 `controller.ts`，截图前的走查用真实点击（Playwright）驱动。

## 2. 第一屏现在长什么样

纯白主区、大留白、发丝线分隔：

- 左侧 264px 侧栏（`#FCFCFD` 底 + 1px `#E6E8EB` 右边线），顶部「新建任务」32px 胶囊 + `⌘N`，5 项主入口 + 3 项页面入口（各 32px 高、13px 字、6px 圆角、hover `#F5F6F8`），「项目」分区标题 + 4 个 16px 线性图标，项目行 13px。
- 主区居中：32px/600 标题 `#111827`，下距 28px 是 680px 宽的 composer（1px `#E6E8EB`、12px 圆角、`0 1px 2px rgba(0,0,0,.04)`）。
- composer 两段：上段「本地工作区 · 未选择会话」12px 灰字；下段 1px 分隔线，左「+」、权限（橙点 + 完全访问/标准/只读）、模型（logo + 名称），右麦克风 + 36px 主色实心圆按钮（白箭头）。
- 下方「本地 ▾」工作区行；再下方 4 个 32px 快捷胶囊（应用开发 / 项目理解 / 游戏创意 / 工具脚本）。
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
| 左侧栏宽度 | `.pc-app` grid（`styles/app.css`） | `264px`；侧栏 `padding: 8px 12px 0` |
| 侧栏底色 + 分隔 | `.pc-sidebar` | `#FCFCFD` + `1px solid #E6E8EB` |
| 新建任务胶囊 + 快捷键 | `sidebar.ts` `.pc-newtask` | 高 `32px`、圆角 `8px`、底 `#F7F8FA`、1px `#E6E8EB`、字 `12px`；快捷键 `⌘N` 11px `#6B7280` |
| 导航项 | `sidebar.ts` `.pc-navlist__item` | 高 `32px`、圆角 `6px`、图标 `14px`、字 `13px`、hover `#F5F6F8`、过渡 `120ms` |
| 项目分区标题 + 4 图标 | `sidebar.ts` `.pc-projects__head` | 标题 12px `#6B7280`；图标按钮 18px，hover 底 `#F5F6F8` |
| 项目行 / 会话行 | `.pc-project` / `.pc-session` | 高 28px、字 13px、图标 14px；选中底 `#F5F6F8`（无彩色块） |
| 空状态标题 | `empty-state.ts` `.pc-hero__title` | `32px / 600 / #111827`，下距 `28px` |
| composer 容器 | `composer.ts` `.pc-prompt` | 宽 `max-width: 680px`、`1px #E6E8EB`、圆角 `12px`、阴影 `0 1px 2px rgba(0,0,0,.04)` |
| composer 上下文行 | `.pc-prompt__context` | 图标 14px、字 `12px`、色 `#6B7280` |
| 内部分隔线 | `.pc-prompt__bar` | `1px #F0F2F4`（`--pc-border-soft`） |
| 「+」按钮 | `.pc-iconbtn` | 24px 方形、圆角 6px、hover `#F5F6F8` |
| 权限选择器 | `.pc-picker__button` | 橙点 `6px` `#D97706` + 13px 文字 + 12px 箭头 |
| 模型选择器 | `.pc-picker`（第二组） | 小 logo 14px + 13px 文字 + 12px 箭头 |
| 麦克风 | `.pc-iconbtn` + 提示 | 24px；点击弹「语音输入尚未启用，本轮请使用键盘输入。」 |
| 发送按钮 | `.pc-send` | `36px` 圆形、`#2A5C96`、白箭头；hover `#26558A`（RGB×0.92，即加深 8%）、active `scale(.98)`、禁用 `#2A5C9633` |
| 工作区行 | `.pc-workspace` | 文件夹图标 14px + 「本地」13px + 箭头 |
| 快捷胶囊 | `.pc-quick__pill` | 高 `32px`、圆角 `8px`、1px `#E6E8EB`、字 `12px`、间距 `8px`、hover 底 `#FAFBFC` + 描边 `#D8DCE1` |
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
| 项目区「新建」 | 原生目录选择 → 加入项目列表 | `aster.v1.workspace.pickFolder` | 可用（demo）；生产未装配时提示原因 |
| 项目区「筛选」 | 按名称过滤项目行（即时） | 无 | 可用 |
| 项目区「刷新」 | 重新拉取项目列表 | `aster.v1.project.list` | 可用（demo）；失败显示错误态 |
| 项目区「收起」 | 折叠/展开项目区，160ms 过渡 | 无 | 可用 |
| 项目行点击 | 设为当前工作区并加载该会话列表 | `aster.v1.session.list` | 可用（demo） |
| 项目箭头展开 | 展开该项目的会话历史 | `aster.v1.session.list` | 可用（demo） |
| 会话行点击 | 恢复消息/计划/状态 | `aster.v1.session.list`（含会话内容） | demo 可用；生产 `loadTask` 明确返回 `ASTER-IPC-UNIMPLEMENTED` |
| composer 输入 | 空文本发送禁用（hover tooltip 说明原因），有文本可发 | 无 | 可用 |
| `Enter` / `⌘Enter` 发送；`Shift+Enter` 换行 | 发送或换行 | `aster.v1.agent.send` | 可用（demo） |
| 发送中「停止」 | 中止当前回合 | `aster.v1.agent.cancel` | 可用（demo） |
| 「+」附件 | 原生文件选择 → chip，可单个移除 | `aster.v1.workspace.pickFolder` 同族文件选择 | 可用（demo）；未装配给可读原因 |
| 权限三档 | 下拉选择，带说明，下一次发送携带 | 无（随 `agent.send` 上送） | 可用 |
| 模型下拉 | 来自 `model.list`，切换持久化到本机偏好 | `aster.v1.model.list` | 可用（demo） |
| 麦克风 | 点击明确提示未启用 | 无（语音未接入） | 明确禁用 + 可见提示 |
| 工作区「本地」 | 原生目录选择，标题/路径更新，下次会话使用该目录 | `aster.v1.workspace.pickFolder` | 可用（demo） |
| 快捷胶囊 ×4 | 填入提示词模板并聚焦，不直接发送 | 无 | 可用 |
| 计划「批准 / 调整」 | 批准后自动推进；调整保留草稿 | `aster.v1.agent.approve` | 可用（demo） |
| 审批「拒绝 / 允许一次 / 任务级」 | 决策；R3 仅拒绝/一次；300s 超时按拒绝 | `aster.v1.agent.approve` | 可用（demo） |
| 预授权「撤销」 | 清空 preauth | 无（本地 reducer + 决策记录） | 可用 |
| diff「应用变更」 | 调 apply_patch 语义，无 checkpoint 禁用 | K1 待补 `agent.apply`/`checkpoint` | demo 可用；生产明确不可用 |
| diff「回退」 | 以 checkpoint 为锚回退 | 同上 | demo 可用；生产明确不可用 |
| diff hunk 接受/拒绝 | 逐块决策并回传 | 同上 | 可用（demo） |
| 终端「取消命令」 | 中止命令 | `aster.v1.agent.cancel` | 可用（demo） |
| 设置保存 | `settings.save` 写密钥引用，回显 `keyRef` | 既有 `settings.get/save` | 可用（preload 注入即生效） |
| 插件/Skills/主题/动效 | 立即写本机偏好（`data-pc-motion`） | 无 | 可用 |
| `⌘K` 命令面板 | 6 条动作，回车执行 | 视动作而定 | 可用 |
| `Esc` | 关浮层/退出面板焦点，焦点回原处 | 无 | 可用 |

不存在「仅样式、无行为」的条目；不可用项均给出可见原因，不静默吞掉。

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

- `corepack pnpm test:unit`：**83 个文件 / 743 条通过**；其中 2 个 `apps/admin-console` 测试文件在当前 worktree 无法加载（`react/jsx-dev-runtime` 不存在，`node_modules/.pnpm` 里没有 react——本 worktree 未安装该工作区依赖，与本次改动无关）。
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
| `test:unit` | 1 | 743 passed；2 个 `apps/admin-console` 测试文件因本 worktree 未安装 react（`react/jsx-dev-runtime` 缺失）无法加载，非本次改动引入 |
| `gate:secrets` | 0 | 扫描 447 个文件，0 命中 |
| `gate:no-skip` | 0 | 0 处 skip/only |
| `gate:scope` | **1** | 本任务 25 个文件全部在 claim 内；越界 18 个全部来自并行验收任务留下的未跟踪目录 `docs/acceptance/K2-UI/`（非本轮写入，未纳入提交） |
| `gate:tests-lock` | **1** | 如实报告：`locked=23 checked=138 drift=119`（基线推进到 `origin/main` 后新增大量测试文件）。**未签、未改 `tests.lock.json`** |

## 11. 边界遵守

- 只改 `apps/desktop/src/renderer/**`、`packages/ui-kit/**`、`apps/desktop/build/**`（图标资源，`git add -f`）、`docs/spec/21` 的 B-01–B-04 段（用户明确要求补 logo 使用规范）、`reports/K2-ui/**`。
- 未改 `main/**`、`preload/**`、`packages/contracts/**`、根配置与 `pnpm-lock.yaml`（误被 pnpm 改写的锁文件已还原）。
- 新增通道名严格按 K1 公布的 `aster.v1.*`，未自造 IPC 名；缺失时按契约返回 `ASTER-IPC-UNIMPLEMENTED` 并在界面显示可读原因。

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

1. **同心圆**：外轮廓是正圆，内部所有负形都裁在圆内，没有外凸。可呼应：进度环、圆形图标底板、36px 圆形发送键必须与所在容器同心；环与标记边缘净空 ≥24px。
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
| 左侧栏（顶部、导航、项目区） | 侧栏是高频操作区，标记常驻会持续争夺注意力；此处信息密度高，28px 标记在 264px 宽侧栏里只能挤在标题旁，净空不足 0.25× |
| 消息气泡 / 助手头像 | 标记代表产品，不代表发言人；放进气泡等于把品牌当成「助手头像」，会让用户在对话里误认身份 |
| 按钮内（发送键、主按钮、图标按钮） | 按钮内已有明确动作语义（箭头、文字），再放标记既重复又抢焦点；规范 L-06 也禁止拆用标记 |
| 任务面板 / diff / 终端页头 | 这些页以「内容 + 状态」为主，标记出现在每个页头会变成无意义装饰；只在空状态出现一次 |
| 模型选择器 | 显示的是模型名（DeepSeek Chat），不是产品品牌，混入产品标记会误导 |
| 加载骨架屏 | L-08 明确禁止 logo 做 shimmer / 旋转；骨架屏只保留中性灰块 |
