# 12 Agent 运行时协议

> 文档编号：12 ｜ 版本：v0.4 ｜ 状态：已定（阈值标 `待实测` 者除外）
> 作者：Sam（@sam） ｜ 日期：2026-11-02（v0.4 修订：2026-11-03）
> 上游：`04-技术架构方案.md` 第 5–6 节、`01-总PRD.md` 5.4/6.1–6.3
> 下游：`13-工具定义清单.md`、`14-模型网关与Provider.md`、`15-数据模型与接口清单.md`、`16-测试与发布.md`
> v0.4 修订依据：`01` F-AGT-02 v0.3 与 `37` D-37-02（2026-11-03）——删除 `project`（项目级）授权档，审批作用域收敛为 `once | task`
> v0.3 修订依据：`docs/p0-behavior-contract.md` §1.5/§1.7 的 A-02/A-03 裁决（审批 300s、回退点 20 + 里程碑）；仅对齐阈值与事件字典，不改状态机
> v0.2 修订依据：`docs/benchmark/01-三仓库技术分析.md`、`02-许可证与复用边界矩阵.md`、`03-机制对比与采纳建议.md`；仅吸收机制思想并重写，未引入任何第三方代码或依赖（见附录 A）

---

> 阅读导航（本文件 892 行）：§0 结论 → §1–§2 领域模型与会话 → §3–§4 任务状态机与恢复 → §5–§7 工具调用、事件与审批 → §8–§10 上下文、并发与子 agent → §11–§13 取舍与待实测 → 附录 A 机制来源。

## 0. 结论先行

1. **会话（Session）≠ 任务（Task）**：会话是上下文容器，任务是可回滚的执行单元；一个会话同一时刻最多 1 个活动任务。
2. **状态机是唯一真相**：所有状态迁移先写日志（WAL 式 `task_events`）再产生副作用；UI 只是投影，不得自行推导状态。
3. **写路径三段式**：`propose_patch`（虚拟变更集）→ `checkpoint`（快照）→ `apply_patch`（原子写）。缺任一段即拒绝。
4. **审批令牌是最小权限载体**：绑定 `taskId + callId + argsHash + risk`，**一次一签、逐次消费**，TTL 300s，跨参数/跨任务/重放一律拒绝；`task` 复用的是「批准决定」，不是令牌本身。
5. **IDE 与 SOLO 共用同一运行时**，差异只体现在默认审批策略、阶段检查点与展示层；不存在第二套执行逻辑。
6. **中断可恢复的前提是「副作用可判定」**：只读操作可安全重放；写操作与命令一律先判定再决定，禁止静默重试。
7. **任何 `tool_call` 都必须有且只有一个 `tool_result`**：未执行、被拒、超时、取消都必须合成结构化结果（`status=not_executed|denied|cancelled|timeout`）；缺失结果视为协议违约，不得进入下一回合。
8. **压缩是一次事务，不是一串删除**：压缩区间不得拆散工具调用与其结果；模型可见变更只能通过单条 `context.replace` 提交；崩溃后不允许留下孤儿摘要。
9. **审批默认拒绝（fail-closed）**：无审批者、策略未知、审批服务异常或超时（**300s**，90s 仅为软提醒）一律 `denied`；一次性授权优先；`asked` 与 `decided` 成对审计。
10. **子 agent 不继承父权限**：`fork` 只复制父会话「已完成 turn」的前缀；子会话获得独立工具域与独立审批，父的令牌与预授权一律不传递（§10）。
11. **重试属于运行时，不属于网关**：网关只返回错误分类与「是否已产生部分输出」；是否重试、重试几次由运行时在回合边界决定（ADR-025）。

> **与「日志即真相」方案的边界**：本项目仍然坚持**任务状态机是唯一真相**，会话事件日志只是状态的投影与审计记录，不得反向驱动状态迁移。两条通道共用同一个 `task_events` WAL，不引入第二套写入路径（ADR-012）。这是与 benchmark 中被评估仓库的关键差异，属于**不采纳**项，理由：状态机才能表达「无批准不执行」这类守卫，投影日志不能。

---

## 1. 领域模型与标识

| 实体 | 标识 | 生命周期 | 说明 |
|---|---|---|---|
| Session | `sessionId`（UUIDv7） | 创建 → 活动 → 空闲 → 归档 → 删除 | 对话上下文容器；绑定工作区与模式 |
| Task | `taskId`（UUIDv7） | 见第 3 节状态机 | 一次可执行、可回滚的目标 |
| Plan | `planId`（UUIDv7） | 生成 → 确认 → 失效 | 计划变更必须新 `planId` |
| Step | `stepId` = `step_<两位序号>` | 计划内 | 一个可验收的执行单元 |
| Turn | `turnId`（ULID） | 一次模型请求 | 与工具循环交替 |
| ToolCall | `callId` = `call_<ULID>` | 一次工具调用 | 重试生成新 `callId` |
| Approval | `approvalId`（ULID） | 签发 → 使用/过期/撤销 | 一次性令牌 |
| Diff | `diffId`（ULID） | 提案 → 审阅 → 应用/拒绝 | 虚拟变更集 |
| Checkpoint | `checkpointId`（ULID） | 创建 → 保留 → 清理 | 内容寻址快照 |
| Trace | `traceId`（ULID） | 一次用户请求 | 贯穿全链路 |

约束：所有 ID 由创建方生成，**禁止**用自增整数作为跨进程标识；跨进程消息必须携带 `traceId` 与 `taskId`（Session 级消息除外）。

---

## 2. 会话生命周期

### 2.1 状态

```text
created ──activate──> active ──idle(30s)──> idle
   │                    │                   │
   │                    └──archive───────────┴──> archived ──restore──> idle
   └──delete──> deleted（tombstone）
```

| 状态 | 判定条件 | 允许操作 | 持久化 |
|---|---|---|---|
| `created` | 已落库，尚无消息 | 发送首条消息、删除 | `sessions` 行 |
| `active` | 存在在途模型请求或工具调用 | 追加消息、暂停/取消任务、归档（需先停任务） | 每轮结束更新 `last_active_at` |
| `idle` | 无在途请求且距最后事件 ≥30s | 新建任务、归档、删除 | 是 |
| `archived` | 用户归档或超过 180 天未访问 | 只读查看、恢复 | `archived_at` |
| `deleted` | 用户删除 | 无（7 天后 GC blob） | tombstone 保留 7 天 |

### 2.2 规则

1. 删除会话前必须无活动任务；有则要求先取消。
2. 归档不删除数据；归档会话不参与检索与自动上下文。
3. 会话标题：首条用户消息前 30 字符，超长截断；用户可改。
4. 会话绑定工作区，**禁止跨工作区注入上下文**（ADR-014）。
5. 会话模式（`ide` / `solo`）在创建时确定；任务模式跟随会话，**任务运行中不得切换模式**，需新建任务。
6. 消息队列模式：`queue`（默认，等当前回合结束）或 `steer`（在下一个模型回合边界注入引导）；两种模式都必须在 UI 可见。

---

## 3. 任务状态机

### 3.1 状态定义

| 状态 | 含义 | 是否终态 | 是否可写盘 |
|---|---|---|---|
| `created` | 已创建，未开始规划 | 否 | 否 |
| `planning` | 模型生成/修订计划 | 否 | 否 |
| `awaiting_plan_approval` | 等待用户确认计划 | 否 | 否 |
| `executing` | 执行步骤/工具循环 | 否 | 仅经 apply 流程 |
| `awaiting_tool_approval` | 等待 R1–R3 工具审批 | 否 | 否 |
| `reviewing_diff` | 等待用户审阅变更集 | 否 | 否 |
| `paused` | 用户/预算/循环保护暂停 | 否 | 否 |
| `recovering` | 进程重启后恢复中 | 否 | 否 |
| `completed` | 全部步骤完成且无待应用变更 | 是 | 否 |
| `failed` | 不可恢复失败 | 是（可重试转出） | 否 |
| `cancelled` | 用户/策略取消 | 是 | 否 |

### 3.2 迁移表（守卫即不变量）

| # | From → To | 触发 | 守卫条件 | 副作用 |
|---|---|---|---|---|
| T01 | created → planning | `agent.start` | 工作区已信任；模型已配置且 `toolCalls=true`；索引状态 ∈ {完成, 部分可用, 未开始}；预算合法 | 写 `task.created`，分配 `taskId` |
| T02 | planning → awaiting_plan_approval | 计划通过 schema | 步骤数 1–40；每步有 `acceptance`；无重复 stepId | 写 `plan.ready` |
| T03 | planning → failed | 计划连续 2 次非法 | 第 2 次重生成仍非法 | 写 `task.failed(code=PLAN_INVALID)` |
| T04 | awaiting_plan_approval → executing | 用户批准 | `planId` 与当前计划一致；未取消 | 写 `plan.approved`，启动步骤 1 |
| T05 | awaiting_plan_approval → cancelled | 用户拒绝计划 | 无 | 写 `plan.rejected`、`task.cancelled` |
| T06 | executing → awaiting_tool_approval | 工具需要审批 | 无有效授权覆盖该调用 | 写 `tool.approval_required`，冻结步骤 |
| T07 | awaiting_tool_approval → executing | 审批通过 | 令牌有效且绑定字段一致 | 写 `tool.approved`，携带令牌调用 |
| T08 | awaiting_tool_approval → planning | 用户拒绝且可重规划 | 拒绝原因 ∈ {参数不当, 方案不优} | 写 `tool.denied`，生成新 `planId` |
| T09 | awaiting_tool_approval → failed | 用户拒绝且无替代 | 重规划次数 ≥2 | 写 `task.failed(code=APPROVAL_DENIED)` |
| T10 | executing → reviewing_diff | 虚拟变更集就绪 | 至少 1 个文件有变更；基线哈希已记录 | 写 `diff.proposed` |
| T11 | reviewing_diff → executing | 部分接受且仍有步骤 | 已应用文件哈希校验通过 | 写 `diff.applied`，继续下一步 |
| T12 | reviewing_diff → completed | 全部步骤完成且无待应用变更 | 所有 apply 成功；无 conflict | 写 `diff.applied`、`task.completed` |
| T13 | reviewing_diff → planning | 用户全部拒绝并要求重做 | 拒绝非空 | 写 `diff.rejected`，新 `planId` |
| T14 | reviewing_diff → cancelled | 用户取消 | 无 | 写 `task.cancelled`，保留已应用文件与 checkpoint |
| T15 | executing / awaiting_* → paused | 用户暂停 | 在途工具调用已结束或已中止 | 写 `task.paused` |
| T16 | paused → executing | 用户恢复 | 文件漂移检查完成；用户接受漂移或选择回滚 | 写 `task.resumed`（含 `driftDetected`） |
| T17 | paused → planning | 恢复时计划失效 | 依赖文件已被删除/重命名 | 写 `plan.ready` 新计划 |
| T18 | 任意非终态 → cancelled | 用户取消 | 无 | 中止模型流；`tool.cancel`；不再发起新调用 |
| T19 | 任意非终态 → failed | 不可恢复错误 | 重试耗尽或安全违规 | 保留现场；写 `task.failed` |
| T20 | 任意非终态 → recovering | 进程重启 | 存在未完成任务记录 | 读 journal 重放并对账 |
| T21 | recovering → executing | 对账成功 | 在途副作用已判定为可安全继续 | 写 `task.recovered` |
| T22 | recovering → paused | 存在 `unknown_outcome` | 写操作/命令结果未知 | 请求用户决策 |
| T23 | failed → planning | 用户「重试本步」 | 重试次数 <2；错误 `retryable` | 新 `planId` 或原计划重放 |
| T24 | failed → cancelled | 用户放弃 | 无 | 保持已完成变更 |

说明：迁移表与事件中出现的 `code`/`reasonCode`（如 `PLAN_INVALID`、`APPROVAL_DENIED`、`TASK_QUOTA_EXCEEDED`）是内部原因码（大写蛇形），用于状态机与审计；对外展示、日志与 IPC 响应统一映射为 `ASTER-*` 错误码，映射表维护在 `packages/contracts/errors.ts`。

### 3.3 不变量（必须逐条测试）

| 编号 | 不变量 | 测试点 |
|---|---|---|
| INV-01 | 没有计划批准，不得执行任何 R1–R3 工具 | 构造未批准调用，断言 `APPROVAL_REQUIRED` |
| INV-02 | 没有有效令牌，不得执行 R2/R3 | 篡改 argsHash/换 callId/过期/重放，全部拒绝 |
| INV-03 | 同一文件同一时刻只有一个写者 | 并发两任务写同一路径，第二个等待或失败 |
| INV-04 | 应用 diff 前必须存在可用 checkpoint | 删除 checkpoint 后 apply 必须失败 |
| INV-05 | 取消幂等；取消后不再发起新调用 | 连续 5 次 cancel，事件数不增；调用计数冻结 |
| INV-06 | 工具结果不可变；重试生成新 `callId` | 旧结果不可被覆盖 |
| INV-07 | 计划变更必须新 `planId` 并重新确认 | 旧 `planId` 的批准不得复用 |
| INV-08 | 状态迁移先写 journal，再执行副作用 | 在副作用前 kill -9，重启后不产生半应用 |
| INV-09 | 一个会话最多 1 个活动任务；全应用最多 2 个（可配 1–4） | 超限返回 `TASK_QUOTA_EXCEEDED` |
| INV-10 | 每任务事件 `seq` 严格单调 +1 | 乱序/重复注入测试 |
| INV-11 | 审批令牌单次使用，TTL 300s | 二次使用拒绝 |
| INV-12 | 模型降级不得降低权限或跳过审批 | 降级后 R2 仍需审批 |
| INV-13 | 每个 `tool_call` 有且只有一个 `tool_result` | 中断/取消/拒绝后断言批次结果集完整、顺序不变 |
| INV-14 | 压缩区间工具配对完整，且只通过单条 `context.replace` 提交 | 构造「3 个调用只到 2 个结果」「压缩中崩溃」夹具 |
| INV-15 | 审批服务不可用即拒绝，不得放行 | 杀掉审批 UI 后断言 R1–R3 全部 `denied` |
| INV-16 | 子任务不继承父 `authority`；父任务结束后子任务不得再写工作区 | 子会话复用父令牌必须被拒 |
| INV-17 | 每个 `turn.started` 必有 `turn.ended` | `kill -9` 后重启断言补齐 `reason=interrupted` |

### 3.4 预算与循环保护

| 项 | 默认 | 上限 | 耗尽行为 |
|---|---|---|---|
| `maxSteps` | 20 | 40 | `paused(reason=budget)`，请求用户决定 |
| `maxToolCalls` | 60 | 120 | 同上 |
| `maxTokens` | `min(0.6 × 上下文窗口, 200_000)` | 2_000_000 | 同上 |
| `maxWallMs` | 30 分钟（SOLO 2 小时） | 2 小时 | 同上 |
| 单步工具调用数 | 30 | 60 | 该步失败，交还用户 |
| 循环检测 | 相同工具 + 规范化参数连续 3 次 | — | 强制暂停，提示疑似循环 |
| 工具失败重试 | 2 次（仅 `retryable`） | 2 | 交还用户 |

规范化参数：对 JSON 键排序、剔除 `traceId`/`callId`/时间戳后取 SHA-256。

---

## 4. 中断、恢复与失败重试

### 4.1 取消语义

| 阶段 | 行为 | 保证 |
|---|---|---|
| 模型流中 | abort HTTP 流；丢弃已收 delta | 不再渲染；已收内容标记 `truncated` |
| 只读工具中 | 发送 `tool.cancel`；等待 ≤500ms | 结果丢弃，可重放 |
| 写工具中 | 允许当前文件原子写完成或回滚临时文件 | 不留半写文件；已应用文件保留 |
| 命令执行中 | 终止进程树（SIGTERM → 3s → SIGKILL） | 500ms 内 UI 显示已终止；退出码记录 |
| 后台进程 | 不自动杀；标记 `orphaned` 并提示 | 用户可手动 kill |
| checkpoint 写入中 | 等待当前 blob 落盘后中止，删除未完成 manifest | 不产生半快照 |

### 4.2 暂停语义

- 暂停在「当前工具调用结束」或「模型回合结束」生效，不在字节中间切断写文件。
- 暂停后不再发起模型请求；预算计时停止；锁释放。
- 恢复前执行漂移检查：对受影响文件重新计算哈希，与 checkpoint `newHash` 比对；不一致则要求用户选择「继续（接受漂移）/回滚/取消」。

### 4.3 重启恢复对账

| 在途对象 | 判定方法 | 处理 |
|---|---|---|
| 模型请求 | journal 有 `model.request_started` 无 `request_done` | 丢弃，重发该回合（无副作用） |
| 只读工具 | 有 `tool.started` 无 `tool.result` | 标记 unknown，重放（幂等） |
| 写工具 | 对比磁盘哈希与 `expectedNewHash` | 相等→视为成功；等于基线→重试；其他→`unknown_outcome`，交用户 |
| 命令（前台） | 进程 PID 不存在 | `unknown_outcome`，不自动重放 |
| 后台进程 | PID 存活且属本应用进程组 | 重新挂接；否则标记 lost |
| checkpoint 创建 | manifest 存在且哈希校验通过 | 完成；否则删除残留并重建 |
| diff 应用 | 逐文件哈希校验 | 全部匹配→完成；部分→回滚已应用部分（若有回滚前快照） |

恢复完成后必须产出 `task.recovered`，payload 列出 `reconciled[]` 与 `unknownOutcomeCalls[]`；UI 必须展示，不得静默。

### 4.4 重试策略

| 错误类别 | 可重试 | 最大次数 | 退避 | 备注 |
|---|---|---|---|---|
| `network` / `timeout`（只读工具） | 是 | 2 | 1s、4s（±20% 抖动） | — |
| `rate_limit`（模型） | 是 | 2 | 尊重 `Retry-After`，上限 30s | 分类见 14 文档 7.5 |
| `server`（5xx，模型） | 是 | 2 | 1s、4s（±20%） | 熔断见 14；**仅 `partial=false`** |
| `partial=true`（模型已输出） | 否 | 0 | — | 已收到 delta 一律不重试，标记 `truncated` 由用户决定 |
| `bad_request` / `context_overflow` / `content_filter` | 否 | 0 | — | 前者改请求；中者先压缩；后者提示改写输入 |
| `auth` / `quota` | 否 | 0 | — | 引导重新配置 |
| `approval_denied` | 否 | 0 | — | 可改计划 |
| `write_conflict` / `file_changed` | 否 | 0 | — | 要求重读/合并 |
| `command_blocked` | 否 | 0 | — | 安全拦截 |
| 非幂等工具超时 | 否 | 0 | — | 标记 `unknown_outcome` |

执行主体：模型重试由**运行时**执行（网关只做分类与 `partial` 标记，ADR-025 / 14 文档 7.6）；工具重试由 ToolBus 执行，且仅在幂等 `true` 或 `conditional` 校验通过时进行。两层都不得重复重试同一次尝试。

### 4.5 中断闭合

中断（用户取消、策略中止、预算耗尽、进程崩溃）必须让「已发生的事」在日志与工具链上闭合，不允许留下空洞。

| 对象 | 闭合动作 | 约束 |
|---|---|---|
| 工具批次 | 已启动调用等待结算（上限为工具 `timeoutMs`）；未启动调用合成 `status=not_executed` | 结果集按模型调用顺序返回，不得缺项 |
| 单个工具调用 | 已产生副作用则按 §4.3 判定；否则合成 `cancelled` | 不重试、不重放写操作 |
| 模型回合（turn） | 必写 `turn.ended`，`reason ∈ stop\|cancel\|error\|interrupted` | 崩溃恢复时补写 `interrupted`，不丢弃半截回合 |
| 审批请求 | 未决审批直接 `denied(reason=aborted)` | 任务结束后不得补发令牌 |
| 压缩事务 | 有 `compaction_started` 无 `compaction_finished` 视为孤儿并回滚 | 见 §8.5 |
| 子 agent | 级联 `subagent.cancel`，并要求 `subagent.result(status=cancelled)` | 见 §10.6 |

规则：

1. 取消幂等（INV-05）：重复取消不再产生新事件。
2. 闭合不是「补一条假成功」：`not_executed` 明确表示该调用未发生，不得伪装为 `ok` 或 `error`。
3. 恢复流程（§4.3）必须先补 `turn.ended` 与未执行结果，再做模型请求或文件对账；顺序不可颠倒，否则模型会收到不完整的历史。
4. 中断后 UI 必须展示「N 个调用未执行」并提供重试入口，不得静默。

---

## 5. 工具调用协议

### 5.1 传输

- 传输层：Electron `utilityProcess` 的 `MessagePort`；负载为 **JSON-RPC 2.0**。
- 消息大小上限 1MB；超出改为 `blobRef`（内容寻址）。
- 所有请求带 `traceId`、`taskId`、`deadlineMs`；响应必须回带 `traceId`。
- 未知方法返回 `-32601`；参数错误返回 `-32602`；业务错误放在 `ToolResult.error`，不混用 JSON-RPC error。

### 5.2 方法清单

| 方法 | 方向 | 说明 | 超时 |
|---|---|---|---|
| `tool.list` | Agent → Main | 获取可用工具描述符（按工作区信任、策略过滤） | 2s |
| `tool.invoke` | Agent → Main | 请求调用；可能返回 `needs_approval` | 由工具 `timeoutMs` 决定 |
| `tool.invoke_batch` | Agent → Main | 批次调用，返回按模型顺序排列的 `ToolResult[]`；见 §5.7 | 批次内最长 `timeoutMs` + 5s |
| `tool.cancel` | Agent → Main | 取消指定 `callId` | 3s |
| `tool.approve` | Main/UI → Runtime | 提交审批决定并签发令牌 | 2s |
| `tool.event` | Main → Agent/UI | 通知（进度/结果/超时/取消） | — |
| `state.persist` | Agent → Main | 持久化 task 事件与状态 | 5s |
| `checkpoint.create` | Agent → Main | 创建快照 | 60s |
| `checkpoint.restore` | Agent → Main | 恢复快照 | 120s |
| `model.stream` | Agent → Main（Gateway） | 发起模型流 | 连接 10s / 首字 30s / 空闲 60s |
| `task.snapshot` | UI → Main | 断线重同步 | 5s |

### 5.3 `ToolInvocation` 字段

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `callId` | string | 是 | `call_<ULID>`，全局唯一 |
| `batchId` | string? | 否 | `batch_<ULID>`；批次调用时必填，用于结果对账与审计 |
| `indexInBatch` | number? | 否 | 从 0 开始，等于该调用在模型输出中的位置 |
| `taskId` | string | 是 | 必须属于当前活动任务 |
| `stepId` | string | 是 | 必须存在于已批准计划 |
| `tool` | string | 是 | 必须已注册且已 `tool.list` 返回 |
| `args` | object | 是 | 已通过 `inputSchema` 校验 |
| `argsHash` | string | 是 | 规范化 JSON 的 SHA-256 |
| `approvalToken` | string? | R1–R3 必填 | 见 5.4 |
| `deadlineMs` | number | 是 | 相对发起时刻的毫秒数，≤ 工具上限 |
| `traceId` | string | 是 | ULID |
| `dryRun` | boolean | 否 | 仅 `supportsDryRun` 工具可用 |

### 5.4 审批令牌

```text
token = base64url(payload) + "." + base64url(HMAC-SHA256(mainSessionKey, payload))
payload = {
  v: 1, approvalId, taskId, callId, tool, argsHash,
  risk, scope: "once" | "task",
  issuedAt, expiresAt, nonce
}
```

| 规则 | 值 |
|---|---|
| 签发者 | 主进程 `ApprovalService`，会话密钥每次启动随机生成 |
| 绑定 | `taskId + callId + tool + argsHash + risk`，任一不符拒绝 |
| TTL | 300s；`expiresAt` 由服务端时钟决定 |
| 使用 | 一次一签、逐次消费：每个 `callId` 单独签发，使用后立即标记 `consumed`，不得复用令牌 |
| 作用域 | 枚举仅 `once \| task`，**不开放 `project`（项目级）**。`once` 仅本 call，用户确认一次；`task` 复用**批准决定**而非令牌——同 `stepId` 内同工具的后续调用由 `ApprovalService` 按原决定自动签发新令牌，每次仍校验 `argsHash`、路径与风险，参数变化需重新确认。**R3、删除、危险命令、网络出口变更只接受 `once`**（`01` F-AGT-02、`37` D-37-02） |
| 撤销 | 任务取消/暂停/模式切换时批量撤销未使用令牌 |
| 审计 | 以 `approval.asked` / `approval.decided` 成对记录（§5.8）；签发与消费作为 `decided` 的字段，不另立事件 |

### 5.5 `ToolResult` 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `callId` | string | 对应调用 |
| `status` | `ok \| error \| denied \| timeout \| cancelled \| not_executed \| unknown_outcome` | 终态；`not_executed` 表示该调用从未启动 |
| `settledBy` | `executed \| synthesized` | 必填；`synthesized` 表示运行时为中断/拒绝/未启动调用合成，不含真实执行 |
| `batchId` / `indexInBatch` | string? / number? | 批次调用时必填，用于顺序校验 |
| `output` | unknown? | 通过 `outputSchema` 校验；大结果用 `artifacts` |
| `artifacts` | `{kind, ref, bytes, sha256}[]` | `kind ∈ diff/file/log/screenshot/trace` |
| `diffRef` | string? | 虚拟变更集引用 |
| `error` | `{code, message, retryable, details?}`? | `status ∈ {error, denied, timeout, cancelled, not_executed}` 时必填；`not_executed` 的 `code` 固定为 `ASTER-NOT-EXECUTED` |
| `metrics` | `{durationMs, bytesIn, bytesOut, queueMs}` | 必填 |

### 5.6 调用时序（含审批）

```text
Agent                     Main/ToolBus                        UI
  │ tool.invoke(args) ───────▶│
  │                          │ 校验 schema/路径/策略
  │                          │ preExecute hooks（可 dryRun/deny，见 13 §1.7）
  │                          │ 需要审批？
  │ ◀── accepted{needs_approval, approvalRequestId}
  │                          │ ── tool.approval_required ──▶ 展示卡片
  │                          │ ◀── tool.approve(decision) ── 用户
  │                          │ 签发 token（绑定 argsHash）
  │ tool.invoke(+token) ─────▶│
  │                          │ 执行（原子写/PTY/浏览器）
  │ ◀── tool.event(progress)  │
  │                          │ postExecute hooks（脱敏/截断/外置，不得改 status）
  │ ◀── tool.result ──────────│ ── tool.result ──▶ 更新卡片
```

规则（等待窗口 **300s**，与令牌 TTL 一致）：审批请求进入等待后开始 **300s** 倒计时，`approval.asked` 的 `expiresAt` 一次性给出，期间不得延长。
- **提醒 90s（软提醒）**：倒计时到 90s 时仅在审批卡上提示“还可以等待 X 秒”，**不改变决定、不写事件、不刷新 `expiresAt`**；90s 不是超时，也不得据此拒绝。
- **超时 300s（硬超时）**：到 300s 仍未响应即超时（`APPROVAL_TIMEOUT`），**按拒绝处理**并写 `approval.decided(decision=denied, reason=timeout)`；**不自动重试、不放宽**；步骤回到 `executing` 并允许 Agent 改用其他方案；不得自动批准，也不得停留在无结果状态。
- **手动重发**：用户可再次发起审批，但必须签发**新的 `approvalRequestId`**（新 `asked`/`decided` 成对）；旧 `approvalRequestId` 作废，不可复用、不可补发令牌。

### 5.7 工具批次与屏障

模型一回合可返回多个 `tool_call`。这些调用必须作为一个**批次**执行，而不是逐个独立调用。

```text
tool.invoke_batch {
  batchId, taskId, stepId,
  calls: [{ callId, indexInBatch, tool, args, argsHash, approvalToken? }],
  maxParallelToolCalls?
}
→ { batchId, results: ToolResult[] }   // 顺序 = indexInBatch 升序
```

**分组与屏障规则**

| 规则 | 内容 |
|---|---|
| 分组键 | 每个工具的执行属性（`executionMode`，见 13 文档 §1.6） |
| 连续并行 | 相邻且无屏障的调用可并发，受 `maxParallelToolCalls` 与全局只读并发上限（§9.1）约束 |
| 屏障 | `exclusive` 形成全局屏障；`per_file`/`per_session`/`per_task` 形成同一键内的屏障；屏障之后的调用不得越过屏障提前执行 |
| 键冲突 | 两个调用共享同一键且其中一个为写入类，则同键内串行，不同键可并行 |
| 结果顺序 | 返回数组严格按 `indexInBatch` 升序，与完成顺序无关 |
| 覆盖率 | `results.length === calls.length`，且 `callId` 一一对应；否则视为批次失败并整批返回 `unknown_outcome` |

**中断语义**

1. 批次收到 abort 时：已启动调用等待结算（不主动 kill，除非工具声明 `supportsCancel`）；未启动调用合成 `status=not_executed`。
2. 任一调用失败**不取消同批已启动调用**；失败结果与成功结果一并返回，由模型决定下一步。
3. 整批共享一个 `batchId`；`tool.batch_settled` 事件记录 `executed / synthesized / failed` 三类计数。
4. 单调用 `tool.invoke` 等价于 `calls.length=1` 的批次，语义一致；这是**并存**关系，不是替代（保留单调用用于审批往返与调试）。

### 5.8 审批契约（fail-closed）

| 场景 | 决定 | 说明 |
|---|---|---|
| 无已注册 answerer（无 UI / 无策略提供方） | `denied` | 启动自检时必须显式进入 `deny-all`，不得静默放行 |
| 策略未知或策略加载失败 | `denied` | 宁可阻断，不可猜测 |
| answerer 超时（**300s**；90s 仅为软提醒，不产生决定） | `denied` | 写 `approval.decided(reason=timeout)`；不自动重试，手动重发须换新 `approvalRequestId` |
| 令牌校验异常（签名/格式/时钟漂移） | `denied` | `ASTER-APPROVAL-INVALID` |
| 策略提供方进程崩溃 | `denied` | 恢复后仍为 `denied`，不重放 |

**授权作用域（改造后采纳）**

- 关键动作（R3、删除文件、`git push --force` 类）**只接受 `once`**；任务级预授权对其无效。
- 非关键动作保留 `task` 预授权（ADR-018 仍有效，属于**并存**而非替代），但每次调用仍必须校验 `argsHash`、路径前缀、风险等级，并写 `consumed` 记录；**不提供 `project` 级预授权**（项目级天然跨任务，与“不得跨任务继承”冲突）。**有效期数值只在 `01` F-AGT-02 定义（本文不复述）；到期即失效，后续调用必须重新审批；不跨任务、不跨子 agent 继承**（§10.4）。
- `never` 策略在审批服务内部、在执行管线之前直接拒绝；后注册的 answerer 不得覆盖（这是不可绕过的短路点）。

**审计**

| 事件 | 触发 | 必填字段 |
|---|---|---|
| `approval.asked` | 进入等待前 | `approvalRequestId, callId, risk, policy, scopes[], preview, expiresAt` |
| `approval.decided` | 决定产生 | `approvalRequestId, callId, decision ∈ allowed/denied, scope, decidedBy, reason, expiresAt, consumed` |
| `approval.policy_changed` | 策略变更 | `from, to, changedBy, source ∈ user/enterprise/project, effectiveAt` |

约束：`asked` 与 `decided` 必须成对出现；只有 `decided(decision=allowed, scope=once)` 可签发令牌；策略变更必须在下一个模型请求的运行时上下文中体现（模型需知道「当前策略已变紧」）。

---

## 6. 流式事件清单

### 6.1 事件信封

| 字段 | 类型 | 说明 |
|---|---|---|
| `eventId` | string（ULID） | 全局唯一 |
| `type` | string | 见下表 |
| `seq` | number | 每任务从 1 递增，严格 +1 |
| `sessionId` / `taskId` | string | 归属 |
| `traceId` | string | 链路 |
| `ts` | number | 毫秒时间戳（墙钟） |
| `visibility` | `ui \| internal` | `internal` 不推送渲染进程 |
| `payload` | object | 见下表 |

排序保证：**单任务内按 `seq` 全序**；跨任务无全局顺序。UI 断线后按 `seq` 重同步。

### 6.2 事件表

#### 会话与任务

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `session.created` | 会话落库后 | `sessionId, workspaceId, mode, modelEndpointId, title` |
| `session.updated` | 标题/模式外字段变更 | `sessionId, changed[]` |
| `session.archived` | 归档成功 | `sessionId, reason` |
| `turn.started` | 发起一次模型回合 | `turnId, taskId, stepId, contextManifestRef` |
| `turn.ended` | 回合闭合（含异常/中断） | `turnId, reason ∈ stop\|tools\|cancel\|error\|interrupted, finishReason?, synthetic` |
| `task.created` | T01 通过 | `taskId, sessionId, goal, mode, scope[], constraints[], budget{}` |
| `task.state_changed` | 任意合法迁移 | `from, to, reasonCode, reason?, at` |
| `task.paused` | T15 | `reason ∈ user\|budget\|loop\|model\|system, detail` |
| `task.resumed` | T16 | `fromState, driftDetected, driftFiles[]` |
| `task.recovered` | T21/T22 | `fromSeq, reconciled[], unknownOutcomeCalls[]` |
| `task.completed` | T12 | `summary, stepsDone, filesChanged, checkpointIds[], usage{inputTokens, outputTokens, wallMs}` |
| `task.failed` | T19 | `stepId?, code, message, retryable, partialChanges, checkpointIds[]` |
| `task.cancelled` | T18 | `by ∈ user\|policy, inFlightCallId?, appliedFiles[]` |

#### 计划与步骤

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `plan.ready` | T02 | `planId, goal, steps[{stepId, intent, tools[], targets[], risk, acceptance}], budget, warnings[]` |
| `plan.updated` | 用户编辑步骤 | `planId, previousPlanId, changeType ∈ edit\|reorder\|add\|remove, steps[]` |
| `plan.approved` | T04 | `planId, approvedBy, scope ∈ once\|task` |
| `plan.rejected` | T05 | `planId, reason?` |
| `step.started` | 进入步骤 | `stepId, intent, tools[], targets[], risk` |
| `step.completed` | 步骤验收通过 | `stepId, acceptance, evidence{files[], commands[], tests?}` |
| `step.failed` | 步骤失败 | `stepId, code, retryable, attempt` |
| `todo.updated` | Agent 写 TODO | `listId, revision, items[{id, title, status, order}]` |

#### 工具

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `tool.requested` | 收到 `tool.invoke` | `callId, tool, argsSummary, argsHash, risk, sideEffects[], timeoutMs, targets[]` |
| `tool.approval_required` | 无有效授权 | `callId, approvalRequestId, risk, policy, scopes[], expiresAt, preview{command?, paths?, domains?}` |
| `tool.approved` | 审批通过并签发令牌 | `callId, approvalId, scope, approvedBy, expiresAt` |
| `tool.denied` | 审批拒绝 | `callId, approvalId, reasonCode, deniedBy` |
| `tool.started` | 工具开始执行 | `callId, startedAt` |
| `tool.progress` | 执行中（100ms 节流） | `callId, phase, percent?, message?, bytesOut?` |
| `tool.result` | 工具终态 | `callId, status, outputSummary, artifacts[], diffRef?, error?, metrics{durationMs, bytesIn, bytesOut}` |
| `tool.timeout` | 硬超时并已终止 | `callId, timeoutMs, killResult ∈ killed\|kill_failed` |
| `tool.cancelled` | 取消生效 | `callId, reason ∈ user\|task_cancel\|pause` |
| `tool.batch_started` | 批次开始调度 | `batchId, callIds[], groups[{mode, callIds[], barrierKey?}], maxParallel` |
| `tool.batch_settled` | 批次全部结算 | `batchId, executed, synthesized, failed, notExecutedCallIds[], durationMs` |
| `approval.asked` | 进入审批等待 | `approvalRequestId, callId, risk, policy, scopes[], expiresAt` |
| `approval.decided` | 审批决定产生 | `approvalRequestId, callId, decision, scope?, decidedBy, reason, expiresAt?, consumed` |
| `approval.policy_changed` | 审批策略变更 | `from, to, changedBy, source ∈ user\|enterprise\|project, effectiveAt` |

#### 变更与快照

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `diff.proposed` | 虚拟变更集生成 | `diffId, taskId, stepId, files[{path, changeType ∈ add\|modify\|delete, added, removed, baselineHash, newHash, binary}], summary` |
| `diff.reviewed` | 用户提交审阅决定 | `diffId, acceptedHunks[], rejectedHunks[], acceptedFiles[], rejectedFiles[]` |
| `diff.applied` | 原子写完成 | `diffId, appliedFiles[], skippedFiles[], conflicts[{path, reason}], checkpointId` |
| `diff.rejected` | 全部拒绝 | `diffId, reason` |
| `checkpoint.created` | 快照完成 | `checkpointId, taskId, trigger ∈ pre_apply\|manual\|pre_restore\|stage, fileCount, bytes, manifestHash, dedupeRatio` |
| `checkpoint.restore_started` | 开始恢复 | `checkpointId, preRestoreCheckpointId, files[]` |
| `checkpoint.restored` | 恢复并校验完成 | `checkpointId, restoredFiles[], verified, conflicts[]` |
| `checkpoint.failed` | 恢复/创建失败 | `checkpointId, code, phase ∈ write\|verify\|apply, preservedState` |
| `checkpoint.retention_exceeded` | 保留超限时的一次回收/告警结算 | `taskId, beforeCount, afterCount, milestoneCount, reclaimedIds[], protectedIds[], oldestLastReferencedAt, reason ∈ reclaimed\|no_candidate\|all_protected` |

> **checkpoint 保留与回收**：数量阈值与“里程碑不回收”的基线只在 `prd/01` §6.2/§6.8 与 `F-AGT-06` 定义（本文不复述数值）；回收前必须确认无未关闭 diff 引用，不可回收五类见 `prd/01` §6.2。每次**超限结算**（无论是否真的回收）都写 `checkpoint.retention_exceeded`：`reason=reclaimed` 表示本轮回收了 `reclaimedIds[]`；`no_candidate`/`all_protected` 表示超限但未回收（属告警，不得降级为强制删除）。

#### 上下文与模型

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `context.built` | 每回合组装完成 | `turnId, layers[{name, tokens, items}], totalTokens, windowTokens, ratio` |
| `context.compressed` | 压缩完成后的一次性摘要（UI 投影，非事务真相） | `fromTokens, toTokens, droppedMessages, preservedItems[], summaryRef` |
| `context.compaction_started` | 压缩事务开启并加锁 | `compactionId, fromSeq, toSeq, fromTokens, windowTokens, triggerRatio` |
| `context.compaction_summary` | 摘要生成并通过校验 | `compactionId, summaryRef, summarySchemaVersion, summaryTokens` |
| `context.compaction_finished` | 事务提交完成 | `compactionId, replaceEventId, toTokens, shadowedSeqs[], droppedCount` |
| `context.compaction_aborted` | 失败/中断并回滚 | `compactionId, reason ∈ summary_invalid\|timeout\|crashed\|cancelled, rolledBackToSeq` |
| `context.replace` | 模型可见替换（唯一入口） | `compactionId, startSeq, endSeq, shadowedSeqs[], summaryRef, op=replace` |
| `context.budget_warning` | 比例 ≥80% / ≥90% | `ratio, threshold, action ∈ compress\|reduce_retrieval\|pause` |
| `model.request_started` | 发起请求 | `turnId, endpointId, model, stream, estimatedInputTokens` |
| `model.text_delta` | 收到文本增量 | `turnId, delta, index` |
| `model.tool_call_delta` | 收到工具调用增量 | `turnId, index, id?, name?, argsDelta?` |
| `model.usage` | 收到 usage 或本地估算 | `turnId, inputTokens, outputTokens, cachedTokens?, source ∈ provider\|estimate` |
| `model.error` | 模型错误 | `turnId, code, errorClass, message, retryable, partial, attempt` |
| `model.request_done` | 流结束 | `turnId, finishReason ∈ stop\|length\|tool_calls\|content_filter, durationMs` |
| `model.attempt_started` | 每次尝试发起前 | `turnId, attempt, endpointId, model, requestHash, estimatedInputTokens` |
| `model.attempt_ended` | 每次尝试结束 | `turnId, attempt, status ∈ ok\|error\|cancelled\|timeout, errorClass?, partial, usageRef?, durationMs` |
| `model.retry_decided` | 运行时决定重试与否 | `turnId, attempt, decision ∈ retry\|stop\|switch_endpoint, reason, retryAfterMs?` |
| `subagent.spawned` | 子会话创建成功 | `activationId, parentTaskId, childSessionId, mode ∈ fork\|spawn, depth, toolScope[]` |
| `subagent.message` | 父↔子发送消息 | `activationId, direction ∈ parent_to_child\|child_to_parent, bytes` |
| `subagent.result` | 子任务终态回收 | `activationId, status ∈ ok\|error\|cancelled\|timeout, outputRef?, usage, artifacts[]` |

#### 通用

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `notice` | 需要用户感知的提示 | `level ∈ info\|warn\|error, code, message, actions[]` |

### 6.3 事件约束

1. 状态变更类事件（`task.*`、`plan.*`、`diff.applied`、`checkpoint.*`）必须持久化到 `task_events`；`model.text_delta` 与 `tool.progress` 不持久化（仅内存+UI）。
2. 每个事件必须通过 `packages/contracts/events` 的 Zod schema 校验；不合法事件在主进程丢弃并记 `ASTER-INTERNAL-EVENT-SCHEMA`。
3. UI 只消费 `visibility=ui`；`internal` 仅用于诊断与审计。
4. 大字段（diff、输出、截图）只放引用（`diffRef`/`artifacts.ref`），事件体内不放正文。
5. **日志可见 ≠ 模型可见**：`context.compaction_*`、`approval.*`、`turn.*`、`model.attempt_*`、`subagent.*` 均为 log-only，写入 `task_events` 但不自动进入模型上下文；只有 `context.replace` 与显式的运行时上下文摘要可以改变模型看到的历史。

### 6.4 显式 span 与录制回放（改造后采纳）

**span 层级**（由事件投影生成，不是独立写入通道）：

| 层级 | `kind` | 父子关系 | 关键属性 |
|---|---|---|---|
| 任务 | `task` | 根 | `taskId, mode, planSteps, outcome` |
| 步骤 | `step` | task → step | `stepId, toolCalls, retries, durationMs` |
| 回合 | `turn` | step → turn | `turnId, attempt, finishReason, partial` |
| 工具调用 | `tool_call` | turn → tool_call | `callId, tool, status, queueMs, durationMs, settledBy` |
| 模型尝试 | `model_attempt` | turn → model_attempt | `attempt, endpointId, errorClass, firstTokenMs` |

约束：

1. span 只引用事件 ID 与标量属性，不复制正文；写入独立的 `spans` 投影表（可由事件重建），**不得**成为状态真相。
2. span 缺失只影响可观测性，不得阻塞任务；span 与事件冲突时以事件为准。
3. 耗时类指标（`queueMs`/`durationMs`/`firstTokenMs`）必须来自 span，禁止在事件里重复记录。

**录制回放**（用于回归测试）：

| 项 | 规则 |
|---|---|
| 录制边界 | 网关/provider 适配层：请求信封（脱敏后）+ 归一化事件序列 |
| 存储 | `fixtures/provider/<provider>/<case>.jsonl`，不含真实密钥与用户正文 |
| 回放 | 单测直接重放 `parseStream` 输入，断言事件序列、`partial` 与 `errorClass` 与录制一致 |
| 匹配 | 用 `request_hash` 定位 fixture；hash 不含密钥与正文 |
| 隐私 | 默认关闭；开启需用户显式确认；录制文件不进入业务库、不随诊断包上传 |
| 限制 | 回放不得产生真实网络请求；回放失败即判定适配层回归 |

---

## 7. 权限审批模型

### 7.1 风险分级

| 等级 | 定义 | 示例 |
|---|---|---|
| R0 | 只读，或仅修改任务内状态（TODO/提示），无工作区/进程/网络副作用 | `fs.read_file`、`search.*`、`diag.get`、`todo.write` |
| R1 | 工作区内写入/本地内部存储 | `fs.propose_patch`、`fs.apply_patch`、`checkpoint.create/restore`、模板应用、市场安装 |
| R2 | 执行进程、浏览器动作、外部 MCP | `term.run`、`term.start`、`browser.navigate/click/type`、`mcp.call` |
| R3 | 系统/网络/脚本执行 | `browser.evaluate`、`screen.capture`、企业策略禁止项 |

### 7.2 默认策略（企业策略可加严，不可放宽）

| 操作 | Builder（IDE） | SOLO | 企业可配置 |
|---|---|---|---|
| R0 | 自动 | 自动 | 可审计 |
| R1 提案 | 自动（不落盘） | 自动 | — |
| R1 应用 | 每次 diff 审阅确认；可按任务预授权同一 diff | 任务范围内预授权（仅限 `scope` 路径）；范围外逐次 | 可强制逐次 |
| R1 删除文件 | 每次确认 | 每次确认 | 可禁止 |
| R2 命令 | 每次确认；允许「本任务」白名单（测试/lint/build） | 任务内预授权白名单；危险命令逐次 | 可强制逐次/禁止 |
| R2 浏览器导航 | 每次确认 | 任务内预授权（域名白名单内） | 域名白名单 |
| R3 | 每次确认，不可任务级预授权 | 同左 | 可完全禁止 |

优先级：**企业策略 > 项目策略 > 用户设置**。冲突时取更严格者。

### 7.3 危险命令拦截（denylist，命中即 R3 强确认或直接拒绝）

| 类别 | 规则示例 |
|---|---|
| 文件系统破坏 | `rm -rf /`、`rm -rf ~`、`mkfs*`、`dd of=/dev/*`、`shred`、`truncate` 根路径 |
| 权限提升 | `sudo`、`su`、`runas`、`chmod -R 777 /`、`chown -R` 根路径 |
| 远程代码执行 | `curl ... \| sh`、`wget ... \| bash`、`iwr ... \| iex` |
| 版本库破坏 | `git push --force`、`git reset --hard`、`git clean -fdx`（一律 R3） |
| 系统配置 | `reg delete`、`format`、`diskpart clean`、`bcdedit` |
| 凭据读取 | `cat ~/.ssh/*`、`security find-generic-password`、读取 `.env` |

实现约束：先做 shell AST 解析（`shell-quote`/`bash-parser`），对每个 pipeline 段落匹配规则；禁止仅做字符串包含匹配（可被引号/变量绕过）。

### 7.4 路径授权

1. 所有路径先 `realpath`，再做「根目录前缀 + 分隔符」校验；禁止字符串 `startsWith` 裸比较。
2. 不跟随符号链接到工作区外；工作区内符号链接解析后仍需在根内。
3. 大小写：macOS/Windows 默认不敏感，比较时统一 `casefold` 并保留原路径展示。
4. 写操作额外校验：目标父目录存在、非只读挂载、非 `.git` 内部对象（除用户显式操作 git 命令）。

---

## 8. 上下文构建与自动压缩

### 8.1 预算分配（输入侧）

| 层 | 内容 | 占比 | 上限 |
|---|---|---|---|
| 系统与安全 | 身份、安全边界、工具规则、不可信内容声明 | 8% | 固定 |
| 规则 | 企业/项目/用户规则（按优先级合并） | 7% | 20k tokens |
| 仓库地图 | 目录、关键文件、符号摘要 | 10% | 30k tokens |
| 检索片段 | 相关代码/符号/测试 | 35% | 80k tokens |
| 对话 | 当前会话消息与摘要 | 25% | 60k tokens |
| 工具结果 | 最近工具输出与摘要 | 15% | 40k tokens |
| 输出预留 | 模型回答 | 另计 | `clamp(10% × window, 4096, 32768)` |

硬约束：`输入 tokens + 输出预留 ≤ 0.9 × 模型窗口`（FF-06）。

### 8.2 组装顺序（高优先级先占位）

1. 用户当前指令与显式 `@` 引用。
2. 企业策略与项目规则中的硬约束。
3. 当前选区/打开文件/光标附近代码。
4. 检索到的相关符号与测试。
5. 仓库地图。
6. 对话摘要与最近 8 条消息。
7. 工具结果（时间倒序，按内容哈希去重）。

### 8.3 Token 估算

| 内容 | 估算规则 |
|---|---|
| ASCII | `ceil(chars / 4)` |
| CJK | `ceil(chars / 1.5)` |
| 代码 | 按 ASCII 规则，额外 +10% 安全余量 |
| 图片 | 按模型声明；未声明则禁用图片输入 |
| 总计 | 上述求和后 +10% 安全余量；与 provider usage 偏差 >20% 时以 provider 为准并记录 `ASTER-MODEL-TOKEN-DRIFT` |

### 8.4 压缩算法

```text
触发：estimated_input > 0.8 × (window - output_reserve)
目标：压缩到 ≤ 0.6 × (window - output_reserve)
步骤：
0) 选择区间：从最旧消息向后累计，切点必须落在「完整工具配对」之外；
   区间内每个 assistant 的 tool_calls 与其全部 tool_result 必须同进同出。
1) 固定保留（永不压缩）：用户约束、企业/项目硬规则、当前目标、验收条件、
   未完成步骤、文件路径、符号名、错误码、审批记录、checkpoint 引用。
2) 工具结果：仅保留最近 3 条完整结果；更早的替换为
   {tool, status, summary ≤200 字, artifactRef}；
   若某次调用的结果条数不足（N 个 tool_call < N 个 tool_result），整组保留，不得部分裁剪。
3) 对话：将最近 8 条之前的消息生成结构化摘要
   ConversationSummary{ goals[], decisions[], openQuestions[], filesTouched[], errors[] }。
4) 检索：按相关性分数从低到高丢弃；同文件只保留最新版本。
5) 仓库地图：仅保留与当前目标相关的 2 层目录 + Top 50 符号。
6) 若仍超限：检索层 35%→20%→10%，再降仓库地图 10%→5%；不得丢弃第 1 步内容。
7) 仍超限：暂停任务，返回 ASTER-MODEL-CONTEXT，建议缩小范围或切换更大窗口模型。
```

可选的更保守策略（P1）：在满足第 1 步与配对完整性的前提下，保留最近 16% 可用窗口的原文，优先压缩更早的工具结果。该项属于**并存选项**，不替换上述 0.8/0.6 阈值。

### 8.5 压缩事务与不变量

压缩不是「删几条消息」，而是一次带锁的日志事务。不变量如下（逐条必须测试）：

| 编号 | 不变量 | 违反后果 |
|---|---|---|
| C-01 | **配对完整**：压缩区间不得将 `tool_calls` 与对应 `tool_result` 拆到区间内外 | provider 返回 400，或模型看到「有调用无结果」 |
| C-02 | **单点提交**：模型可见变更只允许一条 `context.replace`，携带 `startSeq/endSeq/shadowedSeqs/summaryRef` | 逐条删除无法原子回滚，恢复后历史不自洽 |
| C-03 | **序号可复盘**：`shadowedSeqs` 必须列出被遮蔽消息的序号，可从日志重建压缩前后视图 | 无法回答「当时到底丢掉了什么」 |
| C-04 | **无孤儿摘要**：`compaction_started` 之后必须要么 `compaction_finished`，要么 `compaction_aborted` | 崩溃后无法判定摘要是否生效 |
| C-05 | **失败不落盘**：摘要非法、超时、被取消时，不写 `context.replace`，上下文保持压缩前状态 | 「压缩了一半」比不压缩更危险 |
| C-06 | **锁互斥**：同一会话同一时刻只允许一个压缩事务 | 两个压缩并发会互相覆盖区间 |

事务顺序（必须按此实现）：

```text
1) compaction_started    ← 先写并获取会话级压缩锁，记录 fromSeq/toSeq
2) 生成摘要（模型调用，带超时）
3) compaction_summary    ← 摘要通过 schema 校验后写；失败则 compaction_aborted
4) context.replace       ← 唯一改变模型可见历史的事件
5) compaction_finished   ← 写 toTokens、shadowedSeqs、droppedCount，释放锁
```

恢复规则：

1. 有 `started` 无 `finished`/`aborted` → 视为孤儿事务：释放锁，丢弃摘要，回滚到 `fromSeq`；写 `context.compaction_aborted(reason=crashed)`。
2. 有 `started` + `summary` 无 `replace` → 摘要可保留在 blob 供诊断，但**不得**生效。
3. 有 `replace` 无 `finished` → 以 `replace` 为准补齐 `finished`，再重算 token 压力；不重复压缩同一区间。
4. 压缩区间若与恢复后的历史不匹配（`endSeq` 超出当前末尾）→ 放弃该事务，重新计量后重试。

### 8.6 可见性与失败

- UI 显示「已压缩 N 条消息」与保留项清单，可展开查看 `summaryRef` 对应的原文（本地会话）；同时显示被遮蔽的 `shadowedSeqs` 区间，支持「回到压缩前」。
- 压缩失败（模型不可用/摘要非法）：不静默丢弃；降级为「规则裁剪 + 提示用户」；若仍超限则暂停。
- 每次请求记录生效规则集合、压缩事务 ID 与压缩结果哈希，写入 `context_snapshots` 便于复盘。

---

## 9. 并发会话与 IDE/SOLO 状态同步

### 9.1 并发限制

| 资源 | 限制 | 超出行为 |
|---|---|---|
| 活动任务/应用 | 2（企业可配 1–4） | `TASK_QUOTA_EXCEEDED`，排队（FIFO） |
| 活动任务/会话 | 1 | 新任务排队或提示 |
| 并行只读工具/任务 | 4 | 排队 |
| 单批次并行调用 | 4（`maxParallelToolCalls` 只可 ≤4，不可放大） | 超出排队；配额非法直接拒绝批次 |
| 并行子 agent/父任务 | 2 | 排队；超限返回 `SUBAGENT-QUOTA-EXCEEDED` |
| 存活子 agent/应用 | 8 | 拒绝 `subagent.spawn` |
| 写操作 | 按文件串行；全局 apply 锁 1 | 等待 ≤30s，超时失败 |
| 模型并发请求/端点 | 4 | 排队；超过 8 触发告警 |
| UI 事件队列 | 2000 条 | 先丢 `tool.progress`，再强制 resync |

文件写锁键 = `workspaceId + ":" + sha256(realpath)`；锁 TTL 30s，持锁方每 10s 心跳。

### 9.2 状态同步机制

1. **单一真相**：状态只在 Agent Runtime 内变更；主进程持久化；UI 投影。
2. **序号**：每任务 `seq` 单调；UI 保存 `lastSeq`。
3. **重同步**：UI 启动/重连/检测到 `seq` 缺口时调用 `aster.v1.agent.resync {taskId, lastSeq}`：
   - 缺口 ≤1000：返回缺失事件数组；
   - 缺口 >1000 或任务状态不明：返回 `task.snapshot`（当前状态 + 最近 200 事件 + 计划 + 工具摘要）。
4. **多窗口**：任务有唯一 `ownerWindowId`；owner 可审批；其他窗口只读订阅。窗口关闭时 owner 转移给最近活跃窗口；无窗口则任务转 `paused`。
5. **模式切换**：IDE ↔ SOLO 切换仅影响新任务默认策略与布局；运行中任务保持原模式，不迁移状态。
6. **幂等消费**：UI 按 `eventId` 去重；重复事件丢弃。

### 9.3 事件丢失与背压

- 主进程 → UI 使用 `MessagePort` 直传；发送失败或队列满时，标记 `desync`，主动推送 `task.snapshot`。
- 状态变更事件不得丢；仅 `model.text_delta`、`tool.progress` 可合并（100ms 窗口）。

### 9.4 并发上限与回收

并发不是「能开多少开多少」，而是「开出去的必须能收回」。

| 规则 | 内容 |
|---|---|
| 配额归属 | 批次并行额度计入任务；子 agent 额度独立计数，避免子任务挤占父任务的工具并发 |
| 获取顺序 | 先取子 agent 槽位，再取批次并行槽位；固定顺序以避免死锁 |
| 排队 | 同优先级 FIFO；子任务不得插队抢占父任务的只读额度 |
| 回收触发 | 正常结束、失败、取消、超时、父任务进入终态 |
| 回收内容 | 释放槽位 + 关闭子会话临时资源 + 归还模型请求配额 + 写 `subagent.result` |
| 泄漏判定 | 槽位持有超过 `maxWallMs` 仍无 `subagent.result` → 标记 `leaked`，强制回收并告警 |
| 计数自检 | `存活子 agent` 必须等于 `subagent.spawned − subagent.result`；不一致时触发自检并拒绝新 spawn |

死锁预防：任务在等待子 agent 结果时不得持有全局 apply 锁；如需写文件，先释放锁、再等待、再重新获取。

---

## 10. 子 agent 生命周期与权限继承边界

### 10.1 定位

spec 原版本没有子 agent 章节，本节是**新增能力**；它不改变既有任务状态机，而是以「父任务下的子会话」形式并存。

用途：并行调研、独立评审、批量只读检索等可并行工作。**不用于**绕过审批、扩大写入范围或规避任务预算。

### 10.2 协议

```text
subagent.spawn {
  parentTaskId, parentSessionId,
  mode: "fork" | "spawn",
  seed: "completed_turns_only" | "none",
  depth, depthLimit,
  toolScope: string[]          // 必须是父工具域的子集
  modelEndpointId?,
  task: string,
  outputSchema?
} → { activationId, childSessionId }

subagent.result { activationId } → { status, outputRef?, usage, artifacts[] }
subagent.cancel { activationId, reason }
subagent.message { activationId, direction, text ≤8KB }
```

事件见 §6.2（`subagent.spawned/message/result`）。

### 10.3 种子：只继承「已完成 turn」前缀

| 规则 | 内容 |
|---|---|
| fork 种子 | 仅复制父会话中**已闭合**（存在 `turn.ended`）的 turn；进行中的 turn 不复制 |
| 一次性快照 | 复制是时点快照；之后父会话新增内容不流入子会话 |
| 压缩后视图 | 若父会话已压缩，种子传「压缩后视图 + `summaryRef`」，不传被遮蔽的原始消息 |
| spawn 模式 | 不复制历史，仅传 `task` 与显式上下文 |
| 种子体积 | 超过父窗口 30% 时先对种子做一次独立压缩；压缩失败降级为 `seed=none` 并提示 |

### 10.4 权限边界（不继承 authority）

| 禁止继承 | 说明 |
|---|---|
| 父审批令牌 | 令牌绑定 `taskId + callId`，子会话 `taskId` 不同，天然失效；实现上仍必须显式拒绝父令牌 |
| 父任务级预授权 | SOLO 的计划预授权不传递给子会话（与 ADR-018 的边界在此收窄） |
| 父工具全集 | 子会话工具域 = `toolScope`，必须是父域子集；R3 默认不在子域内 |
| 父工作区写锁 | 子会话写文件必须走同一 apply 锁 + checkpoint 流程，不得直接写 |
| 父预算 | 子会话有独立 `maxToolCalls`，但计入父任务合计；父预算耗尽时级联暂停 |

审批：子会话的 R1/R2 重新审批；`never` 策略对子会话同样生效；审批事件归属 `childSessionId`，审计链保留 `parentTaskId`。

### 10.5 深度与并发

- `depthLimit` 由父显式传入，默认 1（只允许一层子 agent），硬上限 3。
- `depth >= depthLimit` 时 `subagent.spawn` 返回 `SUBAGENT-DEPTH-EXCEEDED`。
- 单父任务并行子 agent ≤2；应用存活子 agent ≤8（§9.1）。

### 10.6 结果回收、失败隔离与级联取消

| 场景 | 行为 |
|---|---|
| 子任务正常结束 | 必发 `subagent.result(status=ok)`；父任务在回合边界或显式请求时读取 `outputRef` |
| 子任务失败 | 必发 `subagent.result(status=error)`；**不得**修改父任务状态，也不得向父上下文注入失败文本；是否重试由父决定 |
| 子任务超时 | `status=timeout`，槽位立即释放 |
| 父任务取消/完成 | 级联 `subagent.cancel`；子任务 `graceMs` 内未结束则终止其进程与工具；父进入终态后子会话转为只读 |
| 子会话崩溃 | 不污染父会话状态机；父收到 `subagent.result(status=error, reason=child_crashed)` |
| 结果未取回 | 保留 ≤24h 后按会话归档策略清理；未取回不阻塞父任务完成 |

约束：子 agent 的结果**只能是数据**（文本 / artifact 引用），不得携带「建议父任务执行某工具」的可执行指令；父任务据此行动时仍走自己的审批。

### 10.7 不作为普通工具暴露

默认由运行时内部 API 提供。若以工具形式暴露，必须复用 13 文档的 `ToolDescriptor`（`risk=R1`、`requiresApproval=policy`），并受 `depthLimit` 与配额约束。理由：子 agent 是资源放大手段，放任模型自建会绕过任务预算。

---

## 11. 关键取舍、失败模式与不可逆性

| 决策 | 取舍 | 失败模式 | 不可逆性 |
|---|---|---|---|
| 单 Agent Runtime 进程承载全部任务 | 进程数少、共享上下文缓存 | 一次崩溃影响全部活动任务（但有 journal 恢复） | 低：可改为每任务进程，契约不变 |
| 单写者 SQLite | 无跨进程写冲突、审计简单 | 高频事件写入成为瓶颈（>500 events/s 需批写） | 中：改为多写需重构事务与锁 |
| 事件溯源 + 快照 | 可恢复、可审计、可重放 | 日志膨胀；重放慢 | 中：日志格式一旦发布需长期兼容 |
| 审批 TTL 300s | 安全窗口小 | 用户思考过久需重新审批（体验损失） | 低：可调阈值 |
| 任务内预授权（SOLO） | 减少打断 | 预授权范围过大导致越权（用路径白名单与危险命令逐次约束） | 中：策略一旦被用户依赖，收紧会引发投诉 |
| 写操作全局 apply 锁 | 快照与写入原子 | 多任务写不同目录也被串行，吞吐下降 | 低：可按目录分片 |
| 压缩只允许单条 `context.replace` 提交 | 恢复可判定、可原子回滚 | 大区间替换后 UI 需重建投影 | 低：替换事件格式即契约 |
| 工具批次屏障 | 结果顺序与审计一致 | 并行度低于「全量 `Promise.all`」 | 低：可按执行属性调优 |
| 审批 fail-closed | 安全 | 审批 UI 缺失时任务不可执行（体验损失） | 中：默认放行一旦形成依赖，收紧会引发事故 |
| 子 agent 不继承权限 | 越权面收敛 | 子任务重复审批，体验变慢 | 中：权限继承一旦开放难以收回 |
| 重试决策上移 runtime | 语义集中、可审计 | runtime 复杂度上升；依赖网关错误分类质量 | 低：错误分类表可扩展 |

---

## 12. 待实测（本节）

| 编号 | 事项 | 验证方法 | 判定阈值 | 归属 |
|---|---|---|---|---|
| T-12-01 | 事件批写吞吐与恢复时间 | 生成 10 万事件，测写入与重启重放 | 写入 ≥500 events/s；恢复 ≤3s | Agent 平台 |
| T-12-02 | kill -9 在各阶段的恢复正确性 | 故障注入 7 个阶段 × 20 次 | 半写文件 0；unknown_outcome 均有提示 | 客户端架构 |
| T-12-03 | 审批令牌 HMAC 方案是否满足企业密钥管理要求 | 安全评审 + 渗透测试 | 无重放/无越权/密钥不落盘 | 安全 |
| T-12-04 | 上下文估算与真实 token 偏差 | 对比 200 次真实请求 usage | 偏差 ≤20%（P95） | Agent 平台 |
| T-12-05 | UI 事件背压阈值 | 模拟 30 token/s + 工具高频进度 | 无状态事件丢失；resync 成功 | 客户端 |
| T-12-06 | 2 任务并发的内存与写锁竞争 | 双任务各 100 次写 | 内存 ≤1.8GB；写锁等待 P95 ≤300ms | 客户端架构 |
| T-12-07 | 压缩事务崩溃恢复 | 在 `started/summary/replace` 三个点各 `kill -9` 20 次 | 孤儿摘要 0；配对破坏 0；恢复后请求无孤立 `tool_result` | Agent 平台 |
| T-12-08 | 批次中断的结果完整性 | 10 个调用，在第 5 个发起后取消 | `results.length=10`；后 5 个 `not_executed`；顺序不变 | Agent 平台 |
| T-12-09 | 审批服务缺失时的行为 | 杀掉审批 UI 与策略进程 | R1–R3 全 `denied`；`asked/decided` 成对；0 放行 | 安全 |
| T-12-10 | 子 agent 权限隔离与回收 | 子会话尝试使用父令牌、超配额、父取消 | 父令牌 100% 拒绝；槽位回收 ≤5s；无泄漏计数 | Agent 平台 |
| T-12-11 | 录制回放的回归有效性 | 5 类 provider fixture 各回放 100 次 | 事件序列一致率 100%；0 真实网络请求 | 模型网关 |

---

## 13. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 会话/任务状态机、工具协议、40+ 事件、审批模型、上下文压缩、并发同步 | Sam（@sam） |
| v0.2 | 2026-11-03 | 新增压缩事务不变量（§8.5）、工具批次与屏障（§5.7）、审批 fail-closed 契约（§5.8）、中断闭合（§4.5）、子 agent 生命周期（§10）、并发上限与回收（§9.4）、span 与录制回放（§6.4）；新增 INV-13–17 与 18 个事件 | Sam（@sam） |
| v0.3 | 2026-11-03 | A-02 裁决：§5.6 审批等待窗口 90s → **300s**，90s 降级为**软提醒**（不产生决定）；补“超时不自动重试、手动重发须换新 `approvalRequestId`”，同步 §5.8 与原则 9；A-03 裁决：§6.2 新增 `checkpoint.retention_exceeded` 事件（保留超限的回收/告警结算）并注明数量阈值只在 `01` 定义 | Sam（@sam） |
| v0.4 | 2026-11-03 | 删除 `project`（项目级）授权档：原则 4、§5.4 令牌 `scope` 枚举（`once \| task`）、§5.4 作用域与授权作用域行同步收敛；R3/删除/危险命令/网络出口变更只接受 `once`；补预授权运行时语义（到期即失效、逐次校验、不跨任务继承），有效期数值只在 `01` F-AGT-02 定义、本文不复述；依据 `01` F-AGT-02 v0.3 与 `37` D-37-02 | Sam（@sam） |

---

## 附录 A 机制来源与许可边界

本版仅吸收**机制思想**，全部条文由本项目自行重写；未复制任何第三方仓库的代码、注释、文档段落或图表，也未因此新增任何运行时依赖。

| 机制 | 来源仓库（仅作思想出处） | 采用方式 | 许可结论 |
|---|---|---|---|
| 压缩事务化、工具配对边界、单点替换 | deepseek-harness | 改造后采纳：保留本项目 0.8/0.6 阈值与摘要 schema，补事务与配对不变量 | 仓库根 MIT；本项目未复制代码，无需继承许可义务 |
| 工具批次分组与中断合成 | deepseek-harness、pi | 改造后采纳：以 `executionMode` 映射到既有 `concurrency`，保留全局并发 4 | 同上；pi 为 MIT，本方案未引入其代码 |
| 审批 fail-closed 与审计对 | deepseek-harness | 改造后采纳：保留 HMAC 令牌绑定与 TTL，补默认拒绝与成对审计 | 同上 |
| 子 agent 只继承已完成 turn、不继承 authority | deepseek-harness | 改造后采纳：新增章节，权限以「子工具域 + 重新审批」表达 | 同上 |
| 显式 span 与录制回放 | pi、deepseek-harness | 改造后采纳：以本项目事件投影生成 span、以 provider fixture 回放（§6.4），不引入其 telemetry 包 | MIT；未引入代码 |
| ReAct 轨迹、GSSC 分层、轻触式压缩等概念 | hello-agents | **不采纳**：仅确认概念与业界一致，不引用其表述、不复制其代码/图 | CC BY-NC-SA 4.0，NonCommercial + ShareAlike，商业闭源项目禁止复制或改编其表达 |

**明确排除的依赖**（在本仓库任何产线代码、构建脚本与打包清单中均不得出现）：

- `@anthropic-ai/claude-agent-sdk`：自定义许可（`SEE LICENSE IN README`），非标准 OSI 许可。
- `@deepseek-ai/libreoffice-kit`：MPL-2.0，文件级 copyleft。
- 任何 deepseek-harness / pi 的源码 vendoring；如需参考实现，只允许「读源码后自行重写并保留设计说明」。

如将来确需复用 MIT 代码，必须同时满足：源码头保留版权声明、在 `THIRD_PARTY_NOTICES.md` 登记来源仓库/commit/文件/修改说明，并经法务复核。当前版本不触发该流程。
