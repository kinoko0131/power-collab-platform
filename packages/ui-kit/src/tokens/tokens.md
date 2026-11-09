# Powercollab Design Token 清单

> 版本：v0.3（与 `docs/spec/21-UI组件与DesignToken.md` v0.3 同步）
> 作者：Sam（@sam）
> 日期：2026-11-03
> 范围：只含色彩与动效；字体、间距、圆角、阴影、层级仍以 21 §2–§4 为准

## 1. 文件与加载顺序

| 顺序 | 文件 | 作用 | 主题作用域 |
|---|---|---|---|
| 1 | `theme-light.css` | 浅色（默认）primitive + semantic | `:root`、`[data-theme="light"]` |
| 2 | `theme-dark.css` | 深色映射值 | `:root[data-theme="dark"]`；`auto` 时由 `prefers-color-scheme` 驱动 |
| 3 | `motion.css` | 时长、曲线、位移、关键帧、降级 | `:root`（与主题无关） |

加载顺序必须是 **light → dark → motion**：后两者只覆盖变量，不新增选择器层级。主题切换只替换 semantic 指向，组件代码不参与（21 T-04）。

**已知缺口（事实说明，非本文件职责）**：`packages/ui-kit` 目前**没有 `package.json`**，因此这三份 CSS 只能用相对路径引用（如 `@import './tokens/theme-light.css'`，或由构建侧直接拷贝），**尚不能** `import '@powercollab/ui-kit/tokens'`。包清单、`exports` 字段与构建产物归属脚手架线（M0 所有权）；本文件只登记缺口与预期导入形态，不改 workspace 配置。

## 2. 主题与灰阶

- 默认浅色；深色是映射，不是反相。
- 三级灰阶：画布 `neutral-2` `#F5F7F9` → 卡片 `neutral-0` `#FFFFFF` → 内嵌 `neutral-3` `#EEF1F4`。
- 卡片与画布对比度 **1.07:1**（刻意轻微，靠 1px `border-subtle` 与阴影分层，不靠明度差硬拉）。

## 3. 颜色 token（节选关键项）

| Token | Light | Dark | 用途 | 对比度【计算】 |
|---|---|---|---|---|
| `--pn-color-brand` | #2A5C96 | #2F639F | 主行动实底 | 白字 6.84 / 6.17 |
| `--pn-color-brand-hover` | #234E80 | #27578C | 主行动 hover | 8.49 / 7.43 |
| `--pn-color-brand-active` | #1B3F6A | #1F4470 | 主行动 active | 10.68 / 9.91 |
| `--pn-color-brand-text` | #2A5C96 | #8FB3DA | 蓝色文字/图标 | 6.84 / 7.52 |
| `--pn-color-bg-canvas` | #F5F7F9 | #14181C | 画布 | — |
| `--pn-color-bg-surface` | #FFFFFF | #1B2026 | 卡片 | — |
| `--pn-color-bg-raised` | #EEF1F4 | #22282F | 内嵌/输入底/骨架 | 其上控件边界 3.31 / 3.21 |
| `--pn-color-tint-8 / -12 / -16` | #EDEDEE / #E4E5E5 / #DBDCDD | #2B3036 / #33383E / #3B4046 | 徽标/胶囊浅底三档 | 见下条载文规则 |
| `--pn-color-fg-primary` | #1C232A | #E6EBF0 | 正文 | 15.87 / 13.66 |
| `--pn-color-fg-secondary` | #5B6672 | #A7B1BB | 次级文字 | 5.85 / 7.53 |
| `--pn-color-fg-tertiary` | #7A8591 | #7F8A95 | 占位/时间戳（非关键） | 3.76 / 4.66 |
| `--pn-color-border-default` | #7A8591 | #6B7681 | 控件描边（≥3:1） | 3.76 / 3.54 |
| `--pn-color-fg-disabled` | #7A8591 | #6B7681 | 仅禁用态 | 3.31 / 3.30 |
| `--pn-color-error-solid` | #B23A3A | #B23A3A | 危险按钮底 | 白字 5.90 |
| `--pn-color-warning-solid` | #C9821A | #C9821A | 警告实底 | **#1C232A 字 5.06（禁白字）** |

完整色表（含 success / error / warning / info / accent-review 的 hover、active、subtle、border，diff 七项，密级四级，L 形态阶梯）见 21 §1。

### 3.1 品牌标记色（`--pn-brand-*`）

来源：自有 logo 透明 PNG 逐像素统计（标记区不透明像素 147,992 个），详见 `reports/K2-ui/report.md` §1。**不是**从第三方产品取色。

| Token | Light | Dark | 用途 | 白底对比度【实测】 |
|---|---|---|---|---|
| `--pn-brand-deep` | #05427E | #05427E | 标记最深蓝、小尺寸单色标记 | **10.06:1** |
| `--pn-brand-primary` | #1569B1 | #47A0D9 | 标记主蓝、图形描边 | **5.70:1**（深色下 5.70） |
| `--pn-brand-light` | #47A0D9 | #8FB3DA | 渐变高光 | 2.88:1（深色下 7.52） |
| `--pn-brand-leaf` | #68A73D | #A0C548 | 叶片点缀 | 2.92:1（深色下 8.25） |
| `--pn-brand-surface` | #EAF3FB | #EAF3FB | 应用图标底板 | 1.12:1（仅作底） |
| `--pn-brand-line` | #05427E33 | #47A0D933 | 标记容器描边 | 20% α，仅装饰 |
| `--pn-brand-gradient-start` | #2E89C9 | #2E89C9 | 渐变亮端（对角采样） | 3.79:1 |
| `--pn-brand-gradient-end` | #05427E | #05427E | 渐变暗端 | 10.06:1 |

**载文规则（硬约束）**：只有 `--pn-brand-deep`（10.06:1）与 `--pn-brand-primary`（5.70:1）达到 AA，可用于文字；`--pn-brand-light`（2.88:1）与 `--pn-brand-leaf`（2.92:1）**只能做图形、标记、图标**，不得承载文字，也不得单独作为按钮底色。主按钮与链接继续使用 `--pn-color-brand` / `--pn-color-brand-text`（#2A5C96，6.84:1），不因"统一"改成 logo 亮端。

**tint 三档的载文规则**：只做徽标/胶囊底色，禁止作正文背景。浅色实测 `tint-8` 上语义文字 4.35–5.85（`warning` 4.35 未达 AA，须换 `fg-primary`）；`tint-12` 4.03–5.42、`tint-16` 3.71–4.98，多数低于 4.5，因此 **12/16 档只配 `fg-primary`**（11.56–12.57）。完整矩阵见 21 §1.4。

## 4. 动效 token

| 类别 | Token | 值 |
|---|---|---|
| 时长 | `--pn-motion-instant` / `fast` / `base` / `slow` / `emphasis` | 0 / 120 / 180 / 240 / 320 ms |
| 循环 | `--pn-motion-loop` / `--pn-motion-spin` | 1200 / 900 ms |
| 曲线 | `--pn-motion-ease-enter` | `cubic-bezier(0.16, 1, 0.3, 1)` |
| 曲线 | `--pn-motion-ease-exit` | `cubic-bezier(0.4, 0, 1, 1)` |
| 曲线 | `--pn-motion-ease-move` | `cubic-bezier(0.2, 0, 0, 1)` |
| 曲线 | `--pn-motion-ease-linear` | `linear` |
| 位移 | `--pn-motion-shift-1..4` | 2 / 4 / 8 / 12 px |
| 缩放 | `--pn-motion-scale-enter` / `-press` | 0.98 / 0.98 |

关键帧与工具类：`pn-cursor-blink`、`pn-tool-pulse`、`pn-skeleton-shimmer`、`pn-spin`、`pn-shake-once`；对应类名 `.pn-motion-cursor`、`.pn-motion-pulse`、`.pn-motion-skeleton`、`.pn-motion-spin`、`.pn-motion-shake`。

18 条微交互（M-01…M-18）的触发、属性、时长、曲线、可中断性见 21 §5.4；性能与降级见 §5.5、§5.6。

## 5. 最易误用的两个 token

1. **`--pn-color-brand` 当文字色用。** 它是实底填充，深色下 `#2F639F` 配白字才 6.17:1 达标；一旦拿去写文字，深色卡片上只剩约 2.2:1。**文字/图标一律用 `--pn-color-brand-text`。**
2. **`--pn-color-border-subtle` 当输入框边框用。** 它只有 1.31:1，是纯装饰分割线；控件边界必须用 `--pn-color-border-default`（≥3:1）。

同类风险还有：`--pn-color-error` 只用于文字/图标/描边，填充按钮必须用 `--pn-color-error-solid` + `--pn-color-error-on-solid`。

## 6. 本文件未覆盖的范围

- 字体字号、间距圆角、阴影层级：见 21 §2–§4，未在本目录重复定义。
- 组件尺寸与状态矩阵：见 21 §6。
- 主题默认值：21 §1.9 / §8 / §11 V-06 已统一为「浅色默认、`dark` 显式开启、`auto` 才跟随系统」，无待同步项。
- 包化与导入路径：见第 1 节末尾的已知缺口，待 M0 落地 `package.json` 后由脚手架线补齐 `exports`。
