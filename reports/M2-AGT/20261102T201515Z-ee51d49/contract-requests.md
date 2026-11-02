# M2-AGT 契约缺口清单（contract-requests）

- runId：`20261102T201515Z-ee51d49`
- 目标契约包：`packages/contracts/**`（**本轮未修改**，按用户要求只登记）
- 影响范围：M2 运行时、工具总线、Checkpoint、上下文压缩、事件投影

> 处理原则：M2 在 `@aster/agent-runtime` 内**本地登记**了所需的错误码与结构，并以 `spec/11 §4`、`spec/12`、`spec/15` 为依据；待契约维护方合并后再迁移，避免本轮擅自改冻结包。

---

## CR-01 错误码闭集扩充（阻塞：跨进程错误信封无法映射）

`packages/contracts/src/errors.ts` 的 `ERROR_CODES` 仅 8 项：

```
ASTER-INTERNAL, ASTER-TIMEOUT, ASTER-CANCELLED,
ASTER-IPC-INVALID-ARGS, ASTER-IPC-UNKNOWN-CHANNEL, ASTER-IPC-DENIED,
ASTER-AGENT-UNAVAILABLE, ASTER-AGENT-SEQ-INVALID
```

M2 运行时使用 40 项，其中与契约包重叠 3 项（`ASTER-INTERNAL` / `ASTER-TIMEOUT` / `ASTER-CANCELLED`），**37 项缺失**。渲染层按 `ErrorCodeSchema` 解析时，这些错误会退化为未知码。

### 建议新增（需同时补 `ERROR_REGISTRY` 的 message / retryable / recoverActions / reportTelemetry）

| 分组 | 错误码 | 建议 retryable | 建议 recoverActions |
| --- | --- | --- | --- |
| 状态机 | `ASTER-TASK-STATE-INVALID` | false | `manual_takeover`, `copy_diagnostics` |
| 配额 | `ASTER-TASK-QUOTA-EXCEEDED` | true | `retry` |
| 计划 | `ASTER-PLAN-INVALID` | false | `reduce_scope` |
| 计划 | `ASTER-PLAN-STEP-NOT-FOUND` | false | `reduce_scope` |
| 工具 | `ASTER-NOT-EXECUTED` | true | `retry_step` |
| 工具 | `ASTER-POLICY-DENIED` | false | `open_settings` |
| 审批 | `ASTER-APPROVAL-REQUIRED` | false | `manual_takeover` |
| 审批 | `ASTER-APPROVAL-INVALID` | false | `manual_takeover` |
| 审批 | `ASTER-APPROVAL-EXPIRED` | true | `retry` |
| 审批 | `ASTER-APPROVAL-REPLAY` | false | `manual_takeover` |
| 追问 | `ASTER-ASK-EXPIRED` | true | `retry` |
| 文件 | `ASTER-FS-NOT-FOUND` | false | `reduce_scope` |
| 文件 | `ASTER-FS-PERMISSION` | false | `open_settings` |
| 文件 | `ASTER-FS-OUTSIDE-WORKSPACE` | false | `reduce_scope` |
| 文件 | `ASTER-FS-IS-DIRECTORY` | false | `reduce_scope` |
| 文件 | `ASTER-FS-NOT-A-DIRECTORY` | false | `reduce_scope` |
| 文件 | `ASTER-FS-BINARY` | false | `reduce_scope` |
| 文件 | `ASTER-FS-ENCODING` | false | `reduce_scope` |
| 文件 | `ASTER-FS-TOO-LARGE` | false | `reduce_scope` |
| 文件 | `ASTER-FS-CHANGED` | true | `retry_step` |
| 文件 | `ASTER-FS-PATCH-CONFLICT` | true | `retry_step` |
| 检索 | `ASTER-SEARCH-REGEX-INVALID` | false | `reduce_scope` |
| 终端 | `ASTER-TERM-BLOCKED` | false | `open_settings` |
| 终端 | `ASTER-TERM-ENV-NOT-ALLOWED` | false | `open_settings` |
| 终端 | `ASTER-TERM-SPAWN-FAILED` | true | `retry` |
| 终端 | `ASTER-TERM-TIMEOUT` | true | `retry` |
| 终端 | `ASTER-TERM-OUTPUT-LIMIT` | false | `reduce_scope` |
| 终端 | `ASTER-UI-NO-ACTIVE-WINDOW` | false | `manual_takeover` |
| 待办 | `ASTER-TODO-LIMIT` | false | `reduce_scope` |
| 待办 | `ASTER-TODO-VERSION-CONFLICT` | true | `retry_step` |
| Checkpoint | `ASTER-CKPT-NOT-FOUND` | false | `retry_step` |
| Checkpoint | `ASTER-CKPT-CONFLICT` | true | `retry_step` |
| Checkpoint | `ASTER-CKPT-CORRUPT` | false | `copy_diagnostics` |
| Checkpoint | `ASTER-CKPT-ROLLBACK-FAILED` | false | `manual_takeover` |
| 取消 | `ASTER-USER-CANCELLED` | false | `manual_takeover` |
| 模型 | `ASTER-MODEL-CONTEXT` | true | `reduce_scope` |
| 模型 | `ASTER-MODEL-TOKEN-DRIFT` | true | `retry_step` |

### 冲突说明

- `ASTER-CANCELLED` 在契约包语义为「操作已取消」；M2 用它表示「工具调用被取消」，语义一致，无需新增。
- `ASTER-TERM-TIMEOUT` 与契约 `ASTER-TIMEOUT` 并存：前者用于**命令超时**（可重试但需缩短范围），后者为通用超时。若契约方倾向归一，可只保留 `ASTER-TIMEOUT`，M2 侧将按 `statusForError` 前缀映射调整（当前 `tool-bus/pairing.ts` 已同时识别两者）。

---

## CR-02 标识符生成器缺口

`packages/contracts/src/ids.ts` 仅提供 `createTraceId`。M2 需要稳定的 ID 形态（当前由各模块本地拼装）：

| 需要 | 当前做法 | 建议契约 API |
| --- | --- | --- |
| `checkpointId` | `ckpt_<now>_<uuid8>`（`checkpoint/store.ts`） | `createCheckpointId(now?, random?)` |
| `planId` / `stepId` | 由状态机入参携带，未生成 | `createPlanId` / `createStepId` |
| `diffRef` | `diff_<pathHash>_<before8>_<after8>`（`tools/patch-engine.ts`） | `createDiffRef(path, beforeSha, afterSha)` |
| `callId` | 由模型网关下发 | 无需生成，但需 schema 校验（见 CR-03） |

---

## CR-03 数据模型 schema 缺口（`spec/15`）

契约包目前没有任何工具/checkpoint/diff 结构。M2 在 `@aster/agent-runtime` 内以 TS 接口 + 运行时校验实现。建议契约方补 Zod schema，供主进程/渲染层共用：

1. `ToolInvocation`（`callId/taskId/sessionId/stepId/tool/args/argsHash/approvalToken?/deadlineMs/batchId?/indexInBatch?`）。
   - M2 新增字段 `sessionId?`（用于 `per_session` 屏障，缺失退化为 `taskId`）。
2. `ToolResult`（`callId/status/settledBy/batchId?/indexInBatch/output?/error?/artifacts?/diffRef?/metrics`）。
   - `status` ∈ `ok|error|denied|timeout|cancelled|not_executed|unknown_outcome`。
   - `settledBy` ∈ `executed|synthesized`：区分真实执行与崩溃补齐。
3. `CheckpointManifest` 与 `CheckpointFileRecord`（`path/changeType/existsBefore/sha256/size`）、`manifestSha256` 自校验规则。
4. `DiffSummary`（`path/beforeSha256/afterSha256/additions/deletions/hunks`）。
5. `ApprovalTokenPayload`（`taskId/callId/tool/argsHash/risk/scope/expiresAt/nonce`）。

---

## CR-04 事件名与可见性登记位置

`spec/12 §6` 的事件名白名单当前放在 `packages/agent-runtime/src/events/types.ts`（47 项，含 `tool.started/tool.result/tool.denied/tool.approval_required/tool.batch_started/tool.batch_settled/context.compaction_*`）。若渲染层也要按白名单校验投影，建议迁到 `packages/contracts` 或由契约包 re-export，避免两侧各维护一份。

M2 的约束是「不自造事件名」，因此新增事件前先对齐 `spec/12 §6`；本轮未新增任何白名单外事件。

---

## CR-05 `search.text` 参数枚举

`spec/13` 的 `grep_search` 参数含检索模式（正则/字面量）与可选 engine 字段。当前 M2 实现仅支持内置检索，`engine` 未落地。若契约方定义了 `engine` 枚举（如 `builtin|ripgrep`），需要同步 schema；本轮未使用该字段，故不影响运行。

---

## 处理状态

| 编号 | 类型 | 阻塞级别 | 状态 |
| --- | --- | --- | --- |
| CR-01 | 错误码闭集 | 跨进程错误展示会退化 | 待契约方处理；M2 已本地登记 |
| CR-02 | ID 生成器 | 非阻塞（形态已固定） | 待契约方处理 |
| CR-03 | 数据模型 schema | IPC 传输前需统一 | 待契约方处理 |
| CR-04 | 事件白名单归属 | 非阻塞（单一来源在 agent-runtime） | 待契约方决策 |
| CR-05 | `engine` 枚举 | 非阻塞（当前未使用） | 待契约方决策 |

---

作者：Sam (@sam)
