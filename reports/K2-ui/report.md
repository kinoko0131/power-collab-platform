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

状态序列：`reports/K2-ui/states/` 下 `empty / typing / streaming / chat-plan-state / approval-state / diff-state / completed / permission-menu / palette`。

5 张主截图 sha256 互不相同（`ddd0883…`、`031ff45…`、`823864c…`、`f3c4c3b…`、`8324cc9…`）。state 序列中 `empty / chat-plan-state / approval-state / diff-state` 与对应主截图为同一帧，故哈希相同——它们用于「状态顺序」而非「互异证明」。

## 9. 测试

- `corepack pnpm test:unit`：**49 个文件 / 503 条通过**；K2 新增 66 条：
  - `machine.test.ts` 22 条（六态投影、D-37-01 自动推进、300/90/30min 常量、软提醒边界、超时、预授权撤销与不继承）
  - `composer.test.ts` 11 条（空文本禁用 + tooltip、Enter/Shift+Enter、停止、附件增删、权限三档说明、模型、麦克风、审批期禁用、工作区、快捷胶囊）
  - `sidebar.test.ts` 7 条（5 项导航、`⌘N`、项目区 4 图标、筛选、展开、会话恢复、收起）
  - `approval-card.test.ts` 6 条（默认焦点拒绝、once/task、R3 限制、05:00 环、90s 软提醒、超时禁用）
  - `pages.test.ts` 13 条（diff 渲染/切文件/hunk/应用/回退/空态、终端渲染/取消、设置保存/偏好、命令面板、工作台与任务面板、只读面板）
  - `flow.test.ts` 7 条（整链；拒绝；任务级预授权 30 分钟 + 撤销 + 不继承；回退；超时；发送在途停止；通道不可用错误态）
- 整链测试真实经过 `WorkbenchController` + `reducer`（`FakeGateway` 只替换宿主 I/O）。
- 未新建 `vitest.config.ts`（`spec/35` SC-4），复用仓库现有配置；jsdom 通过文件首行 `@vitest-environment jsdom` 指定。

## 10. 门禁退出码

| 门禁 | 退出码 | 说明 |
| --- | --- | --- |
| `typecheck` | 0 | node + renderer 两个 tsconfig 均通过 |
| `lint` | 0 | 0 error |
| `format:check` | 0 | 全仓通过 |
| `test:unit` | 0 | 503 passed |
| `gate:secrets` | 0 | 无私钥入库 |
| `gate:no-skip` | 0 | 无 skip/only |
| `gate:scope` | 0 | `node scripts/gates/scope.mjs --claim reports/K2-ui/20261103T020434Z-k2-product-ui/claim.json`；裸跑（缺省读 M0-T04 的 claim）会因写入归属不同报 1 |
| `gate:tests-lock` | **1** | 如实报告：`locked=23 checked=64 drift=45`；包含本任务 7 个新增测试文件与仓库既有未入锁测试。**未签、未改 `tests.lock.json`** |

## 11. 边界遵守

- 只改 `apps/desktop/src/renderer/**`、`packages/ui-kit/**`（本轮未改 ui-kit 代码，只引用 token）、`reports/K2-ui/**`。
- 未改 `main/**`、`preload/**`、`packages/contracts/**`、根配置与 `pnpm-lock.yaml`（误被 pnpm 改写的锁文件已还原）。
- 新增通道名严格按 K1 公布的 `aster.v1.*`，未自造 IPC 名；缺失时按契约返回 `ASTER-IPC-UNIMPLEMENTED` 并在界面显示可读原因。
