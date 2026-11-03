# 21 UI 组件与 Design Token

> 文档编号：21
> 版本：v0.4
> 状态：待评审
> 作者：Sam（@sam）
> 日期：2026-11-03
> 上游：`research/ui-spec-notes.md`（观察记录，仅作量级参考）、`20-信息架构与页面清单.md`
> 说明：**配色与尺度只做量级对标，全部使用自有 token 命名与自有色值**；全部视觉资产为独立实现，不使用任何第三方图标、字体文件、品牌名与截图。
> 整改注记（2026-11-03，Sam @sam）：原表述"参考 Trae 的量级"改为"量级对标"；§9 验收口径已由"像素/时长差值判定"重写为"结构对齐 + 品牌资产独立 + 人工签核"，理由见 `docs/legal/44-整改记录.md`。
> 本版注记（2026-11-03，Sam @sam）：§1 色彩、§5 动效重写为「浅色默认 + 蓝色仅点缀 + 状态可感知」；§6.1 / §6.7 禁用态改 token 引用并新增 `tint-8/12/16` 三档浅底，§6.5 / §6.10 补充透明度使用边界，§8 主题默认同步为浅色（与 §1.9 一致）；§2–§4、§9–§11 未改（§9 结构对齐验收逐字保留），§12 仅追加本版记录行。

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

浅色默认：画布 / 卡片 / 内嵌形成 3 级灰阶（n2 / n0 / n3），不做「一片死白」；深色按同编号重新取值，不是浅色的反相。

| Token | Dark | Light | 用途（浅色语义） |
|---|---|---|---|
| `--pn-primitive-neutral-0` | #0F1113 | #FFFFFF | 卡片、主内容面（最亮层） |
| `--pn-primitive-neutral-1` | #14181C | #FBFCFD | 浮层 / 下拉（配阴影，近白） |
| `--pn-primitive-neutral-2` | #1B2026 | #F5F7F9 | 画布底（比卡片低一档） |
| `--pn-primitive-neutral-3` | #22282F | #EEF1F4 | 内嵌区、输入框底、骨架底 |
| `--pn-primitive-neutral-4` | #262D34 | #E7ECF0 | 按下 / 展开中 |
| `--pn-primitive-neutral-5` | #2C343C | #DCE2E8 | 分割线、卡片描边 |
| `--pn-primitive-neutral-6` | #3A444E | #C3CBD3 | 装饰描边（不作控件边界） |
| `--pn-primitive-neutral-7` | #6B7681 | #7A8591 | 三级文字、控件边界（对比度 3.76:1【计算】） |
| `--pn-primitive-neutral-8` | #A7B1BB | #5B6672 | 二级文字、强调描边 |
| `--pn-primitive-neutral-9` | #E6EBF0 | #1C232A | 一级文字、反色块 |

### 1.2 点缀色（自有命名：Powercollab Blue，原品牌色位）

蓝色只作点缀：焦点、主行动、选中、进度。**禁止大面积蓝底、蓝紫渐变、发光**。为兼容 §6 / §8 既有引用，token 名继续使用 `brand`，语义已由「品牌绿」改为「点缀蓝」。

| Token | Light | Dark | 用途 | 对比度【计算】 |
|---|---|---|---|---|
| `--pn-color-brand` | #2A5C96 | #2F639F | 主行动实底、选中指示填充 | 白字 6.84:1 / 6.17:1 |
| `--pn-color-brand-hover` | #234E80 | #27578C | 主行动 hover | 白字 8.49:1 / 7.43:1 |
| `--pn-color-brand-active` | #1B3F6A | #1F4470 | 主行动 active | 白字 10.68:1 / 9.91:1 |
| `--pn-color-brand-subtle` | #EAF0F8 | #24384D | 选中底、进度轨道、信息小块 | 其上文字 5.97:1 / 5.51:1 |
| `--pn-color-brand-subtle-hover` | #E1EAF5 | #2B4359 | 选中项 hover | — |
| `--pn-color-brand-disabled` | #2A5C9633（20% α） | #8FB3DA33（20% α） | 禁用填充 | — |
| `--pn-color-on-brand` | #FFFFFF | #FFFFFF | 实底上的文字/图标 | 6.84:1 / 6.17:1 |
| `--pn-color-brand-text` | #2A5C96 | #8FB3DA | 文字、图标、链接强调 | 6.84:1 / 7.52:1 |
| `--pn-color-brand-text-light` | #2A5C96 | #2A5C96 | 兼容位：浅色主题品牌文字（§8 引用） | 6.84:1 |
| `--pn-color-brand-line` | #2A5C96 | #8FB3DA | 焦点/选中描边、2px 竖条 | 图标 6.84:1 / 7.52:1 |

规则：

- 主色用于**文字**时 6.84:1 ≥4.5:1；用于**图标/描边**时 6.84:1 ≥3:1，两个门槛均通过【计算】。
- `--pn-color-brand` 是**实底**（配 `on-brand`）；文字一律用 `--pn-color-brand-text`。深色主题二者不同值，混用会导致白字对比度跌到 2.18:1【计算】。
- 蓝色可视面积建议 ≤8%【B】；每个视图主行动按钮仅 1 个。

### 1.3 语义色（浅色实测 + 深色映射）

语义色只用于状态表达，不承担主行动。浅色底为白底或对应 `-subtle` 底；深色底为 `bg-surface` 或对应 `-subtle` 底。

| 语义 | Token 基名 | Light | Dark | Light 对比度（白底 / 浅底）【计算】 | Dark 对比度（卡片 / 浅底）【计算】 |
|---|---|---|---|---|---|
| 成功 | `--pn-color-success` | #2C784B | #77BE93 | 5.39:1 / 4.78:1 | 7.47:1 / 6.17:1 |
| 错误 | `--pn-color-error` | #B23A3A | #E28C8C | 5.90:1 / 5.10:1 | 6.53:1 / 5.88:1 |
| 警告 | `--pn-color-warning` | #9A6209 | #DCA94E | 5.09:1 / 4.58:1 | 7.67:1 / 6.71:1 |
| 信息 | `--pn-color-info` | #3C6A8C | #8AB6D2 | 5.78:1 / 5.07:1 | 7.57:1 / 6.44:1 |
| 强调（审阅） | `--pn-color-accent-review` | #6B59B8 | #A99BE8 | 5.61:1 / 4.86:1 | 6.67:1 / 6.39:1 |

变体（浅色 / 深色）：

| 语义 | Hover | Active | Subtle | Border |
|---|---|---|---|---|
| 成功 | #23653F / #8FCFA8 | #1B5333 / #66A981 | #E9F4EC / #1C3327 | #BFDCC9 / #33583F |
| 错误 | #962F2F / #EC9F9F | #7C2626 / #C97878 | #FAEBEB / #3A2123 | #E7C2C2 / #6A3A3A |
| 警告 | #7F5107 / #E8BC6C | #664106 / #C4923F | #FBF2E3 / #33290F | #E6CFA6 / #5C4A22 |
| 信息 | #325A78 / #9FC5DD | #284A63 / #76A3C0 | #EAF1F6 / #1E2E3A | #C2D5E3 / #3A5364 |

> 变体 token 名统一为 `--pn-color-<语义>-hover` / `-active` / `-subtle` / `-border`，实底为 `-solid` / `-on-solid`（`<语义>` 取 success / error / warning / info / accent-review）。

实底（两种主题共用，避免深色主题把浅色文字色拿去做填充）：

| 语义 | `-solid` | `-on-solid` | 对比度【计算】 |
|---|---|---|---|
| 成功 | #2C784B | #FFFFFF | 5.39:1 |
| 错误 | #B23A3A | #FFFFFF | 5.90:1 |
| 警告 | #C9821A | #1C232A | 5.06:1（**禁止白字**） |
| 信息 | #3C6A8C | #FFFFFF | 5.78:1 |

> 组件口径：§6.1 `danger` 按钮的「bg error-solid / fg error-on-solid」在实现时指向 `--pn-color-error-solid` + `--pn-color-error-on-solid`；`--pn-color-error` 只用于文字、图标、描边。语义色不得单独承载信息，必须配图标或文案（NFR-A11Y-05）。

### 1.4 语义背景/前景映射（组件唯一引用层）

浅色为默认主题，深色只换指向、不换组件代码（T-04）。

| Token | Light | Dark | 用途 | 对比度（L / D）【计算】 |
|---|---|---|---|---|
| `--pn-color-bg-canvas` | #F5F7F9 | #14181C | 编辑器/主画布 | — |
| `--pn-color-bg-surface` | #FFFFFF | #1B2026 | 卡片/侧栏/面板 | — |
| `--pn-color-bg-raised` | #EEF1F4 | #22282F | 输入框内底、内嵌卡片、骨架底 | 其上控件边界 3.31:1 / 3.21:1 |
| `--pn-color-bg-overlay` | #FBFCFD | #262D34 | 菜单/浮层/Toast（配阴影） | — |
| `--pn-color-bg-selected` | #EAF0F8 | #24384D | 选中行（行级/项级） | 文字 5.97:1 / 5.51:1 |
| `--pn-color-bg-hover` | #1F23280D（5% α） | #E6EBF00D（5% α） | 通用 hover 遮罩 | — |
| `--pn-color-bg-active` | #1F232814（8% α） | #E6EBF014（8% α） | 按下遮罩 | — |
| `--pn-color-bg-disabled` | #EEF1F4 | #20262C | 禁用底 | 禁用字 3.31:1 / 3.30:1 |
| `--pn-color-bg-inverse` | #1C232A | #E6EBF0 | 反色块 | 反白 15.87:1 / 14.87:1 |
| `--pn-color-tint-8` | #EDEDEE | #2B3036 | 徽标/胶囊浅底（一级） | 见下方载文规则 |
| `--pn-color-tint-12` | #E4E5E5 | #33383E | 徽标/胶囊浅底（二级，hover） | 见下方载文规则 |
| `--pn-color-tint-16` | #DBDCDD | #3B4046 | 徽标/胶囊浅底（三级，selected） | 见下方载文规则 |
| `--pn-color-fg-primary` | #1C232A | #E6EBF0 | 一级文字 | 15.87/14.78；13.66/14.87 |
| `--pn-color-fg-secondary` | #5B6672 | #A7B1BB | 二级文字 | 5.85/5.45；7.53 |
| `--pn-color-fg-tertiary` | #7A8591 | #7F8A95 | 三级文字（**仅非关键信息**） | 3.76/3.50；4.66/5.07 |
| `--pn-color-fg-disabled` | #7A8591 | #6B7681 | 仅禁用态（豁免 AA，仍 ≥3:1） | 3.31；3.30 |
| `--pn-color-fg-on-inverse` | #FFFFFF | #14181C | 反色块文字 | 15.87；14.87 |
| `--pn-color-fg-link` | #2A5C96 | #8FB3DA | 链接 | 6.84/6.37；7.52/8.18 |
| `--pn-color-fg-code` | #1C232A | #E6EBF0 | 代码文字 | 15.87；13.66 |

> **三档浅底（`tint-8/12/16`）的载文规则**：只用于徽标、胶囊、标签的底色与小面积强调，**禁止作为正文段落/块级内容背景**。浅色下实测（语义色文字 / `fg-primary`）：
>
> | 底 | success | error | warning | info | accent-review | brand | fg-primary |
> |---|---|---|---|---|---|---|---|
> | `tint-8` #EDEDEE | 4.61 | 5.04 | **4.35** | 4.94 | 4.79 | 5.85 | 13.56 |
> | `tint-12` #E4E5E5 | **4.27** | 4.67 | **4.03** | 4.58 | **4.44** | 5.42 | 12.57 |
> | `tint-16` #DBDCDD | **3.93** | **4.30** | **3.71** | **4.21** | **4.08** | 4.98 | 11.56 |
>
> 结论（加粗为不达 4.5:1）：`tint-8` 可配语义色文字，唯 `warning`（4.35）必须改用 `fg-primary`；`tint-12` / `tint-16` 一律**只配 `fg-primary` 深色文字**，不得承载语义色正文——它们只能做底与描边，语义靠图标与文案表达。深色下三档分别为 #2B3036 / #33383E / #3B4046，语义文字 4.17–6.23，同样按「12/16 只配 `fg-primary`」执行，保证两主题行为一致。

> `fg-tertiary` 未达 4.5:1，只能用于占位符、时间戳、计数等非关键信息；字段标签与正文一律用 `fg-primary` / `fg-secondary`（AC-21-03）。

### 1.5 描边与分割

| Token | Light | Dark | 用途 | 对比度【计算】 |
|---|---|---|---|---|
| `--pn-color-border-subtle` | #DCE2E8 | #2C343C | 分割线、卡片描边（装饰，不作控件边界） | 1.31:1（Light） |
| `--pn-color-border-default` | #7A8591 | #6B7681 | **控件描边（输入类/次级按钮）** | 3.76:1 / 3.54:1 |
| `--pn-color-border-strong` | #5B6672 | #A7B1BB | 强调描边、hover | 5.85:1 / 7.53:1 |
| `--pn-color-border-focus` | #2A5C96 | #8FB3DA | 焦点环（实心，可辨） | 6.84:1 / 7.52:1 |
| `--pn-color-border-error` | #B23A3A | #E28C8C | 错误描边 | 5.90:1 / 6.53:1 |
| `--pn-color-border-warning` | #9A6209 | #DCA94E | 警告描边 | 5.09:1 / 7.67:1 |

> 输入类控件必须用 `border-default`（≥3:1）；`border-subtle` 只有 1.31:1，不得用于输入框、下拉、复选框边界。

### 1.6 差异视图色

| Token | Light | Dark | 用途 | 对比度【计算】 |
|---|---|---|---|---|
| `--pn-diff-add-bg` | #E9F4EC | #1C3327 | 新增行底 | — |
| `--pn-diff-add-fg` | #2C784B | #77BE93 | 新增行文字/标记 | 4.78:1 / 6.17:1 |
| `--pn-diff-del-bg` | #FAEBEB | #3A2123 | 删除行底 | — |
| `--pn-diff-del-fg` | #B23A3A | #E28C8C | 删除行文字/标记 | 5.10:1 / 5.88:1 |
| `--pn-diff-mod-bg` | #EAF1F6 | #1E2E3A | 修改行底 | — |
| `--pn-diff-gutter` | #7A8591 | #7F8A95 | 行号/折叠 | 3.76:1 / 4.66:1 |
| `--pn-diff-hunk-bg` | #F1EDF9 | #262033 | 块头 | — |

> diff 状态不得只靠颜色：新增行左侧 3px 竖条 + `+` 图标；删除行 `−` 图标；修改行 `~` 图标（NFR-A11Y-05）。

### 1.7 密级色（模板库专用，配合文本徽标）

密级色在浅色主题作徽标文字/描边色（白底），深色为主题映射值（卡片底），非反相。

| 密级 | Token | Light | Dark | 徽标文本 | 对比度（Light / Dark）【计算】 |
|---|---|---|---|---|---|
| L1 公开 | `--pn-classify-l1` | #2C784B | #77BE93 | 公开 | 5.39:1 / 7.47:1 |
| L2 内部 | `--pn-classify-l2` | #2A5C96 | #8FB3DA | 内部 | 6.84:1 / 7.52:1 |
| L3 秘密 | `--pn-classify-l3` | #8A5A12 | #DCA94E | 秘密 | 5.91:1 / 7.67:1 |
| L4 机密 | `--pn-classify-l4` | #B23A3A | #E28C8C | 机密 | 5.90:1 / 6.53:1 |

密级徽标必须同时展示图标 + 文本，不得仅用色块；四级取绿/蓝/琥珀/红四个互不混淆的色相，色盲模拟下仍靠文本可读（AC-21-09）。

### 1.8 L 形态专用阶梯（仅暗色，浅色不启用）

| Token | 值 | 与上一级对比度【计算】 |
|---|---|---|
| `--pn-color-bg-lite-1` | #171C22 | 相对画布 1.04:1 |
| `--pn-color-bg-lite-2` | #1E242B | 相对 lite-1 1.10:1 |
| `--pn-color-bg-lite-3` | #262D35 | 相对 lite-2 1.12:1 |

> 三级只用于 L 形态底面分层（20 §L-L-03），不作为文字对比依据；其上文字用 `fg-primary`，实测 ≥11.6:1【计算】。

### 1.9 主题策略与禁用项（本版新增）

**默认主题为浅色。** 本节为默认策略的唯一出处，§8 主题表与 §11 V-06 已按本节同步。

| 项 | 规则 |
|---|---|
| 主题声明 | `:root` 即浅色；深色为 `:root[data-theme="dark"]`；`auto` 由 `prefers-color-scheme` 驱动；切换只替换 semantic 指向（T-04），不重建组件 |
| 灰阶层级 | 画布 n2 / 卡片 n0 / 内嵌 n3 形成 3 级灰阶，卡片与画布 1.07:1【计算】，杜绝「一片死白」 |
| 蓝色预算 | 只用于焦点、主行动、选中、进度四类；单视图蓝色可视面积 ≤8%【B】；每个视图主行动按钮仅 1 个 |
| 禁用色值 | `#1677FF`（白字 4.10:1，不达 AA【计算】）；`#000000` 纯黑文字（21:1 过硬，压平层级）；`#8C8C8C` on `#F5F5F5`（3.08:1，无彩度纯灰禁用态） |
| 禁用手法 | 不得用 `opacity` 压低文字充当禁用色（会同步压低对比度）；不得蓝紫渐变、发光、大面积蓝底 |
| 深色主题 | 映射而非反相：语义色提亮并降饱和，背景按 neutral 档位重取（§1.1 右列） |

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

### 5.1 时长四档（+ 两个循环指示）

| Token | 时长 | 默认曲线 | 用途 |
|---|---|---|---|
| `--pn-motion-instant` | 0ms | — | reduced-motion、布局瞬时恢复、状态同步刷新 |
| `--pn-motion-fast` | 120ms | `--pn-motion-ease-move` | hover、按下、复选框、颜色/描边切换 |
| `--pn-motion-base` | 180ms | `--pn-motion-ease-move` | 展开/折叠、Toast 进出、选中态迁移 |
| `--pn-motion-slow` | 240ms | `--pn-motion-ease-move` | 面板切换、模态进出、模式切换 |
| `--pn-motion-emphasis` | 320ms | `--pn-motion-ease-enter` | 首次引导、任务完成横幅、错误抖动（单次） |
| `--pn-motion-loop` | 1200ms | `--pn-motion-ease-linear` | 骨架屏微光、工具脉冲、流式光标周期 |
| `--pn-motion-spin` | 900ms | `--pn-motion-ease-linear` | 加载指示器旋转一周（14px 图标） |

硬上限：**界面过渡一律 ≤400ms**（`emphasis` 320ms 为最长）；超过 400ms 只允许循环指示（`loop` / `spin`），且循环不得阻塞输入。

### 5.2 曲线（只允许 3 条贝塞尔 + linear）

| Token | 值 | 用途 |
|---|---|---|
| `--pn-motion-ease-enter` | `cubic-bezier(0.16, 1, 0.3, 1)` | 进入：快起步慢收尾，无回弹 |
| `--pn-motion-ease-exit` | `cubic-bezier(0.4, 0, 1, 1)` | 退出：加速离场，避免拖尾 |
| `--pn-motion-ease-move` | `cubic-bezier(0.2, 0, 0, 1)` | 位移、颜色、描边的默认曲线 |
| `--pn-motion-ease-linear` | `linear` | 循环指示：旋转、微光、光标 |

> 禁止 `back` / `elastic` / 弹簧回弹用于业务反馈：回弹会被误读为「失败回滚」，也是第三方产品的高辨识特征。

### 5.3 位移与缩放档

| Token | 值 | 用途 |
|---|---|---|
| `--pn-motion-shift-1` | 2px | 列表行 hover 内推、选中条对齐 |
| `--pn-motion-shift-2` | 4px | Toast 滑入、下拉/气泡出现 |
| `--pn-motion-shift-3` | 8px | 面板抽屉、卡片内容展开起点 |
| `--pn-motion-shift-4` | 12px | 模态内容入场；错误抖动总行程 ≤12px（±4px 往返） |
| `--pn-motion-scale-enter` | 0.98 | 弹层/卡片入场起始缩放 |
| `--pn-motion-scale-press` | 0.98 | 可按压卡片按下；**按钮禁用缩放**（§6.1） |
| `--pn-motion-transition` | `transform fast ease-move, opacity fast ease-move` | 默认过渡组合，只含 transform / opacity |

### 5.4 微交互清单（18 条，全量约束）

| 编号 | 触发 | 动效 | 属性 | 时长 | 曲线 | 可中断 |
|---|---|---|---|---|---|---|
| M-01 | 按钮 hover | 底色与描边加深 | `background-color`、`border-color` | `fast` 120ms | `ease-move` | 是（移出即反向） |
| M-02 | 按钮按下 | 底色再深一档，**不缩放、不位移** | `background-color` | `fast` 120ms | `ease-move` | 是 |
| M-03 | 输入聚焦 | 描边换 brand + 双环出现 | `border-color`、`box-shadow` | `fast` 120ms | `ease-move` | 否（焦点必须立刻可见） |
| M-04 | 列表行 hover | 底色遮罩 + 行内推 2px | `background-color`、`transform` | `fast` 120ms | `ease-move` | 是 |
| M-05 | 选中态迁移 | 选中条平移到新行 + 底色跟上 | `transform`、`background-color` | `base` 180ms | `ease-move` | 是（连点直接跳到终点） |
| M-06 | 卡片展开 | 容器高度瞬时，内容淡入下移 8→0 | `opacity`、`transform` | `base` 180ms | `ease-enter` | 是（再点即反向） |
| M-07 | 面板切换 | 整块面板侧移进出，布局一次跳变 | `transform` | `slow` 240ms | `ease-move` | 否（切换期禁用重复触发） |
| M-08 | 流式光标 | 方块 1→0 闪烁 | `opacity` | `loop` 1200ms | `linear` | 是（停止生成即移除） |
| M-09 | 工具执行脉冲 | 边缘亮度 0.6→1→0.6 | `opacity` | `loop` 1200ms | `linear` | 是（执行结束即停） |
| M-10 | diff 逐块出现 | 每块淡入上移 4→0，块间 40ms 错峰 | `opacity`、`transform` | `base` 180ms/块 | `ease-enter` | 是；**>6 块直接全显** |
| M-11 | 审批卡入场 | 淡入 + 上移 12→0 + 0.98→1 | `opacity`、`transform` | `slow` 240ms | `ease-enter` | 否（阻塞层，必须看完） |
| M-12 | 错误提交 | 水平抖动 ±4px，**仅一次** | `transform` | `emphasis` 320ms | `ease-move` | 否（`iteration-count: 1`） |
| M-13 | 骨架屏 | 微光扫过，透明度 0→12%→0 | `opacity`（伪元素） | `loop` 1200ms | `linear` | 是（数据到达即移除） |
| M-14 | 加载指示 | 14px 图标旋转 | `transform: rotate` | `spin` 900ms | `linear` | 是（结束即停） |
| M-15 | Toast 进入 | 右滑 4→0 + 淡入 | `transform`、`opacity` | `base` 180ms | `ease-enter` | 是 |
| M-16 | Toast 退出 | 只淡出，不位移（避免遮挡误触） | `opacity` | `fast` 120ms | `ease-exit` | 是 |
| M-17 | 下拉/菜单出现 | 淡入 + 上移 4→0 + 0.98→1；退出 120ms | `opacity`、`transform` | `base` 180ms | `ease-enter` / `ease-exit` | 是 |
| M-18 | 主题切换 | 只换变量，**不过渡颜色** | CSS 变量替换 | `instant` 0ms | — | 否；整体 ≤100ms 无白屏（AC-21-11） |

> M-06 / M-07 的取舍：容器高度与面板宽度一律瞬时改变（0ms），只用 `transform` + `opacity` 做视觉过渡，从根上避开 `height` / `width` 动画。

### 5.5 性能约束（违规即视为不通过）

- 几何动画只允许 `transform` 与 `opacity`；**禁止 `width` / `height` / `top` / `left` / `margin` / `grid-*` 过渡**（会触发 layout）。
- `box-shadow`、`filter` 只允许用于焦点环与静态阴影，不用于大面积循环动画。
- 列表 >50 项**禁止逐项入场**；虚拟列表只做整体淡入一次。
- 同屏并行位移动画 ≤2 组；循环动画元素 ≤3 个/视图；后台标签页暂停（`visibilitychange`）。
- `will-change` 只在动画期挂载，`animationend` 后移除，不得常驻。
- 动画不得阻塞输入：不得以 `pointer-events: none` 覆盖可交互区，滚动容器内不做 layout 动画。

### 5.6 可访问性与降级

- `prefers-reduced-motion: reduce`：全部过渡降为 `instant`（0ms；实现上用 `0.01ms` 以便仍触发 `transitionend`），位移改为纯 `opacity`，循环指示改为静态（流式光标改为静止方块 + 「生成中」文案）。
- 容器级强制降级：`[data-pc-motion="reduced"]`，供企业策略在系统设置之外单独下发。
- 动效不得是唯一反馈：每条动效必须有静态等价物（颜色 / 图标 / 文案），见 §6 状态矩阵。
- 焦点环出现延迟 ≤120ms，不得排队等待其它动画结束。
- 连续动画区域用 `aria-live="polite"` 只播报状态变化，不播报动画过程（22 A-08）。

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
| primary | bg brand / fg on-brand | bg brand-hover | bg brand-active | 外环 focus | bg brand-disabled / fg fg-disabled | 保留文字，左侧 14px 旋转指示，宽不变 |
| secondary | 透明 / 边框 default / fg primary | bg hover + 边框 strong | bg active | 外环 | fg fg-disabled + 边框 border-subtle | 同上 |
| ghost | 透明 / fg secondary | bg hover / fg primary | bg active | 外环 | fg fg-disabled | 同上 |
| danger | bg error-solid / fg error-on-solid | bg error-hover | bg error-active | 外环 error | 同 primary 禁用 | 同上 |
| link | fg link / 下划线 hover | fg link + 下划线 | 变暗 | 外环 | fg fg-disabled | 禁用点击 |

> 禁用态一律引用 `--pn-color-fg-disabled` / `--pn-color-bg-disabled` 等语义 token；**不得用 `opacity` 压字来表示禁用**（对比度会随底色不可控地衰减），也不得用无彩度纯灰（§1.9）。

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
| Default | 底 `tint-8`，文字用对应语义色（`warning` 改用 `fg-primary`） |
| Hover（可点击时） | 底 `tint-12`，文字 `fg-primary`，出现指针 |
| Selected | 底 `tint-16` + 1px `-border`，文字 `fg-primary` |
| Disabled | 底 `bg-disabled`，文字 `fg-disabled`，不响应 |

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
| Draggable | 光标 grab；拖拽期间半透明 0.6（仅限拖拽临时态；`prefers-reduced-motion: reduce` 或 `data-pc-motion="reduced"` 时改为 1px 虚线描边提示，不用透明度） |
| Disabled | `fg-disabled`，不可关闭 |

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
| Disabled | `fg-disabled`，无 hover |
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
| Cut / Copied | 行 50% 透明（剪切）；复制无视觉。透明度仅作用于图标与文件名，**不用于正文文本** |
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
| 按钮 | 动作集合：**拒绝 / 允许一次 / 本任务内允许（有效期内、可随时撤销）**；默认焦点在“拒绝”，`Enter` 不会误触允许。R3、删除、危险命令、网络出口变更**只给「拒绝 / 允许一次」**，不提供任务级预授权；不开放项目级（`37` §6.3、D-37-02） |
| 危险命令 | 额外“输入命令首词确认”输入框（仅 deny 规则以外的强确认场景） |
| 计时 | 无自动关闭；等待窗口到期按 `denied(reason=timeout)` 处理并转已决态（时长与语义以 `12` §5.6 为准） |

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
| 名称 | Powercollab Icons（自有，不得复用任何第三方字形文件） |
| 网格 | 24×24，keyline 20×20，安全边距 2 |
| 尺寸 | 12 / 16 / 20 / 24 / 32；不使用 8 以下 |
| 描边 | 1.5px（在 24 网格），16px 下视觉 1.25（按 16px 网格对齐）；端点圆角 |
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
| **Light（默认）** | `:root` 无 `data-theme` 即为浅色；首次启动落在浅色 | 全部语义色对比度；画布/卡片/内嵌三级灰阶可辨 |
| Dark | 用户显式选择，或宿主写入 `data-theme="dark"` | 全部语义色对比度；diff 可读；`brand-text` 改用深色取值 |
| 跟随系统（`auto`） | `data-theme="auto"` 时才读 `prefers-color-scheme` | ≤100ms 切换无白屏（NFR-PERF-04） |
| 企业皮肤（P2） | 企业下发 | 仅允许覆盖品牌色与 Logo；必须通过对比度自动校验，否则拒绝应用 |

> 默认策略以 §1.9 为准：**浅色默认，`dark` 显式开启，`auto` 才跟随系统**；不得因用户偏好或首屏观感擅自把默认改成深色。

切换规则：运行时只替换 `:root[data-theme]` 上的 semantic token；不重建组件；切换期间禁用图片/图标重绘动画。

---

## 9. 验收口径：结构对齐 + 品牌资产独立 + 人工签核

> **硬性前提：不得以像素级一致（像素差、时长差、取色比对、"视觉不可区分"）作为验收标准。**
> 理由：像素级一致既无法作为独立创作的证据，也会把"接触 + 实质性相似"写进验收记录，构成合规风险（详见 `legal/40` §1.3、§7；`legal/44`）。
> 本章替代原"取色比对 / 差值 ≤1px / 时长差 ≤40ms"整表；被删除的旧表不再作为任何门禁依据。

### 9.1 结构对齐（唯一的功能性验收维度）

| 编号 | 维度 | 判定方法 | 通过标准 |
|---|---|---|---|
| S-01 | 布局盒模型 | `boundingBox` 与 `packages/ui-kit` token 推导值比对 | 偏差 ≤2px，且差异项登记在设计评审记录 |
| S-02 | 可访问性树 | `page.accessibility.snapshot()` 的 `(role, name)` 集合与期望快照比对 | 集合相等（顺序无关）；缺失或多出即失败 |
| S-03 | 组件层级 | 组件树深度、容器嵌套与 21 §6 状态矩阵对照 | 状态矩阵 12 类全部实现，缺一不通过（AC-21-05） |
| S-04 | Token 命名一致性 | 扫描构建产物与源码 | 全部命中 `--pn-*` 白名单；裸值 0 命中（AC-21-01） |
| S-05 | 交互反馈一致性 | 键盘焦点环、状态切换文案、Toast 层级 | 与 22 状态机、§6 状态矩阵逐项对应 |

### 9.2 品牌资产独立（一票否决项）

| 编号 | 检查项 | 判定 |
|---|---|---|
| B-01 | 颜色 | 品牌色、语义色、背景阶梯均为自有取值，且不与任何第三方品牌色构成近似混淆 |
| B-02 | 图标 | 全部来自自有图标集（§7 Powercollab Icons）；扫描 0 处第三方字形文件或素材（AC-21-10） |
| B-03 | 字体 | 只使用系统字体或已确认可随包分发的开源字体；不得打包第三方产品使用的字体文件 |
| B-04 | 截图与插画 | 交付物不含第三方界面截图；空态插画为自有线性图标或原创素材 |

> 任一 B 项不通过即验收不通过，不接受"后续替换"。

#### 9.2.1 Logo 使用规范（B-01–B-04 的落地细则）

| 编号 | 规则 | 判定 |
|---|---|---|
| L-01 | 最小尺寸 | 界面内标记高度 ≥24px；应用图标 ≥16px（16px 用单色简化版，轮廓比例不变）；小于 24px 时不得使用渐变细节 |
| L-02 | 留白 | 标记四周净空 ≥0.25 × 标记高度；留白内不得放置文字、线条、图标或其他装饰 |
| L-03 | 比例 | 只允许等比缩放（宽高比锁定 1:1）；禁止水平/垂直拉伸、旋转、透视变形 |
| L-04 | 改色 | 不得重绘、重新上色、加渐变/描边/阴影/发光；深色底必须换用 `--pn-brand-*` 深色可读变体或置于 `--pn-brand-surface` 浅底板上 |
| L-05 | 低对比底 | 与背景对比度 <3:1 时禁止直接使用；必须先加浅色底板或改用单色反白版本 |
| L-06 | 拆解禁止 | 不得把标记拆分、旋转切片、局部放大作为装饰纹理；不得与其他插画叠加 |
| L-07 | 动效 | 只允许一次入场（缩放 0.96→1 + 透明度，240ms）与一次 ≤2px 微呼吸；禁止旋转、粒子、发光；`prefers-reduced-motion` 下全部静止 |
| L-08 | 加载 | 用 logo 表示进度时，只能是围绕 logo 的描边进度环或底部细进度条；logo 本体不得旋转，不得做 shimmer |

> 取色与对比度实测见 `reports/K2-ui/report.md` §12.1；字形 wordmark（中英文公司名）不随产品 UI 使用，只保留在安装包与关于页。

### 9.3 人工签核记录（缺一不可）

| 项 | 要求 |
|---|---|
| 签核人 | 设计负责人 + 产品负责人（发布类版本追加合规/法务） |
| 记录字段 | 页面清单、结构对齐结果（S-01–S-05）、品牌资产核对结果（B-01–B-04）、截图 sha256、签核时间 |
| 归档位置 | `docs/acceptance/<模块>/<日期>-<版本>.md`，与实现方签核分离（禁止自签，见 `spec/33` §6.4） |
| 未签核 | 状态保持 `PENDING-ACCEPTANCE`，不得转绿 |
| 禁止表述 | 签核记录与报告中不得出现"像素级一致""与某产品完全一致""视觉无差异" |

### 9.4 假设值【B】的冻结方式

1. 【B】值的校正对象是**自有实现**而非第三方产品：在自有客户端读取 `getComputedStyle` 得到计算值，与本文数值比对，差异 >2px 或 >20ms 时回写本文并记录理由。
2. 观察记录（`research/ui-spec-notes.md`）只用于判断"量级是否合理"（例如圆角是否有 4px 这一档），**不作为数值对齐目标**。
3. 校正完成后由设计负责人签字，标记【A】并冻结；冻结记录进入 `docs/acceptance/`。
4. 不得以"看起来差不多"替代数值，也不得以"看起来一样"作为通过理由——两者都不构成验收证据。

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
| AC-21-10 | 图标资源扫描 0 处第三方品牌素材与第三方字形文件 |
| AC-21-11 | 主题切换 ≤100ms 且无白屏闪烁 |
| AC-21-12 | 200% 字号缩放时按钮文字不截断、弹窗不溢出 |

---

## 11. 视觉资产缺口（需产品方确认）

| 编号 | 缺口 | 影响 | 建议 |
|---|---|---|---|
| V-01 | 产品正式名称、Logo、品牌色最终值（`D-14` 已定名为「电力协作平台 / powercollab」；视觉资产仍待产出） | 无法产出品牌级素材与安装包图标 | 以 `powercollab` 代号与临时 Logo 开发，预留 token 覆盖点 |
| V-02 | 中文字体授权（是否允许打包思源黑体等） | 跨平台字形一致性 | 默认系统字体；如需统一，采购/确认 OFL 字体 |
| V-03 | 空态插画风格（线性 / 扁平 / 无插画） | 首屏完成度 | 首期仅线性图标，不引入插画 |
| V-04 | 企业皮肤规范（Logo 安全区、允许改色范围） | P2 交付 | 需企业 VI 手册 |
| V-05 | 图标全集是否外包绘制 | 48 个基础字形的工作量 | 先交付 48 个，后续按需扩展 |
| V-06 | 深色主题是否作为唯一默认（国企用户偏好） | 首屏默认观感 | 已定：**默认浅色，`dark` 显式开启，`auto` 才跟随系统**（§1.9）；企业可在策略中强制 `dark` |

---

## 12. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | Token 三层体系、12 类组件状态矩阵、图标规范 | Sam（@sam） |
| v0.2 | 2026-11-03 | 合规整改：§9 由"取色/差值/视觉不可区分"重写为「结构对齐 + 品牌资产独立 + 人工签核」；品牌色与图标集改自有命名；AC-21-10 去第三方产品名 | Sam（@sam） |
| v0.3 | 2026-11-03 | 色彩与动效重做：§1 改为浅色默认 + 蓝色仅点缀 + 实测对比度（新增 §1.9 主题策略/禁用项）；§5 改为 4 档时长 + 3 条曲线 + 18 条微交互 + 性能与降级约束；同步 §6.1 / §6.7 禁用态改 token 引用、§8 默认主题改浅色、§11 V-06 结论同步；新增 `--pn-color-tint-8/12/16` 并限定徽标用途、§6.5 / §6.10 补充透明度使用边界；§2–§4、§9–§11 其余未改 | Sam（@sam） |
| v0.4 | 2026-11-03 | 时长与授权口径去重：§7 审批卡“计时”改为引用 `12` §5.6（原“超时 5 分钟转已暂停等待审批”与 fail-closed 不符，改为到期即 `denied(reason=timeout)` 并转已决态）；审批按钮删除“本项目允许（仅 R1）”，统一为「拒绝 / 允许一次 / 本任务内允许」，并注明 R3/删除/危险命令/网络出口变更只给「拒绝 / 允许一次」 | Sam（@sam） |
