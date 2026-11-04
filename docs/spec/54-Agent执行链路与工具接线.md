# 54 · Agent 执行链路与工具接线（阶段一）

作者：Sam（@sam）

## 1. 结论与边界

本阶段把「模型只能聊天」推进为「模型能读写工作区文件」。交付物是主进程的**执行链路**，
不包含 UI 外观改动，也不新增 IPC 通道。

- 主进程在 `apps/desktop/src/main/host/agent-tools.ts` 实例化 `ToolBus`，作为文件工具的唯一执行入口；
- 回合层（`agent-turn-host.ts`）在 `send` 产出计划，在 `runStep` 消费计划并产出 diff；
- `applyDiff` 的落盘改成经 ToolBus 的 `fs.write_file`（checkpoint 校验 + 一次性审批令牌 + 原子替换）；
- `revertDiff` 仍由 checkpoint 快照恢复，恢复后字节与基线一致。

明确不在本阶段：模型工具调用循环（M3-T01）、工具审批 UI、SQLite 事件持久化、
多根工作区、会话级工作区隔离（见 §9）。

## 2. ToolBus 装配点与注入链路

装配顺序（全部在主进程，渲染层不参与）：

```
main/index.ts
  └─ createHostAdapters()                 // host/index.ts：唯一装配根
       ├─ workspaceHost                    // 已有：open/create/recent/activeWorkspace
       ├─ sessions                         // 已有：JSON 会话/任务台账
       └─ turns = createAgentTurnHost({
            workspace,                    // 已有：活动工作区
            writePatch,                   // 新增：写入端口（由 agent-tools 实现）
            planProposal?,                // 新增：计划端口（缺省用确定性计划器）
          })
```

`writePatch` 每次 apply 时按「任务 + 工作区真实根」构造一个 `ToolBus` 实例：

- 构造点：`apps/desktop/src/main/host/agent-tools.ts` 的 `createTaskToolRuntime()`；
- 生命周期：一次 apply 批次（构造 → 执行 → 丢弃）；无跨请求共享的可变状态；
- 注入的上下文：`WorkspaceRoot`、`CheckpointStore`、`ApprovalService`（进程级单例）、
  `EventJournal`（内存 sink，仅本批次审计）、`now`；
- 工具只拿到 `ToolContext`（根路径、checkpoint 端口、空命令/待办端口），不直接持有宿主对象。

工具执行结果通过 `ToolResult` 返回；路径越界、补丁冲突等失败一律是**结构化错误码 + status**，
不以异常穿透到 IPC 层。

## 3. 工具清单与最小契约

| 工具 | 风险 | 审批 | checkpoint | 输入 | 输出 | 主要错误码 | 输出上限 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `fs.read_file` | R0 | never | 否 | `path`，`offsetLines?`，`maxLines?`（硬上限 400） | `path/content/startLine/endLine/totalLines/sha256/truncated` | `ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-NOT-FOUND`、`ASTER-FS-TOO-LARGE` | 262,144 B |
| `fs.list_dir` | R0 | never | 否 | `path?`（默认 `.`），`depth?`（1–3），`includeHidden?` | `path/entries[{path,type,size}]/truncated/depth` | 同上 + `ASTER-FS-NOT-A-DIRECTORY` | 131,072 B |
| `fs.write_file` | R1 | policy（一次性令牌） | 是 | `path`，`content`，`checkpointId`，`expectedSha256?`，`dryRun?` | `path/applied/sha256/bytes/written` | `ASTER-FS-TOO-LARGE`、`ASTER-FS-CHANGED`、`ASTER-CKPT-NOT-FOUND`、`ASTER-FS-OUTSIDE-WORKSPACE` | 131,072 B |
| `fs.apply_patch` | R1 | policy（一次性令牌） | 是 | `path`，`edits[{find,replace,all?}]`，`checkpointId`，`expectedSha256?`，`dryRun?` | `path/applied/sha256/checkpointId/diff` | `ASTER-FS-PATCH-CONFLICT`、`ASTER-FS-CHANGED`、`ASTER-CKPT-NOT-FOUND` | 131,072 B |

补充：

- `fs.write_file` 是本阶段新增的写入口（`apply_patch` 只能改已存在文件，无法新建）；实现在
  桌面主进程内注册，不改动 `createFirstBatchRegistry()` 的「首批 8 个」口径。
- `fs.write_file` 的 `expectedSha256` 必须与 checkpoint 基线一致；新建文件时基线为 `null`，
  此时不允许覆盖已存在的文件（由 apply 前的 INV-04 已校验“磁盘不存在”）。
- 审批令牌由 `ApprovalService.issue()` 在 **用户已通过 applyDiff 审阅 diff 之后**签发，
  `scope=once`，绑定 `taskId + callId + tool + argsHash`；令牌不落库、不外传。

## 4. 路径约束（第一性原理）

工作区根是唯一信任边界。判定顺序固定：

1. 词法拒绝：空路径、NUL 字节、绝对路径、`..` 越界（`toWorkspaceRelative`）；
2. realpath 拒绝：解析符号链接后仍必须位于 `realpath(root)` 内（`assertRealPathInside`）；
3. 写路径额外拒绝 `.git` 内部路径（`saveTextFile` → `resolveInsideRoot(forWrite)`）。

字节约束：

- 单文件写入上限 **1 MiB**（`fs.write_file` 与回合出口校验共用同一常量，超限返回
  `ASTER-FS-TOO-LARGE`）；
- 单回合累计写入上限 **8 MiB**（`MAX_WRITE_BYTES`，按 taskId 计数，超限拒绝后续写入）；
- 读取上限沿用运行时默认 1 MiB，`fs.read_file` 按行数截断并显式标 `truncated`。

## 5. 回合出口校验（复用现有机制，不建第二套）

`runStep` 的 diff 停点继续使用 `agent-turn-host.ts` 内的唯一出口：

- `stripWrappingFence`：只接受「首行开围栏 + 末个非空行闭围栏」；
- `looksLikeCodeLine`：首行白名单（关键字/注释/符号/数字），中文自然语言判非代码；
- 硬阈值：NUL 字节、缺少尾换行、行数超过基线 3 倍；
- 失败重试策略：仅 `prose_prefix` 重试一次，其余立即失败；
- 失败码统一 `ASTER-MODEL-TOOL-ARGS-INVALID`，原因写在 message（如 `prose_prefix`）。

计划校验复用 `validatePlan`（`@aster/agent-runtime`）：stepId 形如 `step_NN`、目标/验收/
工具非空、风险级合法。校验失败返回 `ASTER-PLAN-INVALID`，不落库半成品计划。

## 6. 计划来源与事件投影

### 6.1 计划来源

- `send` 在落库用户消息后立即产出计划：
  - 默认：确定性计划器（从指令中抽取第一个工作区相对路径作为 diff 目标）；
  - 可替换：装配根可注入 `planProposal` 端口（模型回合或任务状态机），接口见
    `plan-proposal.ts`；
- `send` 落库 `plan` 并把 `runtimeStatus` 从 `planning` 置为 `executing`（本阶段无计划审批
  UI，计划视为已批准；审批只发生在工具层，见 §3）；
- `runStep` 发现 `plan === null` 时，用最近一条用户消息**就地补计划**并落库；
  只有「从未发送过消息」才返回 `plan_missing`。

### 6.2 事件形状（M→R，均走既有 `aster.v1.agent.events` 通道）

`plan.proposed`（runtime `plan.ready` 投影）：

```json
{ "planId": "plan_...", "taskId": "sess_...", "goal": "...", "riskSummary": "R1",
  "steps": [{ "stepId": "step_01", "title": "...", "gate": "diff",
              "target": "a.ts", "risk": "R1", "acceptance": "..." }] }
```

`step.started` / `step.finished`：既有形状不变（`stepId/status/summary/acceptance/error`）。

`tool.result`（`diff.proposed` 投影，携带可审阅内容）：

```json
{ "toolName": "fs.propose_patch", "status": "success",
  "diffId": "diff_...", "checkpointId": "ckpt_...",
  "files": [{ "path": "a.ts", "status": "modified",
              "additions": 1, "deletions": 1,
              "before": "旧内容全文", "after": "新内容全文" }],
  "stats": { "files": 1, "additions": 1, "deletions": 1 },
  "unified": "--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n..." }
```

`files[].additions/deletions` 与 `stats` 按**行级最小差异**统计：只改一行即 `1/1`，
不再把整文件全删全加（多块改动按 3 行上下文切成多个标准 hunk）。`before/after` 仍是
全文快照，供回滚与界面预览使用。

`tool.result`（`diff.applied` 投影）：同一字段集，`toolName` 为 `fs.write_file`，
`files` 只带路径字符串数组（避免重复传输全文），`stats`/`unified`/`diffId`/`checkpointId` 均保留。

`tool.call`（新增投影，来自 `tool.started`）：`{ callId, tool, stepId }`。

渲染层与本节的分歧以本节为准：`diff.proposed` 的 `files` 元素保证
`path/status/additions/deletions/before/after` 六个字段；`diff` 事件必须同时带
`diffId` 与 `checkpointId`，否则界面无法发起 apply/revert。

## 7. diff 应用与回滚语义

- **快照来源**：`proposeDiff` 用 `CheckpointStore.create(trigger='propose_patch')` 记录基线
  （内容 sha256 + 字节大小 + 清单自校验哈希），`checkpointId` 随 diff 返回；
- **apply**：INV-04 逐文件比对磁盘 sha 与清单基线 → `fs.write_file` 校验 checkpoint 覆盖
  与 `expectedSha256` → 同目录临时文件 → fsync → rename → 目录 fsync → 回读比对 sha；
  任一文件失败即整批 `CheckpointStore.restore()`，不保留半写状态；
- **revert**：`CheckpointStore.restore(checkpointId)` 从快照恢复字节，恢复后重新读取并比对
  基线 sha；`diffAppliedAt=null`、`diffRevertedAt=now`，步骤回到 `pending`；
- **字节一致**：快照存原始字节，恢复不经过文本编码转换；单测断言恢复后 `sha256` 与基线相同。

## 8. `workspace.open/create` → 最近项目 → 会话

- `pickFolder` 在主进程选择目录成功后**立即调用** `workspace.open`：
  - 注册 descriptor（工作区根、只读态、信任态）；
  - `upsertRecentProject` 写入最近项目（失败只告警，不阻断返回）；
  - 该工作区成为 `activeWorkspace`，回合层据此解析根路径；
  - 显式 `workspace.open` 仍是权威入口；自动打开是加速路径，失败由渲染层重试；
- `workspace.create` 走同一 `remember()` 路径，行为一致；
- `session.create` 的载荷新增**可选字段** `projectId`（字段级扩展，通道数与 ledger 不变）：
  - 显式传值优先；
  - 缺省时取活动工作区（`workspaceHost.activeProjectId()`，即最近 descriptor 的
    `workspaceId`，与 `workspace.open` 返回值完全一致）；
  - 无活动工作区时落库为 `projectId: null`，**不写空串**；
- 该字段存入主进程会话记录（`SessionRecord.projectId`），重启后从 JSON 台账读回；
  主进程据此判断项目归属，渲染层无需再自行推断；
- `session.list` 的 `SessionSummary` 同样回传 `projectId`（显式 `null` 表示无归属），
  渲染层以主进程回传值展示项目归属，缺失时才按当前选中项目回落（字段级扩展，通道数不变）；
- **会话级根解析**（`requireWorkspace`，apply/propose/revert 共用）：
  1. 优先按会话 `projectId` 查本进程 descriptor（`workspaceForProject`）；
  2. `projectId` 为 `null`、或该 ID 在本进程未打开（如重启后仅恢复了台账）→ 回落
     `activeWorkspace()`（最近打开的一个）；
  3. 一旦命中会话根，后续绝不换根：只读 → `ASTER-FS-READ-ONLY`；信任档非 `trusted`
     → `ASTER-WORKSPACE-UNTRUSTED`；无任何可用根 → `ASTER-AGENT-UNAVAILABLE`
     （`reason: workspace_not_open`）。不存在“会话根不可用时偷偷写活动根”的路径。
- 同一进程内多个 `projectId` 的会话各自 apply 到各自根；实测见 §9。

## 9. 验证与未做项

已用真实执行验证：

- 单测：越界路径（`../`、绝对路径、符号链接逃逸）→ `ASTER-FS-OUTSIDE-WORKSPACE`；
  补丁不匹配 → `ASTER-FS-PATCH-CONFLICT`；原子写成功后回读 sha 一致；
  apply → revert 字节一致（`sha256` 相等）；
- 端到端：假模型端口返回携带新内容的响应 → `runStep` 产出 diff → `applyDiff` 写入临时
  工作区（断言磁盘字节，不是 mock 返回值）→ `revertDiff` 后 `Buffer.equals` 与原文一致；
- 会话级根：同一进程打开 A、B 两个工作区（活动根为 B），A 会话 apply 后 A 文件变更、
  B 文件不变；B 会话 apply 后 B 变更、A 保持，证明不串台；
- 最小 hunk：只改一行的用例 `stats = {additions: 1, deletions: 1}`；两块改动得到两个
  hunk（+2/−2），`unified` 交给系统 `patch --dry-run -p1` 解析通过后再 apply 落盘；
- 会话归属：`session.create` 带 `projectId` 后，`session.list` 返回同值；用全新存储实例
  读同一目录仍一致，证明来自落盘；
- 门禁：`test:unit`、`test:contract`、`typecheck`、改动文件 eslint/prettier 均 exit 0。

未做项与风险：

1. **计划自动批准**：本阶段无计划审批 UI，`send` 直接把计划置为已批准。计划审批通道与
   状态 `awaiting_plan_approval` 仍保留，后续接 UI 时需恢复「批准后才 executing」；
2. **重启后的会话根**：本进程 descriptor 不落盘；重启后 `projectId` 能查到但工作区未打开，
   按 §8 规则回落到活动根。若要求“重启后仍严格锁定项目根”，需新增按路径重开 descriptor
   的批次（不在本阶段）；
3. **契约字段**：`session.create` 已加可选 `projectId`（字段级扩展，ledger 仍 47/47/0）；
   `session.list` 的 `SessionSummary` 已回传同一字段（`null` 表示无归属），通道数不变；
4. **事件持久化**：ToolBus 的 `EventJournal` 使用内存 sink，进程退出即丢失；SQLite sink 待 K3；
5. **工具循环**：本阶段模型只产出「整文件内容」，由出口校验转成 diff；真正的多工具调用
   循环属于 M3-T01，本阶段不伪造。

## 10. 上下文组装与压缩

**系统提示来源**：`context-pipeline.ts` 的 `SYSTEM_PROMPT` 常量（编码代理规则 + 工作区
信任边界），经 `buildContext` 的系统层渲染为唯一的 `system` 消息；接入仓库地图后由
`repoMap` 层承载目标文件，不再另起提示词。

**历史窗口与组装顺序**：主进程从会话存储读取 `TaskView.messages`（跳过 system 与空文本，
去掉与当前指令重复的最后一条 user），按 `系统 → 历史 → 本轮目标` 组装：

1. 系统消息：`SYSTEM_PROMPT`（受系统层预算约束）；
2. 历史：`conversation` 层的消息结构，按 `role: content` 渲染，压缩摘要排在最前；
3. 本轮目标：`instruction` 层永不被裁剪，当前文件的 baseline 由提案端口追加为最后一条
   user 消息。

**压缩触发阈值**：`createTokenBudget(window)` 给出 `triggerTokens = 0.8 × (window − outputReserve)`；
历史估算（`estimateHistoryTokens`）超过触发点即启动 `CompactionEngine`。压缩区间由
`planCompaction` 选择，目标对齐 **conversation 层预算**（否则压缩后仍会被分层截断），
只允许在 tool_call/tool_result 配对组边界切分。摘要为确定性摘要（不额外调用模型），
产出 `context.compaction_started/summary/replace/finished` 事件。

**失败与降级**：

- 分层构建即使降级检索/仓库地图仍超 `inputLimit` → 抛 `ASTER-MODEL-CONTEXT`
  （`reason: context_over_hard_limit`），回合明确失败，不静默截断；
- `model-host.chat` 仍是最后一道闸：渲染层手拼 messages 或主进程自建上下文都先走同一处
  `compactRequestMessages`（保留 system 与最近对话、从最早处成对丢弃），压缩后仍超
  `inputLimit` 才抛 `ASTER-MODEL-CONTEXT`（`reason: hard_limit_exceeded`）；
- 压缩事务失败（区间拆散配对、摘要超时/非法、日志写入失败）一律 abort，不产生半压缩状态。

**两种输入与收口方式**：渲染层 `gateway.ts` 的手拼 `messages` 本阶段**冻结不改**；
主进程 `model.chat` 继续接受渲染层传入的 messages（由 `chat` 内压缩兜底），同时
`createModelProposePatch` 在 `sessionId` 存在时自建上下文。收口批次：渲染层改为只传
`{sessionId, turnId, instruction}`，由主进程统一组装并返回使用统计，届时删除
`gateway.ts` 的手拼分支（本阶段不做，避免与渲染层并行改动冲突）。

