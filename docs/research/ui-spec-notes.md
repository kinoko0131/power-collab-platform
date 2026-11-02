# Trae 界面与视觉观察记录（UI Spec Notes）

> 作者：Sam @sam
> 版本基线：Trae CN 3.4.13（本机安装包）
> 取证方式：①安装包内主题 JSON（真实色值）②CSS 设计令牌与组件类名③官方文档/博客描述④第三方截图描述。
> **实测状态：未获得实机截图**（原因见 §1）。

---

## 1. 取证方法与限制（必读）

| 尝试 | 命令/方法 | 结果 |
|---|---|---|
| 窗口枚举 | `CGWindowListCopyWindowInfo`（Swift） | 成功：`TRAE CN` 窗口 ID 1393，3008×1662，原点 (0,30) |
| 窗口定向截图 | `screencapture -x -o -l 1393` | **失败**：`could not create image from window` |
| 区域截图 | `screencapture -x -R 0,30,3008,1662` | **失败**：`could not create image from rect` |
| 判定 | — | 终端进程未获 macOS「屏幕录制」权限（TCC 拒绝），非应用问题 |

因此本文件**所有像素级尺寸/间距均为"推断"或"未实测"**，颜色、圆角、字体来自安装包可复现文件，可信度高。

截图目录：`/Users/samqiu/Desktop/trae-clone-research/assets/`（当前为空）。

---

## 2. 整体布局骨架

### 2.1 IDE 模式（VS Code 派生）

```
┌──────────────────────────────────────────────────────────────────────┐
│ TitleBar: [窗口控制] [模式切换 Tab: IDE | SOLO]        [顶部设置]     │  ← 自绘标题栏
├──┬──────────────┬──────────────────────────────────┬──────────────────┤
│活│ 侧边栏        │ 编辑器区（多标签 / diff / 预览）   │  AI 对话面板      │
│动│ 文件树/搜索   │                                  │  会话历史/输入/   │
│栏│ SCM/扩展      │                                  │  模型/上下文占用  │
│  │              │                                  │                  │
├──┴──────────────┴──────────────────────────────────┴──────────────────┤
│ 底部面板：终端 / 输出 / 问题 / 调试                                    │
├──────────────────────────────────────────────────────────────────────┤
│ 状态栏：账户与积分 · 索引状态 · Git 分支(品牌绿) · 语言                 │
└──────────────────────────────────────────────────────────────────────┘
```

- 活动栏宽度、侧边栏宽度、面板高度由布局服务计算，**未实测**。CSS 中 `.part.activitybar{width:100%}` 说明其宽度由外层容器控制，非固定值。
- 右侧 AI 对话面板：官方表述"主对话面板位于 TRAE 右侧"；是否可拖到左侧/底部：**待确认**（存在 `floatingChat.panelType` 设置，说明至少支持"面板/悬浮"两态）。

### 2.2 SOLO 模式（三栏）

```
┌───────────────────────────────────────────────────────────────┐
│ TitleBar: [模式 Tab]                          [顶部设置]      │
├──────────────┬──────────────────────┬─────────────────────────┤
│ 任务管理面板  │ AI 对话面板           │ 工具面板（多页签）        │
│ 多任务卡片    │ 输入/计划/工具卡/diff │ IDE应用/浏览器/终端/文档/ │
│ 每任务独立    │                      │ diff/Supabase/Figma/...  │
│ 上下文+TODO   │                      │                          │
└──────────────┴──────────────────────┴─────────────────────────┘
```
- 三栏顺序为官方定义（E7）：**任务管理 → 对话 → 工具面板**。
- 工具面板共 17 类页签（枚举见 teardown §2.2），页签数量与宽度联动（`soloModeTabCountContext`）。

### 2.3 标题栏模式 Tab（关键组件）

来自 CSS（可复现）：

```css
.titlebar .icube-mode-tab{
  display:flex; align-items:center; justify-content:center;
  margin-left:4px;
  border:1px solid var(--vscode-icube--border-border-neutral-l1);
  border-radius:12px;
  background:#32f08c1f;           /* SOLO 激活态：品牌绿 12% */
  color:var(--vscode-icube--text-text-brand, #32F08C);
}
.titlebar .icube-mode-tab:hover{ background-color:var(--vscode-icube--bg-bg-overlay-l3) }
.solo-mode .titlebar .icube-mode-tab{ background-color:#32f08c1f }
```

要点：
- **胶囊形**（12px 圆角），1px 中性描边，左侧间距 4px；
- 激活态是"绿色 12% 底 + 品牌绿文字"，而非实心绿；
- 全屏时 `margin-left:0`（`.fullscreen .titlebar .icube-mode-tab`）；
- 禁用态 `.not-allowed` 降到 `#32f08c0f`（约 6%）。

---

## 3. 色彩系统（真实值）

### 3.1 品牌色

| Token | Hex | 说明 |
|---|---|---|
| `icube--text-text-brand` | **#32F08C** | 品牌绿（Intelligent Green） |
| `icube--text-text-brand-hover` | **#0FDC78** | hover（更饱和、更暗） |
| `icube--border-border-brand` | #32F08C | 品牌描边 |
| `icube--icon-icon-brand` | #32F08C | 品牌图标 |
| `icube--text-text-brand-disabled` | #32F08C33 | 禁用（20% alpha） |
| `icube--text-text-onbrand` | **#0C0C0D** | 绿底上的文字（近黑，非纯黑） |

> 官方博客把品牌符号称为 **Pixel Pal**：5×7 像素网格、45° 旋转的双像素"眼睛"；配合黑/白/分层灰使用。

### 3.2 三套主题背景阶梯

| 语义 | Dark（默认） | Deep Blue | Light |
|---|---|---|---|
| 编辑器 | #1A1B1D | #181D27 | #FFFFFF |
| 活动栏/标题栏 | #222427 | #232A35 | #EDEFF2 |
| 前景 | #D1D3DB | #D1D3DB | #31353A |
| 链接 | #DADDE5 | #DADDE5 | #006AB1 |
| 聚焦边框 | transparent | transparent | transparent |

Dark 主题内部还有 `icube.colorBg1..5` 阶梯：
`#1A1B1D → #222427 → #2A2D31 → #262626 → #C2CAF21a(10%)`。

**Solo Lite 专用**（更暗、更沉浸）：
`icube.lite.colorBg1 = #25252D`，`icube.lite.colorBg2 = #1D1C23`。

### 3.3 语义色

| 语义 | 主色 | Hover | Active | 透明态 |
|---|---|---|---|---|
| Success | #33C192 | #5ED4AD | #27B082 | #00A56E2E / 47 / 5c |
| Error | #F65A5A | #F86262 | #AD2020 | #D02A232E / 47 / 5C |
| Warning | #DC8730 | #F1A03F | #C0701D | #DC873029 / 47 / 5C |
| 信息/链接 | #3579FF | — | — | — |
| Diff 切换按钮 | #8D7AFF | — | — | — |

文字层级：主 #D1D3DB / 次 #9599A6 / 弱 #666B75；辅助蓝 #D5DFF6。
按钮 hover 遮罩：`#E0E2F20d`（5%）、`#E0E2F214`（8%）、`#E0E2F21f`（12%）。

### 3.4 阴影

| Token | 值 | 用途 |
|---|---|---|
| `widget.shadow1` | #00000029（16%） | 浮层/弹窗 |
| `widget.shadow2` | #0000001a（10%） | 轻浮层 |
| `widget.light.shadow1` | #0000000a（4%） | 亮色主题浮层 |

---

## 4. 字体与排版

| 场景 | 字体 | 证据 |
|---|---|---|
| 代码 | `--monaco-monospace-font`；显式出现 **JetBrains Mono** | CSS 统计（6 处 JetBrains Mono） |
| UI 正文 | `inherit`（跟随系统/IDE 字体设置） | CSS |
| 多文件编辑视图 | `--multiEdit-family`（独立字体变量） | CSS |
| 图标 | `codicon` 字体图标 | CSS |

- 字号：编辑器字号由 `editor.fontSize` 决定（默认未在包内明文，**未实测**）。
- 行高/字距：**未实测**。
- 层级建议（复刻用，非 Trae 实测）：标题 20/600、区块标题 16/600、正文 13/400、辅助 12/400、代码 12–13 mono。

---

## 5. 圆角 / 间距 / 边框

### 5.1 圆角分布（CSS 统计，真实）

| 半径 | 出现次数 | 典型用途 |
|---|---|---|
| 4px | 160 | 默认（按钮、输入框、标签、工具卡） |
| 2px | 73 | 紧凑控件、分割块 |
| 6px | 59 | 卡片、下拉 |
| 3px | 56 | 徽标/小标签 |
| 5px | 43 | 次级按钮 |
| 8px | 19 | 容器/浮层 |
| 12px | 6 | **胶囊按钮/模式 Tab** |
| 16px / 20px | 4 / 5 | 大卡片、对话气泡（推断） |

**结论**：Trae 的默认圆角是 **4px**，胶囊态 **12px**，不存在"全站 8px"的统一大圆角风格。

### 5.2 间距

- 模式 Tab：`margin-left:4px`；内部为 flex 居中，图标与文字间距推断 4–6px。
- 官方 2.0 改版描述「tighter grids and more intentional whitespace」——即比 1.x 更紧凑的栅格 + 更有意图的留白（E9）。
- 具体 8pt 栅格是否存在：**未实测**。

### 5.3 边框

- 中性描边 `--vscode-icube--border-border-neutral-l1`（1px）。
- 品牌描边 `#32F08C`。
- 输入禁用边框 `icube.ai.disableInputBorderColor = #C2CAF23D`（24%）。

---

## 6. 组件样式（有证据的部分）

| 组件 | 样式要点 | 证据 |
|---|---|---|
| 模式切换 Tab | 胶囊 12px、1px 描边、12% 绿底、绿字、hover 加深 | CSS |
| 打开 Solo Lite 悬浮按钮 | 12px 圆角、`#32f08c1f` 底、品牌绿字；hover `#32f08c29` + #0FDC78 | CSS `.icube-open-solo-lite-window-button` |
| Git 分支标签 | 品牌绿文字 + 70% 透明度 | CSS `.worktree-tab` |
| 工具卡（对话内） | 独立卡片，展示工具名/参数/状态；错误用红色语义 | E1 工具字符串 + E10 |
| diff 编辑器 | 变更行高亮 + 逐块接受/拒绝；单文件级快捷键 Cmd+Enter / Cmd+Backspace | 官方文档 |
| 消息气泡 | **未实测**；推断为"用户右侧、AI 左侧/全宽"（无证据，不建议直接照搬） | — |
| 输入框 | 多行自适应；底部工具条含 @、附件、模型选择、发送 | 官方文档 |
| 模型选择器 | 输入框右下角文本按钮，点击弹列表，hover 显示能力 | 官方文档 |
| 上下文占用条 | 每轮结束在输入框上方/下方显示百分比与"压缩"按钮 | 官方文档 |
| 弹窗（审批） | 命令/文件/桌面控制三类；含"始终允许"生成规则 | E1 |
| Toast | **未实测**；nls 中存在大量提示语，形态未知 | — |
| 骨架屏 | **未实测**；包内未见专用 skeleton 组件类名 | — |

---

## 7. 动效

| 场景 | 观察 | 证据 |
|---|---|---|
| 模式切换 | 存在 `IDE→SOLO` / `SOLO→IDE` 过渡态；标题栏三档缩放（MINI/MIDDLE/LARGE） | E1 `xb` 枚举 + `soloTitlebarScaleContext` |
| 恢复态 | `.layout-restored{transition:none}`——布局恢复时禁用过渡，避免闪烁 | CSS |
| Tab 指示 | 模式 Tab 背景色随 hover/激活变化（无位移） | CSS |
| 工具面板页签 | 数量变化触发布局重算（推断有宽度过渡，**未实测**） | E1 context key |
| 流式输出 | token 级流式（行业通识 + 官方描述） | 官方/第三方 |

**时长与缓动曲线**：包内未找到明文 token，**待实测**（建议复刻时自定 120–200ms / ease-out）。

---

## 8. 状态设计

| 状态 | 视觉建议（基于证据） |
|---|---|
| 空态 | SOLO 工具面板有 `solo_empty` 占位；对话空态给示例任务卡（官方引导式） |
| 加载 | 流式文本 + 工具卡 spinner + 终端启动超时提示（"Launch terminal failed with timeout error."） |
| 错误 | 红色语义 #F65A5A；错误文案具体化（文件被修改需重读/权限拒绝/命令不存在） |
| 阻塞 | 审批弹窗置顶，含命令全文与作用域；"始终允许"生成规则 |
| 完成 | 完成音效 + 结束横幅 + 菜单栏图标（三通道冗余提醒） |
| 中断 | 专属中断音效；保留已完成步骤 |
| 压缩中 | 显示压缩提示，压缩后上下文占用回落（官方） |

---

## 9. 复刻用 Design Token（建议命名，非官方）

```css
/* 作者 Sam @sam —— 依据 Trae CN 3.4.13 真实色值整理 */
:root[data-theme="dark"]{
  --bg-1:#1A1B1D; --bg-2:#222427; --bg-3:#2A2D31; --bg-4:#262626;
  --fg-1:#D1D3DB; --fg-2:#9599A6; --fg-3:#666B75;
  --brand:#32F08C; --brand-hover:#0FDC78; --on-brand:#0C0C0D;
  --success:#33C192; --error:#F65A5A; --warning:#DC8730; --info:#3579FF;
  --radius-sm:2px; --radius-md:4px; --radius-lg:8px; --radius-pill:12px;
  --shadow-1:0 4px 16px #00000029; --shadow-2:0 2px 8px #0000001a;
}
:root[data-theme="solo-lite"]{ --bg-1:#25252D; --bg-2:#1D1C23; }
```

---

## 10. 待补测清单（UI 专属）

1. 活动栏宽度、侧边栏默认宽度、底部面板默认高度、右侧对话面板最小/最大宽度。
2. 对话气泡的左右对齐、最大宽度、头像/角色标识。
3. 工具卡的高度、折叠规则、参数展示方式（JSON？摘要？）。
4. Toast 位置与停留时长；骨架屏是否存在。
5. 字号层级与行高（需实机取 CSS 变量）。
6. 动效时长/缓动（需 DevTools 抓 transition）。
7. SOLO 标题栏三档缩放的触发条件与具体尺寸。
8. 中文/英文界面下的文案截断与换行策略。
