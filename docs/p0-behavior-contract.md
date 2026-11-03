# P0 行为契约（P0 Behavior Contract）

> 文档路径：`docs/p0-behavior-contract.md`　对应任务：`05` §4.1 `M0-T08`
> 版本：v1.6　状态：待三方评审（产品 + 设计 + 研发）
> 作者：Sam（@sam）　日期：2026-11-03
> 上游依据（逐份通读，非转述）：`prd/01-总PRD.md`（v0.3）、`prd/02-功能需求清单.md`、`spec/12-Agent运行时协议.md`（**v0.4**）、`spec/20-信息架构与页面清单.md`、`spec/21-UI组件与DesignToken.md`、`spec/22-交互状态机与快捷键.md`、`spec/37-工作模式交互规范.md`（**已存在，v0.4**）、`readiness/30-就绪度审计与缺口清单.md`
> 边界：**行为级**。不含像素值、色值、动效时长（属 `21` 与 `M0-T09`）；不新增需求、不新增阈值；与 `01`/`20`/`22`/`37` 冲突时按 §2 的仲裁声明处理并在条目内标注。

---

> 阅读导航（本文件 1267 行）：§0 结论先行 → §1–§2 使用方式与仲裁 → §3–§23 按需求模块分节（ACC/WKS/SRCH/EDT/CHAT/AGT/INL/CMP/RUL/MDL/PLG/SKL/TPL/MKT/SET/TRM/PRV/MCP/NTF/HLP/TLM）→ §24 需求映射表 → §25–§26 汇总与变更。

## 0. 结论先行

| 指标 | 数值 | 说明 |
|---|---:|---|
| 契约条目总数 | 80 | 一条 P0 一条契约，无合并、无拆分（脚本校验：80 个标题、80 个 ID、80 个 F 编号，均唯一） |
| 覆盖 P0 需求 | 80 / 80 | 与 `02` §0 的 80 条逐条对齐，映射见 §24 |
| 未覆盖 P0 | 0 | 无“完全写不出契约”的条目 |
| 依据基本充分（`30` 判 R） | 11 / 80 | 仅登记小缺口 |
| 需补文档（`30` 判 M） | 38 / 80 | 契约可写、关键字段/数值不可断言 |
| 协议整体缺失（`30` 判“缺”） | 31 / 80 | 只能写骨架契约（正常路径 + 拒绝原则），状态与事件无法自动判定 |
| 标“依据不足”的条目 | 80 / 80 | 每条末尾均挂“依据不足”行并指明需补文档；其中 11 条为小缺口（见 §1.2 注） |
| 已对齐 `37` 六状态的条目 | 13 / 80 | CHAT-01～04、AGT-01～09；ID 未变，仅补 `W-*` 投影标注（见 §1.5、§7、§8） |
| 拒绝路径已给 `reason`/`detail` | 80 / 80 | 每条“拒绝路径”均追加拒因二元组，枚举受 §1.5 约束，不新造状态 |
| 最常缺的依据 | — | 依次为：`spec/15` §7 IPC 通道契约、`spec/17` 包与插件协议、`spec/13` 工具风险等级、`spec/14` 模型网关字段、`spec/19` 指标与事件字典（`spec/37` 已于 2026-11-03 补齐，不再是缺口） |

四项仲裁（**均已裁决，2026-11-03**）：

1. ~~**状态机双真相**~~：**已裁决——以 `37` §3.1 为准**。`W-*` 是呈现层状态，`12` 的 `Session/Task` 状态是运行时真相；映射表见 §1.6（11→6，多对一），**禁止在运行时新增 `W-*`**（§2 A-01）。
2. ~~**审批超时**~~：**已裁决——保持 300s**。到期即 `denied(reason=timeout)`（fail-closed），不自动重试、不放宽；用户可手动重新发起且必须产生新的 `approvalRequestId`（§2 A-02）。
3. ~~**回退点保留数**~~：**已裁决——最近 20 个 + 全部“用户已确认应用”的里程碑 checkpoint**（里程碑不随数量回收）；超限按“最久未被引用”回收，回收前校验无 diff 引用；判定条件与不可回收清单见 §1.7（§2 A-03）。
4. ~~**计划批准后的推进节奏**~~：**已裁决（2026-11-03）——以 `37` 为准**；“默认每步审批”已从 `01` F-AGT-02 移除并标 v0.3 修订（§2 A-08）。

> 四项仲裁已全部闭环，本文条目可直接作为 `M0-T08` 验收依据；剩余“依据不足”项均为上游字段/数值缺失（见 §25.1），不再是口径冲突。

---

## 1. 使用方式与字段定义

### 1.1 条目 ID

`PBC-<模块>-<序号>`：`PBC` 固定前缀，模块取自 F 前缀（ACC/WKS/EDT/CHAT/AGT/INL/CMP/RUL/MDL/PLG/SKL/TPL/MKT/SET/TRM/SRCH/PRV/MCP/NTF/HLP/TLM），序号在本组内按 F 编号升序。**ID 一旦发布不随行号、不随文案变更而变**；F 编号变更时保留 ID 并改映射。

### 1.2 六字段（每条必填，缺一即视为契约不合格）

| 字段 | 含义 | 判定口径 |
|---|---|---|
| 入口与前置条件 | 在哪个页面/面板、需要什么状态才可到达 | 必须写出 `PG-*`/`PN-*` ID（`20` §6）与必要状态（如“已登录”“项目已信任”） |
| 正常路径 | 用户动作 → 系统行为 → 状态迁移 → 界面反馈 | 状态名必须取 `22` 或 `12` 已登记枚举，不得新造 |
| 空态 / 加载 / 失败 | 无数据、加载中、加载失败三态各显示什么 | 文案取 `20` §9.1；骨架取 `21` §6.9；错误取 `01` §6.7 |
| 拒绝路径 | 权限不足、审批被拒、外部依赖缺失、非法输入的提示文案与后续动作 | 必须给“唯一错误码 + 恢复动作”，不得只写“失败” |
| 可观测性 | 产生的事件/审计字段，供验收判定 | 事件名取 `12` §6.2 或 `22` §8；字段受 `01` §6.5 白名单约束 |
| 验收判据 | 可自动判定（A）与必须人工签核（H）分开列 | A 只引用 `01`/`03` 已有阈值，不新造数值 |

> 注：每条末尾的“依据不足”行同时承担**依据状态登记**功能。若该行以“`30` 判 R”开头，表示依据基本充分、仅登记小缺口（如事件未登记、阈值未定）；其余为实质缺口（M/缺），该条的“可观测性”与部分验收项不可自动判定。

### 1.3 验收标记

- **A（自动判定）**：可由脚本、日志断言、哈希比对、事件计数、静态扫描判定。
- **H（人工签核）**：视觉结构、文案可用性、无障碍走查、真实企业环境确认；按 `33` §7.2 需 `visual.humanSignoff` 三字段。
- 未给阈值的行为（如“文案清晰”）一律归 H，不伪装成 A。

### 1.4 全局契约（所有条目默认继承，条目内不再重复）

| ID | 契约 | 依据 |
|---|---|---|
| G-01 | 任何错误呈现 = 错误码 + 用户可读原因 + 影响范围 + 恢复动作 + 诊断入口；“未知错误”不得作为唯一文案 | `01` §6.7 |
| G-02 | 每个空态至少一个可点击主行动，且行动可完成（无死链） | `01` G-06；`20` §9.1 |
| G-03 | 预计等待 >300ms 显示骨架，首屏骨架 ≤200ms 出现；>2s 显示阶段或进度 | `21` §6.9；`01` G-08 |
| G-04 | 禁用态必须可解释（title 或行内说明），加载中禁止重复触发 | `21` §6.1 |
| G-05 | 审批 fail-closed：无 answerer / 策略未知或加载失败 / 令牌异常 / 策略进程崩溃 → 一律 `denied`，不得静默放行 | `12` §5.8、INV-15 |
| G-06 | 任何写盘前必须有 diff 提案与 checkpoint；无例外（用户可见文案统一为“回退点”，不出现 checkpoint） | `01` §6.1、`22` C-01、`12` INV-04 |
| G-07 | 首次向非内网端点发送代码前，必须展示数据范围与端点并要求确认 | `01` G-11、D-03 |
| G-08 | 遥测只报计数/耗时/结果/错误码/能力标签；禁代码、路径明文、提示词、命令全文、终端输出 | `01` §6.5、`22` §8 |
| G-09 | 所有用户可见状态变化与 R1–R3 操作写审计（不含正文） | `22` C-05、`12` §5.8 |
| G-10 | 核心流程可纯键盘完成，焦点可见，颜色不作唯一信息载体 | `22` §7 |
| G-11 | 权限拒绝必须解释缺什么权限、去哪申请、找谁；不得静默失败 | `01` G-05 |
| G-12 | 任何“拒绝路径”必须成对给出 `reason` 与 `detail`；`reason` 只能取 §1.5 的闭集，`detail` 用 snake_case 明细；**不得自造状态**（不得写 `W-*` 之外的界面状态，不得写 `12` 之外的任务状态） | `12` §3.1、§5.6、§5.8；`37` §6.1 |

### 1.5 拒绝语义：`reason` 与 `detail`（与 `12` 对齐）

> 本节是 G-12 的展开。所有条目的“拒绝路径”尾部均以 `**拒因（reason/detail）**：` 开头，给出可用机器断言的二元组。

**（1）允许的 `reason` 闭集（共 11 个，全部来自既有文档，不新增）**

| 来源 | `reason` | 含义 | 出处 |
|---|---|---|---|
| 任务暂停/停用 | `user` | 用户主动暂停、取消、拒绝 | `12` §6.2 `task.paused` |
| 同上 | `budget` | 预算/步数/上下文配额超限 | `12` §4.1 `maxSteps`、§4.5 |
| 同上 | `loop` | 循环保护、重试/崩溃次数达上限 | `12` §4.1、`37` §6.6 |
| 同上 | `model` | 模型不可用、鉴权失败、能力不支持 | `12` §5.1、`01` §6.4 |
| 同上 | `system` | 权限、策略、依赖、网络、IO、签名、冲突 | `12` §5.8、`37` §6.1 |
| 审批失败 | `no_answerer` | 无审批应答者 | `12` §5.8、`37` §6.1 |
| 同上 | `policy_unavailable` | 策略未加载/未知 | 同上 |
| 同上 | `timeout` | 审批 **300s** 倒计时到期按拒绝（不自动重试） | `37` §6.3、A-02 裁决 |
| 同上 | `invalid_token` | 审批令牌签名/时钟异常 | `12` §5.8 |
| 同上 | `provider_down` | 策略提供方进程中断 | 同上 |
| 同上 | `blocked_by_policy` | 企业策略显式禁止 | 同上 |

**（2）任务态条目的写法（状态载体必须来自 `12`，不得新造）**

- 暂停：`task.paused(reason=user|budget|loop|model|system, detail=<snake_case>)`；示例 `paused(reason=system, detail=policy_revoked)`。
- 失败：`task.failed(code=<内部码>, message=…, retryable=<bool>, partialChanges=<bool>)`（`12` §6.2）。
- 审批：`approval.decided(decision=denied, reason=<上表审批六值>, detail=<snake_case>)`。
- 工具结果：`tool.result(status=denied|timeout|cancelled|not_executed, error.code=ASTER-…)`（`12` §5.7）。
- 回合闭合：`turn.ended(reason=stop|tools|cancel|error|interrupted)`（`12` §6.2）。

**（3）非任务态条目（登录、工作区、设置、市场、模板、帮助等）**

不产生 `task.*` 状态，也不得伪造状态迁移；只给 `reason`/`detail` 二元组，作为错误码与审计字段的补充。`reason` 仍只能取上表 11 值，常用映射：

| 场景 | `reason` | `detail` 示例 |
|---|---|---|
| 策略/权限/签名/依赖/网络/IO/冲突 | `system` | `policy_revoked`、`permission_denied`、`signature_invalid`、`dependency_unavailable`、`network_unreachable`、`disk_full`、`baseline_drift` |
| 用户主动取消、拒绝、关闭 | `user` | `user_cancelled`、`plan_rejected`、`command_denied` |
| 预算/配额/步数 | `budget` | `context_exceeded`、`budget_zero` |
| 循环/重试/崩溃次数 | `loop` | `retry_exhausted`、`crash_loop` |
| 模型/端点/能力 | `model` | `auth_failed`、`tools_unsupported`、`window_unknown` |

**（4）硬约束**

1. `detail` 不得承载代码、路径明文、提示词、命令全文或终端输出（G-08）；需要定位时用「条目 ID + 哈希 + 错误码」。
2. 同一场景在全文只能有一个 `detail` 值（`§26` 附对照表校验）；发现重复语义即视为契约缺陷。
3. `reason`/`detail` 必须与 `12` 的事件字段同名；`37` 的 `work.approval.deny.*` 文案 key 只做展示，不替代 `reason`。

---

### 1.6 运行时状态 ↔ `W-*` 呈现层状态映射（A-01 已裁决，2026-11-03）

> 唯一口径：**`12` §3.1 的 `Session/Task` 状态是运行时真相；`37` §3.1 的 `W-*` 只是呈现层投影**。运行时（`tasks.status`、事件 payload、持久化）**禁止出现 `W-*`**；`W-*` 也不得反向写入或新增第七个值。

| 运行时状态（`12` §3.1，11 个） | 呈现层状态（`37` §3.1） | 说明 |
|---|---|---|
| `created`、`planning` | `W-DRAFT` | 目标输入、计划生成中 |
| `awaiting_plan_approval` | `W-PLAN` | 计划待批准（L0 决策点 1） |
| `executing` | `W-RUN` | 自动推进中 |
| `awaiting_tool_approval`、`reviewing_diff` | `W-GATE` | 阻塞审批 / diff 审阅（`B5`/`B6`） |
| `paused`、`recovering` | `W-HOLD` | 暂停、恢复中（占配额槽位） |
| `completed`、`failed`、`cancelled` | `W-SETTLED` | 终态 |

硬约束：
1. 映射为 **多对一**，不得新增映射项；`12` 新增状态时必须先改本节，再由 `37` 决定投影。
2. `W-*` 不进入事件字段；违反视为契约缺陷（静态扫描 `tasks.status|payload` 中出现 `W-` 即失败）。
3. `37` 的“提问”是投影（不新增状态、不写 `paused`），其运行时仍为 `executing`/`awaiting_tool_approval`。

### 1.7 回退点（checkpoint）保留与回收（A-03 已裁决，2026-11-03）

**保留基线**：每任务保留**最近 20 个** checkpoint；另加**所有“用户已确认应用”的里程碑 checkpoint**，里程碑**不随数量回收**（不受 20 限制）。

**回收判定条件（必须同时满足，缺一不回收）**

1. 该任务 checkpoint 总数 > 20，且候选**不是**里程碑；
2. `lastReferencedAt` 为全任务最旧（按“最久未被引用”排序，并列时先回收先创建者）；
3. **无任何未关闭 diff/提案引用**该 checkpoint（`diff.proposed` 的 `baseCheckpointId`/`targetCheckpointId` 均不指向它）；
4. 不是活跃任务（`executing/paused/recovering/awaiting_tool_approval/reviewing_diff`）的**最近一个安全点**；
5. 当前无回滚事务正在进行（`checkpoint.restore_started` 未闭合的源/目标不可回收）。

若候选集为空：**不回收、不降级为“强制删除”**，保留超限并写告警 `checkpoint.retention_exceeded(reason=no_candidate|all_protected)`（事件已在 `12` §6.2 登记）；等待用户手动清理。

**不可回收清单（硬保护）**

| # | 不可回收对象 | 理由 |
|---|---|---|
| 1 | 用户已确认应用产生的里程碑 checkpoint | 审计与可追溯基线，用户预期长期可见 |
| 2 | 被任意未关闭 diff/提案引用的 checkpoint | 回收会使审阅中的变更集失基 |
| 3 | 活跃任务最近一个安全点 | 保证暂停/恢复可继续 |
| 4 | 回滚事务进行中引用的 checkpoint（源与目标） | 回收会导致回滚不可完成 |
| 5 | 损坏标记为 `unavailable` 的 checkpoint | 不可作为回收候选，需走诊断/修复流程，避免掩盖故障 |

**验收断言（A-03）**：A — 连续创建 21 个非里程碑 checkpoint 后，总数恒为 20，且被回收者满足条件 1–5 并写入 `checkpoint.retention_exceeded(reason=reclaimed, reclaimedIds[])`；创建里程碑 checkpoint 后，即使总数超 20 也 0 回收（`milestoneCount` 单调不减）；对未关闭 diff 引用的 checkpoint 触发回收时 0 删除且产生 `reason=all_protected` 告警。H — 回退点列表是否清晰区分“里程碑/普通/不可用”。

---

## 2. 仲裁声明与已知双真相（评审先决项）

| ID | 冲突事实 | 本文处理 | 待补文档 |
|---|---|---|---|
| A-01 | ~~`12` §3.1 的 11 个运行时状态与 `22` §1.2（SM-1）的 13 个用户可见状态无映射表~~ | **已裁决（2026-11-03）：以 `37` §3.1 为准**。`W-*` 是呈现层状态，`12` 的 `Session/Task` 状态是运行时真相；映射表见 **§1.6**（多对一，11→6）。**禁止在运行时新增 `W-*`**，也禁止把 `W-*` 写入 `tasks.status` 或事件 payload | 已闭环；`22` SM-1 的 13 状态降级为 IDE 模式的内部渲染细节，不再作为验收口径 |
| A-02 | ~~审批超时三口径：`12` §5.6 90s、`22` §1.2/§4.2 5 分钟、`37` §6.3 300s~~ | **已裁决（2026-11-03）：保持 300s**。到期即 `approval.decided(decision=denied, reason=timeout)`（fail-closed），**不自动重试、不放宽**；用户可手动重新发起，**新请求必须产生新的 `approvalRequestId`**（旧令牌作废、不可复用） | 已闭环；`12` §5.6/§5.8/§1-9 已按 300s 回写，并把 90s 明确为**软提醒**（不产生决定） |
| A-03 | ~~回退点保留：`01` F-AGT-06“最近 10 个” vs `01` §6.2/§6.8“50 个或 30 天”~~ | **已裁决（2026-11-03）：每任务保留最近 20 个 checkpoint + 所有“用户已确认应用”的里程碑 checkpoint（里程碑不随数量回收）**。超限时按“最久未被引用”回收；回收前必须校验无 diff 引用；判定条件与不可回收清单见 **§1.7** | 已闭环；`01` F-AGT-06/§6.2/§6.8 已按 20 + 里程碑回写；`12` §6.2 新增 `checkpoint.retention_exceeded` |
| A-04 | `13` 26 个工具 vs `04` §5.4 17 个工具；`15` 19 个 IPC 通道 vs `04` 14 个命名空间 | 本文只按“能力”写契约，不绑定工具数量；IPC 验收一律标“待仲裁” | 需 `04`/`13`/`15` 三处对齐 |
| A-05 | 任务书旧口径曾把 `spec/37-工作模式交互规范.md` 记为缺位文档；现已核实该文件**已存在**（当前 v0.4，2026-11-03，见 `37` 头部与 §11 变更记录） | 本文工作模式条目（CHAT-01～04、AGT-01～09）统一以 `37` §3.1 的**六界面状态** `W-DRAFT/W-PLAN/W-RUN/W-GATE/W-HOLD/W-SETTLED` 作投影口径；运行时状态仍以 `12` §3.1 为准（`37` 明确“W-* 是投影，不写 `tasks.status`”）。条目 ID 全部保持不变 | 无需补文档；遗留为 `37` 未覆盖的“形态切换（E/W/T/L/H）”与三栏 diff（`34` GAP-J） |
| A-06 | `01` 头部已为 **v0.3**（2026-11-03，与本次 F-AGT-02 修订同步），此前与 `07` §8.2 的 v1.0 声明不一致 | 本文引用以文件实际内容为准（`01` v0.3） | 见 `30` §7 N-06；版本号差异仍需在 `07` 侧对齐 |
| A-07 | 任务书口述 `37` 为 v0.1，仓库文件实际为 v0.2（后经 2026-11-03 时长去重与动作集合统一升至 v0.4；D-37-01/D-37-02 已定为 A：自动继续到下一个 L0；任务级预授权，R3/删除/危险命令/网络出口变更不得预授权、不开放项目级） | **以文件最新版为准**（当前 v0.4）；本文 AGT-02/AGT-03 的“计划确认后推进”和“授权范围”按该口径写，不按口述 v0.1 的旧口径 | 需统一任务书与仓库版本口径 |
| A-08 | ~~计划批准后的推进节奏冲突：`01` F-AGT-02“默认每步审批” vs `37` D-37-01“自动继续到下一个 L0”~~ | **已裁决（2026-11-03）：以 `37` 为准**。`01` F-AGT-02 已按 v0.3 修订——“默认每步审批”删除，改为计划批准后自动执行到下一个 L0；L0 = 写入应用、危险命令、网络出口变更、范围变更、预算 80%、连续 2 次可重试失败。R1/R2（R2 限白名单内）可“本任务内允许”（有效期见 `01` F-AGT-02、可撤销、不继承）；R3/删除/危险命令每次确认 | 已回写 `01`；本文 AGT-02/AGT-03 按此执行 |

---

## 3. 身份与登录（ACC，5 条）

> 页面：`PG-LOGIN`、`PG-WORKBENCH`、`PG-PROFILE`、`PG-AUDIT`。前置共同条件：本机存在可用的钉钉扫码通道（真实租户由 `31` D-EXT-03 提供，当前 `DEFERRED`）。

### PBC-ACC-01 · F-ACC-01 钉钉扫码登录

- **入口与前置**：启动未登录、令牌失效、主动退出后进入 `PG-LOGIN`；前置为网络可达钉钉服务、无有效会话（`27` §2–§3，`15` `/auth/dingtalk/exchange`）。
- **正常路径**：登录页展示二维码 + “在浏览器中打开”，下方显示有效期；扫码后自动推进 `等待 → 已扫描，请在钉钉确认 → 已确认`；确认后换取令牌并在 ≤5s 内进入 `PG-WORKBENCH`；组织校验通过后加载工作台。
- **空态 / 加载 / 失败**：首屏骨架 ≤200ms（G-03）；二维码区加载文案“正在生成二维码”；生成失败展示“刷新二维码 / 使用系统浏览器登录”双行动（G-02）。
- **拒绝路径**：二维码 60s 过期 → 自动刷新并提示“二维码已过期，已刷新”；用户取消 → 回等待态；组织不在许可范围 → “当前组织未开通本产品” + 管理员联系方式（G-11）；账号被禁用 / 网络失败 / 服务端 5xx → 各自唯一错误码（`27` §9 共 16 个错误码）+ 恢复动作；连续 3 次失败追加诊断入口。 **拒因（reason/detail）**：`reason=system, detail=qr_expired`（二维码过期）；`reason=user, detail=user_cancelled`（用户取消）；`reason=system, detail=org_not_licensed`；`reason=system, detail=account_disabled`；`reason=system, detail=idp_unreachable`。
- **可观测**：`session.created`（`sessionId, workspaceId, mode, modelEndpointId, title`）；审计事件含 user/org/result/error_code/client_version，禁令牌（`01` F-ACC-08、`15` §2.18）。
- **验收**：A — 二维码 60s 过期可一键刷新；确认后 ≤5s 进入（`01` 验收）；日志/URL/崩溃报告 0 令牌（正则扫描）。H — 登录页文案与行动层级（设计签核）。
- **依据不足**：钉钉真实租户 `31` D-EXT-03 `DEFERRED`，真实链路只能用 `30` mock profile 验证；**错误码→UI 恢复动作映射表未成文**，需补 `27` 附录（或 `31` 对应条目）。

### PBC-ACC-02 · F-ACC-03 组织身份与角色映射

- **入口与前置**：`PG-PROFILE`（查看身份）、`PG-WORKBENCH`（越权入口隐藏）；前置为已登录且最近一次组织快照可用（同步失败时用只读快照并标“权限可能过期”，`01` §3）。
- **正常路径**：个人中心展示姓名、组织、部门、角色（R-01～R-05）；权限变化在下次登录生效；角色为最小权限时，AI 与写操作入口按 `01` §3 表隐藏或置灰。
- **空态 / 加载 / 失败**：无角色展示“当前角色不可用”+ 申请入口（`01` F-ACC-03）；快照过期时顶部条“权限可能过期，请重新登录”。
- **拒绝路径**：映射缺失 → 默认最小权限并提示申请；部门调整 → 下次登录生效，本次给“重新登录后生效”；同步冲突 → 以企业管理员配置为准并提示来源（`01` F-ACC-03）；越权入口不出现，且不可被命令面板/快捷键调用。 **拒因（reason/detail）**：`reason=system, detail=role_mapping_missing`；`reason=system, detail=role_sync_conflict`；`reason=system, detail=permission_denied`。
- **可观测**：登录与身份审计事件（`15` §2.18 `audit_log`）；角色变更事件未定义 → 依据不足。
- **验收**：A — 角色变更 1 次重新登录内生效；无角色用户仅可见帮助与登录页；越权命令在命令面板中置灰或不可搜索（`20` AC-20-02、`22` K-03）。H — 个人中心信息层级。
- **依据不足**：“组织角色 → 4 类写操作权限”映射表无文档（`27` 只给 `role` 字段），需补 `27` §3.6 映射表；否则只能验“角色标签”，不能验权限后果（`30` §3.1）。

### PBC-ACC-03 · F-ACC-04 会话保持、刷新与退出

- **入口与前置**：`PG-PROFILE`（退出）、`PG-LOGIN`（刷新失败后重登）；前置为持有有效刷新令牌。
- **正常路径**：访问令牌到期前静默刷新，用户无感；退出登录二次确认并列出将清除的本地数据（会话、缓存、索引凭据），明确“不删除模型密钥（需单独确认）”；退出后回到 `PG-LOGIN`。
- **空态 / 加载 / 失败**：刷新中不弹窗，仅在超过 2s 时显示状态条；刷新失败展示“登录已过期，请重新登录”单行动。
- **拒绝路径**：刷新令牌过期 / 被管理员撤销 / 设备被移除 → 清会话并回登录页，提示“会话已被撤销，请联系管理员”；系统时间偏差 → 提示“系统时间与服务器偏差过大”，给“校准系统时间”指引。 **拒因（reason/detail）**：`reason=system, detail=session_revoked`（服务端撤销/管理员移除设备）；`reason=system, detail=clock_skew`。
- **可观测**：审计事件 `token_refresh`、`logout`、`session_revoked`（字段 user/org/result/error_code）；`session.archived` 不适用。
- **验收**：A — 访问令牌有效期 ≤2h（配置审计）；刷新失败 1 次点击重登；退出后重开应用直达登录页；撤销设备后 5 分钟内失效（`01` 验收）。H — 退出确认弹窗的数据清单可读性。
- **依据不足**：`27` §4.1 令牌类型写“JWT 或 opaque（推荐）”未定，需补裁决；否则无法验令牌结构。

### PBC-ACC-04 · F-ACC-05 登录异常与网络降级

- **入口与前置**：`PG-LOGIN` 错误页、`PG-SETTINGS`（代理配置）；前置为登录请求失败。
- **正常路径**：错误页展示“错误码 + 可能原因 + 重试 + 代理设置 + 复制诊断”，并提供“使用系统浏览器登录”；修改代理后无需重启即可重试。
- **空态 / 加载 / 失败**：错误页不出现空白区域；重试按钮进入 Loading 且禁止重复点击（G-04）；诊断复制成功给 Toast。
- **拒绝路径**：DNS 失败 / TLS 证书失败 / 代理认证失败 / 钉钉限流 / 服务端维护 → 各一唯一错误码与专属恢复动作（`01` F-ACC-05）；企业策略禁止公网 → “已由企业策略禁止，请联系管理员”，不提供绕过入口。 **拒因（reason/detail）**：`reason=system, detail=network_unreachable|tls_failed|proxy_auth_failed|idp_rate_limited|service_maintenance`；`reason=system, detail=policy_blocked_public_network`。
- **可观测**：审计事件含 error_code 与 network_stage；诊断包内容需脱敏（`01` F-HLP-02 约束）。
- **验收**：A — 16 个错误码各对应 1 个恢复动作（表驱动断言：无重复、无缺失）；诊断文本 0 令牌/0 密钥（正则扫描）。H — 错误页文案可用性（产品签核）。
- **依据不足**：**错误码 → UI 恢复动作一一映射表缺失**（`30` §3.1 明确），需补 `27` §9 附表；本文只固定“一对一”这一契约形状。

### PBC-ACC-05 · F-ACC-08 登录与身份审计

- **入口与前置**：写入侧全自动（登录、刷新、退出、设备撤销时）；读取侧 `PG-AUDIT`（管理员，按用户/时间/结果筛选）。
- **正常路径**：事件落库成功后不影响主流程；管理员筛选结果分页展示，字段含时间、用户、组织、结果、错误码、客户端版本。
- **空态 / 加载 / 失败**：无记录展示“暂无审计记录”；加载骨架 5–8 行（`21` §6.9）；服务不可达展示“审计服务暂不可达，本地已加密缓冲”并给重试。
- **拒绝路径**：非管理员访问 `PG-AUDIT` → 无权限页 + 申请路径（G-11）；审计服务不可达 → 本地加密缓冲，恢复后补传；缓冲超上限按固定策略丢弃并提示（策略数值未定）。 **拒因（reason/detail）**：`reason=system, detail=permission_denied`；`reason=system, detail=audit_service_unavailable`；`reason=system, detail=audit_buffer_overflow`。
- **可观测**：`audit_log` 表（`15` §2.18）；必填 user/org/result/error_code/client_version；禁令牌、密钥、代码内容。
- **验收**：A — 事件字段完整性（缺字段即失败）；payload 扫描 0 令牌/0 代码；断电重启后已确认事件不丢（`01` 验收）。H — 审计页筛选交互。
- **依据不足**：身份类审计事件**字段表未列**（`15` §2.18 仅通用表结构），需补 `15` §2.18 子表；缓冲上限与丢弃策略需补数值。

---

## 4. 工作区与项目（WKS，4 条）

> 页面：`PG-WORKBENCH`、`PG-EDITOR`。共同前置：已登录（`PBC-ACC-01`）。

### PBC-WKS-01 · F-WKS-01 工作台首页

- **入口与前置**：启动已登录且无工作区 → `PG-WORKBENCH`；也可由命令 `view.workbench` 直达。
- **正常路径**：卡片式最近项目（名称/路径/最近打开时间/索引状态）+ “打开文件夹”主按钮 + 模板入口 + 模型状态 + 通知摘要 + 帮助入口；点击卡片直接进入 `PG-EDITOR` 并恢复上次文件。
- **空态 / 加载 / 失败**：无最近项目 → “还没有打开过项目 / 打开一个本地文件夹开始；项目内代码不会离开内网” + 主行动“打开文件夹”+ 次行动“查看示例”（`20` §9.1）；索引进行中 → 卡片显示进度条与“索引中”；模型未配置 → AI 入口禁用并给“配置模型”行动（G-04）。
- **拒绝路径**：路径已失效 → 卡片标“路径不可用”并提供“移除/重新定位”；组织策略限制 → 提示策略来源与管理员入口，不隐藏原因（G-11）。 **拒因（reason/detail）**：`reason=system, detail=workspace_path_invalid`（路径失效）；`reason=system, detail=policy_org_restricted`（组织策略）。
- **可观测**：`session.created` 不适用；需 `workbench.entry_clicked` 事件（**事件字典未定义**）→ 依据不足；审计不含此级行为。
- **验收**：A — 首次进入 1 次点击可打开文件夹；AI 入口在无模型时为禁用且有配置入口（`01` 验收、`34` 对应 TC）。H — 首页信息层级与空态视觉（设计签核）。
- **依据不足**：`30` §3.2 判本条 R（可开工），无需补文档；仅事件字典缺条目。

### PBC-WKS-02 · F-WKS-02 打开本地项目

- **入口与前置**：`PG-WORKBENCH` 主按钮、拖拽目录到窗口、最近项目；前置为已登录、目录存在。
- **正常路径**：选择目录 → 依次校验可读写 / 符号链接 / 超大仓库 / 嵌套仓库 → 通过后加载 `PN-FILE-TREE` 并启动索引；只读目录允许打开但顶部条“只读模式，禁止写入”。
- **空态 / 加载 / 失败**：文件树加载中显示目录骨架 3 行（`21` §6.10）；超大仓库 10s 内显示“索引将后台进行”而非卡死（`01` 验收）；空目录展示“此文件夹为空 + 新建文件”。
- **拒绝路径**：无权限 / 路径不存在 / 只读 → 明确错误码与动作（重选目录 / 以只读打开）；符号链接逃逸工作区根 → 拒绝打开该路径并提示“路径超出工作区范围”（`12` §7.4 路径授权）；磁盘空间不足 → 阻止打开并给清理指引。 **拒因（reason/detail）**：`reason=system, detail=permission_denied|path_not_found|read_only`；`reason=system, detail=path_escape`（符号链接逃逸）；`reason=system, detail=disk_full`。
- **可观测**：`task.created` 不适用；工作区打开事件与索引状态事件未定义 → 依据不足；审计记录 workspaceId 与结果。
- **验收**：A — 符号链接不逃逸根（构造用例，写入请求 0）；只读目录写入工具返回 `ASTER-PATH-DENIED`；超大仓库 10s 内出提示（`01` 验收）。H — 打开流程文案。
- **依据不足**：`15` §2.2 `workspaces` 表已有，但**工作区打开/索引状态的 IPC 与事件未登记**，需补 `15` §7。

### PBC-WKS-03 · F-WKS-03 项目信任与安全提示

- **入口与前置**：首次打开未信任项目时阻塞式弹窗（`PG-EDITOR`/`PG-AGENT` 均可触发）；前置为已打开工作区。
- **正常路径**：弹窗列出风险（恶意仓库、脚本执行、密钥泄露）与两项选择“信任并启用 Agent / 仅浏览”；选择“信任”后 Agent 写入与命令能力解锁，选择“仅浏览”则 AI 写与终端命令入口禁用。
- **空态 / 加载 / 失败**：弹窗加载策略时按钮禁用 + 骨架；策略加载失败按 G-05 视为未信任（fail-closed）。
- **拒绝路径**：未信任项目调用写工具 → `ASTER-TRUST-REQUIRED`，UI 给“信任项目”入口；项目移动/重命名 → 信任失效并重新确认；企业策略禁止信任该路径 → 弹窗不可批准，说明策略来源与管理员入口。 **拒因（reason/detail）**：`tool.result(status=denied, error.code=ASTER-TRUST-REQUIRED)` → `reason=system, detail=trust_required`；项目移动/重命名 → `reason=system, detail=trust_invalidated`；企业禁止 → `reason=system, detail=blocked_by_policy`。
- **可观测**：信任决策写审计（用户/路径哈希/结果/时间，`01` F-WKS-03）；`approval.policy_changed` 可选（若信任作为策略来源）。
- **验收**：A — 未信任时 Agent 写入与命令调用数为 0（事件计数）；信任可撤销且撤销后写调用再次为 0；信任决策有审计（`01` 验收）。H — 风险提示文案是否足以支撑知情决策（安全签核）。
- **依据不足**：**“信任等级”枚举与降级后果未定义**（`30` §3.2 明确），本文按“受限信任 / 已信任”二档写；若需三档以上（如“只读信任/受限/完全”），需补 `12` §7.4 表。

### PBC-WKS-04 · F-WKS-06 项目设置与忽略规则

- **入口与前置**：`PG-EDITOR` 侧栏 / `PG-SETTINGS` 项目分区 / `PG-RULES`；前置为工作区已打开且用户对该项目有写权限。
- **正常路径**：设置页展示忽略规则来源（内置 / `.gitignore` / 自定义，`01` F-WKS-06）；编辑后提示“需要重建索引”，确认后触发增量重建；被排除文件立即从搜索与上下文中消失。
- **空态 / 加载 / 失败**：无自定义规则 → “暂无自定义排除规则 + 添加规则”；重建中显示进度与可继续编辑提示；重建失败展示失败文件数与重试。
- **拒绝路径**：规则语法错误 → 行内标红 + 错误文案 + “查看语法示例”，保存被拒；规则冲突 → 提示以哪条为准；磁盘不足 → 重建中止并提供空间指引；非法值（最大文件大小非数字/越界）→ 拒绝保存（G-04）。 **拒因（reason/detail）**：`reason=user, detail=rule_syntax_error`（保存被拒）；`reason=system, detail=rule_precedence_conflict`；`reason=system, detail=disk_full`；`reason=user, detail=invalid_setting_value`。
- **可观测**：`audit_log` 记 settings 变更（键名、旧值、新值、结果）；`context.built` 的 `layers[]` 可验证被排除文件未进入上下文（`12` §6.2）。
- **验收**：A — 修改排除规则后 1 次确认触发增量重建；被排除文件在搜索命中数与上下文 `layers` 中出现次数为 0（`01` 验收）；设置按项目持久化（重启后一致）。H — 规则来源展示可读性。
- **依据不足**：**忽略规则语法与优先级未定义**（是否兼容 `.gitignore`、自定义是否可覆盖内置，`30` §3.2 明确），需补 `12` §8.1 或 `15` §2.15 规则语法表。本文只固定“来源可见 + 生效可验”。

---

## 5. 搜索（SRCH，1 条）

### PBC-SRCH-01 · F-WKS-05 全局搜索

- **入口与前置**：`PN-SEARCH`（活动栏第 2 项，`view.search`）或 `Cmd/Ctrl+Shift+F`（`22` §6.1）；前置为工作区已打开，索引状态 ∈ {完成, 部分可用}。
- **正常路径**：输入即搜 → 结果按文件名/内容/符号分组 → 命中高亮 → 点击结果在编辑器定位到行；支持包含/排除路径与大小写开关。
- **空态 / 加载 / 失败**：无结果 → “没有匹配结果 / 检查拼写、缩小范围或排除已忽略目录” + “清空筛选 / 打开忽略规则”（`20` §9.1）；搜索中显示行内骨架（`21` §6.6 Loading）；索引未就绪 → 顶部条“索引构建中，结果可能不完整 + 查看进度”，搜索框仍可用但标注部分结果。
- **拒绝路径**：二进制文件/超大文件 → 结果项标注“不支持预览”，不提供虚假命中；索引未完成时按部分可用提示；无工作区 → 输入框禁用并给“打开项目”。 **拒因（reason/detail）**：`reason=system, detail=unsupported_file_type`；`reason=system, detail=index_partial`；`reason=system, detail=no_workspace`。
- **可观测**：`search.query` 事件（查询长度区间、结果数、耗时区间、索引状态），**不得含查询明文与路径明文**（G-08）；`34` 标注 harness 待 `M0-T12`。
- **验收**：A — 10 万文件文件名搜索 P95 ≤500ms；文本搜索首批结果 ≤1s（`01`/`03` 阈值）；点击结果定位行号准确（抽样 20 条全等）。H — 结果分组与高亮可读性。
- **依据不足**：**搜索查询 IPC 与排序/高亮契约缺失**（`30` §3.2），需补 `15` §7 `aster.v1.search.*` 与排序规则；性能采集方法依赖 `M0-T12`。

---

## 6. 编辑器宿主（EDT，4 条）

> 说明：`20`/`22` 中的“编辑器”是页面域（`PG-EDITOR`），不是 F 模块。编辑器内的 AI 行为分列 §7 Inline 与 §8 补全；本组只收文件操作、快捷键、命令面板、主题四项 P0。`20` §8 的分栏/拖拽规则属 IA 级，不单设条目。

### PBC-EDT-01 · F-WKS-04 文件树与文件操作

- **入口与前置**：`PN-FILE-TREE`（`Z-E-04`，默认选中）；前置为工作区已打开且非只读（只读时写操作入口禁用）。
- **正常路径**：右键菜单（新建/重命名/删除/移动/在文件管理器中显示）；重命名校验非法字符与同名冲突；删除确认弹窗说明“可恢复（应用内回收站，默认 7 天）”；所有写操作 ≤1s 反馈（Toast 成功 + 文件树立即更新）。
- **空态 / 加载 / 失败**：空目录 → “此文件夹为空 + 新建文件”（G-02）；展开目录时行尾指示器 + 子项骨架 3 行（`21` §6.10）；读取失败 → 目录行错误图标 + tooltip 原因（权限/不存在）。
- **拒绝路径**：只读/权限不足 → 操作入口禁用并说明原因（G-04）；名称冲突 → “覆盖 / 保留两者 / 取消”三选一（`01` 验收）；文件被外部修改 → 提示“文件已在磁盘变更”并给“重新加载 / 覆盖”；Windows 大小写冲突 → 阻止并提示；路径越界 → `ASTER-PATH-DENIED`。 **拒因（reason/detail）**：`reason=system, detail=permission_denied|read_only`；`reason=user, detail=name_conflict_cancelled`；`reason=system, detail=external_modified`；`reason=system, detail=case_conflict`；`reason=system, detail=path_escape`。
- **可观测**：`audit_log` 记 fs 写操作（路径哈希、动作、结果）；文件树变更事件未定义 → 依据不足。
- **验收**：A — 写操作 ≤1s 反馈（时间戳断言）；冲突三选项均可达；删除后文件进入回收站且可恢复（`01` 验收）；路径越界写请求 0。H — 右键菜单分组与确认文案。
- **依据不足**：`15` §7 **缺 `aster.v1.fs.*` 通道契约**，需补；回收站保留期与清理策略需数值确认。

### PBC-EDT-02 · F-HKY-01 默认快捷键方案

- **入口与前置**：全局生效（不依赖页面）；`PG-HELP` 速查页、首次启动快捷键卡片。
- **正常路径**：P0 核心操作均有默认键位（`22` §6.1 A 类 15 条 + §6.2 C 类）；按平台区分 macOS/Windows；触发后执行对应命令并给出可见反馈。
- **空态 / 加载 / 失败**：快捷键注册表加载中不拦截按键（避免“按键无响应”）；加载失败提示“快捷键不可用，请用命令面板”（G-01）。
- **拒绝路径**：与系统键冲突（`Cmd+Q/W/M/H`、`Cmd+Tab/Space`、`F5–F12`）→ 不使用该键；与输入法组合键冲突 → 不覆盖（`22` §6.3）；键位被插件抢占 → 冲突检测提示“替换/取消”，不静默覆盖（K-01）。 **拒因（reason/detail）**：`reason=system, detail=os_key_conflict`；`reason=system, detail=ime_key_conflict`；`reason=system, detail=keybinding_taken`。
- **可观测**：`keybinding.conflict` 事件（键位哈希、冲突来源，不含用户文本）；首次展示卡片事件。
- **验收**：A — P0 核心操作 100% 有默认键位且可在速查页检索；5 个已核验键位逐键与 `01` F-HKY-01 一致；冲突检测在 30 例固定集上召回 100%、误报 ≤1（`01` 验收）。H — 首次启动卡片可读性。
- **依据不足**：`30` §3.18 判本条 R，无缺；仅“其余键位未逐项实测”（`01` F-HKY-01 自述），实测清单需补。

### PBC-EDT-03 · F-HKY-02 命令面板

- **入口与前置**：`Cmd/Ctrl+Shift+P`（`22` §6.1）；任意形态可用；前置为命令注册表已加载。
- **正常路径**：输入即过滤 → 显示快捷键与来源（内置/插件/Skill）→ Enter 执行；不可用命令置灰并显示禁用原因（`20` §7.3）；执行后焦点落在“上次活动编辑器”或“面板首项”（`01` 验收）。
- **空态 / 加载 / 失败**：无匹配 → “没有匹配的命令 + 清除搜索”；注册表加载中显示骨架；插件命令崩溃 → 该命令标“不可用”并给“查看诊断”，不影响其他命令。
- **拒绝路径**：权限不足 → 置灰 + “需要角色 R-03”类原因（G-11）；未登记 ID 不得出现（`20` AC-20-02）；危险操作（回滚/清空记忆）可搜索但不提供单键试运行（`22` K-05）。 **拒因（reason/detail）**：`reason=system, detail=permission_denied`；`reason=system, detail=command_unregistered`；`reason=system, detail=dangerous_command_blocked`。
- **可观测**：`command.executed` 事件（命令 ID、来源、结果、耗时）；命令 ID 白名单校验。
- **验收**：A — P0 命令 100% 可搜索（对照 §12 映射之外的命令清单，10 条固定用例）；不可用命令 0 静默失败；焦点落点断言（`01` 验收）。H — 面板分组与原因文案。
- **依据不足**：**命令注册表（ID → 可执行）未成清单**（`30` §3.18），需补 `20` §7.3 附表；否则“100% 可搜索”无可对照基线。

### PBC-EDT-04 · F-THM-01 明暗与跟随系统

- **入口与前置**：`PG-THEME`、`PG-SETTINGS`、命令面板 `theme.toggle`；首次启动默认跟随系统。
- **正常路径**：切换浅色/深色/跟随系统 → 100% 页面即时生效，无白屏闪烁；系统主题变化时跟随模式自动切换；Token 由 `21` §1.4 语义层映射，组件不直接引用原色。
- **空态 / 加载 / 失败**：主题资源加载失败 → 回退默认主题并提示一次（不阻塞）；首帧前完成主题注入（避免闪烁）。
- **拒绝路径**：低对比度主题（P1 主题包）→ 拒绝应用；显卡渲染异常 → 提供“关闭动效/降低透明”降级；企业锁定主题 → 只读并标注来源。 **拒因（reason/detail）**：`reason=system, detail=contrast_below_aa`；`reason=system, detail=gpu_render_error`；`reason=system, detail=policy_locked_theme`。
- **可观测**：`theme.changed` 事件（from/to、follow_system 布尔、来源）；不采集用户壁纸等。
- **验收**：A — 4 形态 × 主要页面切换后无残留旧色（DOM 计算样式扫描）；对比度符合 WCAG AA（自动 a11y 扫描）；无白屏（首帧截图序列）。H — 视觉基线签核（`33` §7.2，`34` 标缺口-T：**无视觉采集工具**，`33` X-13）。
- **依据不足**：**视觉采集命令与工具选型缺失**（`33` X-13），本条 A 项当前不可执行，需补 `33` §7 采集脚本；人工签核基线依赖 `31` D-EXT-09。

---

## 7. Chat 与工作模式（CHAT，7 条）

> 页面：`PG-CHAT`、`PN-CONVERSATION`、`PN-COMPOSER`。共同前置：已登录、已打开工作区（无工作区时 Chat 可对话但引用与写入能力禁用）。
> **产品定位**：以工作模式（W）为主、IDE 模式为辅（`01` §1）。`01` L340 指向的 `docs/spec/37-工作模式交互规范.md` **已存在**（v0.2），本文工作模式的界面状态统一引用 `37` §3.1 的 `W-DRAFT/W-PLAN/W-RUN/W-GATE/W-HOLD/W-SETTLED`；运行时状态仍以 `12` §3.1 为准（A-01、A-05）。`37` 明示 `W-*` 是投影，不写入 `tasks.status`。

### PBC-CHAT-01 · F-CHAT-01 新建会话与模型选择

- **入口与前置**：`PN-CHAT`（`Z-W-02`）、命令 `chat.new` 或 `Cmd/Ctrl+N`；前置为工作区已打开、已配置至少一个可用端点（未配置时按 `01` §6.4 降级矩阵禁用发送）。
- **正常路径**：点击“新建会话” → 生成 `sessionId`（`12` §6.2）→ 会话区内联选择模型端点（缺省取项目设置 `defaultModelEndpointId`，`D-08`）→ composer 进入 `INPUT_DRAFTING`（`22` SM-1），在 `37` 六状态中投影为 **`W-DRAFT`**（`created`/`planning`）→ 首次发送后进入 `STREAMING`，仍属 `W-DRAFT`；若该会话派生任务并进入执行，则切换为 `W-RUN`。
- **空态 / 加载 / 失败**：无历史会话 → “开始新的对话：描述你要改什么，或用 @ 引用文件” + 输入框自动聚焦（G-02）；模型列表加载中显示骨架 3 行并禁用发送；无可用模型 → 发送禁用 + “配置模型”行动（G-04）。
- **拒绝路径**：所选端点被企业策略禁用 → 端点置灰并标注策略来源（G-11）；未配置模型 → 发送禁用，不允许“先发后报错”；端点能力不支持工具 → 会话可用但写入/Agent 入口禁用（`01` §6.4）。 **拒因（reason/detail）**：`reason=system, detail=policy_blocked_endpoint`；`reason=system, detail=model_not_configured`；`reason=model, detail=tools_unsupported`。
- **可观测**：`session.created`（含 `modelEndpointId`、`mode`）；`session.archived` 不适用。
- **验收**：A — 无模型时发送按钮禁用且有配置入口（`01` 验收）；新建会话 ≤1s 可输入；默认端点与项目设置一致（跨 3 次重启断言）。H — 模型选择器位置与文案。
- **依据不足**：`15` §7 未登记 `aster.v1.chat.*` 通道，需补；会话创建→首条消息的状态严格时序（`INPUT_DRAFTING`→`STREAMING`）需在 `22` SM-1 补转移表。

### PBC-CHAT-02 · F-CHAT-02 上下文引用（@ 文件/目录/符号/选区）

- **入口与前置**：`PN-COMPOSER` 输入区；前置为工作区已打开且索引可用（索引未完成时仅支持文件级引用，符号引用置灰）。界面投影为 **`W-DRAFT`**（输入未形成计划前）。
- **正常路径**：输入 `@` 弹出候选（文件/目录/符号/当前选区）→ 选择后生成引用 chip（显示文件名与行号范围）→ 可删除、可再次添加 → 发送时展开为上下文条目并在消息上方显示引用摘要。
- **空态 / 加载 / 失败**：无匹配 → “没有匹配的文件或符号 + 清除”；索引未就绪 → “索引构建中，仅可引用文件”；引用文件已删除 → chip 标红 + “文件已不存在，移除引用”。
- **拒绝路径**：引用超出工作区根 / 命中忽略规则 → 候选中不可见（不提供可点击但失败的项）；超出上下文预算 → 发送前提示“引用超出预算，将被压缩或裁剪”并列出将被丢弃的引用（G-04 可解释）；二进制/超大文件 → 不允许引用，提示原因与替代方案（`01` §6.1 大文件规则）。 **拒因（reason/detail）**：`reason=system, detail=path_outside_workspace|ignored_path`；`reason=budget, detail=context_exceeded`；`reason=system, detail=unsupported_file_type`。
- **可观测**：`context.built`（`turnId`、`layers[{name,tokens,items}]`、`totalTokens`、`windowTokens`、`ratio`，`12` §6.2）；引用对象 ID 与行号范围入消息元数据；**不得上报路径明文**（G-08）。
- **验收**：A — `@` 候选 4 类均可选；引用删除后可再次添加；被忽略文件不可被引用（用例断言）；发送后消息元数据含引用范围。H — chip 视觉与候选分组（设计签核）。
- **依据不足**：**@ 解析与展开规则（目录是否递归、符号是否含签名、选区跨文件如何处理）未定义**（`30` §3.3），需补 `20` §3；`37` 只定义工作模式布局，不含 @ 展开规则；`14` 上下文条目 schema 未覆盖引用元数据。

### PBC-CHAT-03 · F-CHAT-03 流式输出、停止、重生成与编辑重发

- **入口与前置**：`PG-CHAT` 会话区；前置为会话处于 `STREAMING`（停止/重新生成）或 `IDLE/DONE`（编辑重发）。纯对话投影为 **`W-DRAFT`**；若该会话已派生任务并在执行，则投影为 **`W-RUN`**。
- **正常路径**：逐 token 追加渲染，底部显示“生成中 + 停止”；点击停止 → 立即中止并保留已生成内容，标记“已停止”；重新生成 → 以同一上下文重跑并替换上一条回答；编辑用户消息 → 从该条截断后续并重跑。
- **空态 / 加载 / 失败**：首 token 前显示“思考中”指示（骨架/光标）；>2s 显示阶段提示（G-03）；首 token 超时按 `01` F-CHAT-06 错误卡片处理。
- **拒绝路径**：停止后仍收到流式分包 → 必须丢弃（不得续写）；重新生成时模型不可用 → 错误卡片 + 切换模型（`01` §6.4）；编辑重发会丢弃后续消息 → 二次确认“将删除 N 条后续消息”。 **拒因（reason/detail）**：停止 → `reason=user, detail=user_stopped`（落 `turn.ended` 的 cancel 分支）；模型不可用 → `reason=model, detail=model_unavailable`；编辑重发确认 → `reason=user, detail=truncate_confirmed`。
- **可观测**：`model.request_started`、`model.text_delta`、`model.request_done`、`model.usage`（`12` §6.2）；停止写 `turn.ended(reason=cancel)` 或 `model.request_done`；**不得使用 `assistant.delta`/`assistant.completed`/`model.call`（均未登记）**。
- **验收**：A — 停止后 0 追加 token（日志断言）；停止 ≤1s 生效（`01` 验收）；重新生成不产生重复消息（会话消息计数）；编辑重发有确认且确认后截断正确。H — 生成中/已停止的视觉状态区分。
- **依据不足**：**流式事件 → IPC 分包的映射缺失**（`30` §3.3），需补 `15` §7 chat stream 段；停止语义（已生成内容是否计费/token 统计）未见文档。

### PBC-CHAT-04 · F-CHAT-04 代码块应用、复制、插入

- **入口与前置**：回答内代码块工具栏；前置为工作区已打开、非只读、模型具备写入能力（否则仅“复制”可用）。点击“应用”后打开 diff 审阅，界面投影切换为 **`W-GATE`**（`37` §3.1：`reviewing_diff` 归 `W-GATE`，`B6` 审阅区置顶）。
- **正常路径**：点击“应用” → 生成虚拟变更集并打开 `PN-DIFF`（`22` `DIFF_PREVIEW`）→ 显示目标文件与新/旧内容 → 用户接受 → 应用前自动建回退点（G-06）→ 原子写入 → 索引增量更新 → Toast“已应用 + 撤销”。
- **空态 / 加载 / 失败**：diff 计算中显示骨架与“正在准备变更”；目标文件不存在 → 提供“新建文件 / 复制路径”选择；应用失败 → 错误卡片 + “重试 / 手动合并”，且磁盘无半写文件（`01` §6.1）。
- **拒绝路径**：基线哈希漂移 → 标冲突并拒绝直接应用，给“重新生成 / 手动合并”；二进制目标 → 只显示“二进制变更”并要求显式确认；部分应用（按 hunk）→ 结果必须可预测且可回滚；只读/无权限 → 应用禁用并说明原因。 **拒因（reason/detail）**：`reason=system, detail=baseline_drift`；`reason=system, detail=binary_target`；`reason=system, detail=permission_denied`（对应 `diff.rejected`，不进入 `paused`）。
- **可观测**：`diff.proposed`、`diff.reviewed`、`diff.applied`、`diff.rejected`、`checkpoint.created`（`12` §6.2）；**不得使用 `apply.started/succeeded/failed`（未登记）**；变更集字段含 baseHash/newHash。
- **验收**：A — 应用前必存在回退点（事件顺序断言）；漂移时 100% 阻止直接应用（构造用例）；失败后目标文件哈希 == 原哈希（断言无半写）；部分应用后文件内容等于所选 hunk 组合（逐字节比对）。H — diff 三栏（变更/原文件/结果）结构（`34` 标缺口-J：只有两栏契约）。
- **依据不足**：`15` §7 **缺 `aster.v1.diff.*` 通道**；`20`/`22` **未定义“变更/原文件/结果”三栏**，`34` GAP-J 明确，需补 `22` §3 或 `20` §3；代码块落盘路径选择规则（同名文件/多文件）未见文档。

### PBC-CHAT-05 · F-CHAT-05 会话管理（列表/搜索/重命名/删除/归档）

- **入口与前置**：`PN-CONVERSATION` 列表（`Z-W-01`）；前置为已登录（不要求打开工作区，项目外会话单独分组）。
- **正常路径**：列表按项目分组，显示标题、模型、时间、token 概览；搜索按标题与内容命中；重命名即时保存；归档从默认列表移除并进入“已归档”；删除二次确认。
- **空态 / 加载 / 失败**：无会话 → “暂无会话 + 新建会话”；无搜索结果 → “没有匹配的会话 + 清除搜索”；加载骨架 5–8 行（`21` §6.9）。
- **拒绝路径**：删除不可恢复 → 二次确认文案写明“不可恢复”，或提供回收站（策略未定则不得声称可恢复）；归档会话被任务引用 → 允许归档但提示引用关系；存储写入失败 → 保留内存态并提示“保存失败，请勿关闭”。 **拒因（reason/detail）**：`reason=system, detail=session_store_write_failed`；`reason=user, detail=archive_with_reference`；删除为用户主动动作，无拒因；硬删除须二次确认 `reason=user, detail=hard_delete_confirmed`。
- **可观测**：`session.archived`（`12` §6.2）；删除/重命名事件若未定义则依据不足；审计不采集会话标题正文。
- **验收**：A — 重命名后重启仍在；归档后默认列表 0 命中且已归档列表 1 命中；删除后本地库无残留（DB 查询）。H — 列表分组与时间格式。
- **依据不足**：**删除是硬删还是软删（tombstone）未定义**（`30` §3.3），需补 `15` §2.8 会话表；`01` §6.8 留存 180 天与“用户主动删除”的优先级需裁决。

### PBC-CHAT-06 · F-CHAT-06 错误、重试与切换模型

- **入口与前置**：会话错误卡片（任意失败的请求）；前置为存在失败请求记录。
- **正常路径**：错误卡片展示错误码、原因、影响、恢复动作（G-01）→ 提供“重试 / 切换模型 / 复制诊断” → 重试成功后替换错误卡片；切换模型后以同一上下文继续。
- **空态 / 加载 / 失败**：错误卡片不覆盖已生成内容；重试中按钮 Loading 且禁用重复点击（G-04）；连续失败 3 次升级为“建议切换模型或检查网络”。
- **拒绝路径**：认证失败 → “密钥无效，前往设置”（不自动重试，`01` §6.4）；限流/超时 → 自动重试 1 次后展示手动重试（退避参数见 `01` F-MDL-06，未定则标依据不足）；上下文超限 → 压缩后重试或提示缩小选区；公网端点未授权 → 阻止并说明（G-07）；离线 → 提示离线并禁用重试。 **拒因（reason/detail）**：`reason=model, detail=auth_failed|rate_limited|request_timeout`；`reason=budget, detail=context_exceeded`；`reason=system, detail=policy_blocked_public_endpoint`；`reason=system, detail=offline`。
- **可观测**：`model.request_started`/`model.request_done`、`model.error`、`model.retry_decided`（Agent 场景再记 `step.failed`）；`error_code` 计数；重试次数与结果入事件（不含 prompt）。
- **验收**：A — 认证失败 0 次自动重试；限流场景自动重试 ≤1 次且退避递增（日志断言）；每类错误均有恢复动作（表驱动：10 类全覆盖、无“未知错误”独占）。H — 错误卡片文案可用性（产品签核）。
- **依据不足**：**10 类错误 → 文案/动作表未成文**（`30` §3.3），需补 `20` §9 错误态清单；重试次数与退避数值需 `01` F-MDL-06 定稿。

### PBC-CHAT-07 · F-CHAT-07 上下文预算与压缩

- **入口与前置**：`PN-COMPOSER` 上方用量条 / `PN-CONTEXT` 面板；前置为会话已建立。
- **正常路径**：发送前按预算估算并显示“已用 X%”；接近上限时提示“将压缩较早内容”；超限时自动压缩（保留规则、近期消息、引用）后继续，并在消息上标注“已压缩”。
- **空态 / 加载 / 失败**：无会话上下文 → 用量条显示 0% 且不占位；压缩计算中显示骨架；压缩失败 → 停止发送并给“减少引用 / 切换模型”行动。
- **拒绝路径**：压缩后仍超限 → 阻止发送并列出超出项（可解释，G-04）；引用不可压缩（必须保留）导致超限 → 要求用户移除引用；模型上下文窗口未知 → 使用保守默认并标注“未知窗口，按保守估算”。 **拒因（reason/detail）**：`reason=budget, detail=context_exceeded_after_compaction`；`reason=model, detail=window_unknown`；压缩失败 → `context.compaction_aborted`（其 `reason ∈ summary_invalid|timeout|crashed|cancelled`），拒因 `reason=system, detail=compaction_failed`。
- **可观测**：`context.built`（`turnId`、`layers[{name,tokens,items}]`、`totalTokens`、`windowTokens`、`ratio`）、`context.compressed`、`context.compaction_aborted(reason=summary_invalid|timeout|crashed|cancelled)`（`12` §6.2）；**不得使用 `budget`/`hash`/`compressed` 字段名（未登记）**。
- **验收**：A — 超限时 100% 先压缩再发送（日志顺序）；压缩后 token ≤预算（事件断言）；压缩标注在消息元数据中可查。H — 用量条信息密度与压缩说明。
- **依据不足**：**压缩后用户可见字段（丢弃了哪些引用）未定义**（`30` §3.3）；`12` §4.5 只给分层与预算原则，未给压缩算法与可见性契约，需补 `12` §4.5 子表。

---

## 8. Agent 与执行闭环（AGT，9 条）

> 页面：`PG-AGENT`、`PN-AGENT-TASK`、`PN-TOOL-APPROVAL`。共同前置：工作区已打开、项目已信任（`PBC-WKS-03`）、模型支持工具调用（`01` §6.4）。
> 状态口径见 §2 A-01/A-05：运行时状态用 `12` §3.1，用户可见的工作模式界面状态用 `37` §3.1 的 `W-*` 六状态（**投影，不写 `tasks.status`**）；IDE 模式沿用 `22` SM-1。两套命名的映射：`created/planning→W-DRAFT`、`awaiting_plan_approval→W-PLAN`、`executing→W-RUN`、`awaiting_tool_approval/reviewing_diff→W-GATE`、`paused/recovering→W-HOLD`、`completed/failed/cancelled→W-SETTLED`。

### PBC-AGT-01 · F-AGT-01 创建任务与模式选择

- **入口与前置**：`PN-AGENT-TASK` 顶部“新任务”或命令 `agent.task.new`；工作模式（W，主形态）从任务区发起，IDE 模式从编辑器侧栏发起（`20` §1；形态定义见 `37` §1，`view.form ∈ E/W/T/L/H`，不改 `session.mode`）；前置为可用端点 + 可写范围。
- **正常路径**：填写目标、范围（文件/目录）、约束（不许改哪些文件）、模型、预算 → 实时预检（模型可用 / 项目已信任 / 索引状态 / 预算 > 0）→ 通过后进入 `PLAN_GENERATING`（`22` SM-1）/ `created→planning`（`12` §3.1），投影为 **`W-DRAFT`**（`37` §3.1）→ 计划生成后转 **`W-PLAN`**；范围与约束在任务全生命周期常驻可见（`01` F-AGT-01 验收）。
- **空态 / 加载 / 失败**：无历史任务 → “暂无任务 + 新建任务”；预检中显示逐项状态；预检失败 → 列出阻断项与修复入口，开始按钮禁用（G-04）。
- **拒绝路径**：项目未信任 → 阻断并给“信任项目”；模型不支持工具调用 → 禁用开始并给“切换端点”；范围为空/仅含忽略文件 → “请选择至少一个可写范围内的文件”；预算为 0 → 禁用开始并提示填写预算；索引未完成 → 允许创建但标注“索引未就绪，检索质量下降”；SOLO 在非可信项目 → 降级为标准 Agent 并说明（`D-07` 仅可信项目可批处理）。 **拒因（reason/detail）**：`reason=system, detail=trust_required`；`reason=model, detail=tools_unsupported`；`reason=user, detail=empty_scope`；`reason=budget, detail=budget_zero`；`reason=system, detail=index_not_ready`；SOLO 降级 `reason=system, detail=solo_requires_trust`。
- **可观测**：`task.created`（`taskId, mode, modelEndpointId, title`）；审计必填 **操作者、项目、模型、范围、时间**（`01` F-AGT-01 验收）；`approval.policy_changed`（若开启批处理）。
- **验收**：A — 4 类预检任一未满足时开始按钮禁用且有原因（表驱动 4 例）；未信任项目 0 任务创建；SOLO 降级事件含原因；审计 5 字段齐全；界面状态只出现 `37` §3.1 的六值（静态扫描）。H — 创建面板信息层级与 `B1/B3` 布局（`34` 缺口-H）。
- **依据不足**：`37` 已补齐工作模式六状态，但**预算口径（token 还是金额）仍未定义**（`30` §3.4 标 M），需补 `01` F-AGT-01 附表或 `14` §4；形态切换（E/W/T/L/H）的迁移规则 `37` §1 只给原则、无逐项转场表。

### PBC-AGT-02 · F-AGT-02 计划生成与确认

- **入口与前置**：任务处于 `PLAN_GENERATING`/`planning`；前置为任务已创建。计划卡 `B3` 在 `W-PLAN` 置顶完整展开，输入坞降级为“补充约束”（`37` §2.2、§3.1）。**L0 决策点 1**：计划批准是硬门（`37` §2.3）。
- **正常路径**：流式生成计划（每步含目标、工具、风险、涉及文件、预计产出）→ 停在 `PLAN_AWAITING_CONFIRM`/`awaiting_plan_approval`，投影为 **`W-PLAN`** → 可删除/重排/补充约束 → 批准后进入 `EXECUTING`/`executing`，投影为 **`W-RUN`**；按 **A-08 裁决（以 `37` 为准）**，批准后**自动执行到下一个 L0 决策点**，L0 = 写入应用、危险命令、网络出口变更、范围变更、预算达 80%、连续 2 次可重试失败；每个步骤完成必须追加一条进度行；计划修改（新 `planId`）必须回到 `W-PLAN` 重新确认（`37` §3.5）。R1/R2（R2 限白名单内）可“本任务内允许”（有效期见 `01` F-AGT-02、可撤销、不继承）；R3/删除/危险命令每次确认。
- **空态 / 加载 / 失败**：生成中显示骨架 + 停止；计划为空 → “未能生成计划 + 重试 / 把目标写得更具体”；模型输出格式错误 → 展示解析失败并可“重新生成”；步骤过多 → 提示拆分任务。
- **拒绝路径**：用户拒绝计划 → 写 `plan.rejected` 并回到 `W-PLAN` 修订或取消，**不产生副作用**；计划变更（编辑/补约束）→ 必须重新确认；计划含越界路径/禁止命令 → 标红并禁止确认，直到移除；连续 2 次计划非法 → `task.failed(code=PLAN_INVALID, retryable=true)`（`12` T03）；超预算 → 提示将分阶段执行。 **拒因（reason/detail）**：拒绝计划 → `plan.rejected`（`reason=user, detail=plan_rejected`，不写 `paused`）；计划非法 → `task.failed(code=PLAN_INVALID, retryable=true)`；越界 → `reason=system, detail=scope_violation`（禁止确认）；超预算 → `reason=budget, detail=plan_over_budget`。
- **可观测**：`task.state_changed`（`planning→awaiting_plan_approval→executing`，含 `from/to/reasonCode`）、`plan.ready`/`plan.rejected`、`step.started`（**不得写 `task.step_started`**）、`approval.policy_changed`；计划快照入任务元数据。
- **验收**：A — 未确认计划 0 写操作（写事件计数）；计划变更后必有一次新确认（`plan.ready` 计数 ≥2）；拒绝计划后写事件 0；界面在待批准时只投影 `W-PLAN`、执行时只投影 `W-RUN`（静态扫描）。H — 计划可读性与编辑交互；`37` AC-37-01～03。
- **依据不足**：**计划对象 schema（步骤、依赖、可编辑边界）未定义**（`30` §3.4 判 M），需补 `12` §3.3；“步骤过多”阈值未给。“每步审批 vs 自动推进”已按 **A-08（2026-11-03，以 `37` 为准）** 裁决，`01` F-AGT-02 已同步 v0.3 修订，本条不再并列双口径。

### PBC-AGT-03 · F-AGT-03 工具审批（R0–R3，fail-closed）

- **入口与前置**：`PN-TOOL-APPROVAL` 审批卡；任务处于 `TOOL_AWAITING_APPROVAL`/`awaiting_tool_approval`，投影为 **`W-GATE`**（`37` §3.1、§6.2）。前置为工具风险等级可判定。呈现分两种：R1 diff 范围确认用**内联卡**（不抢焦点）；R2/R3/破坏性命令/策略阻断用**阻塞变体**（遮罩 + 焦点落在“拒绝”）。
- **正常路径**：卡片展示工具名、参数摘要、风险等级、影响范围、作用范围 → 动作集合为**拒绝 / 允许一次 / 本任务内允许（有效期内、可随时撤销）** → 允许（`allowed-once`）后执行；R1 应用与白名单 R2 可追加“本任务内允许”（`scope=task`，有效期见 `01` F-AGT-02、可随时撤销、逐次校验 `callId+argsHash+目标路径+风险等级`，`37` §6.3/D-37-02）；R3、删除、危险命令、网络出口/代理变更**只给「拒绝 / 允许一次」**，不开放项目级；拒绝 → 该步骤标记拒绝并继续或终止（按任务策略）。
- **空态 / 加载 / 失败**：策略加载中按钮禁用 + 骨架；无 answerer（无人值守）→ 按 G-05 直接拒绝；审批服务崩溃 → 拒绝并给“重试任务”。
- **拒绝路径**：R0 自动执行（无需弹窗）；R2/R3 必须每次或本任务内授权，危险命令强确认；企业策略禁止 → 弹窗不可批准，展示策略来源（G-11）；**超时**：审批请求 **300s** 倒计时到期即 `denied(reason=timeout)`（fail-closed，A-02 裁决；**90s 仅为软提醒，不产生决定**），**不自动重试、不放宽**；用户可手动重新发起，且**新请求必须产生新的 `approvalRequestId`**（旧令牌作废）；用户拒绝 → 写 `denied` 并记录原因。 **拒因（reason/detail）**：fail-closed → `approval.decided(decision=denied, reason=no_answerer|policy_unavailable|timeout|invalid_token|provider_down|blocked_by_policy)`；用户拒绝 → `reason=user, detail=approval_rejected`；超时 → `reason=timeout, detail=approval_window_expired`。
- **可观测**：`tool.approval_required`、`tool.approved`、`tool.denied`、`approval.asked`、`approval.decided(decision, reason, scope, decidedBy, expiresAt, consumed)`（`12` §6.2）；**不得使用 `tool.approval_requested`/`tool.approval_answered`（未登记）**；审计记 `risk_level`、`decision`、`scope`、`operator`。
- **验收**：A — 无 answerer/策略不可用/超时/令牌异常/策略服务崩溃/策略显式禁止六类场景 100% 拒绝（故障注入，INV-15；内部码分别为 `no_answerer|policy_unavailable|timeout|invalid_token|provider_down|blocked_by_policy`）；R3 无“本任务内允许”（元素断言）；审批拒绝后 0 写入；`approval.asked` 与 `approval.decided` 成对（计数相等）；**审批超时 300s（±1s 采样）必落 `approval.decided(decision=denied, reason=timeout)`，其后 0 次自动重试；用户手动重新发起时产生新的 `approvalRequestId`，旧 ID 0 次通过（A-02 裁决）**。H — 卡片参数摘要是否足以支撑判断（安全签核）；`37` AC-37-04～08。
- **依据不足**：审批超时已按 **A-02（2026-11-03）** 固定 300s，`12` §5.6/§5.8 已回写（90s 降级为软提醒）；**工具风险等级 → R0–R3 映射表未成文**（`13` 未标注等级），需补 `13` 工具表 `risk_level` 列。

### PBC-AGT-04 · F-AGT-04 文件修改提案与 diff

- **入口与前置**：`PG-DIFF`/`PN-DIFF`（运行时 `reviewing_diff`、`22` `REVIEWING_DIFF`），投影为 **`W-GATE`** 的 `B6` diff 审阅区（`37` §2.2、§3.1），`B6` 置顶并成为唯一 L0 焦点；前置为存在**提案**（未落盘）。
- **正常路径**：文件列表显示新增/修改/删除与行数统计 → 按文件查看差异 → 大文件/二进制显示摘要或“拒绝预览” → **磁盘文件哈希在整个审阅期间不变**（`01` F-AGT-04 验收）。
- **空态 / 加载 / 失败**：无变更 → “本次没有文件变更 + 返回任务”；diff 计算中骨架；diff 生成失败 → 错误卡片 + “重试 / 打开文件手动查看”。
- **拒绝路径**：文件被外部修改（基线漂移）→ 标冲突并禁止直接应用；目标不存在 → 标“将新建文件”并明确；编码不一致（BOM/CRLF）→ 提示并保持原编码；超大 diff → 折叠并提供“按文件查看”；二进制变更 → 必须显式确认才可预览/应用。 **拒因（reason/detail）**：`reason=system, detail=baseline_drift`；`reason=system, detail=target_missing`；`reason=system, detail=encoding_mismatch`；`reason=system, detail=diff_too_large`；`reason=system, detail=binary_change`。
- **可观测**：`diff.proposed`（文件数、新增/修改/删除、hunk 数、baseHash/newHash）、`diff.reviewed`（`diffId, decision`）；审计记文件数与结果（不含内容）。
- **验收**：A — 审阅期间磁盘哈希不变（前后比对）；每个变更文件可独立查看（UI 断言）；二进制变更未确认时 0 应用。H — diff 可读性与冲突标识。
- **依据不足**：`15` §7 **缺 diff 通道**；**三栏视图（变更/原文件/结果）契约缺失**（`34` GAP-J：`20`/`22` 只给两栏）；超大 diff 的阈值未给。

### PBC-AGT-05 · F-AGT-05 逐块接受/拒绝/部分应用

- **入口与前置**：`PG-DIFF` hunk 列表，投影为 **`W-GATE`**（`B6` 内 hunk 级应用，`37` §3.1）；前置为存在已审阅提案。
- **正常路径**：hunk 级勾选 → 全选/反选 → 应用 → 显示结果与剩余冲突；**拒绝的 hunk 不写入**；应用前按 G-06 建回退点。
- **空态 / 加载 / 失败**：全部拒绝 → 写 `diff.rejected` 并显示“未应用任何变更 + 返回任务”；应用进行中显示逐文件进度；应用失败 → 明确失败文件与“保留现场 / 重试”。
- **拒绝路径**：hunk 冲突 / 上下文漂移 → 该 hunk 不可应用并标冲突；部分应用失败 → **不留下半写文件**（临时文件 + 原子替换，`01` F-AGT-05 验收）；用户中途取消 → 已应用文件保留、未应用文件不变，并提示已应用清单。 **拒因（reason/detail）**：`reason=system, detail=hunk_conflict`；部分应用失败 → `diff.applied` 带 `conflicts[]`，拒因 `reason=system, detail=partial_apply_failed`；用户取消 → `reason=user, detail=partial_apply_cancelled`。
- **可观测**：`diff.applied`（`diffId, appliedFiles[], skippedFiles[], conflicts[{path,reason}], checkpointId`）、`diff.rejected`、`checkpoint.created`；**不得使用 `apply.started/succeeded/failed`（未登记）**；审计记选中 hunk 数、应用文件数、结果。
- **验收**：A — **剩余未应用 hunk 数 = 原 hunk 数 − 本次选中 hunk 数**（逐一核对）；失败后目标文件哈希 == 原哈希（无半写）；任意部分应用后可回滚至操作前哈希；冲突全部明确标出。H — 勾选交互与冲突呈现。
- **依据不足**：hunk 粒度（行/块边界算法）未文档化；`15` §7 缺 diff/apply 通道；三栏视图契约缺失（`34` GAP-J）。

### PBC-AGT-06 · F-AGT-06 回退点与回滚

- **入口与前置**：`PG-AGENT` 任务详情“回退点”列表、编辑器历史；前置为至少存在 1 个回退点。
- **正常路径**：列表展示时间、触发方式、文件数与大小 → 选择回退点 → 展示将变化的文件 → 二次确认 → 自动创建“回滚前回退点” → 回滚 → 结果页与审计。保留基线按 **A-03 裁决（2026-11-03）**：每任务保留**最近 20 个** + 所有“用户已确认应用”的**里程碑**（里程碑不随数量回收）；超限按“最久未被引用”回收，回收前校验无 diff 引用（判定条件与不可回收清单见 §1.7）。
- **空态 / 加载 / 失败**：无回退点 → “暂无回退点：应用变更前会自动创建”；加载骨架 5–8 行；回滚进行中显示文件进度；失败 → 全量回滚（不部分提交）+ 恢复路径与日志。
- **拒绝路径**：范围外文件被修改 → 提示冲突并列文件，不修改范围外文件；被任务引用或属里程碑的回退点 → 禁止静默删除（删除需确认）；磁盘不足 → 中止并保留现状；回退点损坏 → 标“不可用”并给诊断。 **拒因（reason/detail）**：`reason=system, detail=out_of_scope_change`；`reason=user, detail=checkpoint_referenced`（禁止静默删除）；`reason=system, detail=disk_full`；`reason=system, detail=checkpoint_corrupted`。
- **可观测**：`checkpoint.created`、`checkpoint.restore_started`、`checkpoint.restored`、`checkpoint.failed(code, phase∈write|verify|apply)`、`checkpoint.retention_exceeded(taskId, beforeCount, afterCount, milestoneCount, reclaimedIds[], protectedIds[], oldestLastReferencedAt, reason∈reclaimed|no_candidate|all_protected)`（`12` §6.2）；**不得使用 `rollback.started/completed/failed`（未登记）**；审计记触发方式、文件数、结果。
- **验收**：A — 每次回滚前自动新建回退点（事件顺序）；回滚后仅记录内文件变化（其余文件哈希不变）；回滚失败无部分提交（事务断言）；**连续创建 21 个非里程碑 checkpoint 后总数恒为 20，被回收者满足 §1.7 条件 1–5 并有回收事件；存在里程碑 checkpoint 时即使超 20 也 0 回收；对未关闭 diff 引用的 checkpoint 触发回收时 0 删除并产生告警（A-03 裁决）**。H — 回退点命名与时间展示可读性；列表是否清晰区分“里程碑/普通/不可用”。
- **依据不足**：保留数已按 **A-03（2026-11-03，20 + 里程碑）** 裁决并已回写 `01` F-AGT-06/§6.2/§6.8；**回退点存储格式与清理策略**仅 `01` §6.2 原则，需补 `15` §2 表结构；名称“回退点”而非 checkpoint 的文案已在 `01` F-AGT-06 定，但 `22` 仍用 checkpoint，需统一。

### PBC-AGT-07 · F-AGT-07 终端命令审批与执行

- **入口与前置**：任务执行中 Agent 提出命令 → 命令卡片（`PG-AGENT` 时间线）+ 终端面板，投影为 **`W-GATE`**（命令审批）或 **`W-RUN`**（命令执行中，`37` §3.1）；前置为 R2 审批策略可判定、cwd 在工作区内。
- **正常路径**：命令卡片显示命令、cwd、环境变量摘要、风险等级、超时 → “允许一次 / 本任务内允许”（“本任务内”按 `37` §6.3 仅 R1 应用与白名单 R2 可用；有效期见 `01` F-AGT-02、可撤销） → 在指定 cwd 执行 → 输出流式回传并进入任务上下文 → 退出码与耗时写入任务。
- **空态 / 加载 / 失败**：无待批命令 → 时间线不显示审批区；执行中显示流式输出与“终止”；命令超时 → 终止并标失败（保留已输出部分）。
- **拒绝路径**：未审批 → 命令不执行（`01` F-AGT-07 验收）；拒绝 → 卡片标“已拒绝”，Agent 可改计划或终止；危险命令 → 强确认（`PBC-TRM-03`）；退出码非 0 → 标失败并回传摘要，不静默继续；输出过大 → 截断并提示；权限不足 → 拒绝并说明。 **拒因（reason/detail）**：未审批 → `tool.result(status=denied, error.code=ASTER-APPROVAL-REQUIRED)`（`reason=blocked_by_policy, detail=approval_required`）；用户拒绝 → `tool.denied`（`reason=user, detail=command_denied`）；超时 → `tool.timeout`（`reason=timeout, detail=command_timeout`）；危险命令 → `reason=blocked_by_policy, detail=dangerous_command`；权限不足 → `reason=system, detail=permission_denied`。
- **可观测**：`tool.approval_required`、`tool.approved`/`tool.denied`、`tool.started`、`tool.progress`、`tool.result`、`tool.timeout`、`tool.cancelled`、`approval.asked`/`approval.decided`（`12` §6.2）；**不得使用 `tool.approval_requested/answered`（未登记）**；审计记命令哈希、cwd、风险等级、退出码、耗时（不含命令全文与输出全文，G-08）。
- **验收**：A — 未审批命令执行数 0；**终止在 500ms 内生效**；输出超上限必截断并提示；退出码与耗时入任务记录（`01` 验收）。H — 命令卡片信息是否足以支撑审批。
- **依据不足**：审批超时已按 **A-02（2026-11-03）** 固定 300s，本条 `tool.timeout` 指命令自身执行超时（与审批 300s 不同源），其阈值未给（`30` §3.14）；输出上限阈值未给；环境变量摘要的脱敏规则未定义。

### PBC-AGT-08 · F-AGT-08 任务取消、暂停与恢复

- **入口与前置**：`PG-AGENT` 任务头部“暂停/取消”；前置为任务处于 `EXECUTING`/`executing`（可中断状态）。暂停/恢复投影为 **`W-HOLD`**，取消后投影为 **`W-SETTLED`**（`37` §3.1、§4.1）。
- **正常路径**：暂停 → **在当前工具调用完成后**生效并保留状态，写 `task.paused(reason=user, detail=user_paused)`，界面显示“暂停中 · 仍占用名额”（`37` §4.1）；恢复 → 从最近安全点继续并展示上次进度，写 `task.resumed(fromState, driftDetected, driftFiles[])`；取消 → 确认并说明将保留的产出 → 标记 `cancelled`（已应用变更不回滚，需显式回滚）。
- **空态 / 加载 / 失败**：无进行中任务 → 暂停/取消入口禁用并说明（G-04）；暂停/取消中提示“正在停止当前步骤”；恢复时无安全点 → 提示“将从任务开始处恢复”。
- **拒绝路径**：取消时正在写盘 → 等写盘完成再取消，避免半写；**恢复时文件已变化（漂移）→ 必须提示并让用户选择“重新规划 / 基于当前文件继续”**（`driftDetected=true`）；重复取消 → 幂等，不产生第二个 `cancelled` 事件。 **拒因（reason/detail）**：`task.paused(reason=user, detail=user_paused)`；漂移 → `task.resumed(driftDetected=true, driftFiles[])`，拒因 `reason=system, detail=file_drift`；重复取消幂等 → `task.cancelled`。
- **可观测**：`task.paused(reason∈user|budget|loop|model|system, detail)`、`task.resumed(fromState, driftDetected, driftFiles[])`、`task.cancelled`、`tool.cancelled(reason∈user|task_cancel|pause)`（`12` §6.2）；审计记操作人与时间、取消时已产出清单。
- **验收**：A — 取消后 0 新增工具调用（事件计数）；在途命令被终止（500ms 内，`01` F-AGT-07 阈值复用）；恢复检测漂移并产生提示事件；取消过程 0 半写文件（哈希断言）；取消幂等（`cancelled` 计数 = 1）。H — “将保留的产出”清单是否清晰。
- **依据不足**：`12`↔`W-*` 映射已由 **A-01（2026-11-03，§1.6）** 裁决；“最近安全点”定义未给（`12` §3.1 只有 `recovering` 状态，需补该定义）；“取消时的产出保留”范围需产品确认。

### PBC-AGT-09 · F-AGT-09 失败接管与重试

- **入口与前置**：任务 `failed`/`step.failed`，投影为 **`W-SETTLED`**；重试/接管中间态投影为 **`W-HOLD`**（`recovering`，`37` §3.1）；前置为存在失败步骤与已产生变更。
- **正常路径**：失败卡片展示失败步骤、原因、已产生变更 → 提供“重试本步 / 修改计划 / 在编辑器中接管 / 回滚” → 重试按上限与退避执行 → 接管后 Agent 暂停写入，写 `task.paused(reason=user, detail=user_takeover)`。
- **空态 / 加载 / 失败**：无失败 → 不显示失败卡片；重试中显示次数与倒计时；重试再次失败 → 展示连续失败次数并停止自动重试。
- **拒绝路径**：超过重试上限 → 禁用“重试本步”并只留“改计划/接管/回滚”（G-04）；模型/工具不可用 → 重试禁用并给修复入口；**用户接管后 Agent 继续写入 → 必须被阻断**；失败不可回滚（回退点损坏）→ 明示并提供“保留现场”。 **拒因（reason/detail）**：`task.paused(reason=loop, detail=retry_limit)`（超上限）；不可重试 → `task.failed(code=<ERR>, retryable=false)`；接管 → `task.paused(reason=user, detail=user_takeover)`；回退点损坏 → `checkpoint.failed(code=CHECKPOINT_CORRUPTED, phase=verify)`。
- **可观测**：`step.failed(stepId, attempt)`、`task.state_changed`、`task.paused(reason=user, detail=user_takeover)`、`model.retry_decided`、`checkpoint.restore_started/restored/failed`（`12` §6.2）；**不得使用 `rollback.completed`（未登记）**；审计记失败步骤、重试次数、接管动作（不含内容）。
- **验收**：A — 失败不无限重试（次数 ≤上限，事件计数）；接管后 Agent 写调用为 0（事件断言）；每次重试沿用同一回退点语义（事件顺序）；所有失败均可回滚（用例）。H — 失败卡片恢复动作的优先级与文案。
- **依据不足**：**接管权限边界未定义**（`12` §3.4 无“接管”状态）；重试上限/退避数值未给（`30` §3.4）；“已产生变更”能否在失败态直接回滚需 `12` 明确。

---

## 9. Inline（行内编辑，3 条）

> 页面：`PG-EDITOR` 行内浮层（`PN-INLINE`）。共同前置：编辑器有选区、工作区非只读、模型可用（否则入口置灰，`01` §6.4）。
> 整体协议（请求/响应/落盘三段）无独立文档，是本组最大缺口。

### PBC-INL-01 · F-INL-01 行内指令与改写

- **入口与前置**：选中代码后 `Cmd/Ctrl+K` 或右键“AI 改写”；前置为存在选区、单文件、非二进制、模型具备写入能力。
- **正常路径**：浮层出现输入框（预置动作：改写/解释/加注释/修复）→ 输入指令 → 生成建议 → 原地以 diff 形式预览（不落盘）→ 接受/拒绝/重试。
- **空态 / 加载 / 失败**：无选区 → 入口禁用并提示“请先选中代码”（G-04）；生成中显示行内进度与“停止”；生成失败 → 浮层内错误条 + 重试，编辑器内容不变。
- **拒绝路径**：选区跨文件/超长 → 拒绝并提示缩小选区；二进制/只读文件 → 入口禁用并说明；触发并发请求 → 后发取代前发，前者结果丢弃（不并发写盘）；模型不支持写入 → 仅允许“解释/复制”。 **拒因（reason/detail）**：`reason=user, detail=selection_cross_file|selection_too_large`；`reason=system, detail=read_only_or_binary`；`reason=model, detail=write_capability_unsupported`。
- **可观测**：`inline.requested`/`inline.accepted`/`inline.rejected`（**未登记**，需补）；`model.request_started`/`model.request_done`（首字/耗时/token，**不得写 `model.call`**）。
- **验收**：A — 无选区时 0 请求发出（事件计数）；生成期间编辑器内容哈希不变（不落盘）；后发请求丢弃前发结果（构造用例）。H — 浮层位置与遮挡行为。
- **依据不足**：**行内请求/响应/落盘协议整体缺失**（`30` §3.5 判 M），需补新增 `spec` 文档（建议 `23-行内编辑协议.md`）或在 `15` §7 增 `aster.v1.inline.*`；`20`/`22` 只定义触发与状态，无字段级契约。

### PBC-INL-02 · F-INL-02 建议接受、拒绝与落盘

- **入口与前置**：`PN-INLINE` 预览态；前置为存在待决建议。
- **正常路径**：接受 → 建回退点（G-06）→ 以最小 diff 替换选区 → 保留光标位置与撤销栈（可 `Cmd+Z` 撤销）→ Toast 提示“已应用 + 撤销”。
- **空态 / 加载 / 失败**：无待决建议 → 浮层关闭；应用失败 → 保持原内容 + 错误提示 + “重试/复制建议”；撤销栈不可用时禁止接受并说明。
- **拒绝路径**：编辑器在生成期间被用户修改（基线漂移）→ 接受时标冲突并要求“重新生成 / 手动粘贴”；文件已被删除/重命名 → 拒绝接受并提示；只读/无权限 → 拒绝并说明。 **拒因（reason/detail）**：`reason=system, detail=baseline_drift`；`reason=system, detail=file_removed`；`reason=system, detail=permission_denied`。
- **可观测**：`diff.applied`/`diff.rejected`、`checkpoint.created`（**不得写 `apply.succeeded/failed`**）；建议 ID 与选区范围入审计（不含内容）。
- **验收**：A — 接受后仅选区范围变化（其余字节不变）；接受前必存在回退点（事件顺序）；`Cmd+Z` 可回到接受前状态（哈希比对）；漂移时 100% 阻止直接应用。H — 接受/拒绝按钮可达性与提示文案。
- **依据不足**：依赖 `PBC-INL-01` 的协议缺口；**撤销栈与回退点的关系未定义**（两者是否合并），需补 `22` §3 或 `12` §8。

### PBC-INL-03 · F-INL-04 选区边界与不支持场景

- **入口与前置**：`PG-EDITOR` 任意选区；前置为已打开文件。
- **正常路径**：单行/多行/整段选区均可用；多光标时对每个光标独立处理或提示“多光标暂不支持”；大选区自动分块并展示块数。
- **空态 / 加载 / 失败**：无光标 → 按当前行处理并提示“已按当前行处理”；大文件分块加载时显示块进度。
- **拒绝路径**：二进制/超大文件/生成文件（如 `.min.js`、锁文件）→ 入口禁用并说明原因（`01` F-INL-04 清单）；只读文件 → 禁用；跨文件选区 → 提示“仅支持单文件”并给替代方案。 **拒因（reason/detail）**：`reason=system, detail=unsupported_file_type`；`reason=system, detail=read_only`；`reason=user, detail=cross_file_selection`。
- **可观测**：`inline.blocked`（原因枚举）；**未登记**，需补。
- **验收**：A — 不支持场景清单内文件 100% 入口禁用（表驱动用例）；多光标行为一致（抽样 5 例）。H — 禁用原因文案是否可理解。
- **依据不足**：**“不支持场景”判定清单缺失**（`30` §3.5），需补 `01` F-INL-04 附表或新增 inline 协议文档。

---

## 10. 补全（CMP，4 条）

> 页面：编辑器内联建议。共同前置：编辑器聚焦、文件可读、模型可用。
> 补全服务无独立协议文档，是本组最大缺口。

### PBC-CMP-01 · F-CMP-01 触发、防抖与静默失败

- **入口与前置**：编辑器输入时自动触发，或 `Alt+\` 手动触发；前置为文件可读、未被忽略、未在禁用语言列表。
- **正常路径**：输入停止后固定防抖窗口发起请求 → 返回建议 → 内联展示；`Esc` 关闭且本次会话内不再自动触发本行。
- **空态 / 加载 / 失败**：无建议 → 不弹任何占位（静默）；请求失败/超时 → 静默取消并写日志，不弹错误（`01` §6.4 “静默取消”）。
- **拒绝路径**：二进制/大文件/密钥类文件 → 不请求；模型不可用 → 静默禁用并在状态栏显示“补全不可用”（不打扰输入）；限流 → 静默退避，禁止重试风暴。 **拒因（reason/detail）**：`reason=system, detail=unsupported_file_type|sensitive_file`；`reason=model, detail=completion_unavailable`；`reason=model, detail=rate_limited`。
- **可观测**：`completion.requested`/`completion.shown`/`completion.failed`（**未登记**）；请求计数、耗时、取消数。
- **验收**：A — 1 分钟内失败请求数有上限（无重试风暴，事件计数断言）；`Esc` 后同行不再自动触发；不可用场景 0 请求。H — 静默失败的用户感知度（可用性走查）。
- **依据不足**：**补全服务协议（请求参数、候选结构、取消语义）缺失**（`30` §3.6 判 M），需补新增协议文档或在 `15` §7 增 `aster.v1.completion.*`。

### PBC-CMP-02 · F-CMP-02 候选展示与接受

- **入口与前置**：补全建议已返回；前置为当前行未变更。
- **正常路径**：以内联幽灵文本展示 → `Tab` 接受全部 → `Esc` 取消 → 逐词接受（若支持）→ 接受后光标落于建议末尾。
- **空态 / 加载 / 失败**：多条候选 → 列表可切换（方向键），默认选最长匹配；候选为空 → 自动隐藏。
- **拒绝路径**：接受时行内容已变 → 丢弃候选（不得覆盖用户输入）；候选与已输入前缀不匹配 → 不展示；只读文件 → 不展示。 **拒因（reason/detail）**：`reason=system, detail=stale_candidate`；`reason=user, detail=candidate_mismatch`；`reason=system, detail=read_only`。
- **可观测**：`completion.accepted`/`completion.dismissed`（**未登记**）；接受位置与候选长度入事件（不含内容）。
- **验收**：A — 用户输入变化后 0 覆盖（构造用例）；`Tab` 接受后文本 == 候选文本（逐字节）；`Esc` 后候选消失。H — 幽灵文本对比度与候选切换体验。
- **依据不足**：**候选对象结构（多候选、逐词接受是否支持）未定义**（`30` §3.6），需补协议文档；`21` 无幽灵文本组件规范。

### PBC-CMP-03 · F-CMP-03 延迟与取消

- **入口与前置**：编辑器输入过程中自动生效；前置为补全已开启、当前文件受支持。
- **正常路径**：请求在途时仅显示细微状态（不遮挡输入）→ 光标移动 / 切换文件 / 输入新字符 → **立即取消在途请求** → 新上下文重新请求；**同一时刻最多 1 个在途请求**。
- **空态 / 加载 / 失败**：无建议 → **超过 2 秒显示“暂无建议”**，不无限等待（`01` F-CMP-03）；限流 → 静默退避，不堆叠请求。
- **拒绝路径**：网络抖动 → 失败静默（不弹错，`01` §6.4）；请求堆积 → 丢弃旧请求（不得排队）；关闭补全 → 0 请求；不支持的文件类型 → 不发起请求。 **拒因（reason/detail）**：`reason=system, detail=network_jitter|request_superseded`；`reason=user, detail=completion_disabled`；`reason=system, detail=unsupported_language`。
- **可观测**：`completion.requested`/`completion.cancelled`/`completion.timeout`（**未登记**）；在途请求数（应 ≤1）、取消原因、首字耗时。
- **验收**：A — **输入延迟 P95 ≤50ms（1000 次按键采样）**；取消后 **0 次 UI 回填**；同时刻并发请求数 ≤1（事件断言）；>2s 必出“暂无建议”。H — 细微状态是否干扰输入（可用性走查）。
- **依据不足**：**补全请求/取消协议缺失**（`30` §3.6 判 M），需补 `15` §7 `aster.v1.completion.*`；“输入延迟”的采集方式（键盘事件 → 渲染）未定义，依赖 `M0-T12` 性能 harness。

### PBC-CMP-04 · F-CMP-04 隐私与发送范围

- **入口与前置**：`PG-SETTINGS` 补全分区（总开关 / 按语言开关 / 是否发送相邻文件）、`PG-EDITOR` 状态栏开关；前置为已登录。
- **正常路径**：用户关闭 → 立即 0 请求；按语言关闭 → 该语言不请求；关闭“相邻文件” → 只发送当前文件片段；**首次开启时提示外发范围**并可查看具体内容。
- **空态 / 加载 / 失败**：配置未加载 → 默认关闭补全（fail-closed）；配置读取失败 → 状态栏显示“补全已暂停 + 检查设置”。
- **拒绝路径**：企业策略强制关闭 → 开关锁定并展示来源（`01` F-CMP-04）；项目规则禁止 → 该项目内不请求；端点不允许 → 不请求并提示切换端点；用户开启但范围含整仓 → **默认不发送整仓**，需显式修改。 **拒因（reason/detail）**：`reason=system, detail=policy_completion_disabled`；`reason=user, detail=repo_wide_not_confirmed`；`reason=model, detail=endpoint_not_allowed`。
- **可观测**：`completion.skipped`（原因：关闭/语言/策略/端点/敏感）；payload 白名单校验；设置变更审计。
- **验收**：A — 关闭后 0 请求（网络断言）；设置变更即时生效（下一次按键即生效）；**发送前可查看外发范围**（UI 断言）；策略优先于用户设置（构造用例）；payload 不含整仓内容（扫描）。H — 首次开启的外发提示文案（合规签核）。
- **依据不足**：**dataClass 白名单与“敏感文件”特征库未定义**（`30` §3.6 判 M），需补 `18` 与 `01` F-MDL-10 附表；“相邻文件”的范围（同目录/引用关系）未定义。

---

## 11. 规则（RUL，2 条）

> 页面：`PG-RULES`、`PN-RULES`。共同前置：项目已打开。

### PBC-RUL-01 · F-RUL-01 项目规则加载与生效

- **入口与前置**：`PG-RULES` 查看/编辑；系统侧在构建上下文时加载；前置为工作区已打开。
- **正常路径**：规则文件（`.trae/rules/*.md` 等，`01` F-RUL-01）被识别 → 在上下文 `layers[]` 中体现 → 规则生效可被模型引用 → 修改后下次请求生效（无需重启）。
- **空态 / 加载 / 失败**：无规则 → “暂无项目规则 + 新建规则”（G-02）；规则加载中显示“规则加载中”，请求照常但标注“规则未生效”；规则解析失败 → 标红文件 + 错误原因，不阻断对话。
- **拒绝路径**：规则语法/编码异常 → 该文件不生效并提示；规则体积超预算 → 按优先级截断并提示“部分规则未生效”（G-04）；规则含密钥特征 → 拒绝加载并提示（不发送）。 **拒因（reason/detail）**：`reason=user, detail=rule_parse_error`；`reason=budget, detail=rule_budget_truncated`；`reason=system, detail=secret_pattern_detected`。
- **可观测**：`context.built` 的 `layers[]` 含 rules 层与 `items`/`tokens`（**无 `hash` 字段，需审计侧自算**）；规则变更审计（文件、结果，不含内容）。
- **验收**：A — 修改规则后下一次请求的 `layers` 含新规则条目（`items` 计数与内容比对，不依赖 `hash` 字段）；语法错误规则 0 进入上下文；超预算时截断顺序符合优先级表。H — 规则编辑页可用性。
- **依据不足**：`30` §3.7 判 R；但**规则文件格式与目录约定仅在 `01` F-RUL-01 行文提及**，无正式 schema，需补 `12` §8 或 `15` §2.16 格式表。

### PBC-RUL-02 · F-RUL-03 规则优先级与冲突

- **入口与前置**：`PG-RULES`（展示来源与顺序）；系统侧合并上下文时执行。
- **正常路径**：多来源规则（企业 → 项目 → 用户 → 目录级）按固定顺序合并 → 冲突时高优先级覆盖并在 UI 标注“被 X 覆盖” → 用户可查看生效结果。
- **空态 / 加载 / 失败**：无冲突 → 不显示冲突区；合并中显示骨架；合并失败 → 退回上一版生效规则并提示。
- **拒绝路径**：同优先级冲突 → 保持两条并列并提示“存在冲突，请人工确认”，不静默择一；企业规则与项目规则冲突 → 企业优先并明确来源（G-11）；规则互相否定导致空上下文 → 阻止发送并说明。 **拒因（reason/detail）**：`reason=user, detail=rule_conflict`；`reason=system, detail=enterprise_rule_precedence`；`reason=budget, detail=empty_context`。
- **可观测**：`context.built` 的 `layers[]`（含来源与优先级）、规则合并审计。
- **验收**：A — 4 类来源合并顺序稳定（固定用例断言）；企业规则 100% 覆盖项目规则（构造用例）；冲突在 UI 可见（元素存在断例）。H — 冲突呈现是否易懂。
- **依据不足**：**优先级数值表未给出**（`30` §3.7），需补 `12` §8.2；`01` F-RUL-03 只有“优先级固定”的原则级描述。

---

## 12. 模型接入（MDL，8 条）

> 页面：`PG-SETTINGS` 模型分区、`PG-MODEL`。共同前置：已登录；密钥操作需 R3 权限（`01` §6.3）。

### PBC-MDL-01 · F-MDL-01 DeepSeek 官方 API 配置（默认关闭）

- **入口与前置**：`PG-SETTINGS` → 模型 → DeepSeek；前置为 R3 权限；**默认关闭**（`D-03`），首次启动 0 次调用。
- **正常路径**：打开“启用 DeepSeek”→ 录入 API Key（走 `PBC-MDL-05` 密钥存储，不落明文）→ 连通性测试 → 通过后可设为默认 → 首次启用必须展示公网外发确认（G-07）。
- **空态 / 加载 / 失败**：未启用 → “DeepSeek 未启用（默认关闭）+ 启用”并说明原因（`D-03` 私有化优先）；测试中按钮 Loading（G-04）；测试失败 → 显示状态码与原因，允许“保存为未启用”。
- **拒绝路径**：无密钥 / 密钥无效 → 拒绝启用并跳转密钥设置；企业策略禁止公网端点 → 开关锁定并展示策略来源（G-11）；未完成外发确认 → 0 请求；服务不可达 → 提示且不影响其他已配置端点可用。 **拒因（reason/detail）**：`reason=model, detail=missing_api_key|invalid_api_key`；`reason=system, detail=policy_blocked_public_endpoint`；`reason=user, detail=egress_not_confirmed`；`reason=system, detail=endpoint_unreachable`。
- **可观测**：`model.request_started`/`model.request_done`（端点类型、耗时、结果，不含密钥，**不得写 `model.call`**）；审计记启用/停用/测试结果（端点 ID、动作、结果）。
- **验收**：A — 首启 0 次 DeepSeek 调用（默认关闭，事件计数）；启用必经外发确认（事件顺序）；密钥 0 出现在日志/配置（扫描）。H — 外发说明文案（合规签核）。
- **依据不足**：公网 API Key 与真实端点未到位（`30` §3.10）；**DeepSeek 错误码 → UI 文案映射未列**，需补 `14` §2；`D-03` 的“默认关闭”开关位置未在 `20` 明确。

### PBC-MDL-02 · F-MDL-02 OpenAI 兼容私有化配置

- **入口与前置**：`PG-SETTINGS` → 模型 → “添加私有端点”；前置为 R3 权限、内网可达。
- **正常路径**：填写名称、BaseURL、模型 ID、鉴权方式、超时 → 强制测试 → 通过后置为可用并可设为默认（`D-02` 私有化优先、`D-08` 项目默认端点）。
- **空态 / 加载 / 失败**：无端点 → “尚未配置模型端点 + 添加端点”，AI 入口禁用（`01` §6.4）；测试中 Loading；测试失败显示状态码，允许保存为未启用。
- **拒绝路径**：BaseURL 非 HTTPS 且非 localhost → 拒绝保存；BaseURL 指向公网但未经外发确认 → 阻止（G-07）；端点名重复 → 拒绝（G-04）；模型 ID 不存在 → 测试失败并提示可用的模型列表。 **拒因（reason/detail）**：`reason=system, detail=insecure_base_url`；`reason=user, detail=egress_not_confirmed`；`reason=user, detail=duplicate_endpoint_name`；`reason=model, detail=model_id_not_found`。
- **可观测**：`model.request_started`/`model.request_done`（端点 ID、耗时、结果，**不得写 `model.call`**）、审计（端点 ID、变更类型、结果；URL 存哈希或脱敏）。
- **验收**：A — 未测试端点不可设为默认（事件断言）；公网 BaseURL 未确认时 0 请求；禁用端点后 0 调用；重启后配置保持。H — 表单字段说明与填写顺序。
- **依据不足**：**端点配置字段表（必填/可选/校验规则）未成文**，需补 `14` §2 schema；真实私有端点由 `31` D-EXT-02 提供。

### PBC-MDL-03 · F-MDL-03 连通性与能力探测

- **入口与前置**：`PG-MODEL` 端点详情“测试连接”；前置为端点已保存。
- **正常路径**：依次探测 连通性 → 鉴权 → 流式 → 工具调用 → 上下文窗口 → 返回能力矩阵（支持/不支持/未知）→ 结果可保存为端点能力声明。
- **空态 / 加载 / 失败**：探测中逐项显示状态与耗时；全部未知 → 标注“无法确认，将按保守策略运行”。
- **拒绝路径**：鉴权失败 → 停止后续探测并给“更新密钥”；流式不支持 → 标“非流式”，UI 降级为整段返回（`01` §6.4）；工具不支持 → Agent 入口禁用；探测超时 → 单项标“超时”，不阻塞其他项。 **拒因（reason/detail）**：`reason=model, detail=auth_failed`；`reason=model, detail=stream_unsupported|tools_unsupported`；`reason=model, detail=probe_timeout`。
- **可观测**：`model.probe` 结果（各项布尔、耗时、错误码）；审计记录能力变更。
- **验收**：A — 5 项探测各自可独立成功/失败；不支持工具时 Agent 入口禁用（元素断言）；能力声明持久化并在重启后生效。H — 能力矩阵可读性。
- **依据不足**：真实私有端点未到位（`31` D-EXT-02/03），只能用 mock；**能力探测项与判定方法未成文**（`30` §3.10），需补 `14` §3。

### PBC-MDL-04 · F-MDL-04 能力声明与降级

- **入口与前置**：端点详情（能力声明）、任意 AI 入口（降级生效）；前置为端点已声明能力。
- **正常路径**：声明与实测冲突时以保守项生效 → 对应入口禁用或降级并说明（如“该模型不支持工具调用，已禁用 Agent”）→ 用户可切换端点恢复。
- **空态 / 加载 / 失败**：无声明 → 默认保守（仅对话）；声明加载失败 → 按保守处理（fail-closed）。
- **拒绝路径**：声明声称支持但实测失败 → 自动降级并提示一次；用户强行启用不支持能力 → 拒绝并说明；企业策略要求能力下限 → 端点标“不满足策略”，不可设为默认。 **拒因（reason/detail）**：`reason=model, detail=capability_downgraded`；强制不可用能力 → `reason=user, detail=force_unsupported_capability`；策略能力下限 → `reason=system, detail=policy_capability_floor`。
- **可观测**：`model.capability_downgraded`（端点、能力、原因）；`error_code=MODEL_CAPABILITY_UNSUPPORTED`。
- **验收**：A — 6 类降级场景（`01` §6.4 矩阵）各自入口状态正确（表驱动 6 例）；声明冲突时 0 越权调用。H — 降级说明文案清晰度。
- **依据不足**：**“声明 vs 实测”的裁决规则未定义**（`30` §3.10），本文按“取保守”写；需补 `14` §3 裁决表。

### PBC-MDL-05 · F-MDL-06 密钥安全存储与校验

- **入口与前置**：`PG-SETTINGS` 模型分区密钥输入；前置为 R3 权限。
- **正常路径**：密钥输入后不在界面回显（仅显示后 4 位）→ 落系统钥匙串/加密存储 → 可“替换/删除” → 删除前提示“相关端点将不可用”。
- **空态 / 加载 / 失败**：无密钥 → “未配置密钥”；读取安全存储失败 → 提示“无法读取安全存储”，禁止明文回退；校验中显示进度。
- **拒绝路径**：明文写入配置/日志 → 阻断并报警（缺陷）；钥匙串不可用 → 拒绝保存并给替代说明；密钥被检测为已泄露样本 → 拒绝并提示轮换；权限不足 → 拒绝访问（G-11）。 **拒因（reason/detail）**：`reason=system, detail=plaintext_secret_detected`；`reason=system, detail=keychain_unavailable`；`reason=system, detail=key_leak_detected`；`reason=system, detail=permission_denied`。
- **可观测**：密钥操作审计（动作、端点、结果，不含密钥）；日志扫描结果。
- **验收**：A — 全量日志/崩溃报告/导出配置中 0 密钥（正则 + 熵扫描）；删除密钥后端点 0 调用；UI 从未回显完整密钥（快照断言）。H — 密钥管理交互与轮换说明。
- **依据不足**：`30` §3.10 判 R；但**各平台钥匙串实现与失败降级路径**仅 `01` F-MDL-06 原则级，需补 `04` §6.3 或 ADR。

### PBC-MDL-06 · F-MDL-07 失败降级与重试

- **入口与前置**：任意 AI 入口（Chat/Agent/Inline）；前置为端点已启用。
- **正常路径**：请求失败 → 判定错误类别 → 可重试类按退避重试（有上限）→ 仍失败则按 `01` §6.4 矩阵降级（提示重试/切换模型/压缩上下文）→ 用户选择后继续或结束。
- **空态 / 加载 / 失败**：重试中显示“正在重试 (1/2)”且可取消；退避倒计时可见；降级后入口状态同步（如禁止写入）。
- **拒绝路径**：鉴权失败 → 不重试，提示重新配置密钥；限流/超时 → 有限重试后转手动；上下文超限 → 压缩后重试或要求缩小选区；能力不支持工具 → 禁止进入 Agent；公网未授权 → 阻止并说明（G-07）。 **拒因（reason/detail）**：`reason=model, detail=auth_failed|rate_limited|request_timeout`；`reason=budget, detail=context_exceeded`；`reason=model, detail=tools_unsupported`；`reason=system, detail=policy_blocked_public_endpoint`。
- **可观测**：`model.attempt_started`/`model.attempt_ended`（attempt、retry_reason、backoff_ms、result）、`model.retry_decided`、`step.failed`（Agent 场景）、错误码计数（**不得写 `model.call`**）。
- **验收**：A — 鉴权错误 0 自动重试；可重试错误次数 ≤上限且间隔递增（日志断言）；6 类降级场景（`01` §6.4）入口状态正确（表驱动）。H — 降级提示是否可理解且不打扰。
- **依据不足**：**超时/重试/退避具体数值未定**（`30` §3.10 判 M），需补 `14` §4 参数表；降级的用户可见文案未成表。

### PBC-MDL-07 · F-MDL-09 代理、证书与内网 CA

- **入口与前置**：`PG-SETTINGS` 网络分区“证书与代理高级项”；前置为 R3 权限、企业网络可用。
- **正常路径**：导入企业 CA / 客户端证书 → 选择代理（跟随系统/手动）→ 一键测试（钉钉、模型、市场）→ 通过后启用 → UI 标注“内网端点，数据不出企业网络”（`01` G-11）。
- **空态 / 加载 / 失败**：无证书 → “未配置证书（如需 mTLS 请上传）”；加载中显示指纹校验结果；证书过期 → 标红并阻止启用。
- **拒绝路径**：证书链不受信 → 拒绝启用并给“上传企业 CA / 联系管理员”；代理认证失败 → 唯一错误码 + 重试；私钥明文入库 → 拒绝保存；企业策略强制代理 → 手动项只读并展示来源。 **拒因（reason/detail）**：`reason=system, detail=cert_untrusted`；`reason=system, detail=proxy_auth_failed`；`reason=system, detail=plaintext_private_key`；`reason=system, detail=policy_forced_proxy`。
- **可观测**：连通性测试事件（目标、阶段、耗时、结果）；审计记证书指纹变更与代理变更（地址脱敏）。
- **验收**：A — 证书过期端点 0 调用；mTLS 生效后请求携带客户端证书（服务端日志断言）；启用内网端点后 0 请求发往公网（抓包断言）。H — 安全配置页可用性（安全签核）。
- **依据不足**：**CA/mTLS 的字段、存储位置与轮换流程未定义**（`30` §3.10），需补 `14` §2 与 `15` §2.6；与 `PBC-SET-02` 的代理配置边界需裁决（避免两处写入同一配置）。

### PBC-MDL-08 · F-MDL-10 端点策略与项目绑定

- **入口与前置**：`PG-SETTINGS` 模型分区（策略）、项目设置（绑定）；前置为管理员或项目管理者权限。
- **正常路径**：管理员设定允许的端点集合与数据分级 → 项目绑定端点（或继承默认）→ 会话首次调用时校验“项目 → 端点 → 分级”三元组 → 通过后调用。
- **空态 / 加载 / 失败**：未绑定 → 继承用户/项目默认端点并标注“继承默认”；策略加载失败 → 按最严（仅内网端点）处理（fail-closed）。
- **拒绝路径**：机密项目 + 公网端点 + 未授权 → 阻止调用（`01` §6.4）；绑定端点被撤销/禁用 → 阻止并给“选择其他端点”；非管理员修改策略 → 只读（G-11）；策略与用户设置冲突 → 策略优先并说明来源。 **拒因（reason/detail）**：`reason=system, detail=confidential_public_egress_denied`；`reason=system, detail=endpoint_revoked`；`reason=system, detail=permission_denied`；`reason=system, detail=policy_overrides_user`。
- **可观测**：`model.request_started`/`model.request_done` 记录 `data_class` 与端点类型（不记录内容，**不得写 `model.call`**）；审计记绑定变更与拦截事件。
- **验收**：A — 机密+公网未授权场景 0 请求（用例）；策略优先于用户设置（构造用例）；绑定变更重启后生效。H — 策略配置页与继承关系说明。
- **依据不足**：**dataClass 与项目绑定的强制点未定义**（`30` §3.10 判 M），需补 `12` §7.5 或 `18` 分级表；合规口径未定（`18` A-02）。

---

## 13. 插件（PLG-02～05，4 条）

> 页面：`PG-PLUGIN`（详情）、`PG-SETTINGS` 插件分区。共同前置：已登录、市场可达或离线包已就绪（`D-04` 仅 JS/TS）。
> 包生命周期统一按 `01` §6.6：`草稿→已提交→审核中→已通过→已发布→已弃用→已撤销`；客户端只加载“已发布且未撤销”。

### PBC-PLG-01 · F-PLG-02 安装、启用与卸载

- **入口与前置**：`PG-PLUGIN` 详情“安装”、`PG-SETTINGS` 插件列表；前置为包已发布、签名与兼容性校验通过。
- **正常路径**：下载/解压 → 校验签名与哈希 → 权限确认弹窗（列出 `fs/net/child_process` 声明）→ 原子安装 → 扩展宿主加载 → 命令与 UI 生效，无需重启（若需重启则明确提示）。
- **空态 / 加载 / 失败**：无已安装插件 → “尚未安装插件 + 浏览市场”；下载中显示进度与可取消；校验失败 → “签名/哈希校验未通过，已阻止安装”+ 诊断。
- **拒绝路径**：签名无效/哈希不匹配 → 阻断安装；版本不兼容 → 阻断并建议兼容版本；撤销名单命中 → 阻断并通知管理员（`01` §7.4）；未声明权限却访问 `fs/net/child_process` → 运行期阻断并留痕（`D-04`、`30` §3.9）；磁盘不足 → 中止且无残留。 **拒因（reason/detail）**：`reason=system, detail=signature_invalid|hash_mismatch`；`reason=system, detail=version_incompatible`；`reason=system, detail=package_revoked`；`reason=system, detail=undeclared_permission`；`reason=system, detail=disk_full`。
- **可观测**：`plugin.installed`/`plugin.load_failed`、审计（包 ID、版本、结果、签名指纹）；权限拒绝事件含包 ID 与能力名。
- **验收**：A — 签名失败 100% 阻断（用例集）；未声明权限的 `fs/net/child_process` 访问 100% 阻断并留痕（`M0-T07` 用例集）；失败安装后目录无残留（文件系统断言）；卸载后命令从面板消失。H — 权限确认弹窗可理解性（安全签核）。
- **依据不足**：**原子安装/回滚的步骤契约缺失**（`30` §3.9），需补 `17` §5 安装流程；真实市场环境未部署（`31` D-EXT-04），端到端依赖 mock。

### PBC-PLG-02 · F-PLG-03 权限声明与运行时隔离

- **入口与前置**：安装时权限确认、`PG-SETTINGS` 插件权限查看；前置为插件已安装。
- **正常路径**：安装时只授予已声明权限；运行时每次越界调用由能力代理拦截；用户可在设置中撤销某权限，插件对应功能立即失效并提示。
- **空态 / 加载 / 失败**：无权限声明 → 按“无能力”加载并提示；策略加载中插件以最小权限运行；代理不可用 → 拒绝能力调用（fail-closed）。
- **拒绝路径**：越界调用 → 阻断 + 记录（不崩溃宿主）；插件尝试逃逸进程 → 阻断并卸载；企业策略禁止某能力 → 该权限不可授予，插件标“不满足企业策略”；用户撤销后插件重复请求 → 限频并记录。 **拒因（reason/detail）**：`reason=system, detail=capability_escape`；`reason=system, detail=process_escape`；`reason=system, detail=policy_denied_capability`；`reason=system, detail=permission_revoked`。
- **可观测**：能力调用事件（包 ID、能力、结果、拒绝原因）；审计保留 ≥180 天（`01` §6.8）。
- **验收**：A — 越权用例集 100% 阻断（`M0-T07`）；撤销权限后对应调用 0 成功；阻断均有留痕（审计计数）。H — 权限说明文案（合规签核）。
- **依据不足**：`30` §3.9 判 M：**权限模型（能力名、粒度、继承规则）未定义**，需补 `17` §3 权限表；`13`/`17` 未给“权限→UI 文案”映射。

### PBC-PLG-03 · F-PLG-04 签名与来源校验

- **入口与前置**：`PG-PLUGIN`/`PG-MARKET` 详情、`PG-SETTINGS` 安全分区（企业公钥/根证书）；前置为包已下载（在线或离线）。
- **正常路径**：校验签名 → 校验哈希 → 校验发布者信任链 → 校验撤销列表 → 结果在详情页显示“已签名 / 未签名 / 签名无效 / 已撤销”四态之一 → 通过才允许安装。
- **空态 / 加载 / 失败**：校验中显示进度与当前步骤；企业未配置信任根 → 提示“未配置企业根证书，仅信任官方签名”；撤销列表不可达 → 显示“无法确认撤销状态”。
- **拒绝路径**：签名缺失 → **默认不可安装**（仅企业策略白名单可例外，且需显式提示风险）；签名无效/包被篡改 → 100% 拒绝；发布者未知 → 拒绝并展示发布者信息；**撤销列表不可达 → fail-closed 拒绝**（`01` F-PLG-04 验收）；离线包 → 同一规则，不降级。 **拒因（reason/detail）**：`reason=system, detail=signature_missing`；`reason=system, detail=signature_invalid`；`reason=system, detail=unknown_publisher`；`reason=system, detail=revocation_service_unavailable`。
- **可观测**：`plugin.signature_verified`/`plugin.signature_rejected`（**未登记**）；审计记发布者、签名指纹、校验结果、信任根 ID。
- **验收**：A — 篡改包 100% 拒绝（用例）；未签名包 0 安装（默认策略）；撤销检查失败时 0 安装（故障注入）；离线与在线校验结果一致（同一包双通道比对）。H — 四态标识与发布者信息展示。
- **依据不足**：**信任链与撤销列表的数据来源未定义**（`30` §3.9），需补 `17` §6；企业根证书导入入口在 `20` 中未出现。

### PBC-PLG-04 · F-PLG-05 离线安装与离线可用

- **入口与前置**：`PG-SETTINGS` 插件“从文件安装”；前置为持有 `.zip`/签名包、无网络。
- **正常路径**：选择本地包 → 校验签名与信任链（离线信任根）→ 安装 → 离线可用；离线期间不检查更新但保留上次检查结果与时间。
- **空态 / 加载 / 失败**：无离线包 → “请选择已下载的插件包”；校验中显示进度；无信任根 → 拒绝安装并说明“离线环境未配置信任根，请联系管理员”。
- **拒绝路径**：签名无法离线验证 → 拒绝（不提供“忽略签名”开关）；包损坏 → 拒绝并提示重新获取；版本与在线已装版本冲突 → 列出差异并要求确认。 **拒因（reason/detail）**：`reason=system, detail=offline_signature_unverifiable`；`reason=system, detail=package_corrupted`；`reason=system, detail=version_conflict`。
- **可观测**：`plugin.installed`（`source=offline`）、审计含包哈希与信任根 ID。
- **验收**：A — 断网状态下可完成安装并加载（网络隔离用例）；签名缺失 100% 拒绝；离线安装后重启仍可用。H — 离线安装引导文案。
- **依据不足**：**离线信任链（信任根分发与轮换）未定义**（`30` §3.9），需补 `17` §6 或 `16`；仓库内无离线包样例。

---

## 14. Skills（SKL-02～04，3 条）

> 页面：`PG-SKILLS`、`PN-SKILLS`。共同前置：已安装或已内置 Skill、工作区已打开。
> Skill 的执行沙箱整体缺失（`30` §3.9），本组多数条目只能给“骨架 + 待补”。

### PBC-SKL-01 · F-SKL-02 启用、禁用与作用域

- **入口与前置**：`PG-SKILLS` 列表开关、`PG-SETTINGS` 项目级作用域；前置为 Skill 已安装。
- **正常路径**：全局启用 → 可在任意项目调用；项目级启用 → 仅该项目可见；禁用后命令面板中不可见且不注入上下文。
- **空态 / 加载 / 失败**：无 Skill → “暂无技能 + 浏览技能市场”；启用中显示 Loading；启用失败 → 保留原状态并提示原因。
- **拒绝路径**：Skill 依赖未满足（缺少脚本/模型能力）→ 禁用并提示缺失项；企业策略禁止 → 开关锁定并展示来源；同时启用互斥 Skill → 提示冲突并拒绝第二条。 **拒因（reason/detail）**：`reason=system, detail=skill_dependency_unmet`；`reason=system, detail=policy_blocked_skill`；`reason=system, detail=skill_mutex_conflict`。
- **可观测**：`skill.enabled`/`skill.disabled`、审计（Skill ID、作用域、结果）。
- **验收**：A — 禁用后命令面板 0 命中（搜索断言）；项目级启用不影响其他项目（跨项目用例）；重启后作用域保持。H — 列表分组与开关文案。
- **依据不足**：**启用顺序与依赖解析未定义**（`30` §3.9），需补 `17` §4；互斥规则无文档。

### PBC-SKL-02 · F-SKL-03 Skill 包格式与声明

- **入口与前置**：`PG-SKILLS` →“导入 `.trskill`”；前置为包已获得（市场或离线）。
- **正常路径**：解析包最小结构（`skill.yaml`、提示词、可选脚本、资源、签名）→ 逐项校验必填字段（id、版本、描述、触发条件、所需工具、权限、模型能力）→ 全部通过后进入安装与权限确认（`PBC-SKL-01`）。
- **空态 / 加载 / 失败**：包内无 `skill.yaml` → “不是有效的 Skill 包（缺少 skill.yaml）”；解析中显示进度；资源过大 → 拒绝并标注超限项。
- **拒绝路径**：字段缺失/版本非法 → **逐项列错并禁止安装**（`01` F-SKL-03 验收）；脚本逃逸（含二进制或声明外可执行类型）→ 拒绝（`D-04` 仅 JS/TS）；脚本试图绕过能力代理 → 拒绝并审计；签名缺失 → 按 `PBC-PLG-03` 规则处理。 **拒因（reason/detail）**：`reason=user, detail=skill_manifest_invalid`；`reason=system, detail=executable_not_allowed`；`reason=system, detail=capability_proxy_bypass`；`reason=system, detail=signature_missing`。
- **可观测**：`skill.package_validated`（包 ID、版本、校验项、结果）；审计记包哈希与校验结果。
- **验收**：A — 缺任一必填字段的包 0 安装（表驱动 7 字段）；含二进制的包 0 安装；校验结果可审计（记录数 = 导入次数）。H — 逐项错误提示的可读性。
- **依据不足**：**`.trskill` 的完整 schema 与“资源过大”阈值未定义**（`30` §3.9 判 M），需补 `17` §2.1 `skill.yaml` 字段表；触发条件的匹配语义（关键词/正则/模型判定）未定义。

### PBC-SKL-03 · F-SKL-04 沙箱执行与资源限制

- **入口与前置**：Skill 执行时自动生效（用户不可见）；`PG-DIAGNOSTICS` 可查看限制。
- **正常路径**：在受限进程/沙箱内执行 → 限制 CPU/内存/时长/文件写入范围 → 越界调用经能力代理 → 结束后回收进程。
- **空态 / 加载 / 失败**：沙箱不可用 → 拒绝执行（fail-closed）并提示“安全沙箱不可用”；限制展示页无数据 → “暂无执行记录”。
- **拒绝路径**：访问未声明路径/网络 → 阻断并记录；超时/超内存 → 终止并返回 `SKILL_RESOURCE_EXCEEDED`；试图派生进程 → 阻断（`D-04`）；连续越界 3 次 → 自动禁用 Skill 并通知。 **拒因（reason/detail）**：`reason=system, detail=undeclared_path_or_network`；`reason=system, detail=resource_limit_exceeded`；`reason=system, detail=process_spawn_blocked`；连续 3 次 → `reason=loop, detail=violation_limit`。
- **可观测**：`skill.sandbox_violation`（Skill ID、能力、结果）；资源使用峰值入审计（不含内容）。
- **验收**：A — 沙箱不可用时 0 执行；越权用例集 100% 阻断并留痕（沿用 `M0-T07`）；超限任务在阈值内终止（时间断言）。H — 安全评审报告。
- **依据不足**：**沙箱能力整体缺失**（`30` §3.9 判决最为严重），需补完整的 Skill 执行沙箱设计文档；当前无法给出可执行的资源阈值。

---

## 15. 模板（TPL，5 条）

> 页面：`PG-TEMPLATE`、`PG-TEMPLATE-DETAIL`、`PG-TEMPLATE-APPLY`。共同前置：已登录、模板已发布、目标项目已打开且有写权限。

### PBC-TPL-01 · F-TPL-01 浏览、分类与检索

- **入口与前置**：`PG-TEMPLATE`（模板库入口，`view.templates`）；前置为服务端模板服务可达（`D-06`）。
- **正常路径**：按分类/标签浏览 → 搜索 → 卡片展示名称、密级徽标、版本、作者 → 打开详情。
- **空态 / 加载 / 失败**：无模板 → “暂无模板 + 刷新 / 联系管理员”（G-02）；搜索无结果 → “没有匹配模板 + 清除筛选”；加载骨架 5–8 行（`21` §6.9）。
- **拒绝路径**：密级高于当前用户 → 卡片可见但详情入口禁用 + 原因（G-11）；服务不可达 → “模板服务暂不可达，已保留上次缓存” + 重试；企业策略禁用模板库 → 入口隐藏并给管理员入口。 **拒因（reason/detail）**：`reason=system, detail=classification_denied`；`reason=system, detail=template_service_unavailable`；`reason=system, detail=policy_template_disabled`。
- **可观测**：`template.viewed`/`template.searched`（**未登记**）；审计不含模板内容。
- **验收**：A — 密级越权 0 可打开（用例集）；服务不可达时展示缓存且标注时间；分类筛选结果与标签一致（抽样 20 条）。H — 卡片密级徽标与分类信息架构。
- **依据不足**：`30` §3.12 判 R；但**模板服务环境未部署**（`31` D-EXT-04），端到端依赖 mock；`21` §1.7 密级色 await 产品确认。

### PBC-TPL-02 · F-TPL-02 模板详情与预览

- **入口与前置**：`PG-TEMPLATE-DETAIL`；前置为模板已上架且用户通过密级校验（规则见 `PBC-TPL-04`）。
- **正常路径**：展示说明、变量、文件清单、密级、审批状态、版本 → **预览不下载完整包、不写盘** → 显示“应用后将生成的文件/目录” → 敏感字段脱敏后展示。
- **空态 / 加载 / 失败**：无预览 → “该模板未提供预览 + 查看文件清单”；预览加载中骨架；预览失败 → “预览不可用 + 查看文件清单 / 联系管理员”。
- **拒绝路径**：模板含二进制 → 只显示清单与摘要，不渲染二进制；密级不足 → **禁止预览**并给申请路径；模板已下架 → 详情只读且禁止应用；预览过程中权限被撤销 → 立即停止并提示。 **拒因（reason/detail）**：`reason=system, detail=binary_preview_unsupported`；`reason=system, detail=classification_denied`；`reason=system, detail=template_unlisted`；`reason=system, detail=permission_revoked`。
- **可观测**：`template.detail_viewed`/`template.preview_opened`（**未登记**）；审计记模板 ID、版本、结果（不含内容）。
- **验收**：A — 预览期间 0 次写盘（文件系统快照比对）；密级不足时 0 字节正文返回（响应断言）；下架模板应用按钮不存在（元素断言）。H — 预览区信息层级与脱敏可读性。
- **依据不足**：**“敏感字段脱敏”的具体字段清单未定义**（`30` §3.12），需补 `17` §3.1；预览渲染方式（服务端截图/片段文本）未定。

### PBC-TPL-03 · F-TPL-03 应用模板

- **入口与前置**：`PG-TEMPLATE-DETAIL`“应用”、`PG-TEMPLATE-APPLY`；前置为模板可访问、目标项目已打开且有写权限。
- **正常路径**：选择目标（当前项目 / 新建项目）→ 填写变量（必填/类型校验）→ 预览全部将写入的文件清单与冲突 → 冲突项选择“覆盖/跳过/重命名” → 确认后生成 → **生成前创建回退点**（G-06）→ 结果页 + 审计。
- **空态 / 加载 / 失败**：无变量 → 跳过填写直接预览；生成中显示逐文件进度；磁盘不足 → 中止且不部分写入；模板损坏 → 拒绝并提示重新获取。
- **拒绝路径**：必填缺失/格式非法 → 行内报错并禁止下一步（G-04）；路径穿越（`../`）→ 拒绝；**冲突不静默覆盖**（`01` F-TPL-03 验收）；无写权限 → 阻止并说明（G-11）；生成失败 → 全量回滚，提示“无文件被修改”。 **拒因（reason/detail）**：`reason=user, detail=variable_invalid`；`reason=system, detail=path_traversal`（生成前清单发现越界即中止）；`reason=user, detail=conflict_unresolved`；`reason=system, detail=no_write_permission`；生成失败 → `reason=system, detail=generate_failed_rolled_back`。
- **可观测**：`template.applied`/`template.apply_failed`（**未登记**）、`checkpoint.created`、`diff.applied`/`diff.rejected`（**不得写 `apply.started/succeeded/failed`**）；审计记模板 ID/版本、变量字段名（不记值）、文件数、结果。
- **验收**：A — 生成前文件清单 == 实际写入集合（集合比对）；冲突未选择时 0 覆盖（用例）；失败后 0 文件被修改（哈希全等）；生成后 1 次回滚可回到操作前哈希；每个应用 1 条审计。H — 变量表单与冲突选择交互。
- **依据不足**：**变量替换语义（模板语法、默认值、条件块）未定义**（`30` §3.12 判 M），需补 `17` §3.1 `renderEngine` 说明；“新建项目”路径的命名与位置规则未定义。

### PBC-TPL-04 · F-TPL-04 密级与权限控制

- **入口与前置**：`PG-TEMPLATE` 列表与详情；前置为用户身份与密级已知（企业密级体系或自造四级映射）。
- **正常路径**：列表/详情展示密级徽标 → 仅展示用户有权访问的模板 → 无权限时说明申请路径 → 权限变更在**下次请求**生效 → 高密级模板只给“禁止导出/截图”提示（**不承诺 DRM**，`01` F-TPL-04）。
- **空态 / 加载 / 失败**：密级未知 → 按最高密级处理（fail-closed）并提示；权限同步失败 → 使用上次快照并标注“权限状态可能过期”。
- **拒绝路径**：无权限 → 不展示内容（列表不出现、详情不返回正文）；跨部门访问 → 拒绝并给申请路径；离线缓存含无权限内容 → **禁止落盘缓存**（`01` 验收“含缓存与日志”）；权限过期 → 阻止并提示重新登录。 **拒因（reason/detail）**：`reason=system, detail=permission_denied|cross_department_denied`；`reason=system, detail=cache_forbidden`；`reason=system, detail=permission_expired`。
- **可观测**：`template.permission_denied`（模板 ID、要求密级、用户密级）；审计记访问结果与应用动作（高密级必审计）。
- **验收**：A — 无权限模板 0 出现在列表（接口返回断言）；无权限内容 0 出现在缓存与日志（扫描）；权限变更下次请求生效（两次请求断言）。H — 密级徽标与申请路径文案（`D-13`/`D-05` 口径由产品签核）。
- **依据不足**：**“自造四级 + 预留映射”的具体枚举与用户密级来源未定义**（`30` §3.12），需补 `16` §4 或 `17` §3.3；密级体系可能与国企现有体系冲突（`D-13` 已定但字段缺失）。

### PBC-TPL-05 · F-TPL-08 模板使用审计与合规

- **入口与前置**:`PG-AUDIT`（管理员）、`PG-TEMPLATE-DETAIL`（我的使用记录）；前置为已产生应用记录。
- **正常路径**：记录模板 ID、版本、应用人、项目、时间、文件数、结果 → 管理员可筛选导出 → 用户可查看自己记录。
- **空态 / 加载 / 失败**：无记录 → “暂无使用记录”；加载骨架；审计不可达 → 本地缓冲并提示。
- **拒绝路径**：非管理员 → 无权限页 + 申请路径；记录写入失败 → 提示一次但不阻断应用（应用成功优先于审计）；导出含内容 → 禁止，只导出元数据。 **拒因（reason/detail）**：`reason=system, detail=permission_denied`；`reason=system, detail=audit_write_failed`；`reason=system, detail=export_content_denied`。
- **可观测**：审计表字段（上述 8 项）；`audit_log` 与 `template.applied` 可交叉校验。
- **验收**：A — 每次应用必有 1 条审计（应用次数 = 审计条数）；导出不含文件内容/变量值（字段扫描）；重启后记录不丢。H — 审计页筛选与导出格式（合规签核）。
- **依据不足**：`30` §3.12 判 R；但**审计字段清单未成表**，需补 `15` §2.18 模板子表；密级与角色映射依赖外部（`31` D-EXT-04）。

---

## 16. 市场（MKT，2 条：包发现与详情）

> 页面：`PG-MARKET`（插件/Skills/模板统一入口，`view.market`）。共同前置：已登录、市场服务可达或已缓存。

### PBC-MKT-01 · F-PLG-01 插件市场浏览与详情

- **入口与前置**：`PG-MARKET` 插件分区、`PG-HELP` 入口链接；前置为服务可达（否则走缓存）。
- **正常路径**：按分类/评分/更新时间浏览 → 搜索 → 详情展示版本、权限声明、变更说明、签名状态 → “安装”进入 `PBC-PLG-01`。
- **空态 / 加载 / 失败**：无插件 → “暂无插件 + 刷新”；无结果 → “没有匹配插件 + 清除筛选”；服务不可达 → 显示缓存并标注“离线缓存，更新于 X”。
- **拒绝路径**：撤销/弃用包 → 详情只读并标“不可安装”（`01` §6.6、§7.4）；未签名 → 标“未验证来源”并禁止安装（企业策略可强制拒绝）；网络阻断 → 提示企业网络限制与管理员入口。 **拒因（reason/detail）**：`reason=system, detail=package_revoked`；`reason=system, detail=unsigned_package`；`reason=system, detail=network_blocked`。
- **可观测**：`market.browsed`/`plugin.detail_viewed`（**未登记**）；审计不含浏览内容。
- **验收**：A — 撤销包 0 可安装（用例）；未签名包在企业策略下 0 安装；缓存展示带时间戳。H — 市场信息架构（分类/排序）与卡片信息密度。
- **依据不足**：**市场服务端未部署**（`31` D-EXT-04），仅能 mock；`20` 未给市场页字段清单，需补 `20` §4 或 `17` §3。

### PBC-MKT-02 · F-SKL-01 技能市场浏览与详情

- **入口与前置**：`PG-MARKET` Skills 分区；前置为服务可达或缓存可用。
- **正常路径**：浏览/搜索 Skill → 详情展示能力声明、所需权限、依赖、示例 → “安装/启用”进入 `PBC-SKL-01`。
- **空态 / 加载 / 失败**：无 Skill → “暂无技能 + 刷新”；无结果 → “没有匹配技能 + 清除筛选”；服务不可达 → 缓存 + 时间标注。
- **拒绝路径**：权限声明超出企业策略 → 详情可用但安装禁用 + 原因；依赖缺失 → 标“依赖未满足”并列出；撤销包 → 只读。 **拒因（reason/detail）**：`reason=system, detail=policy_capability_denied`；`reason=system, detail=dependency_unmet`；`reason=system, detail=package_revoked`。
- **可观测**：`market.skill_viewed`（**未登记**）；审计不含内容。
- **验收**：A — 依赖缺失 0 启用（用例）；策略冲突 0 安装；缓存时间戳存在。H — 详情字段完整性（产品签核）。
- **依据不足**：`30` §3.9/§3.12 判 M：**Skill 详情的字段 ↔ 市场 API 映射未定义**，需补 `17` §3.1；市场环境未部署。

---

## 17. 设置（SET，3 条）

> 页面：`PG-SETTINGS`（`view.settings`）。共同前置：已登录；部分项需 R3 权限或管理员角色。

### PBC-SET-01 · F-SET-01 设置中心分层与持久化

- **入口与前置**：`PG-SETTINGS`（通用/编辑器/模型/隐私/AI/插件/终端/快捷键/项目）；前置为已登录。
- **正常路径**：分区导航 → 修改项即时生效或标注“需重启/需重建索引” → 保存到用户级或项目级 → 重启后一致。
- **空态 / 加载 / 失败**：某分区无数据 → 显示默认值而非空白；加载中显示骨架；保存失败 → 回滚到旧值 + 错误提示（不显示“已保存”）。
- **拒绝路径**：企业策略锁定的项 → 只读 + 策略来源（G-11）；非法值 → 拒绝保存并保留原值；项目级设置在工作区未打开时 → 只读并提示“先打开项目”。 **拒因（reason/detail）**：`reason=system, detail=policy_locked_setting`；`reason=user, detail=invalid_setting_value`；`reason=system, detail=workspace_not_open`。
- **可观测**：`audit_log` 记 settings 变更（键名、作用域、结果）；不记值中的敏感内容。
- **验收**：A — 每项修改后重启保持一致（抽样 20 键）；策略锁定项 0 修改成功（用例）；保存失败时 UI 状态与磁盘值一致（断言）。H — 分区导航与设置项文案（`A-02` 合规口径需签核）。
- **依据不足**：**settings 键映射表（UI 项 ↔ 存储键）未成文**（`30` §3.11 判 M），需补 `15` §2.10 与 `20` §5。

### PBC-SET-02 · F-SET-02 网络与代理设置

- **入口与前置**：`PG-SETTINGS` 网络分区；前置为 R3 权限（修改系统级代理需确认）。
- **正常路径**：选择“跟随系统 / 手动 / 直连” → 填写代理地址与认证 → 一键测试连通性（钉钉/模型/市场）→ 通过后保存并即时生效。
- **空态 / 加载 / 失败**：未配置 → 默认“跟随系统”；测试中逐目标显示状态；测试失败 → 显示各目标失败原因并允许“仍保存（不推荐）”。
- **拒绝路径**：代理认证失败 → 唯一错误码 + 重试；PAC 脚本不可达 → 回退直连并提示；企业策略强制代理 → 手动项只读并展示来源；非法地址 → 拒绝保存。 **拒因（reason/detail）**：`reason=system, detail=proxy_auth_failed|pac_unreachable`；`reason=system, detail=policy_forced_proxy`；`reason=user, detail=invalid_proxy_address`。
- **可观测**：连通性测试事件（目标、阶段、耗时、结果）；代理变更审计（脱敏地址）。
- **验收**：A — 三类目标各自可测（3 项独立断言）；策略强制时代理项不可改；保存后新请求走代理（抓包断言）。H — 设置项分组与说明。
- **依据不足**：**代理 UI 项 ↔ 存储/运行时映射未定义**（`30` §3.11），需补 `15` §2.10；证书导入入口未在 `20` 出现。

### PBC-SET-03 · F-SET-03 隐私与数据外发总览

- **入口与前置**：`PG-SETTINGS` 隐私分区、首次启动隐私摘要（`01` F-TLM-02）。
- **正常路径**：展示采集范围（允许/禁止字段，`01` §6.5）、可关闭分类开关、“查看将发送的数据”预览 → 修改立即生效。
- **空态 / 加载 / 失败**：无采样数据 → “暂无待发送数据”；预览加载失败 → 提示“无法预览，已暂停上报”（fail-closed）。
- **拒绝路径**：企业策略强制开启 → 开关锁定并标注来源（`01` F-TLM-05）；关闭后仍有上报 → 视为缺陷；预览含路径/代码 → 阻断并报警。 **拒因（reason/detail）**：`reason=system, detail=policy_forced_telemetry`；`reason=system, detail=telemetry_leak_detected`（fail-closed 关闭预览）；`reason=system, detail=preview_failed`。
- **可观测**：`telemetry.disabled`（开关）与 payload 白名单校验；审计记开关变更。
- **验收**：A — 关闭后 0 上报（网络断言）；“查看将发送的数据”不出现路径/代码/提示词（扫描）；策略锁定不可绕过。H — 隐私说明与合规口径（**A-02 未定**，`18` 标口径待确认）。
- **依据不足**：**合规口径未定**（`18` A-02），隐私文案不能定稿；`01` F-TLM-02 只有原则，无逐字段清单。

---

## 18. 终端（TRM，4 条）

> 页面：`PN-TERMINAL`（`Z-B-01`）、终端标签。共同前置：工作区已打开、项目已信任（R2 权限，`01` §6.3）。

### PBC-TRM-01 · F-TRM-01 内置终端

- **入口与前置**：`PN-TERMINAL`（`Z-B-01`）、`Cmd/Ctrl+\``；前置为已信任项目、shell 可执行。
- **正常路径**：新建会话 → **cwd 默认为当前项目根**并显示在提示行 → 输入命令 → 流式输出 → **显示退出码** → 支持清屏、复制、粘贴（**多行粘贴需确认**，`01` F-TRM-01）。
- **空态 / 加载 / 失败**：无终端 → “尚未打开终端 + 新建终端”（G-02）；shell 启动中显示“正在启动 shell”；启动失败 → 显示失败原因与“选择其他 shell”。
- **拒绝路径**：未信任项目 → 终端入口禁用并说明（`PBC-WKS-03`）；shell 不存在 → 提示可用 shell 清单；**shell 异常退出 → 一键重启会话并保留历史**；编码异常 → 提示编码不兼容并允许切换；只读工作区 → 允许执行但禁止写命令（经 `PBC-TRM-03` 拦截）。 **拒因（reason/detail）**：`reason=system, detail=trust_required|shell_not_found|shell_crashed`；`reason=system, detail=encoding_mismatch`；`reason=system, detail=read_only_workspace`。
- **可观测**：`terminal.opened`/`terminal.closed`（**未登记**）；审计记命令耗时与退出码（**不含命令全文**，G-08）。
- **验收**：A — 未信任项目 0 终端创建；shell 崩溃后 1 次点击可重启且历史可见；退出码在每个命令块可见；多行粘贴必确认（用例）。H — 终端配色与字体（随主题，`PBC-EDT-04`）。
- **依据不足**：`15` §7 **缺 `aster.v1.terminal.*` 通道**；多标签/分栏属 P1（F-TRM-05），本文不承诺。

### PBC-TRM-02 · F-TRM-02 Agent 命令审批

- **入口与前置**：Agent 提出命令 → 命令审批卡片（`PG-AGENT` 时间线 + `PN-TERMINAL`）；前置为 R2 策略可判定、cwd 在工作区内。
- **正常路径**：卡片展示**完整命令、cwd、影响范围、风险等级、超时** → 动作集合为**拒绝 / 允许一次 / 本任务内允许（有效期内、可随时撤销）**（R3/删除/危险命令/网络出口变更只给前两项）→ 允许后执行并回显结果与退出码 → 审计归属该任务。
- **空态 / 加载 / 失败**：审批策略加载中禁止执行（**不得先执行后弹窗**）；审批服务不可用 → 按 G-05 拒绝并提示；命令执行中可终止。
- **拒绝路径**：拒绝 → 命令不执行并回显“已拒绝执行”，Agent 收到明确结果（非静默）；**用户编辑命令后必须重新评估风险等级并再次确认**（不得沿用原审批）；危险命令 → 强确认（`PBC-TRM-03`）；企业策略禁止 → 阻止并展示来源；**300s 超时 → 按拒绝**（A-02 已裁决，fail-closed，不自动重试；手动重发产生新 `approvalRequestId`）。 **拒因（reason/detail）**：`approval.decided(decision=denied, reason=timeout|blocked_by_policy|no_answerer)`；用户拒绝 → `reason=user, detail=command_denied`；编辑命令 → `reason=user, detail=command_edited_reapproval`（需重新审批）。
- **可观测**：`tool.approval_required`、`tool.approved`/`tool.denied`、`approval.asked`/`approval.decided`、`tool.started`/`tool.result`（**不得写 `tool.approval_requested/answered` 或 `terminal.command_started/finished`**）；审计记 `risk_level`、`decision`、退出码、耗时、是否被编辑（**不记命令全文**）。
- **验收**：A — 未审批直接执行次数 0（用例 + 事件断言）；编辑后触发二次确认（构造用例）；300s 超时 100% 拒绝（故障注入，A-02）；拒绝后 0 进程创建（进程表断言）；危险命令清单 10 条全覆盖强确认。H — 命令摘要是否足以支撑判断（安全签核）。
- **依据不足**：审批超时已按 **A-02（2026-11-03）** 固定 300s；**“本任务”范围内允许的撤销方式未定义**；危险命令清单未成文（需补 `12` §7.3 附录）。

### PBC-TRM-03 · F-TRM-03 危险命令拦截与豁免

- **入口与前置**：终端内任意命令、`PG-SETTINGS` 安全分区（豁免管理，管理员）。
- **正常路径**：命中内置 denylist → 阻断并解释命中规则 → 提供“只读替代方案” → 管理员可配置有限的允许例外（有审计）。
- **空态 / 加载 / 失败**：denylist 加载失败 → 按最严（全部需审批）运行（fail-closed）；无自定义豁免 → 使用内置清单。
- **拒绝路径**：用户无法自行豁免（仅管理员）；豁免命中但命令含更高风险变体（如管道、子 shell、`tee`）→ 仍按高危拦截；拦截后用户重复尝试 → 限频并记录。 **拒因（reason/detail）**：`reason=system, detail=denylist_blocked|denylist_variant_blocked`；`reason=loop, detail=repeat_attempt_limit`；豁免安全场景 → 仅 `reason=user, detail=override_confirmed`。
- **可观测**：`terminal.blocked`（规则 ID、命令哈希、结果）；审计含规则 ID 与操作人。
- **验收**：A — denylist 用例集 100% 拦截（含管道/子 shell 变体）；denylist 加载失败时 0 免审批执行；豁免变更可审计。H — 拦截说明是否给出可用替代。
- **依据不足**：**denylist 维护方与更新机制、误伤例外流程未定义**（`30` §3.14 判 M），需补 `12` §7.3 与 `16` 安全附录。

### PBC-TRM-04 · F-TRM-04 输出引用到 Chat/Agent

- **入口与前置**：`PN-TERMINAL` 选中输出 → 右键“加入对话 / 附加到任务”；前置为存在可选中输出、会话或任务已打开。
- **正常路径**：选中片段 → 预览将发送的片段（**去 ANSI、保留退出码**）→ 作为引用 chip 进入 composer → 发送时以“终端输出”引用类型进入上下文。
- **空态 / 加载 / 失败**：未选中 → 菜单项禁用并提示“请先选中输出”（G-04）；无打开的会话/任务 → 提供“新建会话”或“附加到当前任务”的替代路径。
- **拒绝路径**：输出含密钥/令牌 → 展示时打码并提示“内容含敏感信息，已脱敏”；**超上限 → 保留头尾并标注“已截断”**（阈值未定）；二进制/乱码输出 → 拒绝引用并说明；未信任项目 → 禁止附加到任务（`PBC-WKS-03`）。 **拒因（reason/detail）**：`reason=system, detail=secret_redacted`（脱敏非拒绝）；`reason=system, detail=output_truncated`；`reason=system, detail=binary_output_denied`；`reason=system, detail=trust_required`。
- **可观测**：`terminal.output_attached`（**未登记**）；审计记引用字符数、截断与否（**不记内容**）。
- **验收**：A — ANSI 转义 0 残留（文本比对）；敏感样例 100% 打码；截断必带标注；引用后消息元数据含引用类型与长度。H — 引用片段选择交互。
- **依据不足**：**截断阈值与脱敏规则未定义**（`30` §3.14），需补 `12` §7.3 或 `16` 脱敏表；输出引用在 `14` 上下文条目 schema 中无对应类型。

---

## 19. 预览（PRV，2 条）

> 页面：`PN-PREVIEW`（`Z-B-02`，本地服务预览）。共同前置：工作区已打开、项目已配置可启动命令（或用户手动指定）。

### PBC-PRV-01 · F-PRV-01 本地服务预览

- **入口与前置**：活动栏预览图标 / 命令 `preview.start`；前置为存在启动命令配置、端口可用。
- **正常路径**：选择启动命令 → 分配本地端口 → 启动进程 → 预览面板加载页面 + 显示 URL、端口、启动日志；停止后进程被回收、端口释放。
- **空态 / 加载 / 失败**：未配置命令 → “尚未配置启动命令 + 配置 / 选择已有脚本”（G-02）；启动中显示阶段与日志；“服务未响应”时显示“检查启动日志 / 更换端口”。
- **拒绝路径**：端口被占用 → 自动改用备用端口并提示；进程启动失败 → 展示退出码与日志末 20 行；“先点预览后配置” → 引导到配置页而非静默失败；非 Web 项目 → 提示不支持并给终端入口。 **拒因（reason/detail）**：`reason=system, detail=port_in_use|process_start_failed`；`reason=user, detail=no_start_command`；`reason=system, detail=not_web_project`。
- **可观测**：`preview.started`/`preview.stopped`（**未登记**）；审计记命令 ID、端口、结果（不含命令全文，G-08）。
- **验收**：A — 停止后 0 残留进程（进程表断言）；端口释放可复用；启动失败必展示退出码。H — 预览面板布局（`34` 标缺口-S：预览规格未核验）。
- **依据不足**：**预览进程生命周期（端口分配、进程回收、超时）无契约**（`30` §3.13 判 M），需补 `20` §3 或 `12` §9；`34` GAP-S 明确预览规格缺参考。

### PBC-PRV-02 · F-PRV-02 预览安全隔离

- **入口与前置**：所有预览页面自动应用；`PG-SETTINGS` 安全分区可查看策略。
- **正常路径**：只允许访问 `127.0.0.1` 与指定端口 → 拦截跳转外链 → 应用 CSP → 禁止 `file://` 与任意端口探测；外链请求以提示条呈现并要求用户显式打开外部浏览器。
- **空态 / 加载 / 失败**：策略未加载 → 默认最严且不加载页面（fail-closed）；无拦截记录 → “暂无拦截”。
- **拒绝路径**：页面尝试访问非白名单域名 → 阻断并计数（不弹窗刷屏）；尝试打开本地文件 → 阻断；企业策略禁止预览 → 面板整体禁用并说明来源。 **拒因（reason/detail）**：`reason=system, detail=non_whitelisted_domain`；`reason=system, detail=file_protocol_blocked`；`reason=system, detail=policy_preview_disabled`。
- **可观测**：`preview.blocked`（类型：外链/协议/端口）；计数入诊断。
- **验收**：A — 非白名单请求 100% 阻断（用例集含 `<img>`/`fetch`/`window.open`）；CSP 头存在（响应断言）；策略未加载时 0 页面渲染。H — 安全评审（外链提示条可用性）。
- **依据不足**：**CSP 与网络隔离策略未成文**（`30` §3.13 判 M），需补 `16` §5 或 `12` §9。

---

## 20. MCP（4 条）

> 页面：`PG-MCP`、`PG-SETTINGS` MCP 分区。共同前置：已登录、项目已信任（外部进程属 R2/R3）。
> MCP 客户端协议无独立文档，配置字段与风险映射均缺失。

### PBC-MCP-01 · F-MCP-01 添加本地 MCP 服务

- **入口与前置**：`PG-SETTINGS` MCP 分区“添加服务”；前置为 R2 权限、已知服务命令/参数。
- **正常路径**：填写名称、命令、参数、环境变量、工作目录 → 保存 → 启动并连接 → 成功后列出工具；失败可编辑重试。
- **空态 / 加载 / 失败**：无服务 → “尚未添加 MCP 服务 + 添加服务”（G-02）；连接中显示阶段；启动失败 → 展示 stderr 摘要与退出码。
- **拒绝路径**：命令含禁止路径/危险命令 → 拒绝保存（命中 denylist，`PBC-TRM-03`）；工作目录越界 → 拒绝；重复名称 → 拒绝；环境变量含明文密钥 → 提示改用密钥引用，拒绝明文保存。 **拒因（reason/detail）**：`reason=system, detail=denylisted_command|workdir_outside_workspace`；`reason=user, detail=duplicate_server_name`；`reason=system, detail=plaintext_secret_env`。
- **可观测**：`mcp.server.added`/`mcp.connection_failed`（**未登记**）；审计记命令哈希、结果。
- **验收**：A — 越界目录/denylist 命令 0 保存（用例）；失败连接必显示退出码；保存后重启仍存在。H — 配置表单可用性（参数格式是否可理解）。
- **依据不足**：**MCP 配置字段表与命令安全边界未定义**（`30` §3.9 判 M），需补 `17` §7；仓库无 MCP 服务样例。

### PBC-MCP-02 · F-MCP-02 连接与工具发现

- **入口与前置**：服务已添加；前置为服务进程可启动。
- **正常路径**：连接 → `tools/list` 发现工具 → 展示工具名、描述、参数 schema → 用户可禁用单个工具 → 发现结果缓存。
- **空态 / 加载 / 失败**：服务无工具 → “该服务未提供工具 + 查看日志”；发现中显示骨架；发现超时 → 标“部分工具可用”并给重连。
- **拒绝路径**：工具名冲突（与内置同名）→ 加前缀或禁用外来工具，不静默覆盖；schema 非法 → 该工具不可用；服务返回超预期方法 → 忽略并记录。 **拒因（reason/detail）**：`reason=system, detail=tool_name_conflict|invalid_tool_schema`；`reason=system, detail=unexpected_protocol_method`。
- **可观测**：`mcp.tools_discovered`（服务 ID、工具数、耗时）；审计不含参数内容。
- **验收**：A — 外部工具不可与内置同名覆盖（命名断言）；schema 非法工具 0 可调用；发现结果持久化。H — 工具列表可读性。
- **依据不足**：**MCP 客户端协议（握手、版本协商、错误语义）缺失**（`30` §3.9 判 M），需补 `17` §7.2。

### PBC-MCP-03 · F-MCP-03 工具调用审批与结果展示

- **入口与前置**：Chat/Agent 调用外部工具时；前置为服务已连接、工具已启用。
- **正常路径**：调用前按风险等级审批（R2/R3）→ 执行 → 结果以结构化卡片展示 → Agent 场景结果回填上下文。
- **空态 / 加载 / 失败**：无返回 → “工具未返回内容 + 查看日志”；执行中可取消；超时 → 标失败并保留已返回部分。
- **拒绝路径**：审批拒绝 → 不执行并说明（G-05）；工具返回超长输出 → 截断并标注（阈值未定）；返回值含疑似注入指令 → 标记“外部内容，需人工确认”并不自动执行后续工具（`12` 提示注入防护）。 **拒因（reason/detail）**：`approval.decided(decision=denied, reason=blocked_by_policy|timeout|no_answerer)`；`reason=system, detail=prompt_injection_suspected`；输出超限 → `reason=system, detail=output_truncated`。
- **可观测**：`tool.approval_required`、`tool.approved`/`tool.denied`、`approval.asked`/`approval.decided`、`mcp.tool_called`（服务、工具、耗时、结果，后者**未登记**，需补）；**不得写 `tool.approval_requested/answered`**。
- **验收**：A — 未审批 0 执行；超长输出截断有标注；注入样例不触发自动后续调用（用例）。H — 外部内容标识是否醒目（安全签核）。
- **依据不足**：**外部工具风险等级映射未定义**（`30` §3.9），需补 `17` §7.3 风险表；提示注入防护在 `12` 只有原则。

### PBC-MCP-04 · F-MCP-04 失败、超时与重连

- **入口与前置**：服务运行中；`PG-MCP` 服务状态区。
- **正常路径**：异常退出 → 标“已断开”并可手动重连 → 重连成功后工具恢复；连续失败按退避重试并展示下次重试时间。
- **空态 / 加载 / 失败**：无失败记录 → “运行正常”；重连中显示进度；重连失败 → 展示原因与“查看日志 / 移除服务”。
- **拒绝路径**：崩溃循环（固定窗口内多次退出）→ 自动停止重连并标“已禁用”，需人工介入；服务持续超时 → 该工具调用直接失败，不阻塞会话；日志超上限 → 轮转并标注。 **拒因（reason/detail）**：`reason=loop, detail=crash_loop`；`reason=system, detail=service_timeout`；`reason=system, detail=log_rotated`。
- **可观测**：`mcp.disconnected`/`mcp.reconnected`（**未登记**）；重连次数与退避入诊断。
- **验收**：A — 崩溃循环后停止重连（事件计数上限）；服务断开时 Chat 不阻塞（响应时间断言）；重连后工具可用。H — 状态与错误说明可读性。
- **依据不足**：**退避与熔断参数未定义**（`30` §3.9 判 M），需补 `17` §7.4；`12` 未含 MCP 生命周期。

---

## 21. 通知（NTF，1 条）

### PBC-NTF-01 · F-NTF-01 任务完成与失败通知

- **入口与前置**：`PG-AGENT`（任务完成/失败触发）、系统通知中心、应用内消息区；前置为通知权限状态已知。
- **正常路径**：任务结束 → 应用内标红/置顶提示 + 系统通知（若授权）→ 点击通知跳转到任务结果页 → 通知与结果页状态一致。
- **空态 / 加载 / 失败**：无通知 → 消息区显示“暂无新消息”；权限未授予 → 应用内提示 + “开启系统通知”引导；投递失败 → 应用内兜底，不静默丢弃。
- **拒绝路径**：免打扰时段（P1 规则）→ 仅应用内提示；重复完成事件 → 去重（同一任务只 1 条）；通知权限被系统拒绝 → 提示一次且不反复打扰。 **拒因（reason/detail）**：`reason=user, detail=dnd_window`（免打扰抑制）；`reason=system, detail=duplicate_suppressed`；`reason=system, detail=notification_permission_denied`。
- **可观测**：`notification.sent`/`notification.clicked`（**未登记**）；审计不含消息正文。
- **验收**：A — 后台任务完成 30s 内出现提示（`01` 阈值）；同一任务 0 重复通知（计数）；点击跳转目标正确（路由断言）。H — 通知文案与免打扰体验（`34` 标缺口-M：需人工签核）。
- **依据不足**：**通知投递/去重/免打扰的契约未成文**（`30` §3.16 判 M），需补 `20` §4 与 `22` §5；系统通知在 macOS/Windows 的权限模型未列。

---

## 22. 帮助与关于（HLP，2 条）

### PBC-HLP-01 · F-HLP-01 版本检查与更新

- **入口与前置**：`PG-HELP` “检查更新”、启动后静默检查；前置为更新源可达（内网制品仓或离线包）。
- **正常路径**：检查 → 有新版则展示版本号与说明 → 下载（校验签名/哈希）→ 提示重启安装或静默安装 → 安装后版本号更新。
- **空态 / 加载 / 失败**：已是最新 → “当前为最新版本（vX）”；检查中显示 Loading 与最后检查时间；下载失败 → 保留旧版本并提示重试。
- **拒绝路径**：更新源不可达 → 提示“无法连接更新服务，请联系管理员”，不提供第三方下载；签名校验失败 → 阻断；企业策略禁止自动更新 → 仅提示手动更新并要求管理员；降级版本 → 需显式确认。 **拒因（reason/detail）**：`reason=system, detail=update_source_unreachable|signature_invalid`；`reason=system, detail=policy_auto_update_disabled`；`reason=user, detail=downgrade_confirmed`。
- **可观测**：`update.checked`/`update.failed`（**未登记**）；审计记版本变化与结果。
- **验收**：A — 签名失败 100% 阻断（用例）；检查失败不阻塞启动；版本号与实际构建一致（`01` F-HLP-04 同源）。H — 更新提示文案。
- **依据不足**：**更新服务/内网制品仓未到位**（`31` D-EXT-05 类外部依赖），需确认环境；离线更新包分发方式未定义。

### PBC-HLP-02 · F-HLP-04 关于、许可证与开源声明

- **入口与前置**：`PG-HELP` → 关于；前置为无（可离线）。
- **正常路径**：展示版本、构建号、作者/企业信息、许可证、开源组件清单与 attribution；版本号可一键复制；声明可搜索。
- **空态 / 加载 / 失败**：无第三方组件 → 显示“本产品未分发第三方开源组件”（不得留空白）；加载失败 → 提示“声明文件缺失”并给诊断（属缺陷，需修复）。
- **拒绝路径**：许可证文件缺失 → 明示缺失项（不静默）；版本不匹配（关于页与构建号不一致）→ 视为缺陷并记录；商标声明缺失 → 阻断发布（`M0-T10` 法务门禁）。 **拒因（reason/detail）**：`reason=system, detail=license_file_missing`；`reason=system, detail=version_mismatch`；发布阻断 → `reason=system, detail=trademark_notice_missing`。
- **可观测**：无用户行为事件；构建期产物：SBOM 与许可证清单（`M0-T04`）。
- **验收**：A — 关于页版本号 == 构建产物版本（脚本断言）；开源声明覆盖 SBOM 中 100% 分发组件（集合比对）；离线可查看（断网用例）。H — 许可证文本完整性与商标声明（法务签核）。
- **依据不足**：**许可证清单生成链路未落地**（`30` §3.16 判 M、`M0-T04` SBOM 待建），需补构建脚本与法务清单。

---

## 23. 遥测（TLM，3 条）

> 无独立页面（`PG-SETTINGS` 隐私分区可见）。共同前置：遥测开关状态可读；企业策略优先于用户设置。

### PBC-TLM-01 · F-TLM-01 事件模型与命名规范

- **入口与前置**：开发侧统一 SDK；验收侧事件字典页（内部）；前置为 SDK 已接入。
- **正常路径**：事件名 `域.对象.动作`（如 `task.state_changed`）→ 属性白名单校验 → 通过后入队 → 每条事件带 version、platform、client_version、匿名 ID。
- **空态 / 加载 / 失败**：字典无该事件 → 上报被拒并记录（开发期暴露）；属性缺失 → 必填缺失则丢弃并计数；SDK 初始化失败 → 降级为本地计数，不阻断功能。
- **拒绝路径**：自由文本属性（含代码/路径/提示词）→ 拒绝并告警（G-08）；事件名重复定义 → 构建期失败；版本漂移（客户端事件版本与服务端字典不一致）→ 服务端丢弃并计数。 **拒因（reason/detail）**：`reason=system, detail=free_text_attribute_rejected|duplicate_event_name`；`reason=system, detail=event_schema_drift`。
- **可观测**：事件字典与代码一致性检查（CI）；丢弃计数。
- **验收**：A — 所有 P0 关键动作均有对应事件（对照 §12 映射逐条）；payload 100% 通过白名单校验（用例）；事件名在 CI 中唯一（扫描）。H — 事件字典评审（产品+研发）。
- **依据不足**：**事件字典未给全量**（`02` TLM-01 只给原则），需补 `19`/`22` §8 完整字典；本文多条标注“未登记”即为该缺口的具体表现。

### PBC-TLM-02 · F-TLM-02 默认隐私策略

- **入口与前置**：首次启动隐私摘要；`PG-SETTINGS` 隐私分区。
- **正常路径**：默认最小采集（仅计数/耗时/错误码/能力标签）→ 首次启动展示摘要并可“查看将发送的数据”→ 用户可关闭分类。
- **空态 / 加载 / 失败**：无待发送数据 → “暂无”；预览失败 → 暂停上报（fail-closed）；摘要加载失败 → 不发送任何遥测直到恢复。
- **拒绝路径**：payload 出现代码/路径/提示词/终端输出 → 阻断并告警（自动化测试门禁）；第三方 SDK 二次上报 → 禁止，SDK 清单需可审计；企业策略强制 → 用户开关锁定。 **拒因（reason/detail）**：`reason=system, detail=payload_violation`；`reason=system, detail=third_party_sdk_forbidden`；`reason=system, detail=policy_forced_telemetry`。
- **可观测**：payload 扫描结果；`telemetry.disabled`；违规计数应为 0。
- **验收**：A — payload 扫描 0 代码/0 路径/0 提示词（自动化用例，`01` 验收）；第三方 SDK 清单完整（清单比对）。H — 隐私摘要与合规口径（`18` A-02 未定，暂不可签核）。
- **依据不足**：**合规口径未定**（`18` A-02、`30` §3.17），需产品+法务定稿；逐字段清单未成表。

### PBC-TLM-03 · F-TLM-05 埋点开关与采样

- **入口与前置**：`PG-SETTINGS` 隐私分区总开关/分类开关；企业策略下发。
- **正常路径**：关闭 → 立即停止上报并清空队列 → 状态显示“已关闭（原因：用户/策略）”；高流量事件按采样率上报并在界面展示采样率。
- **空态 / 加载 / 失败**：策略加载失败 → 按“关闭上报”处理（fail-closed）；开关状态同步失败 → 以本地值为准并标注“未同步”。
- **拒绝路径**：企业策略强制开启 → 用户开关只读并展示来源；策略冲突（用户关、企业开）→ 企业优先并明确提示；关闭后仍有上报 → 视为缺陷；采样率变更 → 必须审计。 **拒因（reason/detail）**：`reason=system, detail=policy_forced_enable`；`reason=system, detail=policy_conflict_enterprise_wins`；`reason=system, detail=telemetry_leak_detected`。
- **可观测**：`telemetry.disabled`、`telemetry.sampling_changed`（审计）；关闭后上报计数 = 0。
- **验收**：A — 关闭后 0 上报（网络断言）；策略状态在 UI 可见（元素断言）；采样率变更必有审计（计数）。H — 开关文案与策略说明。
- **依据不足**：**采样率默认值与上限未定**（`30` §3.17），需补 `19` 采样表；企业策略下发通道未定义。

---

## 24. P0 需求 ↔ 契约条目映射表（80 条全量）

> 依据列：`R` = `30` 判“可开工”；`M` = `30` 判“需补文档”（本文只能写骨架契约）；`缺` = 协议整体缺失（需新增文档）。数值为本文判定，与原表一致处不另行标注。

| 契约 ID | F 编号 | 需求名称 | 依据 | 主要缺口 |
|---|---|---|---|---|
| PBC-ACC-01 | F-ACC-01 | 钉钉扫码登录 | M | 真实租户 DEFERRED；错误码映射表 |
| PBC-ACC-02 | F-ACC-03 | 组织身份与角色映射 | 缺 | 角色→写操作权限映射表 |
| PBC-ACC-03 | F-ACC-04 | 会话保持与刷新 | R | 令牌类型未定 |
| PBC-ACC-04 | F-ACC-05 | 登录异常与网络降级 | 缺 | 16 错误码→UI 动作表 |
| PBC-ACC-05 | F-ACC-08 | 登录与身份审计 | R | 审计字段子表 |
| PBC-WKS-01 | F-WKS-01 | 工作台首页 | R | 入口事件未登记 |
| PBC-WKS-02 | F-WKS-02 | 打开本地项目 | R | 工作区 IPC/事件未登记 |
| PBC-WKS-03 | F-WKS-03 | 项目信任与安全提示 | 缺 | 信任等级枚举 |
| PBC-WKS-04 | F-WKS-06 | 项目设置与忽略规则 | R | 忽略规则语法与优先级 |
| PBC-SRCH-01 | F-WKS-05 | 全局搜索 | M | 搜索 IPC、排序/高亮 |
| PBC-EDT-01 | F-WKS-04 | 文件树与文件操作 | M | fs IPC 通道 |
| PBC-EDT-02 | F-HKY-01 | 默认快捷键方案 | R | 全量键位实测清单 |
| PBC-EDT-03 | F-HKY-02 | 命令面板 | M | 命令注册表清单 |
| PBC-EDT-04 | F-THM-01 | 明暗主题 | R | 视觉采集工具缺失 |
| PBC-CHAT-01 | F-CHAT-01 | 新建会话与模型选择 | M | chat IPC；输入→流式时序 |
| PBC-CHAT-02 | F-CHAT-02 | 上下文引用 | M | @ 解析与展开规则 |
| PBC-CHAT-03 | F-CHAT-03 | 流式输出与停止 | M | 流式事件→IPC 映射 |
| PBC-CHAT-04 | F-CHAT-04 | 代码块应用与写入 | M | diff IPC；三栏视图 |
| PBC-CHAT-05 | F-CHAT-05 | 会话列表与管理 | M | 删除语义（硬删/软删） |
| PBC-CHAT-06 | F-CHAT-06 | 错误与重试 | 缺 | 10 类错误→文案/动作表 |
| PBC-CHAT-07 | F-CHAT-07 | 上下文预算与压缩 | M | 压缩后可见字段 |
| PBC-AGT-01 | F-AGT-01 | 任务创建与模式选择 | M | 预算口径未定；`37` 已提供 W 六状态，但形态切换转场未逐项 |
| PBC-AGT-02 | F-AGT-02 | 计划生成与确认 | M | 计划 schema |
| PBC-AGT-03 | F-AGT-03 | 工具调用展示与审批 | 缺 | 工具风险等级映射；超时口径 |
| PBC-AGT-04 | F-AGT-04 | 文件修改提案与 diff | M | diff IPC；三栏视图 |
| PBC-AGT-05 | F-AGT-05 | 逐块接受/拒绝/部分应用 | M | hunk 边界算法 |
| PBC-AGT-06 | F-AGT-06 | 回退点与恢复 | M | 保留策略冲突（10 vs 50/30 天） |
| PBC-AGT-07 | F-AGT-07 | 终端命令审批与执行 | 缺 | 超时口径；输出上限 |
| PBC-AGT-08 | F-AGT-08 | 任务取消、暂停与恢复 | M | 安全点定义；状态映射 |
| PBC-AGT-09 | F-AGT-09 | 失败接管与重试 | 缺 | 接管权限边界；重试上限 |
| PBC-INL-01 | F-INL-01 | 选区行内指令 | 缺 | 行内协议整体缺失 |
| PBC-INL-02 | F-INL-02 | 预览、应用与拒绝 | 缺 | 同上；撤销栈与回退点关系 |
| PBC-INL-03 | F-INL-04 | 空选区与不支持场景 | 缺 | 不支持场景清单 |
| PBC-CMP-01 | F-CMP-01 | 行内补全触发 | 缺 | 补全服务协议 |
| PBC-CMP-02 | F-CMP-02 | 接受、拒绝与部分接受 | 缺 | 候选对象结构 |
| PBC-CMP-03 | F-CMP-03 | 延迟与取消 | 缺 | 补全请求/取消协议 |
| PBC-CMP-04 | F-CMP-04 | 隐私与发送范围 | 缺 | dataClass 白名单 |
| PBC-RUL-01 | F-RUL-01 | 项目规则加载 | R | 规则文件 schema |
| PBC-RUL-02 | F-RUL-03 | 规则优先级 | 缺 | 优先级数值表 |
| PBC-MDL-01 | F-MDL-01 | DeepSeek 官方 API 配置 | M | 端点/Key 未到位；错误码映射 |
| PBC-MDL-02 | F-MDL-02 | OpenAI 兼容私有化配置 | M | 端点字段表 |
| PBC-MDL-03 | F-MDL-03 | 连通性测试与能力探测 | M | 探测项与判定方法 |
| PBC-MDL-04 | F-MDL-04 | 模型能力声明 | 缺 | 声明 vs 实测裁决 |
| PBC-MDL-05 | F-MDL-06 | 密钥安全存储 | R | 钥匙串降级路径 |
| PBC-MDL-06 | F-MDL-07 | 失败降级与重试 | M | 超时/退避数值 |
| PBC-MDL-07 | F-MDL-09 | 代理、证书与内网 CA | M | CA/mTLS 字段与轮换 |
| PBC-MDL-08 | F-MDL-10 | 端点策略与项目绑定 | M | dataClass 强制点 |
| PBC-PLG-01 | F-PLG-02 | 安装、卸载与启停 | M | 原子安装/回滚步骤 |
| PBC-PLG-02 | F-PLG-03 | 权限声明与安装确认 | M | 权限模型与粒度 |
| PBC-PLG-03 | F-PLG-04 | 签名与来源校验 | 缺 | 信任链与撤销列表来源 |
| PBC-PLG-04 | F-PLG-05 | 离线包导入 | 缺 | 离线信任根分发/轮换 |
| PBC-SKL-01 | F-SKL-02 | 安装、启用与禁用 | M | 启用顺序与依赖 |
| PBC-SKL-02 | F-SKL-03 | Skill 包格式与声明 | M | `.trskill` schema |
| PBC-SKL-03 | F-SKL-04 | 执行与权限沙箱 | 缺 | 沙箱设计整体缺失 |
| PBC-TPL-01 | F-TPL-01 | 模板分类与搜索 | R | 服务端未部署 |
| PBC-TPL-02 | F-TPL-02 | 模板详情与预览 | 缺 | 脱敏字段清单；渲染方式 |
| PBC-TPL-03 | F-TPL-03 | 应用模板 | M | 变量替换语义 |
| PBC-TPL-04 | F-TPL-04 | 密级与权限控制 | 缺 | 密级枚举与用户密级来源 |
| PBC-TPL-05 | F-TPL-08 | 模板使用审计 | R | 审计字段表 |
| PBC-MKT-01 | F-PLG-01 | 插件市场浏览与详情 | 缺 | 市场未部署；字段清单 |
| PBC-MKT-02 | F-SKL-01 | 技能市场浏览与详情 | 缺 | 详情字段↔API 映射 |
| PBC-SET-01 | F-SET-01 | 设置中心结构 | M | settings 键映射表 |
| PBC-SET-02 | F-SET-02 | 模型与网络设置 | M | 代理 UI↔存储映射 |
| PBC-SET-03 | F-SET-03 | 隐私与遥测设置 | 缺 | 合规口径（`18` A-02） |
| PBC-TRM-01 | F-TRM-01 | 内置终端 | M | terminal IPC |
| PBC-TRM-02 | F-TRM-02 | Agent 命令审批 | 缺 | 超时口径；撤销方式 |
| PBC-TRM-03 | F-TRM-03 | 危险命令拦截 | M | denylist 维护机制 |
| PBC-TRM-04 | F-TRM-04 | 输出引用到 Chat/Agent | M | 截断/脱敏规则 |
| PBC-PRV-01 | F-PRV-01 | 本地服务预览 | M | 进程生命周期契约 |
| PBC-PRV-02 | F-PRV-02 | 预览安全隔离 | M | CSP/网络隔离策略 |
| PBC-MCP-01 | F-MCP-01 | 添加本地 MCP 服务 | M | 配置字段表 |
| PBC-MCP-02 | F-MCP-02 | 连接与工具发现 | 缺 | MCP 客户端协议 |
| PBC-MCP-03 | F-MCP-03 | 工具调用审批与结果 | 缺 | 外部工具风险映射 |
| PBC-MCP-04 | F-MCP-04 | 失败、超时与重连 | M | 退避/熔断参数 |
| PBC-NTF-01 | F-NTF-01 | 任务完成与失败通知 | M | 投递/去重/免打扰 |
| PBC-HLP-01 | F-HLP-01 | 版本检查与更新 | 缺 | 更新服务/制品仓 |
| PBC-HLP-02 | F-HLP-04 | 关于与开源许可 | M | 许可证清单生成 |
| PBC-TLM-01 | F-TLM-01 | 事件模型与命名规范 | 缺 | 事件字典全量 |
| PBC-TLM-02 | F-TLM-02 | 默认隐私策略 | 缺 | 合规口径；逐字段清单 |
| PBC-TLM-03 | F-TLM-05 | 埋点开关与采样 | 缺 | 采样默认值；策略通道 |

---

## 25. 汇总、缺口聚合与评审清单

### 25.1 覆盖结论

- **P0 需求 80 条，契约条目 80 条，一一对应，无遗漏、无重复**（映射见 §24；按 F 编号统计为 80/80）。
- **未覆盖 0 条**：不存在“完全无法写契约”的需求。但按 §24 依据列：`R` 11 条、`M` 38 条、`缺` 31 条。**`缺` 的 31 条只能写骨架契约**（正常路径、拒绝原则与验收判据可写；状态与事件名无法断言）。
- 每条均给出空态/加载/失败三态与拒绝路径；**80 条拒绝路径均含 `reason`/`detail` 二元组**（§1.5），其中 13 条工作模式条目额外标注 `37` 六状态投影。
- 工作模式口径已从此前的“`37` 缺位、以 `20`/`22` 替代”更新为“`37` 已存在（v0.2）、六状态 `W-*` 为唯一界面投影口径”；条目 ID 未变（A-05）。

### 25.2 最常缺的依据文档（按出现频次）

| 排名 | 缺什么 | 影响条目数（约） | 具体表现 |
|---|---|---:|---|
| 1 | `spec/15` §7 IPC 通道契约 | 14+ | chat/diff/fs/terminal/search/completion/inline 七类通道未登记，事件名只能写“未登记” |
| 2 | `spec/17`（插件/Skill/模板/MCP 包与协议） | 10+ | 权限模型、包 schema、安装回滚、信任链、MCP 客户端协议 |
| 3 | `spec/13` 工具定义 | 5 | 工具风险等级（R0–R3）映射缺失，审批契约无法完全自动判定 |
| 4 | `spec/14` 模型网关 | 6 | 端点字段表、探测项、超时/退避数值、dataClass |
| 5 | `spec/19` 指标与事件字典 | 8 | 事件字典、采样默认值、指标消费链路（§1.5 的 `reason`/`detail` 断言依赖此项） |
| 6 | `spec/20` §4/§9（错误态与列表字段） | 10 | 错误码→文案/动作表、市场与结果页字段清单 |
| 7 | `spec/12` §7（工具授权/危险命令/输出上限） | 6 | 危险命令清单、终端输出上限未量化（审批 300s 与回退点 20 + 里程碑已回写 `12`/`01`） |

> `spec/37` 已于 2026-11-03 补齐并读入（v0.2）；它不再是缺口，但仍缺“形态切换逐项转场表”与三栏 diff（`34` GAP-J），已记在 A-05 与 AGT-01/AGT-04 条目内。

### 25.3 仲裁状态（**4 项均已裁决，2026-11-03**）

| 仲裁 | 结论 | 落地位置 | 验收断言 |
|---|---|---|---|
| A-01 状态映射 | 以 `37` §3.1 为准；`W-*` 为呈现层，`12` `Session/Task` 为运行时真相；11→6 多对一，**运行时不新增 `W-*`** | §1.6、§2 A-01 | 静态扫描 `tasks.status`/事件 payload 中 `W-` 出现次数 = 0；`W-*` 取值恰为 6 个 |
| A-02 审批超时 | 保持 **300s**，到期 `denied(reason=timeout)`（fail-closed），不自动重试、不放宽；手动重发须产生新 `approvalRequestId` | §1.5、§2 A-02、`PBC-AGT-03` | 300s±1s 必落 `approval.decided(decision=denied, reason=timeout)`；其后自动重试 0 次；旧 `approvalRequestId` 通过 0 次 |
| A-03 回退点保留 | 最近 **20** 个 + 全部“用户已确认应用”的里程碑（里程碑不随数量回收）；超限按“最久未被引用”回收，且回收前校验无 diff 引用 | §1.7、§2 A-03、`PBC-AGT-06` | 21 个非里程碑 → 恒为 20；里程碑 0 回收；被未关闭 diff 引用者 0 删除且有告警 |
| A-08 推进节奏 | 以 `37` 为准；批准后自动执行到下一个 L0；`01` F-AGT-02 已按 v0.3 修订 | §2 A-08、`PBC-AGT-02` | 批准后到下一个 L0 之间的 R0/R1 步骤逐次弹窗计数 = 0；R3/删除/危险命令每次均有审批事件 |

> 上游回写状态（2026-11-03 已完成）：`12` §5.6/§5.8/原则 9 已改为“提醒 90s / 超时 300s”；`12` §6.2 已新增 `checkpoint.retention_exceeded`；`01` F-AGT-06/§6.2/§6.8 已改为“最近 20 个 + 全部已确认应用的里程碑”并引用不可回收五类；`22` v0.4 与 `37` v0.3 已把审批窗口、预授权有效期改为**引用式**（数值只在 `12` §5.6 与 `01` F-AGT-02 各存一份）；`12` v0.4 已把令牌 `scope` 枚举收敛为 `once | task`，删除 `project`（项目级）授权档，`21`/`22`/`37`/`01` 已统一为「拒绝 / 允许一次 / 本任务内允许」。`22` SM-1 的 13 状态仍待降级为 IDE 模式内部渲染细节（设计侧）。

### 25.4 三方评审签核表（`M0-T08` 出口）

| 角色 | 检查项 | 结论 |
|---|---|---|
| 产品 | 80 条是否与 `02` 的 P0 语义一致；空态/拒绝文案是否可接受；四项仲裁（A-01/A-02/A-03/A-08）均已裁决，核对裁决是否已回写 `01`/`12`；`reason`/`detail` 是否符合 `12` | 待签 |
| 设计 | 所有条目引用的 `PG-*`/`PN-*` 是否都存在（`20` §6）；`W-*` 是否严格取自 `37` §3.1 的 6 值（无第七值）；空态是否符合 `20` §9.1 | 待签 |
| 研发 | 每条的事件/审计字段是否可实现；`checkpoint.retention_exceeded` 是否接入告警面板并落 `task_events`；M/缺 条目是否纳入本轮范围或明确延后 | 待签 |

### 25.5 本文不承诺的范围

- 像素、色值、动效、字体：见 `21`。
- P1 需求（含多标签终端、用量成本页、插件更新回滚、收藏与最近使用等）：不在本文。
- 真实外部依赖（钉钉租户、市场服务、模板服务、更新服务、公网模型端点）：由 `31` 的 mock profile 替代，相关验收只能证明“行为契约”，不能证明“生产可用”。

---

## 26. 变更记录

| 版本 | 日期 | 作者 | 变更 |
|---|---|---|---|
| v1.0 | 2026-11-03 | Sam（@sam） | 首版：按 80 条 P0 逐条建立六字段契约、映射表与缺口登记；建立 3 项仲裁声明 |
| v1.1 | 2026-11-03 | Sam（@sam） | 事实同步：`spec/37` 已存在（v0.2），移除此前的缺位标注（A-05/A-07）；CHAT-01～04、AGT-01～09 补 `W-*` 六状态投影（ID 未变）；新增 §1.5 与 G-12，为 80 条拒绝路径补齐 `reason`/`detail`；修正 7 类未登记事件名（`apply.*`、`rollback.*`、`tool.approval_requested/answered`、`task.step_started`、`model.call`、`assistant.*`、`context.built` 字段）；新增 A-08 仲裁 |
| v1.2 | 2026-11-03 | Sam（@sam） | A-08 裁决落地：以 `37` 为准；`01` F-AGT-02 按 v0.3 修订（删除“默认每步审批”，改为批准后自动推进到下一个 L0，并明确六类 L0 与授权范围）；本文 A-08、§25.3、§25.4 同步改为“已裁决” |
| v1.3 | 2026-11-03 | Sam（@sam） | A-01/A-02/A-03 三项裁决落地（以 `37` 为准）：新增 §1.6 运行时 11 状态 ↔ `W-*` 6 状态映射（多对一、运行时不新增 `W-*`）；新增 §1.7 回退点保留与回收（最近 20 + 里程碑不回收集、5 条回收判定、5 类不可回收清单）；§1.5 与 `PBC-AGT-03` 固定审批 300s、`denied(reason=timeout)`、不自动重试、新请求新 `approvalRequestId`；`PBC-AGT-06` 改为 20 + 里程碑；三项各补 1 条验收断言；§0、§25.3、§25.4 同步 |
| v1.4 | 2026-11-03 | Sam（@sam） | 源头回写：`12` §5.6/§5.8/原则 9 改为“**提醒 90s（软提醒，不产生决定）/ 超时 300s**”，并写明不自动重试、重发须换新 `approvalRequestId`；`01` F-AGT-06/§6.2/§6.8 统一为“最近 20 个 + 全部已确认应用的里程碑”并引用不可回收五类；`12` §6.2 新增 `checkpoint.retention_exceeded`（含字段），本文 §1.7/`PBC-AGT-06` 改为引用该事件，删除“未登记”悬空名 |
| v1.5 | 2026-11-03 | Sam（@sam） | 下游去重：`22` v0.4 与 `37` v0.3 的审批等待、预授权有效期改为引用式（`12` §5.6 / `01` F-AGT-02），删除重复数值；`37` 原“审批超时 90s”与 AC-37-08 的 90s 一并纠正为“窗口到期即拒绝”，文案改用 `{{timeoutSeconds}}` 占位符 |
| v1.6 | 2026-11-03 | Sam（@sam） | 授权档位收敛：审批动作集合统一为**拒绝 / 允许一次 / 本任务内允许（有效期内、可随时撤销）**，R3/删除/危险命令/网络出口变更只给「拒绝 / 允许一次」；删除“本项目（仅 R1）”档，`12` 令牌 `scope` 枚举收敛为 `once \| task`（v0.4），`21`/`22`/`37` 与本文 `PBC-AGT-02/03/07`、`PBC-TRM-02` 同步，`37` 主按钮“仅本次允许”→“允许一次” |

> 本文所有条目 ID 稳定；修订时只改内容与映射，不重排 ID。

