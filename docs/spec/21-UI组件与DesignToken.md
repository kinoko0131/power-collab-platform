# 21 UI 组件与 Design Token

> 文档编号：21
> 版本：v0.1
> 状态：待评审
> 作者：Sam（@sam）
> 日期：2026-11-02
> 上游：`research/ui-spec-notes.md`（真实取色/圆角/字体统计）、`20-信息架构与页面清单.md`
> 说明：**配色与尺度参考 Trae 的量级，但全部使用自有 token 命名与自有色值**；不使用 Trae 图标、字体文件、品牌名与截图。

---

## 0. Token 设计原则

| 编号 | 原则 |
|---|---|
| T-01 | 所有颜色/尺寸/时长必须经 token 引用，组件内不得写裸值（除 0/1px 描边） |
| T-02 | Token 分三层：`primitive`（原始值）→ `semantic`（语义）→ `component`（组件专用）；业务代码只用 semantic |
| T-03 | 命名格式 `--pn-<层>-<类别>-<语义>-<变体>`，全小写、连字符分隔 |
| T-04 | 明暗主题只替换 semantic 层指向，不改变组件代码 |
| T-05 | 每个 token 必须有：用途、默认值、明/暗差异、是否可被企业主题覆盖 |
| T-06 | 无实机证据的数值标记【B】，按 §9 校正；校正确认后改【A】并冻结 |

---

## 1. 颜色 Token

### 1.1 基础中性色（primitive）

| Token | Dark | Light | 用途 |
|---|---|---|---|
| `--pn-primitive-neutral-0` | #0F1113 | #FFFFFF | 最深/最浅 |
| `--pn-primitive-neutral-1` | #16181B | #F7F9FA | 画布底 |
| `--pn-primitive-neutral-2` | #1D2024 | #EEF1F4 | 面板/侧栏 |
| `--pn-primitive-neutral-3` | #24282D | #E4E8EC | 浮起卡片 |
| `--pn-primitive-neutral-4` | #2B3037 | #D8DDE3 | 浮层/菜单 |
| `--pn-primitive-neutral-5` | #343A42 | #CBD1D8 | 分割/描边强 |
| `--pn-primitive-neutral-6` | #4A515B | #AEB5BE | 禁用描边 |
| `--pn-primitive-neutral-7` | #7E8794 | #5F6773 | 三级文字 |
| `--pn-primitive-neutral-8` | #A0A6B0 | #4E5560 | 二级文字 |
| `--pn-primitive-neutral-9` | #E6E8EC | #1F2328 | 一级文字 |

### 1.2 品牌色（自有命名：Pine Green）

| Token | 值 | 用途 | 对比度（WCAG 计算） |
|---|---|---|---|
| `--pn-color-brand` | #12B981 | 主行动、选中指示、品牌描边 | 对 dark 画布 6.9:1；对白 2.5:1（**不可作浅底文字**） |
| `--pn-color-brand-hover` | #17D38F | hover | 对 dark 7.6:1 |
| `--pn-color-brand-active` | #0E9E6E | active | — |
| `--pn-color-brand-subtle` | #12B9811F（12% α） | 胶囊/选中底 | — |
| `--pn-color-brand-subtle-hover` | #12B98129（16% α） | hover 底 | — |
| `--pn-color-brand-disabled` | #12B98133（20% α） | 禁用 | — |
| `--pn-color-on-brand` | #06120D | 品牌底上的文字/图标 | 对 #12B981 7.5:1 |
| `--pn-color-brand-text-light` | #067A52 | 浅色主题下品牌文字 | 对白 5.4:1 |
| `--pn-color-brand-line` | #12B981 | 焦点/选中描边 | — |

### 1.3 语义色

| 语义 | Token | 主色 | Hover | Active | 透明底（12%） | 对 dark 画布 |
|---|---|---|---|---|---|---|
| 成功 | `--pn-color-success` | #2FBF8F | #43D2A2 | #23A277 | #2FBF8F1F | 7.4:1 |
| 错误 | `--pn-color-error` | #EF5B5B | #F57474 | #C93C3C | #EF5B5B1F | 5.4:1 |
| 警告 | `--pn-color-warning` | #D99A3E | #E8AE55 | #B37D2C | #D99A3E1F | 7.3:1 |
| 信息 | `--pn-color-info` | #4C8DFF | #6BA1FF | #3A72D4 | #4C8DFF1A | 5.5:1 |
| 强调（审阅） | `--pn-color-accent-review` | #8C7BFF | — | — | #8C7BFF1A | 5.1:1 |

### 1.4 语义背景/前景映射（组件唯一引用层）

| Token（dark） | 值 | Token（light） | 值 | 用途 |
|---|---|---|---|---|
| `--pn-color-bg-canvas` | #16181B | #FFFFFF | 编辑器/主画布 |
| `--pn-color-bg-surface` | #1D2024 | #F7F9FA | 侧栏/面板 |
| `--pn-color-bg-raised` | #24282D | #EEF1F4 | 卡片/输入框内底 |
| `--pn-color-bg-overlay` | #2B3037 | #FFFFFF | 菜单/浮层 |
| `--pn-color-bg-selected` | #12B9811F | #12B9811A | 选中行 |
| `--pn-color-bg-hover` | #E6E8EC0D（5%） | #1F23280D | 通用 hover 遮罩 |
| `--pn-color-bg-active` | #E6E8EC14（8%） | #1F232814 | 按下遮罩 |
| `--pn-color-bg-disabled` | #E6E8EC08（3%） | #1F232808 | 禁用底 |
| `--pn-color-bg-inverse` | #E6E8EC | #1F2328 | 反色块 |
| `--pn-color-fg-primary` | #E6E8EC | #1F2328 | 一级文字 15.8:1 |
| `--pn-color-fg-secondary` | #A0A6B0 | #4E5560 | 二级文字 7.2:1 / 7.5:1 |
| `--pn-color-fg-tertiary` | #7E8794 | #5F6773 | 三级文字 4.9:1 / 5.7:1（**仅 ≥12px 且非关键信息**） |
| `--pn-color-fg-disabled` | #5A6069 | #AEB5BE | 仅禁用态（不受 AA 约束） |
| `--pn-color-fg-on-inverse` | #16181B | #FFFFFF | 反色块文字 |
| `--pn-color-fg-link` | #6BA1FF | #0B62C4 | 链接（浅色下 6.1:1） |
| `--pn-color-fg-code` | #E6E8EC | #1F2328 | 代码文字 |

### 1.5 描边与分割

| Token | Dark | Light | 用途 |
|---|---|---|---|
| `--pn-color-border-subtle` | #FFFFFF0F（6%） | #1F23280F | 分割线 |
| `--pn-color-border-default` | #FFFFFF1A（10%） | #1F23281F | 控件描边 |
| `--pn-color-border-strong` | #FFFFFF33（20%） | #1F232833 | 强调描边 |
| `--pn-color-border-focus` | #12B981 | #067A52 | 焦点环 |
| `--pn-color-border-error` | #EF5B5B | #C93C3C | 错误描边 |
| `--pn-color-border-warning` | #D99A3E | #B37D2C | 警告描边 |

### 1.6 差异视图色

| Token | Dark | Light | 用途 |
|---|---|---|---|
| `--pn-diff-add-bg` | #2FBF8F1F | #2FBF8F1A | 新增行底 |
| `--pn-diff-add-fg` | #7FE5C3 | #0B7A5A | 新增行文字/标记 |
| `--pn-diff-del-bg` | #EF5B5B1F | #EF5B5B1A | 删除行底 |
| `--pn-diff-del-fg` | #FFA3A3 | #B33A3A | 删除行文字/标记 |
| `--pn-diff-mod-bg` | #4C8DFF14 | #4C8DFF12 | 修改行底 |
| `--pn-diff-gutter` | #7E8794 | #5F6773 | 行号/折叠 |
| `--pn-diff-hunk-bg` | #8C7BFF14 | #8C7BFF12 | 块头 |

> diff 状态不得只靠颜色：新增行左侧 3px 竖条 + `+` 图标；删除行 `−` 图标；修改行 `~` 图标（NFR-A11Y-05）。

### 1.7 密级色（模板库专用，配合文本徽标）

| 密级 | Token | Dark | Light | 徽标文本 |
|---|---|---|---|---|
| L1 公开 | `--pn-classify-l1` | #2FBF8F | #0B7A5A | 公开 |
| L2 内部 | `--pn-classify-l2` | #4C8DFF | #0B62C4 | 内部 |
| L3 秘密 | `--pn-classify-l3` | #D99A3E | #8A5A12 | 秘密 |
| L4 机密 | `--pn-classify-l4` | #EF5B5B | #B33A3A | 机密 |

密级徽标必须同时展示图标 + 文本，不得仅用色块。

### 1.8 L 形态专用阶梯（仅暗色）

| Token | 值 |
|---|---|
| `--pn-color-bg-lite-1` | #191A20 |
| `--pn-color-bg-lite-2` | #202128 |
| `--pn-color-bg-lite-3` | #272830 |

---

## 2. 字体与排版 Token

### 2.1 字族

| Token | 值 | 说明 |
|---|---|---|
| `--pn-font-ui` | `-apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif` | 不得打包 Trae 使用的字体文件 |
| `--pn-font-mono` | `"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace` | JetBrains Mono 为 OFL 授权，可随包分发；需在许可证页列出 |
| `--pn-font-number` | 同 mono + `font-variant-numeric: tabular-nums` | 计数、Token、耗时 |

### 2.2 字号/行高/字重

| Token | 字号 | 行高 | 字重 | 用途 |
|---|---|---|---|---|
| `--pn-text-display` | 24 | 32 | 600 | 引导/空态主标题 |
| `--pn-text-h1` | 20 | 28 | 600 | 页面标题 |
| `--pn-text-h2` | 16 | 24 | 600 | 区块标题 |
| `--pn-text-h3` | 14 | 22 | 600 | 卡片标题 |
| `--pn-text-body` | 13 | 20 | 400 | 正文默认【B】 |
| `--pn-text-body-strong` | 13 | 20 | 500 | 强调正文 |
| `--pn-text-sm` | 12 | 18 | 400 | 辅助说明 |
| `--pn-text-caption` | 11 | 16 | 400 | 徽标/时间戳 |
| `--pn-text-code` | 13 | 20 | 400 | 代码/终端 |
| `--pn-text-button` | 13 | 20 | 500 | 按钮 |

规则：正文最小 12px；11px 仅用于非关键标注；不得出现 10px 及以下；`letter-spacing: 0`（中文）；英文标题可 `-0.01em`。

---

## 3. 间距/圆角/描边

### 3.1 间距（4px 基准，2px 仅用于内联图标）

| Token | 值 | 典型用途 |
|---|---|---|
| `--pn-space-1` | 2 | 图标与文字微调 |
| `--pn-space-2` | 4 | 紧凑内边距、标签内距 |
| `--pn-space-3` | 8 | 控件内边距、列表左右 |
| `--pn-space-4` | 12 | 卡片内边距 |
| `--pn-space-5` | 16 | 区块间距 |
| `--pn-space-6` | 24 | 区块大间距、页面边距 |
| `--pn-space-7` | 32 | 页面区块间 |
| `--pn-space-8` | 48 | 页面留白 |

> 是否存在严格 8pt 栅格：Trae 未实测；本产品采用 **4px 基准 + 8px 主节奏**，允许 4/12 作为半档。

### 3.2 圆角

| Token | 值 | 用途 |
|---|---|---|
| `--pn-radius-xs` | 2 | 内联标签、分割块 |
| `--pn-radius-sm` | 4 | **默认**：按钮、输入、列表项、工具卡 |
| `--pn-radius-md` | 6 | 下拉、菜单项、卡片 |
| `--pn-radius-lg` | 8 | 弹窗、浮层、面板 |
| `--pn-radius-xl` | 12 | 胶囊按钮、模式切换器 |
| `--pn-radius-pill` | 999 | 状态点、头像 |

依据：参考产品圆角分布中 4px 为最高频（160 次），胶囊为 12px；**不存在全站 8px 统一大圆角**。

### 3.3 描边

| Token | 值 | 用途 |
|---|---|---|
| `--pn-border-width` | 1px | 控件/分割 |
| `--pn-border-width-strong` | 2px | 焦点环内圈/选中指示 |
| `--pn-focus-ring` | `0 0 0 2px var(--pn-color-bg-canvas), 0 0 0 4px var(--pn-color-border-focus)` | 键盘焦点（双环保证任意底色可见） |
| `--pn-focus-offset` | 2px | 外扩 |

---

## 4. 阴影与层级

| Token | 值（dark） | 值（light） | 用途 |
|---|---|---|---|
| `--pn-shadow-1` | `0 1px 2px #00000040` | `0 1px 2px #1F232814` | 卡片悬浮 |
| `--pn-shadow-2` | `0 4px 12px #00000052` | `0 4px 12px #1F23281F` | 下拉/菜单 |
| `--pn-shadow-3` | `0 8px 24px #00000066` | `0 8px 24px #1F232826` | 弹窗 |
| `--pn-shadow-4` | `0 16px 48px #00000080` | `0 16px 48px #1F232833` | 独立窗口/浮层最大化 |

| Token | 值 | 用途 |
|---|---|---|
| `--pn-z-base` | 0 | 内容 |
| `--pn-z-sticky` | 10 | 吸顶/吸底 |
| `--pn-z-dropdown` | 100 | 下拉、菜单 |
| `--pn-z-popover` | 200 | 气泡、悬浮卡 |
| `--pn-z-backdrop` | 300 | 模态遮罩 |
| `--pn-z-modal` | 310 | 模态 |
| `--pn-z-toast` | 400 | Toast |
| `--pn-z-tooltip` | 500 | Tooltip |
| `--pn-z-blocking` | 600 | 审批阻塞层（不可被其他浮层遮挡） |

规则：审批弹窗必须是 `--pn-z-blocking`，且在任务运行期间不允许被 Esc 静默关闭（见 22 SM-4）。

---

## 5. 动效 Token

| Token | 时长 | 曲线 | 用途 |
|---|---|---|---|
| `--pn-motion-instant` | 0ms | — | reduced-motion / 布局恢复 |
| `--pn-motion-fast` | 120ms | `cubic-bezier(0.2, 0, 0, 1)` | hover、按钮态、复选框 |
| `--pn-motion-base` | 180ms | `cubic-bezier(0.2, 0, 0, 1)` | 展开/折叠、Toast 进出、面板宽度 |
| `--pn-motion-slow` | 240ms | `cubic-bezier(0.2, 0, 0, 1)` | 模式切换、模态进出 |
| `--pn-motion-emphasis` | 320ms | `cubic-bezier(0.16, 1, 0.3, 1)` | 首次引导、任务完成横幅 |
| `--pn-motion-loop` | 1200ms | `linear` | 骨架屏微光、流式光标 |

约束：
- 同屏同时运行的位移动画 ≤ 2 组；宽度动画仅面板拖拽结束后的吸附（≤180ms）。
- `prefers-reduced-motion: reduce` 时，除流式光标外全部为 `instant`；位移改为透明度变化。
- 禁止超过 400ms 的进入动画；禁止弹跳/回弹曲线用于业务反馈。

---

## 6. 组件清单与状态矩阵

> 状态列取值：Default / Hover / Active / Focus-visible / Disabled / Loading / Error / Selected。尺寸单位 px，均为【B】待实测。

### 6.1 按钮 Button

| 规格 | 值 |
|---|---|
| 高度 | sm 24 / md 28（默认）/ lg 32 / xl 36 |
| 内边距 | sm `0 8`；md `0 12`；lg `0 16`；图标按钮方形，宽=高 |
| 圆角 | `--pn-radius-sm`（4） |
| 间距 | 图标-文字 6；按钮组 8 |
| 字重 | 500，字号 13 |
| 变体 | primary（品牌底+on-brand 字）、secondary（透明底+边框）、ghost（无边框）、danger（错误色）、link |

| 变体 | Default | Hover | Active | Focus-visible | Disabled | Loading |
|---|---|---|---|---|---|---|
| primary | bg brand / fg on-brand | bg brand-hover | bg brand-active | 外环 focus | bg brand-disabled / fg 40% | 保留文字，左侧 14px 旋转指示，宽不变 |
| secondary | 透明 / 边框 default / fg primary | bg hover + 边框 strong | bg active | 外环 | fg disabled + 边框 50% | 同上 |
| ghost | 透明 / fg secondary | bg hover / fg primary | bg active | 外环 | fg disabled | 同上 |
| danger | bg error / fg #FFFFFF | bg error-hover | bg error-active | 外环 error | 同 primary 禁用 | 同上 |
| link | fg link / 下划线 hover | fg link + 下划线 | 变暗 | 外环 | fg disabled | 禁用点击 |

点击态额外要求：`primary` 按下时缩放不做（避免抖动）；加载中禁止重复触发；禁用态保留 title 说明原因。

### 6.2 输入框 Input / 文本域 Textarea

| 规格 | 值 |
|---|---|
| 高度 | 单行 28（紧凑）/ 32（默认） |
| 内边距 | `0 8`，左侧有图标时 `0 8 0 28` |
| 圆角 | 4 |
| 边框 | 1px `--pn-color-border-default`；聚焦 1px brand + 外环 |
| 文本 | 13/20；placeholder `fg-disabled` |
| 错误 | 边框 error + 下方 12/18 错误文案，高 18 |
| 文本域 | 最小高 96，最大窗口高 40%，自增高 20ms 节流；滚动条 8 宽 |

| 状态 | 表现 |
|---|---|
| Default | 底 `bg-raised`，边框 default |
| Hover | 边框 strong |
| Focus-visible | 边框 brand + `--pn-focus-ring` |
| Disabled | 底 `bg-disabled`，字 `fg-disabled`，禁止输入 |
| Readonly | 同 Default，光标可选，背景稍暗 |
| Error | 边框 error，`aria-invalid=true`，错误文案与 `aria-describedby` 关联 |
| Loading | 右侧 14px 指示器（仅搜索类） |

### 6.3 下拉选择 Select

| 规格 | 值 |
|---|---|
| 触发器 | 同 Input 高度 28/32，右侧 12px 箭头，间距 4 |
| 菜单 | 宽 ≥ 触发器宽，最大高 320，圆角 6，阴影 2，内边距 4 |
| 选项行 | 高 28，内边距 `0 8`，左图标可选 |
| 多选 | 已选项以 Tag 展示在触发器内，超出换行，最大 3 行后滚动 |

| 状态 | 表现 |
|---|---|
| Default / Hover / Focus | 同 Input；展开时箭头旋转 180°，120ms |
| Selected | 选项左侧 2px 品牌条 + 勾选图标（不只靠底色） |
| Disabled | 触发器禁用；菜单不可展开 |
| 空 | 菜单内显示“无匹配项”，提供清除搜索 |
| 加载 | 触发器右侧指示器，菜单显示骨架 3 行 |

键盘：↑↓ 移动、Enter 选中、Esc 关闭、Home/End 跳转、输入字母前缀匹配。

### 6.4 标签 Tag / 徽标 Badge

| 规格 | 值 |
|---|---|
| 高度 | 20（caption）/ 24（含图标） |
| 内边距 | `0 6`；含图标时左 4 |
| 圆角 | 4（状态类用 pill） |
| 字号 | 11/16 或 12/18 |
| 变体 | neutral / brand / success / warning / error / info / classification（密级） |

| 状态 | 表现 |
|---|---|
| Default | 透明底 8%，文字用对应语义 600 色 |
| Hover（可点击时） | 底 12%，出现指针 |
| Selected | 底 16% + 1px 描边 |
| Disabled | 灰化，不响应 |

约束：密级/风险徽标必须图标+文字；纯数字 Badge 最大显示 `99+`。

### 6.5 Tab（页签）

| 规格 | 值 |
|---|---|
| 高度 | 32（面板页签）/ 28（紧凑） |
| 内边距 | `0 12` |
| 指示 | 底部 2px 品牌条（激活）；右侧 1px 分割（非激活） |
| 溢出 | 横向滚动 + 溢出菜单按钮（宽 28） |
| 关闭 | 悬停显示 14px 关闭图标，命中区 20×20 |

| 状态 | 表现 |
|---|---|
| Default | fg secondary，透明底 |
| Hover | fg primary + bg hover；关闭图标出现 |
| Active | fg primary + 2px 品牌下划线（或胶囊底，按容器定） |
| Focus-visible | 外环 2px |
| Draggable | 光标 grab；拖动时半透明 0.6 |
| Disabled | fg disabled，不可关闭 |

### 6.6 列表项 ListItem（文件树/会话/市场/模板共用）

| 规格 | 值 |
|---|---|
| 行高 | dense 24 / default 28 / comfortable 32 |
| 内边距 | `0 8`；层级缩进 12/级，最大 8 级后折叠 |
| 图标 | 16×16，间距 6 |
| 次要信息 | 右对齐，12/18，最多 1 行省略 |
| 选中 | 整行底 brand-subtle + 左侧 2px 品牌条 |

| 状态 | 表现 |
|---|---|
| Default | 透明 |
| Hover | bg hover |
| Selected | bg selected + 左条 |
| Focus-visible | 内缩 2px 焦点环 |
| Loading | 行内骨架（宽度 60%） |
| Disabled | fg disabled，无 hover |
| Error | 右侧 12px 错误图标 + tooltip 原因 |

键盘：↑↓ 移动、Enter 打开、空格多选、`Cmd/Ctrl+A` 全选、`Shift+↑↓` 区间选择。

### 6.7 弹窗 Modal / Dialog

| 规格 | 值 |
|---|---|
| 宽度档 | sm 420 / md 480（默认）/ lg 640 / xl 800 |
| 结构 | 头部 48、内容（最大 60vh 滚动）、底部 56 |
| 圆角 | 8 |
| 阴影 | `--pn-shadow-3` |
| 遮罩 | rgba(0,0,0,0.5)（dark）/ rgba(31,35,40,0.32)（light） |
| 内边距 | 头部 `0 16`，内容 `16`，底部 `12 16` |
| 关闭 | 右上 28×28 图标按钮；Esc 关闭（审批类除外） |

| 状态 | 表现 |
|---|---|
| Open | 遮罩淡入 180ms，内容 240ms 上移 8px + 淡入 |
| Loading | 内容区骨架，底部按钮禁用 |
| Error | 内容区顶部错误条（error 12% 底 + 图标 + 文案） |
| Blocking | `--pn-z-blocking`，Esc 无效，关闭需显式选择 |
| Destructive | 主按钮为 danger；副按钮为“取消”，默认聚焦取消 |

焦点管理：打开时聚焦首个可交互元素（危险弹窗聚焦“取消”）；Tab 循环限制在弹窗内；关闭后焦点回到触发元素。

### 6.8 Toast

| 规格 | 值 |
|---|---|
| 位置 | 右下角，距边 16，堆叠间距 8 |
| 宽 | 320（最小 280，最大 420） |
| 高 | 自适应，最小 48 |
| 圆角 | 6；阴影 2 |
| 结构 | 左 16px 状态图标 + 文本（最多 3 行）+ 可选行动 + 关闭 |
| 停留 | success/info 5s；warning 6s；error 8s；带行动 +3s |
| 堆叠 | 最多 3 条，超出折叠为“+N”，悬停展开 |
| 动效 | 进 180ms 右侧滑入 8px + 淡入；出 120ms 淡出 |

| 状态 | 表现 |
|---|---|
| Info / Success / Warning / Error | 左侧图标用语义色，底色 `bg-overlay` + 1px 语义色 20% 描边 |
| Action | 右侧文本按钮，点击后 Toast 立即关闭 |
| Paused | 鼠标悬停/聚焦暂停计时，显示进度条（剩余时间） |
| Undo | 破坏性操作提供 8s 撤销，倒计时可见 |

无障碍：`role=status`（info/success）或 `role=alert`（error/warning）；同一时刻最多 1 条 `alert`。

### 6.9 骨架屏 Skeleton

| 规格 | 值 |
|---|---|
| 形状 | 文本行（高 12，圆角 2）、卡片（圆角 6）、头像（圆形） |
| 底色 | `--pn-color-bg-raised` |
| 微光 | 1200ms linear 循环，透明度 0 → 12% → 0 的渐变扫过 |
| 行数 | 列表 5–8 行；详情 3 段 + 1 图 |
| 减少动效 | 静态底，不加微光 |

使用条件：预计等待 > 300ms 才显示，避免闪烁；首屏骨架必须在 200ms 内出现（NFR-PERF-02）。

### 6.10 文件树 FileTree

| 规格 | 值 |
|---|---|
| 行高 | 24 |
| 缩进 | 12/级 |
| 图标 | 16×16 文件类型图标（自有图标集） |
| 引导线 | 1px `border-subtle`，仅展开层级显示 |
| 徽标 | 修改状态：M（警告色）、新增 A（成功色）、冲突 !（错误色），同时有字母 |
| 拖拽 | 拖动行 0.6 透明；放置目标行上/下 2px 品牌线 |

| 状态 | 表现 |
|---|---|
| Default | 透明，文字 fg primary |
| Hover | bg hover；右侧操作图标（重命名/删除）出现 |
| Selected | bg selected + 左条 |
| Cut / Copied | 行 50% 透明（剪切）；复制无视觉 |
| Conflict | 行左侧 2px error + `!` 徽标 |
| Loading（目录） | 展开时行尾 12px 指示器，子项骨架 3 行 |
| Error | 目录行右侧错误图标，tooltip 展示原因（权限/不存在） |

键盘：↑↓、← 折叠/父级、→ 展开、Enter 打开、F2 重命名、Delete 删除（确认）。

### 6.11 差异视图 DiffView

| 规格 | 值 |
|---|---|
| 行高 | 20（可切 24 舒适） |
| 行号槽 | 宽 48（两侧各 24） |
| 折叠块头 | 高 24，底色 `--pn-diff-hunk-bg`，文本“⋮ 第 N–M 行” |
| 变更块 | 上/下 2px 间距；块间 8px |
| 操作条 | 块头右侧：接受 / 拒绝 / 接受后继续，按钮 24 高 |
| 内联词级差异 | 词级底色 24%，不改变文字色 |
| 横向滚动 | 同步滚动，列宽记忆 |

| 状态 | 表现 |
|---|---|
| Proposed | 变更行底色 + 左侧 3px 竖条 + 图标 |
| Hunk-Accepted | 变更行底色降为 6%，行尾勾选，操作条隐藏 |
| Hunk-Rejected | 变更行灰化 + 删除线（仅新增行），操作条显示“撤销拒绝” |
| Applying | 块头显示 14px 指示器，按钮禁用 |
| Applied | 整文件状态条“已应用”，提供“回退此变更” |
| Conflict | 顶部错误条：文件已被外部修改，提供“重新加载/查看差异/覆盖”【D：D7/D8 语义】 |
| Binary | 不渲染文本 diff，显示“二进制文件（大小变化 X → Y）”，需显式确认 |

无障碍：接受/拒绝按钮有 `aria-label` 含文件名与块序号；diff 行用 `+`/`−` 文本前缀供读屏。

### 6.12 权限弹窗 PermissionDialog

| 规格 | 值 |
|---|---|
| 宽度 | 560 |
| 结构 | 标题（动作摘要）、风险徽标、命令/路径全文（等宽，最大 8 行滚动）、作用域选择、影响说明、按钮 |
| 按钮 | 主：允许一次；次：本任务允许 / 本项目允许（仅 R1）；拒绝 |
| 危险命令 | 额外“输入命令首词确认”输入框（仅 deny 规则以外的强确认场景） |
| 计时 | 无自动关闭；超时 5 分钟转“已暂停等待审批” |

| 状态 | 表现 |
|---|---|
| Requested | 弹窗进入，焦点在“拒绝” |
| Risk-Evaluated | 显示 R0–R3 徽标与理由（如“写入工作区外路径”） |
| Approved-Once | 关闭并 Toast “已允许本次”，执行开始 |
| Approved-Task | Toast “本任务内不再询问”，任务卡显示盾牌图标 |
| Denied | 关闭，Agent 收到拒绝结果并进入 `awaiting_user_instruction` |
| Policy-Blocked | 主按钮禁用，展示企业策略来源与管理员联系方式 |

---

## 7. 图标体系

| 项 | 规范 |
|---|---|
| 名称 | Pine Icons（自有，不得复用 Trae/codicon 字形文件） |
| 网格 | 24×24，keyline 20×20，安全边距 2 |
| 尺寸 | 12 / 16 / 20 / 24 / 32；不使用 8 以下 |
| 描边 | 1.5px（在 24 网格），16px 下视觉 1.25（像素对齐）；端点圆角 |
| 圆角 | 内角 2 |
| 填充 | 默认线性；状态点/密级徽标允许实心 |
| 颜色 | 继承 `currentColor`，不硬编码 |
| 命名 | `pn-icon-<category>-<name>`，如 `pn-icon-file-typescript` |
| 交付 | SVG symbol sprite（单文件 ≤ 80KB），构建期内联 |
| 禁止 | 不使用含 Trae「像素眼」元素的图形；不使用第三方品牌图标做通用语义 |

基础字形清单（首期 48 个）：文件、文件夹、搜索、分支、调试、扩展、模板、市场、账户、设置、对话、发送、停止、重试、历史、模型、上下文、压缩、终端、预览、浏览器、diff、接受、拒绝、警告、错误、成功、信息、锁、盾牌、时钟、复制、删除、重命名、上传、下载、外部链接、筛选、排序、更多、关闭、最小化、最大化、拖拽、折叠、展开、勾选、圆点。

---

## 8. 明暗主题与主题覆盖

| 主题 | 触发 | 必须验证 |
|---|---|---|
| Dark（默认） | 首次启动 / 用户选择 | 全部语义色对比度；diff 可读 |
| Light | 用户选择 / 跟随系统 | 品牌文字改用 `brand-text-light`；阴影加深 |
| 跟随系统 | `prefers-color-scheme` | ≤100ms 切换无白屏（NFR-PERF-04） |
| 企业皮肤（P2） | 企业下发 | 仅允许覆盖品牌色与 Logo；必须通过对比度自动校验，否则拒绝应用 |

切换规则：运行时只替换 `:root[data-theme]` 上的 semantic token；不重建组件；切换期间禁用图片/图标重绘动画。

---

## 9. 假设值的实测校正

| Token 类别 | 校正方法 | 判定通过 |
|---|---|---|
| 颜色 | 在参考产品截图取色（仅记录 Hex 量级），与本表比对；**不复制其品牌色** | 明暗差异不超过 2 个明度档 |
| 字号/行高 | DevTools 读取 computed style；至少 6 处样本 | 与本表差值 ≤1px |
| 控件高度 | 截图叠加 1px 网格，3 次取样取众数 | 差值 ≤2px |
| 间距 | 测量相邻元素外边距，归纳是否为 4/8 栅格 | 90% 样本落在 4 的倍数 |
| 圆角 | 测量控件圆角像素 | 与 2/4/6/8/12 五档匹配 |
| 动效 | 录屏 60fps 数帧 + 拟合曲线 | 时长差值 ≤40ms |
| 阴影 | 取模糊半径与透明度 | 视觉不可区分即通过 |

> 参考产品未授予屏幕录制权限时的兜底：以官方文档描述 + 安装包 CSS 统计为准，全部保持【B】，并在实现后由自有客户端实测冻结；不得以“看起来差不多”替代数值。

---

## 10. 验收要点

| 编号 | 验收点 |
|---|---|
| AC-21-01 | 全站无硬编码色值/尺寸（构建期静态扫描 0 命中，除 token 定义文件） |
| AC-21-02 | 明暗主题下正文对比度 ≥4.5:1，大字 ≥3:1；自动化脚本 0 失败 |
| AC-21-03 | 三级文字 `fg-tertiary` 不用于关键信息（设计评审清单核对） |
| AC-21-04 | 所有可交互组件在键盘 Focus 下可见双环，且在任意背景可辨 |
| AC-21-05 | 12 类组件状态矩阵全部实现，缺一即不通过 |
| AC-21-06 | Toast 最多 3 条、错误 Toast 不覆盖审批弹窗（层级 400 < 600） |
| AC-21-07 | `prefers-reduced-motion` 下无位移与缩放动画 |
| AC-21-08 | diff 视图不依赖颜色即可区分增/删/改（图标与符号存在） |
| AC-21-09 | 密级徽标 4 级均含文本，色盲模拟下可区分 |
| AC-21-10 | 图标资源扫描 0 处 Trae 素材与第三方品牌图标 |
| AC-21-11 | 主题切换 ≤100ms 且无白屏闪烁 |
| AC-21-12 | 200% 字号缩放时按钮文字不截断、弹窗不溢出 |

---

## 11. 视觉资产缺口（需产品方确认）

| 编号 | 缺口 | 影响 | 建议 |
|---|---|---|---|
| V-01 | 产品正式名称、Logo、品牌色最终值（D-14 未拍板） | 无法产出品牌级素材与安装包图标 | 先以 Pine 内部代号与临时 Logo 开发，预留 token 覆盖点 |
| V-02 | 中文字体授权（是否允许打包思源黑体等） | 跨平台字形一致性 | 默认系统字体；如需统一，采购/确认 OFL 字体 |
| V-03 | 空态插画风格（线性 / 扁平 / 无插画） | 首屏完成度 | 首期仅线性图标，不引入插画 |
| V-04 | 企业皮肤规范（Logo 安全区、允许改色范围） | P2 交付 | 需企业 VI 手册 |
| V-05 | 图标全集是否外包绘制 | 48 个基础字形的工作量 | 先交付 48 个，后续按需扩展 |
| V-06 | 深色主题是否为唯一默认（国企用户偏好） | 首屏默认观感 | 建议默认 Dark，可在引导中选择 |

---

## 12. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | Token 三层体系、12 类组件状态矩阵、图标规范 | Sam（@sam） |
