# 12 Agent 运行时协议

> 文档编号：12 ｜ 版本：v0.1 ｜ 状态：已定（阈值标 `待实测` 者除外）
> 作者：Sam（@sam） ｜ 日期：2026-11-02
> 上游：`04-技术架构方案.md` 第 5–6 节、`01-总PRD.md` 5.4/6.1–6.3
> 下游：`13-工具定义清单.md`、`14-模型网关与Provider.md`、`15-数据模型与接口清单.md`、`16-测试与发布.md`

---

## 0. 结论先行

1. **会话（Session）≠ 任务（Task）**：会话是上下文容器，任务是可回滚的执行单元；一个会话同一时刻最多 1 个活动任务。
2. **状态机是唯一真相**：所有状态迁移先写日志（WAL 式 `task_events`）再产生副作用；UI 只是投影，不得自行推导状态。
3. **写路径三段式**：`propose_patch`（虚拟变更集）→ `checkpoint`（快照）→ `apply_patch`（原子写）。缺任一段即拒绝。
4. **审批令牌是最小权限载体**：绑定 `taskId + callId + argsHash + risk`，单次使用，TTL 300s，跨参数/跨任务/重放一律拒绝。
5. **IDE 与 SOLO 共用同一运行时**，差异只体现在默认审批策略、阶段检查点与展示层；不存在第二套执行逻辑。
6. **中断可恢复的前提是「副作用可判定」**：只读操作可安全重放；写操作与命令一律先判定再决定，禁止静默重试。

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
| `rate_limit`（模型） | 是 | 2 | 尊重 `Retry-After`，上限 30s | — |
| `server`（5xx，模型） | 是 | 2 | 指数退避 | 熔断见 14 |
| `auth` / `quota` | 否 | 0 | — | 引导重新配置 |
| `approval_denied` | 否 | 0 | — | 可改计划 |
| `write_conflict` / `file_changed` | 否 | 0 | — | 要求重读/合并 |
| `command_blocked` | 否 | 0 | — | 安全拦截 |
| 非幂等工具超时 | 否 | 0 | — | 标记 `unknown_outcome` |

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
  risk, scope: "once" | "task" | "project",
  issuedAt, expiresAt, nonce
}
```

| 规则 | 值 |
|---|---|
| 签发者 | 主进程 `ApprovalService`，会话密钥每次启动随机生成 |
| 绑定 | `taskId + callId + tool + argsHash + risk`，任一不符拒绝 |
| TTL | 300s；`expiresAt` 由服务端时钟决定 |
| 使用 | 单次；使用后立即标记 `consumed` |
| 作用域 | `once` 仅本 call；`task` 覆盖同一 `stepId` 内同工具的后续调用，但每次仍校验 `argsHash` 与风险，参数变化需重新确认；`project` 仅 R1 且仅对计划中声明的路径前缀生效 |
| 撤销 | 任务取消/暂停/模式切换时批量撤销未使用令牌 |
| 审计 | 签发、使用、拒绝、过期各一条审计事件 |

### 5.5 `ToolResult` 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `callId` | string | 对应调用 |
| `status` | `ok \| error \| denied \| timeout \| cancelled \| unknown_outcome` | 终态 |
| `output` | unknown? | 通过 `outputSchema` 校验；大结果用 `artifacts` |
| `artifacts` | `{kind, ref, bytes, sha256}[]` | `kind ∈ diff/file/log/screenshot/trace` |
| `diffRef` | string? | 虚拟变更集引用 |
| `error` | `{code, message, retryable, details?}`? | `status=error` 必填 |
| `metrics` | `{durationMs, bytesIn, bytesOut, queueMs}` | 必填 |

### 5.6 调用时序（含审批）

```text
Agent                     Main/ToolBus                 UI
  │ tool.invoke(args) ───────▶│
  │                          │ 校验 schema/路径/策略
  │                          │ 需要审批？
  │ ◀── accepted{needs_approval, approvalRequestId}
  │                          │ ── tool.approval_required ──▶ 展示卡片
  │                          │ ◀── tool.approve(decision) ── 用户
  │                          │ 签发 token（绑定 argsHash）
  │ tool.invoke(+token) ─────▶│
  │                          │ 执行（原子写/PTY/浏览器）
  │ ◀── tool.event(progress)  │
  │ ◀── tool.result ──────────│ ── tool.result ──▶ 更新卡片
```

规则：审批请求 90s 无响应视为超时（`APPROVAL_TIMEOUT`），步骤回到 `executing` 并允许 Agent 改用其他方案；不得自动批准。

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

#### 上下文与模型

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `context.built` | 每回合组装完成 | `turnId, layers[{name, tokens, items}], totalTokens, windowTokens, ratio` |
| `context.compressed` | 触发压缩 | `fromTokens, toTokens, droppedMessages, preservedItems[], summaryRef` |
| `context.budget_warning` | 比例 ≥80% / ≥90% | `ratio, threshold, action ∈ compress\|reduce_retrieval\|pause` |
| `model.request_started` | 发起请求 | `turnId, endpointId, model, stream, estimatedInputTokens` |
| `model.text_delta` | 收到文本增量 | `turnId, delta, index` |
| `model.tool_call_delta` | 收到工具调用增量 | `turnId, index, id?, name?, argsDelta?` |
| `model.usage` | 收到 usage 或本地估算 | `turnId, inputTokens, outputTokens, cachedTokens?, source ∈ provider\|estimate` |
| `model.error` | 模型错误 | `turnId, code, message, retryable, attempt` |
| `model.request_done` | 流结束 | `turnId, finishReason ∈ stop\|length\|tool_calls\|content_filter, durationMs` |

#### 通用

| 事件名 | 触发条件 | payload 字段 |
|---|---|---|
| `notice` | 需要用户感知的提示 | `level ∈ info\|warn\|error, code, message, actions[]` |

### 6.3 事件约束

1. 状态变更类事件（`task.*`、`plan.*`、`diff.applied`、`checkpoint.*`）必须持久化到 `task_events`；`model.text_delta` 与 `tool.progress` 不持久化（仅内存+UI）。
2. 每个事件必须通过 `packages/contracts/events` 的 Zod schema 校验；不合法事件在主进程丢弃并记 `ASTER-INTERNAL-EVENT-SCHEMA`。
3. UI 只消费 `visibility=ui`；`internal` 仅用于诊断与审计。
4. 大字段（diff、输出、截图）只放引用（`diffRef`/`artifacts.ref`），事件体内不放正文。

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
1) 固定保留（永不压缩）：用户约束、企业/项目硬规则、当前目标、验收条件、
   未完成步骤、文件路径、符号名、错误码、审批记录、checkpoint 引用。
2) 工具结果：仅保留最近 3 条完整结果；更早的替换为
   {tool, status, summary ≤200 字, artifactRef}。
3) 对话：将最近 8 条之前的消息生成结构化摘要
   ConversationSummary{ goals[], decisions[], openQuestions[], filesTouched[], errors[] }。
4) 检索：按相关性分数从低到高丢弃；同文件只保留最新版本。
5) 仓库地图：仅保留与当前目标相关的 2 层目录 + Top 50 符号。
6) 若仍超限：检索层 35%→20%→10%，再降仓库地图 10%→5%；不得丢弃第 1 步内容。
7) 仍超限：暂停任务，返回 ASTER-MODEL-CONTEXT，建议缩小范围或切换更大窗口模型。
```

### 8.5 可见性与失败

- UI 显示「已压缩 N 条消息」与保留项清单，可展开查看 `summaryRef` 对应的原文（本地会话）。
- 压缩失败（模型不可用/摘要非法）：不静默丢弃；降级为「规则裁剪 + 提示用户」；若仍超限则暂停。
- 每次请求记录生效规则集合与压缩结果哈希，写入 `context_snapshots` 便于复盘。

---

## 9. 并发会话与 IDE/SOLO 状态同步

### 9.1 并发限制

| 资源 | 限制 | 超出行为 |
|---|---|---|
| 活动任务/应用 | 2（企业可配 1–4） | `TASK_QUOTA_EXCEEDED`，排队（FIFO） |
| 活动任务/会话 | 1 | 新任务排队或提示 |
| 并行只读工具/任务 | 4 | 排队 |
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

---

## 10. 关键取舍、失败模式与不可逆性

| 决策 | 取舍 | 失败模式 | 不可逆性 |
|---|---|---|---|
| 单 Agent Runtime 进程承载全部任务 | 进程数少、共享上下文缓存 | 一次崩溃影响全部活动任务（但有 journal 恢复） | 低：可改为每任务进程，契约不变 |
| 单写者 SQLite | 无跨进程写冲突、审计简单 | 高频事件写入成为瓶颈（>500 events/s 需批写） | 中：改为多写需重构事务与锁 |
| 事件溯源 + 快照 | 可恢复、可审计、可重放 | 日志膨胀；重放慢 | 中：日志格式一旦发布需长期兼容 |
| 审批 TTL 300s | 安全窗口小 | 用户思考过久需重新审批（体验损失） | 低：可调阈值 |
| 任务内预授权（SOLO） | 减少打断 | 预授权范围过大导致越权（用路径白名单与危险命令逐次约束） | 中：策略一旦被用户依赖，收紧会引发投诉 |
| 写操作全局 apply 锁 | 快照与写入原子 | 多任务写不同目录也被串行，吞吐下降 | 低：可按目录分片 |

---

## 11. 待实测（本节）

| 编号 | 事项 | 验证方法 | 判定阈值 | 归属 |
|---|---|---|---|---|
| T-12-01 | 事件批写吞吐与恢复时间 | 生成 10 万事件，测写入与重启重放 | 写入 ≥500 events/s；恢复 ≤3s | Agent 平台 |
| T-12-02 | kill -9 在各阶段的恢复正确性 | 故障注入 7 个阶段 × 20 次 | 半写文件 0；unknown_outcome 均有提示 | 客户端架构 |
| T-12-03 | 审批令牌 HMAC 方案是否满足企业密钥管理要求 | 安全评审 + 渗透测试 | 无重放/无越权/密钥不落盘 | 安全 |
| T-12-04 | 上下文估算与真实 token 偏差 | 对比 200 次真实请求 usage | 偏差 ≤20%（P95） | Agent 平台 |
| T-12-05 | UI 事件背压阈值 | 模拟 30 token/s + 工具高频进度 | 无状态事件丢失；resync 成功 | 客户端 |
| T-12-06 | 2 任务并发的内存与写锁竞争 | 双任务各 100 次写 | 内存 ≤1.8GB；写锁等待 P95 ≤300ms | 客户端架构 |

---

## 12. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 会话/任务状态机、工具协议、40+ 事件、审批模型、上下文压缩、并发同步 | Sam（@sam） |
