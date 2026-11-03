# K1 宿主装配与 IPC 通道扩展 · 实施证据

> 依据 [docs/spec/33](../../../spec/33-Agent自运行开发与自验证规范.md) §4.5 / §5.1 / §10.1。
> 状态：**PENDING-ACCEPTANCE**（实现方自述，未经独立验收；本文件不构成 GREEN 结论）。

## 1. 任务与基线

| 字段 | 值 |
| --- | --- |
| 任务号 | K1（用户指定的并行任务编号，非 spec/33 的 M0–M4 体系） |
| 分支 | `feat/host-assembly` |
| worktree | `/tmp/host-assembly` |
| 第一轮基线 | `15d8f20` |
| 第二轮合入 | `origin/main` = `9b862b9`（M3 `a1b7ca2`、CR-09 `9b862b9`、admin-console `11dd004`） |
| 合并提交 | `7a4a6aa`（Merge remote-tracking branch 'origin/main' into feat/host-assembly，第二父 `9b862b9`） |
| 头提交 | 实现 `58910a8`；证据包随分支后续提交 |
| 需求 | F-WKS-02/03/04/08、F-AGT-03/08、F-SET-02 |
| 合并状态 | 未合并，PR #14 待评审；本轮不开新 PR |

## 2. 交付摘要

1. **宿主装配**：`main/host/` 把 `@aster/workspace-fs`、`@aster/editor-host` 接入 `workspace.*` / `fs.*` 真实链路；最近项目落盘 `userData/recent-projects.json`，损坏降级不阻断启动。
2. **通道扩展**：invoke 通道 16 → **27**；新增主→渲染推送通道 `aster.v1.agent.events`（11 类事件，seq 单调、有界背压、text.delta 合并）。
3. **模型链路（第二轮重点）**：`model.list` 由设置记录派生并叠加内置 DeepSeek；`model.chat` 走真实 `@aster/model-provider` + `services/model-gateway/streamChat`，聚合全文并投影 `text.delta`/`turn.done`，失败走契约错误码。
4. **审批**：`agent.approve` 支持 `once|task`，默认 300s 超时 fail-closed；R3 仅 once；重放/过期/非法 scope 各有独立错误码。
5. **traceId 修复**：`preload/api.ts` 按契约 `shape` 白名单拷贝参数，顶层伪造值在拷贝后被 preload 生成值强制覆盖。
6. **边界收紧**：`settings.preferences.permissionTier` 闭集为 `'standard'|'trusted'`；`fs.watch` 明确 **v1 不推送文件变更事件**（无 `aster.v1.fs.events` 通道）。
7. **仍不可用能力**：`settings.*` 未注入 K3 服务 → `ASTER-SETTINGS-UNAVAILABLE`；含 `apiKey` → `ASTER-SECRET-UNAVAILABLE`；session/agent/picker 端口缺失 → 各自 `*-UNAVAILABLE`。不使用 `UNIMPLEMENTED` 伪装。

## 3. 合并冲突与处置

`git merge origin/main`（`9b862b9`）**无文本冲突，自动合并成功**（`7a4a6aa`）。

| 文件 | 处置 | 复核 |
| --- | --- | --- |
| `packages/contracts/src/index.ts` | 自动按并集保留：M3/CR-09 新增导出 + K1 的 `./ipc/product.js` | `git diff origin/main -- packages/contracts/src/index.ts` 仅显示 `+ export * from './ipc/product.js'` |
| `vitest.config.ts` | 取 main 内容 | `git diff origin/main -- vitest.config.ts` 为空 |
| `tests.lock.json` | 取 main 内容，**未修改、未签署** | `git diff origin/main -- tests.lock.json` 为空 |
| `pnpm-lock.yaml` | 取 main 内容；`pnpm install` 的临时变更已 `git checkout --` 还原 | `git diff origin/main -- pnpm-lock.yaml` 为空 |

## 4. 门禁结果（真实退出码）

| 门禁 | 命令 | 退出码 | 日志 |
| --- | --- | --- | --- |
| G0 静态 | `pnpm g0` | **1** | [logs/g0.log](logs/g0.log) |
| G1 单测/契约 | `pnpm g1` | **0** | [logs/g1.log](logs/g1.log) |
| G1 覆盖率 | `pnpm test:coverage` | **0** | [logs/coverage.log](logs/coverage.log) |
| G0 IPC 台账 | `pnpm gate:ipc-ledger` | **0** | [logs/ipc-ledger.log](logs/ipc-ledger.log) |
| 证据包 | `node scripts/gates/evidence-verify.mjs docs/acceptance/desktop-shell/2026-11-03-task-k1/report.json` | **0** | [logs/evidence-verify.log](logs/evidence-verify.log) |

- G0 唯一红项为 `tests-lock`：`locked=23 checked=136 drift=117`。其中本任务贡献 **7** 条（5 新增 + 2 修改），其余 110 条为 main 既有 new。**未修改、未签署 `tests.lock.json`**。
- G1：82 个测试文件 / **770 个用例全部通过**（合并后含 M3/CR-09/admin-console）。
- 覆盖率：行 **15556/16639 = 93.49%**；分支 **83.75%**（统计范围随 main 扩大到 `apps/** + packages/**`）。安全核心：`handlers.ts` 95.45%/95.52%、`router.ts` 98.64%/97.82%、`guard.ts`/`window.ts`/`security.ts` 100%，均 ≥ 90/80。
- IPC 台账：契约 27、preload 27、main handler 27，差集 0（`preloadOnly` / `mainOnly` / `contractMissing` 均为空）。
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
| `aster.v1.model.list` | R→M | 无 | `{models:[{id,displayName,provider,isDefault}]}` | 无（异常降级内置项） |
| `aster.v1.agent.send` | R→M | `{sessionId,content}` | `{turnId}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-AGENT-UNAVAILABLE` |
| `aster.v1.agent.cancel` | R→M | `{sessionId,turnId}` | `{cancelled:boolean}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-AGENT-UNAVAILABLE` |
| `aster.v1.agent.approve` | R→M | `{approvalId,decision:'approved'\|'denied',scope:'once'\|'task',reason?}` | `{ok:true,expiresAt}` | `ASTER-APPROVAL-INVALID`、`ASTER-APPROVAL-EXPIRED`、`ASTER-APPROVAL-REPLAY`、`ASTER-IPC-DENIED` |
| `aster.v1.agent.subscribeEvents` | R→M | 无 | `{subscriptionId}` | `ASTER-IPC-DENIED` |
| `aster.v1.agent.unsubscribeEvents` | R→M | `{subscriptionId}` | `{ok:true}` | `ASTER-IPC-DENIED` |
| `aster.v1.agent.events` | **M→R** | 推送 `AgentPushEvent` | — | — |

### 6.2 既有通道（K1 接线/扩展）

| 通道 | 方向 | 参数 | 返回 | 专属错误码 |
| --- | --- | --- | --- | --- |
| `aster.v1.workspace.open` | R→M | `{path}` | `{workspaceId,rootPath,trustState,readOnly,hasGitDir,openedAt}` | `ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-NOT-DIRECTORY`、`ASTER-WORKSPACE-UNTRUSTED` |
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
| `aster.v1.model.chat` | R→M | `{sessionId?,turnId?,modelId?,messages}` | `{text,finishReason:'stop'\|'length'\|'tool_calls'\|'content_filter',usage:{promptTokens,completionTokens},modelId}` | `ASTER-MODEL-ENDPOINT-UNKNOWN`、`ASTER-SECRET-UNAVAILABLE`、`ASTER-MODEL-TIMEOUT`、`ASTER-MODEL-RATE-LIMIT`、`ASTER-MODEL-SERVER`、`ASTER-MODEL-STREAM-STALLED`、`ASTER-MODEL-CANCELLED`、`ASTER-MODEL-UNKNOWN` |
| `aster.v1.app.getVersion` / `health` / `agent.ping` | R→M | 既有 | 既有 | 既有 |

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
- 该边界已写入契约注释（[packages/contracts/src/ipc/host.ts](../../../../packages/contracts/src/ipc/host.ts)）与本文件；IPC 台账保持 27 条，不含 fs 推送通道。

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
- 事件：订阅→推送→`off()` 后不再收到；`seq` 单调；审批 once/task 与 300s 超时。

模型专项单测：[apps/desktop/src/main/host/model-host.test.ts](../../../../apps/desktop/src/main/host/model-host.test.ts)（13 个用例）覆盖：
无设置/有设置/偏好优先/禁用过滤/设置仓库异常、缺密钥 fail-closed、未知 modelId、mock 传输聚合、流式 seq、无 session 不推送、429/500/首字节超时/停流错误码。

## 9. 证据包完整性

- `report.json`、`report.md`、`hashes.json`、`logs/{g0,g1,coverage,ipc-ledger,evidence-verify,model-samples,model-key-missing,model-mock-e2e}.log`、`coverage/coverage-summary.json`。
- `hashes.json` 覆盖除自身、`report.json`、`bundle.sig` 外的全部文件；`hashes.bundleSelfSha256` 记录 `hashes.json` 自身的 sha256（具体值以 `report.json` 为准）。
- `tests.lock.json` 哈希记录在 `report.json.hashes.testsLockSha256`，文件本身未改动。

## 10. 降级与偏离（如实登记）

1. **seal 降级**：无 acceptance 签名、无 CI 制品签名、无 `bundle.sig`；`status` 保持 `PENDING-ACCEPTANCE`，不声称 GREEN，不自签。
2. **编号偏离**：K1 不属于 spec/33 的 `M0–M4` 任务编号，`taskId`/`git.branch`/`baseGreenTag` 形态偏离 schema；按用户指定保留 K1 / `feat/host-assembly` 并登记。
3. **tests-lock drift**：未修改、未签署 `tests.lock.json`。本任务 7 条：新增 `approval-service.test.ts`、`event-hub.test.ts`、`host-channels.test.ts`、`host-chain.test.ts`、`model-host.test.ts`；修改 `api.test.ts`、`contracts.test.ts`。其余 110 条为 main 既有。
4. **K3 装配未合入**：`packages/settings`（加密库）与 `services/settings/settings-service.ts` 已在 main，但设备密钥/钥匙串装配未落地；本轮保留 `ModelSettingsPort` 注入位，运行时不注入 → `model.chat` 返回 `ASTER-SECRET-UNAVAILABLE`。未自行发明密钥方案，代码注释标注“待 K3 合入后接线”。
5. **M3 契约测试修正**：`packages/model-provider/test/contract-alignment.test.ts` 的 `ERROR_CODES` 期望值 80 → 85，因 K1 新增 5 个错误码；仅更新期望，不放宽断言。
6. **依赖请求**：`apps/desktop/package.json` 新增 `@aster/model-provider`、`@aster/workspace-fs`、`@aster/editor-host`（`workspace:*`）；`tsconfig.base.json` 增加对应 path。按边界未改 `pnpm-lock.yaml`，需 K5 更新锁后 CI 才能安装。
7. **GREEN 阻断**：G0 唯一红为 `tests-lock`，由验收方复核；实现方不签锁、不改锁。

## 11. 风险与下一步

- K3 桌面装配合入后注入 `ModelSettingsPort`（`list`/`resolveSecret`/`getPreferences`），删除 `ASTER-SECRET-UNAVAILABLE` 的“未接线”分支，保留契约错误码。
- K5 更新锁文件与 CI 安装链路；`tests.lock.json` 由验收方统一签署。
- 验收方复核重点：`report.json.cases`、§6 通道矩阵、§8 用例、`model-host.test.ts` 与专项日志。

## 12. 签名

| 角色 | 身份 | 时间 | 结果 |
| --- | --- | --- | --- |
| 实现 | Sam（@sam） | 2026-11-03 | 已提交，自述 PENDING-ACCEPTANCE |
| 验收 | — | — | **未签署**（待独立验收方） |

作者：Sam（@sam）
