# K1 宿主装配与 IPC 通道扩展 · 实施证据

> 依据 [docs/spec/33](../../../spec/33-Agent自运行开发与自验证规范.md) §4.5 / §5.1 / §10.1。
> 状态：**PENDING-ACCEPTANCE（第六轮返工 T1–T3 后待复验）**（实现方自述，未经独立验收；本文件不构成 GREEN 结论）。

## 1. 任务与基线

| 字段 | 值 |
| --- | --- |
| 任务号 | K1（用户指定的并行任务编号，非 spec/33 的 M0–M4 体系） |
| 分支 | `feat/host-assembly` |
| worktree | `/tmp/host-assembly` |
| 第一轮基线 | `15d8f20` |
| 第二轮合入 | `origin/main` = `9b862b9`（M3 `a1b7ca2`、CR-09 `9b862b9`、admin-console `11dd004`） |
| 合并提交 | `7a4a6aa`（Merge remote-tracking branch 'origin/main' into feat/host-assembly，第二父 `9b862b9`） |
| 代码 head | 第四轮 `a0b19aa`（M2）；第五轮 `a0d7c22`（M4/M5/B1–B3）；**第六轮 `c142dda`（T1/T2 真实实现 + 回合收尾修正）**，见 `report.json.git.codeHeadSha` |
| 证据 head | 见 `report.json.git.evidenceHeadSha`（**包含本证据包的最终提交**；核验命令 `git log -1 --format=%H -- docs/acceptance/desktop-shell/2026-11-03-task-k1/logs/runstep-sequence.json` 输出同一 sha） |
| 需求 | F-WKS-02/03/04/08、F-AGT-03/08、F-SET-02 |
| 合并状态 | 未合并，PR #14 待评审；本轮不开新 PR |

## 2. 交付摘要

1. **宿主装配**：`main/host/` 把 `@aster/workspace-fs`、`@aster/editor-host` 接入 `workspace.*` / `fs.*` 真实链路；最近项目落盘 `userData/recent-projects.json`，损坏降级不阻断启动。
2. **通道扩展**：invoke 通道 16 → **31**；新增主→渲染推送通道 `aster.v1.agent.events`（11 类事件，seq 单调、有界背压、text.delta 合并）。
3. **模型链路（第二轮重点）**：`model.list` 由设置记录派生并叠加内置 DeepSeek；`model.chat` 走真实 `@aster/model-provider` + `services/model-gateway/streamChat`，聚合全文并投影 `text.delta`/`turn.done`，失败走契约错误码。
4. **审批**：`agent.approve` 支持 `once|task`，默认 300s 超时 fail-closed；R3 仅 once；重放/过期/非法 scope 各有独立错误码。
5. **traceId 修复**：`preload/api.ts` 按契约 `shape` 白名单拷贝参数，顶层伪造值在拷贝后被 preload 生成值强制覆盖。
6. **边界收紧**：`settings.preferences.permissionTier` 闭集为 `'standard'|'trusted'`；`fs.watch` 明确 **v1 不推送文件变更事件**（无 `aster.v1.fs.events` 通道）。
7. **桥形状对齐（第五轮 M4）**：`window.aster = { v1: api }`，类型来自契约 `AsterBridge`；删除 `as unknown as`，并以类型级双向相等守卫 + 静态门禁 `bridge-shape` 让“少暴露一个通道”在**编译期/门禁期**报错。
8. **四条缺失通道（第五轮 M5）**：`session.load`、`agent.runStep`、`agent.applyDiff`、`agent.revertDiff` 均落到契约 + preload + main handler + host 端口；`TaskView` / `StepOutcome` 提升到 `packages/contracts`。
9. **四条通道的 host 真实实现（第六轮 T1）**：`SessionPort` 读写 `userData/agent-state/{sessions.json,tasks/<taskId>.json}`（原子写 + `TaskViewSchema` 校验）；`AgentTurnPort.runStep` 真实推进步骤状态机并按停点发射事件、写审批、落 checkpoint；`applyDiff`/`revertDiff` 走 `@aster/workspace-fs` 真实落盘与 `CheckpointStore.restore` 回滚。`main/index.ts` 实例化 `sessions`/`turns` 并注入 `createIpcHandlers`，运行期**不再**返回 `ASTER-SESSION-UNAVAILABLE` / `ASTER-AGENT-UNAVAILABLE`。
10. **仍不可用能力（如实边界）**：`packages/storage` 仅有 `.gitkeep`（K3/M2 未落地），会话/任务记录暂由 K1 的 JSON 状态存储承载（字段归属见 §12 R7-T1）；diff 提案默认执行体走 `modelHost.chat`，未注入 K3 密钥时返回**真实调用后的** `ASTER-SECRET-UNAVAILABLE`；`settings.*` 未注入 K3 服务 → `ASTER-SETTINGS-UNAVAILABLE`；含 `apiKey` → `ASTER-SECRET-UNAVAILABLE`；picker 端口缺失 → `ASTER-WORKSPACE-PICKER-UNAVAILABLE`。不使用 `UNIMPLEMENTED` 伪装。

## 3. 合并冲突与处置

`git merge origin/main`（`9b862b9`）**无文本冲突，自动合并成功**（`7a4a6aa`）。

| 文件 | 处置 | 复核 |
| --- | --- | --- |
| `packages/contracts/src/index.ts` | 自动按并集保留：M3/CR-09 新增导出 + K1 的 `./ipc/product.js` | `git diff origin/main -- packages/contracts/src/index.ts` 仅显示 `+ export * from './ipc/product.js'` |
| `vitest.config.ts` | 取 main 内容 | `git diff origin/main -- vitest.config.ts` 为空 |
| `tests.lock.json` | 取 main 内容，**未修改、未签署** | `git diff origin/main -- tests.lock.json` 为空 |
| `pnpm-lock.yaml` | 取 main 内容；`pnpm install` 的临时变更已 `git checkout --` 还原 | `git diff origin/main -- pnpm-lock.yaml` 为空 |

## 4. 门禁结果（真实退出码）

> R3 修正：门禁 id 改为「一条命令一条记录」的真实 id（沿用本仓 `reports/B1-01` 的 `GATE-*` 命名），不再把台账/证据校验误标为 `G0`，并清掉重复与过期记录（见 `report.json.amendments` R3 条目）。

| 门禁 id | 命令 | 退出码 | 日志 |
| --- | --- | --- | --- |
| `GATE-G0` | `pnpm g0` | **1** | [logs/g0.log](logs/g0.log) |
| `GATE-G1` | `pnpm g1` | **0** | [logs/g1.log](logs/g1.log) |
| `GATE-COVERAGE` | `pnpm test:coverage`（两遍） | **0 / 0** | [logs/coverage.log](logs/coverage.log) / [logs/coverage-2.log](logs/coverage-2.log) |
| `GATE-IPC-LEDGER` | `pnpm gate:ipc-ledger` | **0** | [logs/ipc-ledger.log](logs/ipc-ledger.log) |
| `GATE-BRIDGE-SHAPE` | `pnpm gate:bridge-shape`（含 `--self-test`） | **0** | [logs/bridge-shape.log](logs/bridge-shape.log) / [logs/bridge-shape-selftest.log](logs/bridge-shape-selftest.log) |
| `GATE-ERROR-CODE-SITES` | `node docs/acceptance/.../tools/error-code-sites.mjs`（含 `--self-test`） | **0** | [logs/error-code-sites.log](logs/error-code-sites.log) / [logs/error-code-sites-selftest.log](logs/error-code-sites-selftest.log) |
| `GATE-EVIDENCE-VERIFY` | `node scripts/gates/evidence-verify.mjs docs/acceptance/desktop-shell/2026-11-03-task-k1/report.json` | **0** | [logs/evidence-verify.log](logs/evidence-verify.log) |

- G0 唯一红项为 `tests-lock`：`locked=23 checked=139 drift=121`（`new=116`、`changed=5`）。其中 K1 归属新增测试文件 **7 个**：`approval-service.test.ts`、`event-hub.test.ts`、`model-host.test.ts`、`host-chain.test.ts`、`ipc-ledger-count.test.ts`、`agent-turn-host.test.ts`、`bridge.test.ts`。**未修改、未签署 `tests.lock.json`**（`git diff origin/main -- tests.lock.json` 为空）。
- G0 链在 `tests-lock` 处中断，`secrets` 与 `hook-audit` 已按同一脚本单独执行并追加到 `logs/g0.log` 末尾：`secrets_exit=0`、`hook-audit_exit=0`，即 tests-lock 之外全部通过。
- G1：**85 个测试文件 / 798 个用例全部通过**（`exit=0`）；本轮较第五轮新增 1 个用例（`agent-turn-host.test.ts` 的 diff 默认执行体密钥失败场景），第五轮新增 7 个（`agent-turn-host.test.ts` 5 + `bridge.test.ts` 2）。
- 覆盖率（两遍均 `exit=0`）：行 **15903/16986 = 93.62%**；分支 **3275/3909 = 83.78%**。安全核心：`handlers.ts` 96.41%/95.89%、`router.ts` 98.64%/97.82%、`guard.ts`/`window.ts`/`security.ts` 100%，均 ≥ 90/80。
- IPC 台账：契约 **31**、preload **31**、main handler **31**，差集 0（`preloadOnly` / `mainOnly` / `contractMissing` 均为空）。构成与 38 的算法见 §6.1.2（**新增 4 条**、**改名 1 条**、朴素并集 39、净增 38）；合体树复跑要求见 §13.9。
- 桥形状：契约 31、暴露 31、缺 0、多 0；`--self-test` 反例（少暴露 `app.getVersion`）判红、补齐后判绿，`exit=0`。运行时守卫用例见 §6.1.1。
- 错误码审计：基线 `[unknown] count=0` / `problems=0 PASS`；`--self-test` 三段（未登记 RED / **截断码 `ASTER-MODEL-RATE` RED** / 删除后 GREEN）全部符合预期，`exit=0`。
- 模型专项：缺密钥场景 `model.chat` 返回 `ASTER-SECRET-UNAVAILABLE`（非 `UNIMPLEMENTED`）；mock 传输端到端成功，流式 seq = `[1,2,3]`。

## 5. 模型链路（第二轮）

### 5.1 `model.list` 派生规则

1. 读 `ModelSettingsPort.list()`（K3 的 `ModelSettingsStore` 记录：`endpointId/label/provider/baseUrl/model/enabled/maxOutputTokens`）；
2. 仅保留 `enabled` 记录，映射为 `{id, displayName(label), provider, isDefault}`；
3. 若记录中不存在 `id='deepseek'`，前置内置项 `DeepSeek 官方`（`https://api.deepseek.com/v1`、`deepseek-chat`、`keyRef=model.deepseek.api_key`）；
4. 默认项：设置偏好 `modelId` 命中 → 它；否则第一条启用记录；无记录 → 内置项；
5. 设置仓库读取异常 → 退回内置项，保证“打开应用可用”，不抛 `ASTER-MODEL-UNAVAILABLE`。

实际返回样例（未注入 K3 端口，真实调用）：

```json
{"models":[{"id":"deepseek","displayName":"DeepSeek 官方","provider":"deepseek","isDefault":true}]}
```

### 5.2 `model.chat` 调用链

`preload.model.chat → handlers.model.chat → model-host.chat → services/model-gateway.streamChat → @aster/model-provider（DeepSeek/PrivateOpenAI adapter）→ Transport`。

- 请求：`{traceId, sessionId?, turnId?, modelId?, messages}`；`modelId` 省略时用默认项。
- 鉴权：`settings.resolveSecret(endpointId)`。**K3 的 `@aster/settings` 已合入 main，但其桌面设备密钥/钥匙串装配未合入**，本轮按用户允许的降级路径保留端口注入；未注入或密钥为空 → `ASTER-SECRET-UNAVAILABLE`，注释写明“待 K3 合入后接线”，不假装可用。
- 成功：累加 `gateway.text_delta` 得全文；`gateway.usage` → `usage`；`gateway.done` → `finishReason`；返回 `{text, finishReason, usage, modelId}`。
- 流式：仅当 `sessionId` 与 `turnId` 同时存在，才把每个 delta 作为 `text.delta` 交给事件中心；结束后补 `turn.done`；缺任一则纯聚合、不推送任何事件。
- 错误：网关计时器（30s 首字节 / 60s 空闲）由 `services/model-gateway` 负责，宿主**不叠加计时器**；`GatewayError.code` 经契约闭集校验后原样抛出。

实际返回样例（mock 传输，端到端）：

```json
{"text":"你好，世界","finishReason":"stop","usage":{"promptTokens":12,"completionTokens":4},"modelId":"deepseek"}
```

实际失败样例（无密钥，真实调用）：

```json
{"code":"ASTER-SECRET-UNAVAILABLE","message":"...","traceId":"01JABCDEFGHJKMNPQRSTVWXYZ0","channel":"aster.v1.model.chat"}
```

流式实测（`AgentEventHub` 送达渲染面）：`["text.delta#1","text.delta#2","turn.done#3"]`，seq 严格递增。

## 6. 通道清单（K2 对齐用）

方向：`R→M` 为 renderer 经 preload invoke 主进程；`M→R` 为主进程推送。
除特别说明外，所有请求都含 `traceId`（由 preload 生成并强制覆盖），所有通道都可能返回 `ASTER-IPC-INVALID-ARGS` / `ASTER-TIMEOUT` / `ASTER-INTERNAL`（下表省略这三个通用码）。

### 6.1 新增通道（K1）

| 通道 | 方向 | 参数 | 返回 | 专属错误码 |
| --- | --- | --- | --- | --- |
| `aster.v1.project.list` | R→M | 无 | `{projects:[{id,name,path,lastActiveAt}]}` | `ASTER-WORKSPACE-STORE-CORRUPT` |
| `aster.v1.session.list` | R→M | 无 | `{sessions:[...]}` | `ASTER-SESSION-UNAVAILABLE` |
| `aster.v1.session.create` | R→M | `{name?}` | `{sessionId,state}` | `ASTER-SESSION-UNAVAILABLE` |
| `aster.v1.session.rename` | R→M | `{sessionId,name}` | `{sessionId,name}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-SESSION-UNAVAILABLE` |
| `aster.v1.workspace.pickFolder` | R→M | 无 | `{path:string\|null}` | `ASTER-WORKSPACE-PICKER-UNAVAILABLE` |
| `aster.v1.model.list` | R→M | 无 | `{models:[{id,displayName,provider,isDefault}]}` | `ASTER-MODEL-UNAVAILABLE`（仅模型网关未装配时；设置读取异常降级内置项不抛） |
| `aster.v1.agent.send` | R→M | `{sessionId,content}` | `{turnId}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-AGENT-UNAVAILABLE` |
| `aster.v1.agent.cancel` | R→M | `{sessionId,turnId}` | `{cancelled:boolean}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-AGENT-UNAVAILABLE` |
| `aster.v1.agent.approve` | R→M | `{approvalId,decision:'approved'\|'denied',scope:'once'\|'task',reason?}` | `{ok:true,expiresAt}` | `ASTER-APPROVAL-INVALID`、`ASTER-APPROVAL-EXPIRED`、`ASTER-APPROVAL-REPLAY`、`ASTER-IPC-DENIED` |
| `aster.v1.agent.subscribeEvents` | R→M | 无 | `{subscriptionId}` | `ASTER-IPC-DENIED` |
| `aster.v1.agent.unsubscribeEvents` | R→M | `{subscriptionId}` | `{ok:true}` | `ASTER-IPC-DENIED` |
| `aster.v1.agent.events` | **M→R** | 推送 `AgentPushEvent` | — | — |
| `aster.v1.session.load` | R→M | `{taskId}` | `TaskView`（契约 `TaskViewSchema`） | `ASTER-SESSION-NOT-FOUND`、`ASTER-SESSION-UNAVAILABLE` |
| `aster.v1.agent.runStep` | R→M | `{taskId,stepId}` | `StepOutcome`（`done\|approval\|diff\|failed`；失败时 `error.code` 可携带 `ASTER-SECRET-UNAVAILABLE`） | `ASTER-SESSION-NOT-FOUND`、`ASTER-PLAN-STEP-NOT-FOUND`、`ASTER-TASK-STATE-INVALID`、`ASTER-AGENT-UNAVAILABLE` |
| `aster.v1.agent.applyDiff` | R→M | `{taskId,diffId,checkpointId}` | `{ok:true}` | `ASTER-CKPT-NOT-FOUND`、`ASTER-CKPT-CONFLICT`、`ASTER-FS-CHANGED`、`ASTER-WORKSPACE-UNTRUSTED`、`ASTER-FS-READ-ONLY`、`ASTER-FS-PATCH-CONFLICT` |
| `aster.v1.agent.revertDiff` | R→M | `{taskId,diffId,checkpointId}` | `{ok:true}` | `ASTER-CKPT-NOT-FOUND`、`ASTER-CKPT-ROLLBACK-FAILED`、`ASTER-CKPT-CONFLICT`、`ASTER-WORKSPACE-UNTRUSTED`、`ASTER-FS-READ-ONLY` |

**`agent.runStep` 停点语义**（写入 [docs/spec/15](../../../spec/15-数据模型与接口清单.md) §7.1，与既有 `agent.events` 对齐，不新造语义）：一次调用只推进一个步骤，到下一个停点即返回——`done` → spec/12 §3.2 `T04` + §6.2 `step.completed`；`approval` → §3.2 `T06` + §5.6 300s 审批窗口 + §6.2 `tool.approval_required`/`approval.asked`；`diff` → §3.2 `T10` + §6.2 `diff.proposed`；`failed` → §3.2 `T19`/`T23` + §6.2 `step.failed`。

### 6.1.1 桥形状（M4，K2 对接必读）

- `window.aster` 的形状为 `{ v1: PreloadApi }`，**不是**扁平的 `window.aster.agent`。
- 方法路径与通道名一一对应：`aster.v1.<domain>.<method>` ⇔ `window.aster.v1.<domain>.<method>`。
- 事件订阅方法名是 `agent.subscribeEvents(listener)`（返回取消函数）与 `agent.unsubscribeEvents({subscriptionId})`，**不再提供 `agent.onEvent` 别名**。
- 缺少任一条通道会触发**三条独立防线**：契约类型级断言 `BRIDGE_PATHS_ALIGNED`（编译期）、`pnpm gate:bridge-shape`（门禁期）、以及运行时守卫用例 [bridge.test.ts](../../../../apps/desktop/src/preload/bridge.test.ts)。后者递归收集 `window.aster.v1.*` 方法路径，与 `IPC_CHANNEL_NAMES` 双向差集断言为 0；反例用例**只删除一个 preload 方法**（`session.load`），断言 `missing` 必须包含 `aster.v1.session.load` —— 删任意一个方法该用例必红。

### 6.1.2 通道口径：新增 4 条 vs 改名 1 条（38 的算法）

本轮台账 **31/31/31** 的构成必须分开记账，避免与合体后的 38 混算：

| 类别 | 条数 | 明细 |
| --- | --- | --- |
| 既有通道（main 基线） | 16 | `app.getVersion`/`health`、`workspace.*` 6、`fs.*` 6、`settings.get`/`settings.set` 等 |
| K1 早期新增 | 11 | `project.list`、`session.list/create/rename`、`workspace.pickFolder`、`model.list/chat`、`agent.send/cancel/approve`、`agent.subscribeEvents/unsubscribeEvents` 等（含推送通道 `agent.events`） |
| **本轮新增** | **4** | `session.load`、`agent.runStep`、`agent.applyDiff`、`agent.revertDiff` |
| **改名（1 换 1）** | **1** | `settings.save` → `settings.set`（同一条通道更名，不新增条目） |

- 本分支台账 = **31 = 16 + 11 + 4**，不含任何来自 K3/K8 的条目。
- 合体后权威目标 = `main 16` + `K1 11` + `本轮新增 4` + `K3 auth 3` + `K8 update 4` = **38**。
- **朴素并集为 39**：因为 `settings.save`（main/旧口径）与 `settings.set`（改名后）会被当作两条不同通道各计一次；扣掉这 1 条改名重复，**净增 38**。报告中"新增通道"只指上表 **4 条**，"改名通道"单列 **1 条**，不得把改名计入新增。

### 6.2 既有通道（K1 接线/扩展）

| 通道 | 方向 | 参数 | 返回 | 专属错误码 |
| --- | --- | --- | --- | --- |
| `aster.v1.workspace.open` | R→M | `{path}` | `{workspaceId,rootPath,trustState,readOnly,hasGitDir,openedAt}` | `ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-NOT-A-DIRECTORY`*、`ASTER-WORKSPACE-UNTRUSTED` |
| `aster.v1.workspace.create` | R→M | `{parentPath,name}` | `{workspaceId,rootPath}` | `ASTER-FS-INVALID-ARGS`、`ASTER-FS-PERMISSION`、`ASTER-FS-NOT-FOUND`、`ASTER-WORKSPACE-EXISTS` |
| `aster.v1.workspace.listRecent` | R→M | `{limit?}` | `{items:[...]}` | `ASTER-WORKSPACE-STORE-CORRUPT` |
| `aster.v1.workspace.removeRecent` | R→M | `{path}` | `{ok:true}` | `ASTER-FS-INVALID-ARGS` |
| `aster.v1.workspace.setTrust` | R→M | `{workspaceId,trust:'trusted'\|'restricted'}` | `{workspaceId,trust}` | `ASTER-FS-INVALID-ARGS`、`ASTER-WORKSPACE-UNTRUSTED` |
| `aster.v1.fs.readDir` | R→M | `{workspaceId,path,cursor?,pageSize?}`（`path` 允许 `''` 表示根） | `{entries,total,returned,nextCursor,virtualized,ignored}` | `ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-INVALID-ARGS`、`ASTER-FS-READ-ONLY` |
| `aster.v1.fs.readFile` | R→M | `{workspaceId,path}` | `{content,sha256,readOnly,...}` | `ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-INVALID-ARGS`、`ASTER-FS-BINARY`、`ASTER-FS-ENCODING`、`ASTER-FS-TOO-LARGE` |
| `aster.v1.fs.save` | R→M | `{workspaceId,path,content,expectedSha256?,overwrite?}` | `{sha256,sizeBytes,created}` | `ASTER-FS-CHANGED`、`ASTER-FS-READ-ONLY`、`ASTER-FS-DISK-FULL`、`ASTER-FS-PERMISSION`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-NOT-FOUND`、`ASTER-FS-INVALID-ARGS`、`ASTER-WORKSPACE-UNTRUSTED` |
| `aster.v1.fs.watch` | R→M | `{workspaceId,paths?}` | `{subscriptionId}` | 读错误码集；**不产生文件变更推送** |
| `aster.v1.fs.unwatch` | R→M | `{workspaceId,subscriptionId}` | `{ok:true}` | `ASTER-FS-INVALID-ARGS` |
| `aster.v1.settings.get` | R→M | 无 | `{preferences:{modelId,permissionTier,theme},records:[...]}` | `ASTER-SETTINGS-INVALID`、`ASTER-SETTINGS-STORE`、`ASTER-SETTINGS-UNAVAILABLE`、`ASTER-SECRET-UNAVAILABLE`、`ASTER-SECRET-DECRYPT` |
| `aster.v1.settings.set` | R→M | `{input:{preferences?,endpointId?,label?,provider?,baseUrl?,model?,apiKey?,contextWindowLimit?,maxOutputTokens?,enabled?}}`（偏好或完整端点至少一类；`permissionTier` 仅 `standard\|trusted`） | `{preferences,record:null\|Record,changedFields,auditId}` | 同 `settings.get` |
| `aster.v1.model.chat` | R→M | `{sessionId?,turnId?,modelId?,messages}` | `{text,finishReason:'stop'\|'length'\|'tool_calls'\|'content_filter',usage:{promptTokens,completionTokens},modelId}` | `ASTER-MODEL-UNAVAILABLE`（网关未装配）、`ASTER-MODEL-ENDPOINT-UNKNOWN`、`ASTER-SECRET-UNAVAILABLE`、`ASTER-MODEL-TIMEOUT`、`ASTER-MODEL-RATE-LIMIT`、`ASTER-MODEL-SERVER`、`ASTER-MODEL-STREAM-STALLED`、`ASTER-MODEL-CANCELLED`、`ASTER-MODEL-UNKNOWN` |
| `aster.v1.app.getVersion` / `health` / `agent.ping` | R→M | 既有 | 既有 | 既有 |

\* R2：实现已直接抛 M1 新码 `ASTER-FS-NOT-A-DIRECTORY`，不再降级为弃用码 `ASTER-FS-NOT-DIRECTORY`。**契约 `errorCodes` 仍声明旧码**（迁移属集成方契约批次，见 §13），故此处按实现口径标注新码。

### 6.3 推送事件 `aster.v1.agent.events`

信封：`{eventId(ULID), type, seq(≥1), sessionId, turnId, traceId, ts, payload}`，`seq` 在同一 session 内严格 +1。

| type | payload 关键字段 |
| --- | --- |
| `plan.proposed` / `plan.approved` | 计划节点 |
| `step.started` / `step.finished` | `stepId`、状态 |
| `tool.call` / `tool.result` | `toolName`、调用参数/结果摘要 |
| `text.delta` | `text`（宿主侧按 session+turn 合并，上限 32768 字符）、`modelId` |
| `approval.requested` | `approvalId`、`scope`（默认范围）、`scopes`（可选集合）、`deadlineMs`（300000）、`risk?`、`preview?` |
| `task.settled` / `turn.done` | `finishReason`、`usage`、`modelId`（turn.done 富化） |
| `error` | `code`、`message`、`retryable` |

### 6.4 `fs.watch` 边界（明确结论）

**v1 不推送文件变更事件。** 不新增 `aster.v1.fs.events`，主进程不向渲染进程发送任何 fs 变更推送：
- `fs.watch` 只建立 watcher 并返回 `subscriptionId`；`fs.unwatch` 关闭；
- `workspace-host` 内部的 `onWatchEvent` 仅是未来接线的内部钩子，主进程未接入事件中心；
- **K2 不得假定能收到 fs 事件**；需要刷新目录/文件时必须重新调用 `fs.readDir` / `fs.readFile`；
- 该边界已写入契约注释（[packages/contracts/src/ipc/host.ts](../../../../packages/contracts/src/ipc/host.ts)）与本文件；IPC 台账保持 31 条，不含 fs 推送通道。

## 7. traceId 修复

- 位置：[apps/desktop/src/preload/api.ts](../../../../apps/desktop/src/preload/api.ts)。
- 方式：`buildRequest` 读取通道 `request.shape`，只拷贝白名单键；跳过渲染进程传入的 `traceId`；最后写入 preload 生成的 `traceId`（后置覆盖，渲染进程无法抢先）。
- `model.chat` 新请求形态为扁平 `{sessionId,turnId,modelId,messages}`，不再有嵌套 `metadata`；回归用例验证三层：顶层伪造被覆盖、`sessionId/turnId/messages` 原样透传、`host-chain.test.ts` 全链路 traceId 恒等于 preload 生成值。

## 8. 真实调用链用例

链路 harness：[apps/desktop/src/preload/host-chain.test.ts](../../../../apps/desktop/src/preload/host-chain.test.ts)：
`preload API → 路由（真实 handlers）→ 宿主适配器 → workspace-fs / editor-host / model-provider`。

- workspace：打开、restricted、最近项目、`fs.readDir`（根 `''`）、`fs.readFile`、未信任保存拒绝、`setTrust` 后保存、`expectedSha256` 冲突、`overwrite`、`fs.save` 读写一致、路径越界/不存在/非目录、`workspace.create` 重名、watch/unwatch 幂等；
- settings/session/agent：未注入端口返回各自 `*-UNAVAILABLE`；注入后委托真实返回值；
- model：`model.list` 内置 DeepSeek `isDefault=true`；无密钥 `model.chat` → `ASTER-SECRET-UNAVAILABLE`；
- 事件：订阅→推送→取消函数调用后不再收到；`seq` 单调；审批 once/task 与 300s 超时。

M5 四条通道的链路用例（[apps/desktop/src/main/ipc/host-channels.test.ts](../../../../apps/desktop/src/main/ipc/host-channels.test.ts) `describe('会话恢复与步骤推进通道（M5）')`）：
- `session.load`：端口注入 → 返回 `TaskView`；`taskId` 非法 → `ASTER-IPC-INVALID-ARGS`；端口未装配 → `ASTER-SESSION-UNAVAILABLE`；
- `agent.runStep`：`done` / `approval` / `diff` / `failed` 四种 `StepOutcome` 原样透传；参数非法与端口缺失同上；
- `agent.applyDiff` / `agent.revertDiff`：`{ok:true}` 透传，`checkpointId` 缺失 → 参数非法；
- preload 侧 [api.test.ts](../../../../apps/desktop/src/preload/api.test.ts) 断言 `v1` 暴露面与 `IPC_CHANNELS` 双向差集为 0；[ipc-ledger-count.test.ts](../../../../packages/contracts/test/ipc-ledger-count.test.ts) 断言台账登记数 == 契约通道实际条数（防止“只校验已登记集合而看不见缺口”）。

**第六轮 T1/T2 端到端链路**（[apps/desktop/src/main/host/agent-turn-host.test.ts](../../../../apps/desktop/src/main/host/agent-turn-host.test.ts)，6 个用例，真实 `createHostAdapters` + `createIpcHandlers`）：

- `session.load`：`session.create` 落盘 → `session.load` 读回同一 `TaskView`；缺失 `taskId` → `ASTER-SESSION-NOT-FOUND`。
- `agent.runStep`：`done` 场景两步推进；`approval` 场景发射 `tool.approval_required` 并由 `approvals.decide` 结算；`diff` 场景发射 `diff.proposed`（payload `toolName='fs.propose_patch'`），`applyDiff` 后文件 `hello\n` → `hello world\n`，`revertDiff` 后恢复 `hello\n`；`failed` 场景越界 target 发射 `step.failed`。
- diff 停点**未注入 `proposePatch`** 时走装配根默认执行体（`modelHost.chat`），无 K3 密钥返回 `ASTER-SECRET-UNAVAILABLE`（真实调用后的明确失败码，不是 `AGENT-UNAVAILABLE`）。

原始事件序列（订阅端 `aster.v1.agent.events` 收到的完整信封，落盘 [logs/runstep-sequence.json](logs/runstep-sequence.json)）：

```json
[
  {"type":"step.started","seq":1,"sessionId":"sess_43a2c7fa-...","turnId":"turn_93df66b0-...","traceId":"01JABCDEFGHJKMNPQRSTVWXYZ0","ts":1793685350601,"payload":{"stepId":"s1","title":"s1"}},
  {"type":"step.finished","seq":2,"sessionId":"sess_43a2c7fa-...","turnId":"turn_93df66b0-...","traceId":"01JABCDEFGHJKMNPQRSTVWXYZ0","ts":1793685350601,"payload":{"stepId":"s1","status":"done","summary":"s1","acceptance":"s1"}},
  {"type":"step.started","seq":3,"sessionId":"sess_43a2c7fa-...","turnId":"turn_93df66b0-...","traceId":"01JABCDEFGHJKMNPQRSTVWXYZ0","ts":1793685350653,"payload":{"stepId":"s2","title":"s2"}},
  {"type":"step.finished","seq":4,"sessionId":"sess_43a2c7fa-...","turnId":"turn_93df66b0-...","traceId":"01JABCDEFGHJKMNPQRSTVWXYZ0","ts":1793685350654,"payload":{"stepId":"s2","status":"done","summary":"s2","acceptance":"s2"}},
  {"type":"task.settled","seq":5,"sessionId":"sess_43a2c7fa-...","turnId":"turn_93df66b0-...","traceId":"01JABCDEFGHJKMNPQRSTVWXYZ0","ts":1793685350654,"payload":{"taskId":"sess_43a2c7fa-...","summary":"s2"}},
  {"type":"turn.done","seq":6,"sessionId":"sess_43a2c7fa-...","turnId":"turn_93df66b0-...","traceId":"01JABCDEFGHJKMNPQRSTVWXYZ0","ts":1793685350654,"payload":{"finishReason":"stop"}}
]
```

- `seq` 在同一 `turnId` 内严格 `1..6` 连续 +1；`turn.done` 仅 1 条且为最后一条。
- 运行时事件名 → 11 类推送名投影（`AgentEventHub.publishRuntime`）：`step.completed`→`step.finished`、`tool.approval_required`→`approval.requested`、`diff.proposed`→`tool.result`、`step.failed`→`step.finished(status='failed')`、`task.completed`→`task.settled`、`turn.ended`→`turn.done`。

模型专项单测：[apps/desktop/src/main/host/model-host.test.ts](../../../../apps/desktop/src/main/host/model-host.test.ts)（13 个用例）覆盖：
无设置/有设置/偏好优先/禁用过滤/设置仓库异常、缺密钥 fail-closed、未知 modelId、mock 传输聚合、流式 seq、无 session 不推送、429/500/首字节超时/停流错误码。

## 9. 证据包完整性

- `report.json`、`report.md`、`hashes.json`、`logs/{g0,g1,coverage,coverage-2,ipc-ledger,bridge-shape,bridge-shape-selftest,bridge-v1-redgreen,evidence-verify,model-samples,model-key-missing,model-mock-e2e,error-code-sites,error-code-sites-selftest,lock-diff}.log`、`logs/runstep-sequence.json`（T2 端到端原始事件序列）、`coverage/coverage-summary.json`、`tools/error-code-sites.mjs`（源码派生闭集 + 引用点计数 + 反向扫描 + `--self-test` 三段红/绿夹具）、`tools/prefix-allowlist.json`（显式前缀白名单，当前 `entries=[]`）。
- **M3 强制入库**：`logs/error-code-sites.log`、`logs/error-code-sites-selftest.log`、`logs/lock-diff.log` 命中 `.gitignore:45`（`logs/`）被忽略，干净树曾因此 `evidence-verify` exit 1、artifacts 缺 2/11；本轮用 `git add -f` 强制入库，未改 `.gitignore`。第五轮新增的 `logs/bridge-shape*.log` 同样以 `git add -f` 入库。
- `hashes.json` 覆盖除自身、`report.json`、`bundle.sig` 外的全部文件；`hashes.bundleSelfSha256` 记录 `hashes.json` 自身的 sha256（具体值以 `report.json` 为准）。
- `tests.lock.json` 哈希记录在 `report.json.hashes.testsLockSha256`，文件本身未改动。
- 自引用说明：`logs/evidence-verify.log` 记录的是“尚未纳入该日志自身与 `GATE-EVIDENCE-VERIFY`”时同一棵树的校验结果；finalize 追加该日志与门禁记录并重签后，再复跑一次确认 `ok=true`（干净树）。最终包内计数以 `report.json.gates` / `cases` / `artifacts` 数组长度为准（本轮新增 `logs/coverage-2.log`、`logs/runstep-sequence.json`，门禁新增 `GATE-COVERAGE-2`，并把 `GATE-SECRETSSCAN`/`GATE-HOOK-AUDIT` 显式登记）。复跑输出不纳入哈希，避免自引用环。

## 10. 降级与偏离（如实登记）

1. **seal 降级**：无 acceptance 签名、无 CI 制品签名、无 `bundle.sig`；`status` 保持 `PENDING-ACCEPTANCE`，不声称 GREEN，不自签。
2. **编号偏离**：K1 不属于 spec/33 的 `M0–M4` 任务编号，`taskId`/`git.branch`/`baseGreenTag` 形态偏离 schema；按用户指定保留 K1 / `feat/host-assembly` 并登记。
3. **tests-lock drift**：未修改、未签署 `tests.lock.json`。第六轮实测 `locked=23 checked=139 drift=121`（`new=116`、`changed=5`）。K1 归属新增测试文件 **7 个**（`approval-service.test.ts`、`event-hub.test.ts`、`model-host.test.ts`、`host-chain.test.ts`、`ipc-ledger-count.test.ts`、`agent-turn-host.test.ts`、`bridge.test.ts`）；其余为基线既有 drift 与被本任务修改的既有测试文件。历史口径（R3 `117=113+4`、R6 `118=113+5`）保留在 `report.json.amendments`，本轮以实测 121 为准。
4. **K3 装配未合入**：`packages/settings`（加密库）与 `services/settings/settings-service.ts` 已在 main，但设备密钥/钥匙串装配未落地；本轮保留 `ModelSettingsPort` 注入位，运行时不注入 → `model.chat` 返回 `ASTER-SECRET-UNAVAILABLE`。未自行发明密钥方案，代码注释标注“待 K3 合入后接线”。
5. **M3 契约测试修正**：`packages/model-provider/test/contract-alignment.test.ts` 的 `ERROR_CODES` 期望值 80 → 85（第 158 行），因 K1 新增 5 个错误码；仅更新期望，不放宽断言。该改动属 M3 owner 范围，移交见 §13.3。
6. **依赖请求（集成方遗留）**：`apps/desktop/package.json` 新增 `@aster/model-provider`、`@aster/workspace-fs`、`@aster/editor-host`（`workspace:*`）；`tsconfig.base.json` 增加对应 path。按边界未改 `pnpm-lock.yaml`。实测 `corepack pnpm install --no-frozen-lockfile --prefer-offline` 会向 lock 注入 3 条 workspace link（+9 行），随后已 `git checkout -- pnpm-lock.yaml` 还原（sha `2408e966…` 不变），完整 diff 见 [logs/lock-diff.log](logs/lock-diff.log)；**lock 补齐由集成方执行**。
7. **GREEN 阻断**：G0 唯一红为 `tests-lock`，由验收方复核；实现方不签锁、不改锁。

## 11. 风险与下一步

- K3 桌面装配合入后注入 `ModelSettingsPort`（`list`/`resolveSecret`/`getPreferences`），删除 `ASTER-SECRET-UNAVAILABLE` 的“未接线”分支，保留契约错误码。
- K5 更新锁文件与 CI 安装链路；`tests.lock.json` 由验收方统一签署。
- 验收方复核重点：`report.json.cases`、§6 通道矩阵、§8 用例、`model-host.test.ts` 与专项日志。

## 12. 返工记录（独立验收 PENDING-FIX → R1–R7）

判定来源：R1–R4 = `/tmp/k1-accept/docs/acceptance/K1-HOST/2026-11-03-d5efe8a/verdict.md`；R5 = 第二轮复验；R6 = `docs/acceptance/K1-HOST/2026-11-03-ca9a10a/verdict.md` 与合并预演 `reports/merge/integration-rehearsal.md`；R7 = 第四轮复验（PENDING-FIX：T1 阻断 + T2 阻断 + T3 三项小瑕疵）。R7 仅改 K1 归属文件与 `packages/contracts/src/ipc/agent.ts` 的**通道 `errorCodes` 声明**（未改 `errors.ts` 错误码闭集、未改 M3 测试、未动 `docs/PROGRESS.md`）；证据包只追加修正，历史字段以 `report.json.amendments` 的 `originalValue/correctedValue` 留痕。

### R1 两个无落点错误码

| 码 | 处置 | 可核实依据 |
| --- | --- | --- |
| `ASTER-MODEL-UNAVAILABLE` | **落真实抛出点**：模型通道适配器缺端口（M3 网关未装配）时由 `unbound()` 抛出，与 `ASTER-IPC-UNIMPLEMENTED` 语义分离。删码不可行：会改动 contracts 闭集（85）与 M3 硬编码测试，属集成方范围 | 抛出点 [handlers.ts](../../../../apps/desktop/src/main/ipc/handlers.ts) L323–L324（运行期调用点）；L122/L136 为类型声明；用例 [host-channels.test.ts](../../../../apps/desktop/src/main/ipc/host-channels.test.ts) |
| `ASTER-SESSION-NOT-FOUND` | **声明已从 K1 的 `agent.send/cancel` 移除**（第二轮 M2 选“移除”路径）：K1 不判定会话存在性。**第三轮复验判定此为契约债、未清偿**（`agent.send` 入参即 `sessionId`，“会话不存在”是必然分支），归属 `AgentTurnPort` 实现方，详见 §12 R6-B3；`session.rename` 仍保留声明 | [agent.ts:48-53](../../../../packages/contracts/src/ipc/agent.ts#L48-L53)、[agent.ts:69-74](../../../../packages/contracts/src/ipc/agent.ts#L69-L74)；剩余声明点 [product.ts](../../../../packages/contracts/src/ipc/product.ts)。`logs/error-code-sites.log` 显示 `refSites=0` |

核对方式（不靠删登记变绿）：[tools/error-code-sites.mjs](tools/error-code-sites.mjs) 从 `packages/contracts/src/errors.ts` **源码派生** `ERROR_CODES`/`ERROR_META` 闭集（85/85），再逐码统计**全仓（apps/packages/services，含测试）**的源码引用点（`refSites`）、契约声明与测试引用，并**反向扫描**同一批 roots 中所有 `ASTER-*` 字面量（剥离注释、排除 `errors.ts`），凡不在闭集内即报红；另以更严的独立口径断言弃用码在 `apps/desktop` 生产源码引用=0。输出见 [logs/error-code-sites.log](logs/error-code-sites.log)（`problems=0 PASS`），自测红/绿见 [logs/error-code-sites-selftest.log](logs/error-code-sites-selftest.log)（见 §12 R5-M1 与 R6-B1）。

### R2 旧码新增引用

- 处置：**改映射新码**。删除 [workspace-host.ts](../../../../apps/desktop/src/main/host/workspace-host.ts) L181–L184 的 overrides，`workspace.open` 直接抛 `ASTER-FS-NOT-A-DIRECTORY`；[fs-errors.ts](../../../../apps/desktop/src/main/host/fs-errors.ts) 注释改为“默认不改写库码、旧码不得新增引用”；[host-chain.test.ts](../../../../apps/desktop/src/preload/host-chain.test.ts) 期望同步为新码。
- 依据：`packages/contracts/src/errors.ts` 弃用计划第 2/3 条（过渡期不得新增引用；迁移由集成方在契约批次执行）；`logs/error-code-sites.log` 中 `[deprecated] ASTER-FS-NOT-DIRECTORY refSites=0`。
- 契约层 `workspace.open.errorCodes` 仍声明旧码，属集成方契约批次（见 §13）。

### R3 证据包事实修正

- drift：`117 = 基线 113 + K1 新增 4`（明细与逐条清单见 §4/§10.3）。
- `gates`：改为真实门禁 id `GATE-G0` / `GATE-G1` / `GATE-COVERAGE` / `GATE-IPC-LEDGER` / `GATE-BRIDGE-SHAPE` / `GATE-ERROR-CODE-SITES` / `GATE-EVIDENCE-VERIFY`，一条命令一条记录，去掉重复与过期项。
- 重签 `hashes.json`，干净树 `evidence-verify` 退出码 0（见 [logs/evidence-verify.log](logs/evidence-verify.log)）。

### R4 lock 差异留痕

- 实测：`corepack pnpm install --no-frozen-lockfile --prefer-offline` 会向 `pnpm-lock.yaml` 注入 `@aster/editor-host` / `@aster/model-provider` / `@aster/workspace-fs` 三条 workspace link（+9 行），随后已还原且未提交；详见 [logs/lock-diff.log](logs/lock-diff.log)（含 `LOCK_SHA_BEFORE` / `LOCK_SHA_AFTER` / `LOCK_SHA_RESTORED`）。
- 结论：**lock 补齐为集成方遗留项**，K1 不改锁。

### R5 第二轮复验 M1–M3

#### M1 `tools/error-code-sites.mjs` 检查方向修正

- 原状（验收方反例）：脚本只遍历已登记码统计引用，从不反向扫描源码中未登记的 `ASTER-*` 字面量；写入 `ASTER-NOT-IN-REGISTRY` 后仍 `problems=0`。
- 改法：新增反向扫描——递归 `apps/**`、`packages/**`（跳过 `node_modules`/`dist`/`coverage`/`build`/`.turbo`，仅源码扩展名），状态机剥离 `//`、`/* */` 注释并保留行号（字符串/模板原样保留，避免 `https://` 误判），排除 `errors.ts` 自身登记块避免自证；按行抽取 `ASTER-[A-Z0-9]+(?:-[A-Z0-9]+)*`（至少一段，兼容 `ASTER-INTERNAL` 单段码）；不在 `ERROR_CODES` 闭集内即报红并列出 `文件:行`。仅“已登记码的前缀”字面量（`ASTER-DEP`、`ASTER-APPROVAL-`、`ASTER-CKPT-`、`ASTER-MODEL` 等 7 条，用于 `startsWith`/拼接）进 `[prefix-allowlisted]`，不计红。
- 语义修正：输出字段 `throwSites` → **`refSites`**（`apps/desktop` 生产源码非测试字面量引用），legend 同步；不再把“引用数”叫“抛出点”。
- 固定夹具自测 `--self-test`：写入 `apps/desktop/src/__error-code-orphan.fixture.ts`（`export const ORPHAN_ERROR_CODE = 'ASTER-NOT-IN-REGISTRY';`）→ 必须 RED；`unlinkSync` 后 → 必须 GREEN；两次原始输出全量打印，退出码 0 仅当 `run1_red && run2_green`。
- 两次原始输出（节选，完整见 [logs/error-code-sites-selftest.log](logs/error-code-sites-selftest.log)，`exit=0`）：

```text
===== RUN 1（夹具存在，期望 RED）=====
[unknown] count=1
  - unregistered ASTER-NOT-IN-REGISTRY @ apps/desktop/src/__error-code-orphan.fixture.ts:2
[result] problems=1 FAIL
[problem] 未登记错误码字面量：ASTER-NOT-IN-REGISTRY @ apps/desktop/src/__error-code-orphan.fixture.ts:2

===== RUN 2（夹具已删除，期望 GREEN）=====
[unknown] count=0
[result] problems=0 PASS
[self-test] run1_red=true run2_green=true PASS
```

- 基线（夹具不存在）跑 [logs/error-code-sites.log](logs/error-code-sites.log)：`[unknown] count=0`、`[prefix-allowlisted] count=7`、`[deprecated] ASTER-FS-NOT-DIRECTORY refSites=0`、`[result] problems=0 PASS`（`exit=0`）。

#### M2 `ASTER-SESSION-NOT-FOUND` 归属

- 选择**移除**路径，不补 spec 条款。理由：`docs/spec/35` §3.5 是 M2 任务表、`docs/spec/15` §2.3 是 sessions 表，**两处均未出现该码**；补正式条款属 spec 改动、需与集成方确认归属，本轮无法取得确认，故不伪造依据。**注：第三轮复验已判定该处理只消除悬空声明、未清偿分支语义，按契约债 OPEN 登记（见 R6-B3），本条不再表述为“已解决”。**
- 处置：从 [agent.ts](../../../../packages/contracts/src/ipc/agent.ts) 的 `agent.send`、`agent.cancel` 的 `errorCodes` 各删一行 `'ASTER-SESSION-NOT-FOUND',`（剩余 `ASTER-IPC-INVALID-ARGS` / `ASTER-TIMEOUT` / `ASTER-AGENT-UNAVAILABLE` / `ASTER-INTERNAL`）。`session.rename`（[product.ts:90](../../../../packages/contracts/src/ipc/product.ts#L90)）仍保留声明，其抛点归该端口实现方；`errors.ts` 注册未动（不改核心闭集）。
- 提交：`a0b19aa`（`fix(contracts): 从 agent.send/cancel 移除无落点错误码`，1 file changed、2 deletions）。

#### M3 证据包干净树校验

- 失败原因：`logs/` 被 `.gitignore:45` 忽略，`logs/error-code-sites.log`、`logs/lock-diff.log` 未入库，干净树 `evidence-verify` exit 1、artifacts 缺 2/11。
- 处置：`git add -f` 强制入库 `logs/error-code-sites.log`、`logs/error-code-sites-selftest.log`、`logs/lock-diff.log`；重算 `hashes.json` 与 artifacts 计数（11，finalize 后 12）；干净树 `evidence-verify` exit `0`（初检 `artifacts=11/gates=4`，复检 `artifacts=12/gates=5`，见 §9）。
- **未改 `.gitignore`**（根配置属集成方）。同一条规则已第三次咬人：B1 缺 24 项、M2 丢 `coverage-summary.json`、本轮丢 2 份日志；收口建议见 §13.6。

### R6 第四轮复验 M4/M5 + B1–B3

判定来源：`docs/acceptance/K1-HOST/2026-11-03-ca9a10a/verdict.md`（第三轮 PENDING-FIX）与合并预演 `reports/merge/integration-rehearsal.md`（`99c1a26`）。

#### R6-M4 `window.aster.v1` 桥形状（阻断）

- **事实**：K2 的 `gateway.ts:64` 读 `window.aster?.v1`；K1 preload 暴露扁平 `aster`，中间以 `as unknown as` 强转，TypeScript 看不见错配。合体后 UI 静默落到 `createUnavailableGateway()`，门禁全绿但应用成为空壳。
- **选侧：K1 侧对齐**。依据：契约通道名本身就是 `aster.v1.agent.send` 形态，`aster.v1` 是契约既有前缀，不是 K2 发明；若改 K2，需把整棵渲染层从 `window.aster.v1.*` 改回扁平并同步 K2 全部调用点，且 K1 仍要提供 `v1` 才与契约命名一致——两边成本不对称，故一次在 K1 侧对齐。
- **改动落点**：
  - [packages/contracts/src/ipc/public-api.ts](../../../../packages/contracts/src/ipc/public-api.ts)：新增 `AsterBridge { readonly v1: PreloadApi }`；`PreloadApi` 补齐 4 方法并把 `onEvent` 改为 `agent.subscribeEvents` / `agent.unsubscribeEvents`；新增类型级守卫 `BRIDGE_PATHS_ALIGNED: SameKeys<ApiPath, ChannelPath>`。
  - [packages/contracts/src/ipc/channel.ts](../../../../packages/contracts/src/ipc/channel.ts)：`defineIpcChannel` 改为泛型 `<Name extends string, Req, Res>`，保留通道名字面量（否则 `ChannelPath` 退化为 `never`，守卫形同虚设）。
  - [apps/desktop/src/preload/index.ts](../../../../apps/desktop/src/preload/index.ts)：`const bridge: AsterBridge = { v1: api }; contextBridge.exposeInMainWorld('aster', bridge);`，删除 `as unknown as`。
  - [apps/desktop/src/renderer/env.d.ts](../../../../apps/desktop/src/renderer/env.d.ts)：`interface Window { readonly aster: AsterBridge }`。
  - [apps/desktop/src/renderer/index.ts](../../../../apps/desktop/src/renderer/index.ts)：三处调用改为 `window.aster.v1.*`。
  - 新增 [scripts/gates/bridge-shape.mjs](../../../../scripts/gates/bridge-shape.mjs) + `pnpm gate:bridge-shape`：静态解析契约 `defineIpcChannel` 名称与 `PreloadApi` 成员，报告 missing/extra。
- **断言与反例**：`api.test.ts` 用例「v1 暴露面与契约通道集合双向差集为 0」（用真实 `IPC_CHANNELS` 比对）；`bridge-shape --self-test` 夹具先少暴露 `app.getVersion`（必红）再补齐（必绿），`exit=0` 仅当两者成立。原始输出：

```text
# 正常审计（logs/bridge-shape.log，exit=0）
[bridge-shape] 契约 31 条，暴露 31 条，缺 0 条，多 0 条
{ "ok": true, "missing": [], "extra": [] }

# 反例自测（logs/bridge-shape-selftest.log，exit=0）
node scripts/gates/bridge-shape.mjs --self-test
[bridge-shape] 自测 negative=1(missing=app.getVersion) positive=0
{ "ok": true, "negative": { "expected": 1, "actual": 1, "missing": ["app.getVersion"] },
  "positive": { "expected": 0, "actual": 0 } }
```

- **需要 K2 配合（明确）**：K2 的 `gateway.ts` 移除 `as unknown as` 强转、直接使用 `AsterBridge` 类型；把订阅调用从 `agent.onEvent(...)` 改为 `agent.subscribeEvents(listener)`（返回取消函数），或改用公开的 `agent.unsubscribeEvents({subscriptionId})`。K1 已不再提供 `onEvent` 别名。另：K2 曾桩的 4 条通道已由 M5 在本分支补齐（见 R6-M5），K2 侧**无需再补通道**，只做接线。

#### R6-M5 四条缺失通道（阻断）

| 通道 | 契约 | preload | main handler | host 端口 |
| --- | --- | --- | --- | --- |
| `aster.v1.session.load` | [product.ts:66-79](../../../../packages/contracts/src/ipc/product.ts#L66-L79) `sessionLoad` | api.ts `session.load` | handlers.ts:222 `handleSessionLoad`，Map:354 | [session-host.ts:41](../../../../apps/desktop/src/main/host/session-host.ts#L41) `SessionLoadInput` / [:50](../../../../apps/desktop/src/main/host/session-host.ts#L50) `load()` |
| `aster.v1.agent.runStep` | [agent.ts:151-176](../../../../packages/contracts/src/ipc/agent.ts#L151-L176) | api.ts:320 `runStep` | handlers.ts:273，Map:378 | [agent-turn-host.ts:34](../../../../apps/desktop/src/main/host/agent-turn-host.ts#L34) / [:51](../../../../apps/desktop/src/main/host/agent-turn-host.ts#L51) `runStep()` |
| `aster.v1.agent.applyDiff` | [agent.ts:177-201](../../../../packages/contracts/src/ipc/agent.ts#L177-L201) | api.ts:330 `applyDiff` | handlers.ts:281，Map:379 | agent-turn-host.ts:41 `AgentDiffInput` / :52 `applyDiff()` |
| `aster.v1.agent.revertDiff` | [agent.ts:202-226](../../../../packages/contracts/src/ipc/agent.ts#L202-L226) | api.ts:340 `revertDiff` | handlers.ts:294，Map:380 | agent-turn-host.ts:41 / :53 `revertDiff()` |

- **类型提升**：[packages/contracts/src/ipc/task-view.ts](../../../../packages/contracts/src/ipc/task-view.ts) 承载 `TaskViewSchema` 与 `StepOutcomeSchema`（判别联合 `done|approval|diff|failed`），并导出 `TaskView` / `StepOutcome`；渲染层不再独占类型。
- **停点语义（未新造）**：写入 [docs/spec/15](../../../spec/15-数据模型与接口清单.md) §7.1，逐条对齐 spec/12 §3.2 迁移（`T04`/`T06`/`T10`/`T19`/`T23`）、§5.6 的 300s 审批窗口、§6.2 的 `step.completed` / `tool.approval_required` / `diff.proposed` / `step.failed`。
- **不允许“只有类型没 handler”**：4 条均注册进 handlers Map（见上表行号），并由 `host-channels.test.ts` 的成功/参数非法/端口未装配三类用例覆盖；覆盖率门禁复跑 `handlers.ts` 96.41%/95.77%（`exit=0`）。
- **台账口径**：`ipc-ledger` 契约 31 / preload 31 / 差集 0；新增 [ipc-ledger-count.test.ts](../../../../packages/contracts/test/ipc-ledger-count.test.ts) 断言台账 `contract` 条数与名称集合 == `IPC_CHANNELS` 实际值，反向校验解析器本身。
- **31 vs 38（口径更正）**：`31` 已含本轮新增的 4 条，**不能再次叠加**。正确账目：**38 = main 16 + K1 早期 11 + 本轮新增 4 + K3 `auth.login/logout/me` 3 + K8 `update.check/status/download/install` 4**。K3（分支 `535d0e9`，自身台账 19）与 K8 的 7 条不在 `feat/host-assembly`，故本分支只能是 31/31/31；合体后应为 38/38/38，由集成方复跑 `pnpm gate:ipc-ledger` 验证。本轮不虚报 38。

#### R6-B1 错误码前缀放行收紧（阻断）

- 原状：`error-code-sites.mjs:154` 用 `declared.some(code => code.startsWith(match + '-'))` 判前缀，未登记的截断码 `ASTER-MODEL-RATE`（闭集只有 `ASTER-MODEL-RATE-LIMIT`）与 `'ASTER-MODEL' + '-ZZZ'` 都永久绿。
- 改法：① `CODE_SHAPE` 捕获可选尾横杠 `/ASTER-[A-Z0-9]+(?:-[A-Z0-9]+)*(-(?![A-Z0-9]))?/`；② 放行仅两类——字面量**自身带尾 `-`**（显式拼接），或命中 [tools/prefix-allowlist.json](tools/prefix-allowlist.json)（每条须 `prefix`/`source`/`purpose`，不从登记码自动推导，当前 `entries=[]`）；③ 其余一律 `[unknown]` 报红；④ 扫描 roots 扩到 `apps`/`packages`/`services`。
- 三份原始输出（`exit=0`）：

```text
# ① 截断码夹具存在（RUN2，期望 RED）
[unknown] count=1
  - unregistered ASTER-MODEL-RATE @ apps/desktop/src/__error-code-orphan.fixture.ts:3
[result] problems=1 FAIL
[problem] 未登记错误码字面量：ASTER-MODEL-RATE @ apps/desktop/src/__error-code-orphan.fixture.ts:3

# ② 夹具已删除（RUN3，期望 GREEN）
[unknown] count=0
[result] problems=0 PASS

# ③ 正常审计基线（logs/error-code-sites.log）
[unknown] count=0
[prefix-allowlisted] count=7（仅两类：字面量带尾 '-'，或命中 prefix-allowlist.json）
  - prefix ASTER-MODEL- (trailing-dash) @ packages/model-provider/test/contract-alignment.test.ts:203
[prefix-allowlist-file] entries=0
[deprecated] ASTER-FS-NOT-DIRECTORY prodRefs=0
[result] problems=0 PASS

# 自测总判（RUN1 未登记 RED / RUN2 截断 RED / RUN3 GREEN）
[self-test] run1_unregistered_red=true run2_truncated_red=true run3_green=true PASS
```

#### R6-B2 统计口径统一

- 选**全仓含测试**（两侧同宽）：`SCAN_DIRS = ['apps','packages','services']`，`refSites` 与反向扫描共用同一 roots、同一源码扩展名、同一注释剥离规则；`services/identity` 等此前未覆盖的生产引用一并计入。
- 唯一例外并已写进 legend：弃用码检查保留**更严**的独立口径（`apps/desktop` 生产非测试，要求 0），因为该规则约束的是“不得新增弃用码引用”，与全仓计数目的不同。
- 影响面：`refSites` 数值上调——`packages/agent-runtime` 新增计入 **68** 个引用点、`services/` 计入后实测 **0** 个 ASTER 字面量（该服务不引用错误码常量）、测试引用 **40** 个一并计入；闭集总数不变（85/85），`problems=0` 不变。

#### R6-B3 证据 head 与契约债

- **证据 head**：`report.json.git` 新增 `codeHeadSha`（本包所验证的代码提交）与 `evidenceHeadSha`（证据提交）；保留 `headSha` 作兼容别名。`evidenceHeadSha` 在生成时不可自引用，首版为 `null`，由证据提交后的回填提交写入实际 sha。**R7 已把核验命令从 `-- report.md`（返回报告提交，与字段不一致）改为 `-- logs/runstep-sequence.json`（返回最终证据提交）**，见 §12 R7-T3。
- **契约债（OPEN，不作为已解决）**：`agent.send` / `agent.cancel` 的 `ASTER-SESSION-NOT-FOUND`。`agent.send` 入参就是 `sessionId`，“会话不存在”是必然分支，`ASTER-AGENT-UNAVAILABLE` 替代不了。M2 的“移除声明”只消除了悬空声明，未消灭语义，**不回填已解决**。归属：`AgentTurnPort` 的落地实现方（K1 仅定义接口 [agent-turn-host.ts](../../../../apps/desktop/src/main/host/agent-turn-host.ts)，未实现、不掷该码）。清偿方式：实现 `AgentTurnPort` 时补回 `errorCodes` 声明，并在 spec/12 §3.2/§5.3 补“会话不存在”条款。

### R7 第五轮复验 T1–T3

#### R7-T1 四条通道：真实 host 实现与装配根注入

| 通道 | 真实实现落点 | 到哪一层 / 缺什么 |
| --- | --- | --- |
| `session.load` | [session-host.ts](../../../../apps/desktop/src/main/host/session-host.ts) `load()` → [agent-state-store.ts](../../../../apps/desktop/src/main/host/agent-state-store.ts) `readTask()`：读 `userData/agent-state/tasks/<taskId>.json`，`TaskViewSchema.safeParse` 校验后原样返回；缺失 → `ASTER-SESSION-NOT-FOUND`，损坏 → `ASTER-INTERNAL` | **真实落盘读写**。**缺上游**：`packages/storage` 目前只有 `.gitkeep`（K3/M2 未落地），K1 以 JSON 状态存储承载 `TaskView` 全字段；合入后由 storage 提供持久化，K1 只保留映射层。字段归属：`TaskView` 的 `taskId/sessionId/turnId/runtimeStatus/messages/plan/steps/approvals/diff/diffAppliedAt/diffRevertedAt` 由 K1 存储读写；`plan` 内容的生产方仍是 M2（K1 只消费，不伪造） |
| `agent.runStep` | [agent-turn-host.ts](../../../../apps/desktop/src/main/host/agent-turn-host.ts) `runStep()`：真实读任务 → 校验 `runtimeStatus='executing'`/plan/step → emit `step.started` → 按 `gate` 分发（`none`→完成步骤并写 activities；`approval`→构造审批请求、置 `awaiting_tool_approval` 并 `approvals.ask`；`diff`→读基线、建 checkpoint、生成提案、emit `diff.proposed`；异常→`failStep`） | **真实状态机 + 事件 + 审批 + checkpoint**，返回值由状态决定，不是固定 `StepOutcome`。**缺上游**：`agent-worker` 目前只有 `ping`，M2 的工具循环/步骤内容执行未合入；diff 提案默认执行体已改接 `modelHost.chat`（缺 K3 密钥时为 `ASTER-SECRET-UNAVAILABLE`），其余步骤的“内容生成”仍待 M2 |
| `agent.applyDiff` | `applyDiff()`：校验 `diffId`/`checkpointId`、工作区信任与可写、manifest 归属；逐文件 `hashFileOrNull` 比对基线（`ASTER-FS-CHANGED`）；`applyHunks` 重建内容后 `saveTextFile(expectedSha256/overwrite)` 落盘；失败 `checkpointStore.restore` 回滚 | **真实 `@aster/workspace-fs` 落盘**，权限门禁为 `trusted + 非只读 + 路径在工作区内`；应用前由 `diff.proposed` 停点交给渲染层确认（`gate='diff'`） |
| `agent.revertDiff` | `revertDiff()`：`checkpointStore.restore` 回滚，清 `diffAppliedAt`、置 `diffRevertedAt`、step 回 `pending`，emit `checkpoint.restored` | **真实 checkpoint 回滚**；失败 → `ASTER-CKPT-ROLLBACK-FAILED` |

装配根：[apps/desktop/src/main/index.ts](../../../../apps/desktop/src/main/index.ts) 先创建 `events` 与 `approvalService`，再 `createHostAdapters({...events, approvals, agentStateRoot, checkpointRoot})`，最后 `createIpcHandlers({...sessions: host.sessions, turns: host.turns})`。运行期四条通道均有实例，**不再返回** `ASTER-SESSION-UNAVAILABLE` / `ASTER-AGENT-UNAVAILABLE`（仅端口被显式移除时才保留该码作为防御）。

#### R7-T2 四类 step 事件真实发射

- 发射点：`runStep` 的 `emit('step.started')` / `completeStep→step.completed` / `requestApproval→tool.approval_required` / `proposeDiff→diff.proposed` / `failStep→step.failed`，全部经 [event-hub.ts](../../../../apps/desktop/src/main/agent/event-hub.ts) `publishRuntime()` 投影为 11 类推送事件；[approval-service.ts](../../../../apps/desktop/src/main/agent/approval-service.ts) 支持 `emitRuntime`，审批询问同步发射 `tool.approval_required`。
- 端到端原始序列与 `seq` 证据见 §8 与 [logs/runstep-sequence.json](logs/runstep-sequence.json)：真实 `agent.runStep` → 订阅端收到 6 条信封，`seq=[1,2,3,4,5,6]`，`turn.done` 唯一收尾；approval 场景 `[step.started, approval.requested]`；diff 场景 `[step.started, tool.result(propose), tool.result(apply), task.settled, turn.done]`；failed 场景 `[step.started, step.finished(status=failed)]`。
- **收尾不变式**：`revertDiff` 可能在回合 `completed` 之后调用，此时不发射 `checkpoint.restored`（提交 `c142dda`），确保同一 `turnId` 内 `turn.done` 永远是最后一条事件。

#### R7-T3 三项小瑕疵处置

1. **`evidenceHeadSha` 自洽**：字段不再写死历史 sha。`report.json.git.evidenceHeadSha` 记录**包含本证据包的最终提交**，核验命令为 `git log -1 --format=%H -- docs/acceptance/desktop-shell/2026-11-03-task-k1/logs/runstep-sequence.json`（该日志仅在本证据提交中写入，返回值即字段值）；`codeHeadSha` 单独记录代码提交 `c142dda`。原 `aeb8385` 与 `d045111` 的不一致已消除。
2. **`BRIDGE_PATHS_ALIGNED` 补 vitest 显式用例**：[bridge.test.ts](../../../../apps/desktop/src/preload/bridge.test.ts) 2 个用例——正向递归比对 `window.aster.v1.*` 与 `IPC_CHANNEL_NAMES` 双向差集为 0；反例**只删 `session.load` 一个方法**，断言 `missing` 含 `aster.v1.session.load`。与 `gate:bridge-shape` 脚本形成两条独立防线（前者运行时、后者静态解析）。
3. **38 口径拆分**：见 §6.1.2——**新增 4 条**（`session.load`/`agent.runStep`/`agent.applyDiff`/`agent.revertDiff`）与**改名 1 条**（`settings.save`→`settings.set`）分开列；朴素并集 39，扣改名重复后净增 **38**。

## 13. 集成方遗留项（明确移交）

1. **`85` 硬编码改派生**：`packages/model-provider/test/contract-alignment.test.ts:158` 仍以字面量 `toHaveLength(85)` 断言闭集大小（`packages/contracts/test/contracts.test.ts` 已用 `ERROR_CODES.length`，无需改）；应由集成方改为从 `ERROR_CODES` 派生或“基线快照 + 变更清单”双校验，避免新增/删除码时逐处改数字。
2. **`contracts.test.ts` 补源码扫描**：现有契约测试只校验通道声明，不扫描实现源码中的错误码字面量；需集成方补源码级扫描（可直接复用 `docs/acceptance/desktop-shell/2026-11-03-task-k1/tools/error-code-sites.mjs` 的派生逻辑）。
3. **M3 测试越界改动归属**：`packages/model-provider/test/contract-alignment.test.ts` 的 80 → 85 改动属 M3 owner 范围，需 M3 确认/接管；K1 未再改动该文件。
4. **`pnpm-lock.yaml` 补齐**：合并 K1 后由集成方执行 `pnpm install` 并提交 lock 差异（3 条 workspace link）；否则 CI 的 `--frozen-lockfile` 会失败。
5. **`workspace.open` 契约错误码迁移**：`packages/contracts/src/ipc/host.ts` 的 `errorCodes` 仍声明弃用码 `ASTER-FS-NOT-DIRECTORY`，而实现已返回 `ASTER-FS-NOT-A-DIRECTORY`；需集成方在契约批次完成声明迁移（本次按约束不改 contracts 核心）。
6. **证据目录忽略规则收口（建议）**：`.gitignore:45`（`logs/`）已第四次导致证据包缺件——B1 缺 24 项、M2 丢 `coverage-summary.json`、K1 第四轮丢 `logs/error-code-sites.log` 与 `logs/lock-diff.log`、第五轮再丢 `logs/bridge-shape.log` 与 `logs/bridge-shape-selftest.log`。建议集成方把 `docs/acceptance/**/logs/` 改为否定规则（或仅忽略仓库根 `logs/`），否则每个任务都需 `git add -f`，干净树校验随时判红。K1 **未改** `.gitignore`。
7. **契约声明变更知会（M2）**：第五轮曾从 `packages/contracts/src/ipc/agent.ts` 的 `agent.send` / `agent.cancel` 移除 `ASTER-SESSION-NOT-FOUND`（提交 `a0b19aa`）；第六轮实现 `AgentTurnPort` 后**已补回声明**（`f541ef7`），并在 `send`/`runStep` 的会话缺失分支真实抛出该码（`session.load` 同样抛出）。代码侧清偿完成。
8. **契约债（CODE-CLOSED / SPEC-PENDING）：`ASTER-SESSION-NOT-FOUND`**：`errorCodes` 声明与抛出点已落地（见上项），`session-host.test`/`agent-turn-host.test` 覆盖“缺失会话/taskId”分支；仅剩 `spec/12` §3.2/§5.3 的“会话不存在”条款归属规格 owner，K1 未越权改 spec，故不宣称规格层已清偿。
9. **38/38/38 需合体树复跑**：K3 的 3 条 `aster.v1.auth.*`（`auth.login`/`auth.logout`/`auth.me`，K3 分支 `535d0e9`，其自身台账 19）与 K8 的 4 条 `aster.v1.update.*` 不在 `feat/host-assembly`，本分支上限 31/31/31。五线合体后应执行 `pnpm gate:ipc-ledger`，期望契约 38 / preload 38 / 差集 0（`ipc-ledger-count.test.ts` 的“台账条数 == `IPC_CHANNELS` 实际条数”断言届时自动成立于 38）；若仍为 31，说明 K3/K8 通道未进入契约 registry，属集成缺损。
10. **K2 侧配合（M4 后续，仅剩接线）**：K2 原先桩掉的 4 条通道（`session.load`、`agent.runStep`、`agent.applyDiff`、`agent.revertDiff`）**已由 M5 补齐契约/通道、并由第六轮 T1 补齐 host 实现与装配根注入**，K2 不需要再补通道，四个桩可直接删除。剩余动作只有接线：移除 `gateway.ts` 的 `as unknown as` 并直接引用 `AsterBridge`；事件订阅改用 `agent.subscribeEvents(listener)`（返回取消函数）或 `agent.unsubscribeEvents({subscriptionId})`（K1 已移除 `agent.onEvent` 别名）；路径改写为 `window.aster.v1.<domain>.<method>`。未完成前，合体树前端仍会因方法名/形状不匹配而静默降级。

## 14. 签名

| 角色 | 身份 | 时间 | 结果 |
| --- | --- | --- | --- |
| 实现 | Sam（@sam） | 2026-11-03 | 已提交，自述 PENDING-ACCEPTANCE |
| 验收 | — | — | **未签署**（待独立验收方） |

作者：Sam（@sam）
