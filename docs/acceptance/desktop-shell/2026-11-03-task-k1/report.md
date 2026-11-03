# K1 宿主装配与 IPC 通道扩展 · 实施证据

> 依据 [docs/spec/33](../../../spec/33-Agent自运行开发与自验证规范.md) §4.5 / §5.1 / §10.1。
> 状态：**PENDING-ACCEPTANCE**（实现方自述，未经独立验收；本文件不构成 GREEN 结论）。

## 1. 任务与基线

| 字段 | 值 |
| --- | --- |
| 任务号 | K1（用户指定的并行任务编号，非 spec/33 的 M0–M4 体系） |
| 分支 | `feat/host-assembly` |
| worktree | `/tmp/host-assembly` |
| 基线 | `15d8f20`（用户指定；fetch 时 `origin/main` 已前进到 `11dd004`） |
| 头提交 | 实现 `e1f6352`；证据包随分支后续提交 |
| 需求 | F-WKS-02/03/04/08、F-AGT-03/08、F-SET-02 |
| 合并状态 | 未合并，PR 待评审 |

## 2. 交付摘要

1. **宿主装配**：`main/host/` 新增 8 个模块，把 `@aster/workspace-fs`、`@aster/editor-host` 接入 `workspace.*` / `fs.*` 真实链路；最近项目落盘 `userData/recent-projects.json`，损坏降级不阻断启动。
2. **通道扩展**：invoke 通道 16 → **27**；新增主→渲染推送通道 `aster.v1.agent.events`（11 类事件，seq 单调、有界背压、text.delta 合并）。
3. **审批**：`agent.approve` 支持 `once|task`，默认 300s 超时 fail-closed；R3 仅 once；重放/过期/非法 scope 各有独立错误码。
4. **traceId 修复**：`preload/api.ts` 按契约 `shape` 白名单拷贝参数，顶层与 `request.metadata` 嵌套均在白名单后强制覆盖为 preload 生成值。
5. **不可用能力**：`settings.*` 未注入 K3 端口 → `ASTER-SETTINGS-UNAVAILABLE`；含 `apiKey` → `ASTER-SECRET-UNAVAILABLE`；`model.*` → `ASTER-MODEL-UNAVAILABLE`；session/agent 端口缺失 → `ASTER-SESSION-UNAVAILABLE` / `ASTER-AGENT-UNAVAILABLE`。不使用 `UNIMPLEMENTED` 伪装。

## 3. 门禁结果（真实退出码）

| 门禁 | 命令 | 退出码 | 耗时 | 日志 |
| --- | --- | --- | --- | --- |
| G0 静态 | `pnpm g0` | **1** | 4759 ms | [logs/g0.log](logs/g0.log) |
| G1 单测/契约 | `pnpm g1` | **0** | 1923 ms | [logs/g1.log](logs/g1.log) |
| G1 覆盖率 | `pnpm test:coverage` | **0** | 2324 ms | [logs/coverage.log](logs/coverage.log) |
| G0 IPC 台账 | `pnpm gate:ipc-ledger` | **0** | 183 ms | [logs/ipc-ledger.log](logs/ipc-ledger.log) |

- G0 唯一红项为 `tests-lock`：`locked=23 checked=67 drift=48`。其中本任务贡献 **6** 条（4 新增 + 2 修改），其余 42 条为基线既有 new。**未修改、未签署 `tests.lock.json`**，见 §8。
- G1：46 个测试文件 / 496 个用例全部通过。
- 覆盖率：行 **7564/8068 = 93.75%**；分支 **1657/1934 = 85.67%**。安全核心：`handlers.ts` 95.45% / 95.52%，`router.ts` 98.64% / 97.82%，`guard.ts`/`window.ts`/`security.ts` 100%，均 ≥ 90/80。
- IPC 台账：契约 27、preload 27、main handler 27，差集 0（`preloadOnly` / `mainOnly` / `contractMissing` 均为空）。

## 4. 通道清单（K2 对齐用）

方向：`R→M` 为 renderer 经 preload invoke 主进程；`M→R` 为主进程推送。
除特别说明外，所有请求都含 `traceId`（由 preload 生成并强制覆盖），所有通道都可能返回 `ASTER-IPC-INVALID-ARGS` / `ASTER-TIMEOUT` / `ASTER-INTERNAL`（下表省略这三个通用码）。

### 4.1 新增通道（K1）

| 通道 | 方向 | 参数 | 返回 | 专属错误码 |
| --- | --- | --- | --- | --- |
| `aster.v1.project.list` | R→M | 无 | `{projects:[{id,name,path,lastActiveAt}]}` | `ASTER-WORKSPACE-STORE-CORRUPT` |
| `aster.v1.session.list` | R→M | 无 | `{sessions:[...]}` | `ASTER-SESSION-UNAVAILABLE` |
| `aster.v1.session.create` | R→M | `{name?}` | `{sessionId,state}` | `ASTER-SESSION-UNAVAILABLE` |
| `aster.v1.session.rename` | R→M | `{sessionId,name}` | `{sessionId,name}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-SESSION-UNAVAILABLE` |
| `aster.v1.workspace.pickFolder` | R→M | 无 | `{path:string\|null}` | `ASTER-WORKSPACE-PICKER-UNAVAILABLE` |
| `aster.v1.model.list` | R→M | 无 | `{models:[{id,displayName,provider,isDefault}]}` | `ASTER-MODEL-UNAVAILABLE` |
| `aster.v1.agent.send` | R→M | `{sessionId,content}` | `{turnId}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-AGENT-UNAVAILABLE` |
| `aster.v1.agent.cancel` | R→M | `{sessionId,turnId}` | `{cancelled:boolean}` | `ASTER-SESSION-NOT-FOUND`、`ASTER-AGENT-UNAVAILABLE` |
| `aster.v1.agent.approve` | R→M | `{approvalId,decision:'approved'\|'denied',scope:'once'\|'task',reason?}` | `{ok:true,expiresAt}` | `ASTER-APPROVAL-INVALID`、`ASTER-APPROVAL-EXPIRED`、`ASTER-APPROVAL-REPLAY`、`ASTER-IPC-DENIED` |
| `aster.v1.agent.subscribeEvents` | R→M | 无 | `{subscriptionId}` | `ASTER-IPC-DENIED` |
| `aster.v1.agent.unsubscribeEvents` | R→M | `{subscriptionId}` | `{ok:true}` | `ASTER-IPC-DENIED` |
| `aster.v1.agent.events` | **M→R** | 推送 `AgentPushEvent` | — | — |

### 4.2 既有通道（K1 接线/扩展）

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
| `aster.v1.fs.watch` | R→M | `{workspaceId,paths?}` | `{subscriptionId}` | 读错误码集 |
| `aster.v1.fs.unwatch` | R→M | `{workspaceId,subscriptionId}` | `{ok:true}` | `ASTER-FS-INVALID-ARGS` |
| `aster.v1.settings.get` | R→M | 无 | `{preferences:{modelId,permissionTier,theme},records:[...]}` | `ASTER-SETTINGS-INVALID`、`ASTER-SETTINGS-STORE`、`ASTER-SETTINGS-UNAVAILABLE`、`ASTER-SECRET-UNAVAILABLE`、`ASTER-SECRET-DECRYPT` |
| `aster.v1.settings.set` | R→M | `{input:{preferences?,endpointId?,label?,provider?,baseUrl?,model?,apiKey?,contextWindowLimit?,maxOutputTokens?,enabled?}}`（偏好或完整端点至少一类） | `{preferences,record:null\|Record,changedFields,auditId}` | 同 `settings.get` |
| `aster.v1.model.chat` | R→M | 既有流式契约 | 既有 | `ASTER-MODEL-UNAVAILABLE` + 既有模型错误集 |
| `aster.v1.app.getVersion` / `health` / `agent.ping` | R→M | 既有 | 既有 | 既有 |

### 4.3 推送事件 `aster.v1.agent.events`

信封：`{eventId(ULID), type, seq(≥1), sessionId, turnId, traceId, ts, payload}`，`seq` 在同一 session 内严格 +1。

| type | payload 关键字段 |
| --- | --- |
| `plan.proposed` / `plan.approved` | 计划节点 |
| `step.started` / `step.finished` | `stepId`、状态 |
| `tool.call` / `tool.result` | `toolName`、调用参数/结果摘要 |
| `text.delta` | `text`（宿主侧按 session+turn 合并，上限 32768 字符） |
| `approval.requested` | `approvalId`、`scope`（默认范围）、`scopes`（可选集合）、`deadlineMs`（300000）、`risk?`、`preview?` |
| `task.settled` / `turn.done` | 结算状态 |
| `error` | `code`、`message`、`retryable` |

## 5. traceId 修复

- 位置：[apps/desktop/src/preload/api.ts](../../../../apps/desktop/src/preload/api.ts)。
- 方式：`buildRequest` 读取通道 `request.shape`，只拷贝白名单键；跳过渲染进程传入的 `traceId`；最后写入 preload 生成的 `traceId`（后置覆盖，渲染进程无法抢先）。
- 嵌套：若请求体含 `request.metadata`，同样以白名单后置覆盖 `metadata.traceId`。
- 回归：`api.test.ts` 顶层伪造与 `model.chat` 嵌套伪造均断言生成值胜出；`host-chain.test.ts` 全链路验证主进程收到的 `traceId` 恒等于 preload 生成值。

## 6. 真实调用链用例

链路 harness：[apps/desktop/src/preload/host-chain.test.ts](../../../../apps/desktop/src/preload/host-chain.test.ts)
`preload API → 路由（真实 handlers）→ 宿主适配器 → workspace-fs / editor-host`，共 23 个用例：

1. workspace.open 真实打开 + restricted + 最近项目；
2. fs.readDir 根目录 `''` 与子路径；
3. fs.readFile 内容/sha256/readOnly；
4. 未信任保存 → `ASTER-WORKSPACE-UNTRUSTED` 且磁盘不变；
5. setTrust 后保存成功且响应与磁盘一致；
6. `expectedSha256` 冲突 → `ASTER-FS-CHANGED`；
7. `overwrite` 强制覆盖；
8. 未知 workspaceId → `ASTER-FS-INVALID-ARGS`；缺失文件 → `ASTER-FS-NOT-FOUND`；
9. 打开文件路径 → `ASTER-FS-NOT-DIRECTORY`；
10. workspace.create 成功 + 重名 `ASTER-WORKSPACE-EXISTS`；
11. watch/unwatch 真实创建与关闭（重复 unwatch 幂等）；
12. removeRecent 后 `project.list` 不再包含；
13. `settings.get/set` 未注入 → `ASTER-SETTINGS-UNAVAILABLE`；含 apiKey → `ASTER-SECRET-UNAVAILABLE`；
14. `model.list/chat` → `ASTER-MODEL-UNAVAILABLE`；
15. session 三通道未注入 → `ASTER-SESSION-UNAVAILABLE`；
16. `agent.send/cancel` 未注入 → `ASTER-AGENT-UNAVAILABLE`；
17. `workspace.pickFolder` 未注入 → `ASTER-WORKSPACE-PICKER-UNAVAILABLE`；
18. `agent.approve` 未注入 → `ASTER-AGENT-UNAVAILABLE`；
19. 事件订阅：订阅→推送→收到；`off()` 后 `hasSubscribers()===false`，再推送不再收到；
20. 注入端口后委托：session list/create/rename、agent send/cancel/approve、pickFolder 返回注入值。

配套单测：`api.test.ts`（37）、`host-channels.test.ts`（47）、`handlers.test.ts`（10）、`event-hub.test.ts`（7）、`approval-service.test.ts`（10）、`contracts.test.ts`（17）、`channel-contract.test.ts`（3）。
审批专项覆盖：once 消费 + 重放拒绝、task 不消费、R3 禁 task、300s 定时拒绝、过期未触发 `EXPIRED`、无应答者立即拒绝、policy never/unknown、空 scope、`abortAll`。

## 7. 证据包完整性

- `report.json`、`report.md`、`hashes.json`、`logs/{g0,g1,coverage,ipc-ledger}.log`、`coverage/coverage-summary.json`。
- `hashes.json` 覆盖除自身、`report.json`、`bundle.sig` 外的全部文件；`hashes.bundleSelfSha256` 记录 `hashes.json` 自身的 sha256（具体值以 `report.json` 为准）。
- `tests.lock.json` 哈希记录在 `report.json.hashes.testsLockSha256`，文件本身未改动。

## 8. 降级与偏离（如实登记）

1. **seal 降级**：无 acceptance 签名、无 CI 制品签名、无 `bundle.sig`；`status` 保持 `PENDING-ACCEPTANCE`，不声称 GREEN，不自签。
2. **编号偏离**：K1 不属于 spec/33 的 `M0–M4` 任务编号，`report.json` 的 `taskId`/`milestone`/`git.branch`/`baseGreenTag` 与 schema 形态不符；按用户指定保留 K1 / `feat/host-assembly`，并在此登记。
3. **tests-lock drift**：未修改、未签署 `tests.lock.json`。本任务 6 条：新增 `approval-service.test.ts`、`event-hub.test.ts`、`host-channels.test.ts`、`host-chain.test.ts`；修改 `api.test.ts`、`contracts.test.ts`。其余 42 条为基线既有。
4. **基线前进**：执行期间 `origin/main` 从 `15d8f20` 前进到 `11dd004`，且 PR #6（M3）已合入（`a1b7ca2`）。本分支仍按用户指定基线开发，故 `model.*` 保留端口返回 `ASTER-MODEL-UNAVAILABLE`；rebase 后可另开任务接线，`model-host.ts` 注释已校正事实。
5. **依赖请求**：`apps/desktop/package.json` 新增 `@aster/workspace-fs`、`@aster/editor-host`（`workspace:*`）。按边界未改 `pnpm-lock.yaml`，需 K5 更新锁后 CI 才能安装。
6. **fs.watch 渲染面事件**：K2 清单未定义 fs 事件通道，watcher 已真实创建/关闭，事件出口 `onWatchEvent` 预留但主进程未接线。

## 9. 风险与下一步

- rebase 到 `11dd004` 后解决 `packages/contracts/src/index.ts` 的导出冲突，并重新跑四道门禁。
- K3 合入后注入 settings/session/agent 端口，删除对应的 `*-UNAVAILABLE` 分支（保留契约错误码）。
- K5 更新锁文件后验证 `@aster/workspace-fs`/`@aster/editor-host` 安装链路。
- 验收方复核重点：见 `report.json.cases`、§4 通道矩阵、§6 用例。

## 10. 签名

| 角色 | 身份 | 时间 | 结果 |
| --- | --- | --- | --- |
| 实现 | Sam（@sam） | 2026-11-03T02:00:00Z | 已提交，自述 PENDING-ACCEPTANCE |
| 验收 | — | — | **未签署**（待独立验收方） |

作者：Sam（@sam）
