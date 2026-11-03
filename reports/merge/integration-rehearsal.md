# 五分支合并预演（integration rehearsal）

> 作者：Sam（@sam） · 预演日期：2026-11-03 · 基线 `origin/main = 46a46d1`
> **本报告只做冲突计算与方案，不含任何合入动作。** 未合并 main、未签 `tests.lock.json`、未跑 `electron-builder` / `dist:mac`。

## 0. 结论先行（三个目标值）

| 目标值 | 数值 | 说明 |
| --- | --- | --- |
| **合体后错误码数** | **118** | `80(main) + 16(K3) + 5(K1) + 17(K8)`，无重名；118 条码 ↔ 118 行元数据 |
| **合体后通道数（已登记）** | **31** | 三面 31/31/31，`ipc-ledger` 差集 0；= 16(main) + 12(K1 新增) − 1(K1 改名) + 4(K8) |
| **合体后通道数（权威目标）** | **35** | 31 + K2 需要的 4 条（`agent.runStep` / `agent.applyDiff` / `agent.revertDiff` / `session.load`）——这 4 条在**所有分支都不存在**，属宿主能力缺口 |
| **lock 缺口** | **1 个 importer** | `apps/desktop`：`pnpm-lock.yaml` 缺 `@aster/editor-host`、`@aster/model-provider`、`@aster/workspace-fs` 三条 `workspace:*`（`jsdom@25.0.1` 已由 K2 带入，不需要补） |

`pnpm install --frozen-lockfile` 在合体树上**必然失败**（`ERR_PNPM_OUTDATED_LOCKFILE`，实测见 §8）。

---

## 1. 基线校正（旧值作废）

`git rev-parse` 实测：

| 线 | ref | head | 备注 |
| --- | --- | --- | --- |
| main | `origin/main` | `46a46d1` | 与题干一致 |
| K1 | `origin/feat/host-assembly` | `4cf7a23` | 第三轮返工在途，head 还会变 |
| K2 | `origin/feat/product-ui` | `1aa51c6` | 已合并 `origin/main@46a46d1`，含 `34c7ecc`（已校验） |
| K3 | `origin/feat/auth-identity` | `585458d` | 已同步 `46a46d1` |
| K8 | `origin/feat/updater-M4-T14` | `7e31f0b` | 与题干一致 |
| 文档 | `origin/docs/adm01-status-correction` | `e7a7f82` | 纯文档 |

**错误码起点校正**：`main` 的 `ERROR_CODES` 实际是 **80 条**，不是 85。85 是 K1 分支自己的总数（80+5）。分组实测：

```
CORE 4 · IPC 4 · AGENT 2 · TASK 7 · TOOL 7 · WORKSPACE 3 · FS 15 · SEARCH 1
TERM 6 · CKPT 4 · MODEL 23（含 5 个 ASTER-DEP-*）· SETTINGS 4  = 80
```

**K2 的 `tests.lock.json` drift 校正**：实测 `checked=139, drift=120`，题干中的 51 / 141 都与当前 head 不符，请以 §7 的实测值为准。

---

## 2. 错误码（`packages/contracts/src/errors.ts`）

### 2.1 三方新增并集

**K1 `4cf7a23`（+5，均为 `ASTER-` 前缀）**

| 码 | 语义 |
| --- | --- |
| `ASTER-SESSION-NOT-FOUND` | 会话不存在 |
| `ASTER-SESSION-UNAVAILABLE` | 会话端口未注入 |
| `ASTER-WORKSPACE-PICKER-UNAVAILABLE` | 目录选择器不可用 |
| `ASTER-MODEL-UNAVAILABLE` | 模型网关装配缺失 |
| `ASTER-SETTINGS-UNAVAILABLE` | 设置服务未装配 |

**K3 `585458d`（+16，前缀**不是** `ASTER-`）**

- `AUTH-2001 … AUTH-2012`（12 条，登录链路）
- `ORG-3001 … ORG-3004`（4 条，组织同步）

**K8 `7e31f0b`（+17，全部 `ASTER-UPD-*`）**

`NETWORK / CHANNEL-MISMATCH / MANIFEST-STALE / SIGNATURE-INVALID / INTEGRITY / DOWNGRADE-BLOCKED / KEY-UNKNOWN / DISK-FULL / BUSY / NOT-READY / INSTALL-READONLY / INSTALL-DENIED / INSTALL-FAILED / REVOKED / ROLLBACK-SUGGESTED / SECRET-CHECK / INTERNAL`

### 2.2 合体总数与一致性校验

| 校验项 | 结果 |
| --- | --- |
| 唯一条码数 | **118**（`80 + 16 + 5 + 17`） |
| 重名键 | **0**（三方新增集合两两不相交；K1 的 `SESSION/WORKSPACE/MODEL/SETTINGS` 与 K8 的 `UPD` 无交集） |
| 元数据行数 | **118**，逐域配对（见下） |
| 字段结构 | 三者都是 5 元组 `[code, message, retryable, recoverActions, reportTelemetry]`，且都写了 `as const satisfies readonly ErrorMetaRow[]` → 编译期一致 |

逐域配对实测（`codes == meta` 全部 OK）：

```
CORE 4/4  IPC 4/4  AGENT 2/2  SESSION 2/2  TASK 7/7  TOOL 7/7  WORKSPACE 4/4
FS 15/15  SEARCH 1/1  TERM 6/6  CKPT 4/4  MODEL 24/24（含 DEP 5）
SETTINGS 5/5  AUTH 12/12  ORG 4/4  UPDATE 17/17   →  118/118
```

### 2.3 语义重复检查

- **`ASTER-MODEL-UNAVAILABLE`（K1 新增）vs 既有 `ASTER-IPC-UNIMPLEMENTED`**：不是"删除/实现"关系——`ASTER-MODEL-UNAVAILABLE` 在 `main` 上并不存在，是 K1 新登记的第 5 条。两者语义相邻但作用域不同：
  - `ASTER-IPC-UNIMPLEMENTED` = 通道已登记但模块未装配（所有宿主通道的兜底）；
  - `ASTER-MODEL-UNAVAILABLE` = 仅 `model.chat` / `model.list` 声明的"网关装配缺失"（`host.ts:509` 明确把两者并列在 `errorCodes` 里）。
  - **结论**：可接受，保留两个码；但 `apps/desktop/src/main/ipc/handlers.ts` 必须保留 K1 的 `bind(modelChat, host, …, 'ASTER-MODEL-UNAVAILABLE')`，不能回退成无第三参版本（K8 一侧的写法就是无第三参，冲突时会丢这个语义）。
- **`AUTH-*` / `ORG-*` 无 `ASTER-` 前缀**：已确认仓库内**没有** `startsWith('ASTER-')` 的硬判断，运行时不受影响；影响只落在检索/统计/正则脚本上（本报告的统计脚本一开始就漏了它们，见 §10 复现注意事项）。建议 K3 后续批次统一前缀，但这不阻塞合并。
- 其余 16 条新增码与 `main` 现有码无语义重叠。

### 2.4 应扣除的"注销/僵尸码"

| 类别 | 条数 | 是否可扣 |
| --- | --- | --- |
| 显式弃用（`DEPRECATED_ERROR_CODES`） | 1（`ASTER-FS-NOT-DIRECTORY` → `ASTER-FS-NOT-A-DIRECTORY`） | **不可扣**：旧码仍被 `packages/contracts/src/ipc/host.ts:89` 的 `fs.readDir` 声明引用 |
| 仅登记、无任何引用的僵尸码 | **0** | —（实测 118 个码在 `errors.ts` 之外均有引用） |

**因此合体真实总数就是 118。**"有效意图 117"只有在 M4 契约批次把 `fs.readDir` 的 `errorCodes` 换成新码、并从 `ERROR_CODES` 移除旧码之后才成立；预演不做这一步。

### 2.5 硬编码必须改为派生（谁在哪个环节做）

`packages/model-provider/test/contract-alignment.test.ts` 现在有三个互斥硬编码：K3 → 96、K1 → 85、K8 → 97。合体后必须为 **118**，但**不应继续写死数字**：

- 建议改法（由集成方在合体树上一次性改）：
  ```ts
  // 闭集自洽：条码唯一、且每条都有元数据（不再硬编码绝对值）
  expect(ERROR_CODES).toHaveLength(new Set(ERROR_CODES).size);
  expect(Object.keys(ERROR_REGISTRY)).toHaveLength(ERROR_CODES.length);
  ```
  同时保留"5 个 `ASTER-DEP-*` 全登记"这类**语义断言**（它们才是这个文件真正要守的东西）。
- **归属**：`packages/contracts` 的码表是全局不变量，应由**集成批次**（合体树上的集成提交）改一次；K1 / K3 / K8 各自分支**不应**再改这个数字，否则每次合并都要重新解冲突。
- 同理 `packages/contracts/test/contracts.test.ts` 的通道数 27 / 20 也必须改成 **31**（或改派生 `expect(new Set(names).size).toBe(names.length)`，绝对值交给 ledger 门禁）。

---

## 3. 通道注册表

### 3.1 各分支实际条数（实测）

| ref | `IPC_CHANNELS` | 新增 | 移除/改名 |
| --- | --- | --- | --- |
| `origin/main` | 16 | — | — |
| K1 `4cf7a23` | 27 | +12 | −1（`settings.save` → `settings.set`） |
| K3 `585458d` | 16 | 0 | 0 |
| K8 `7e31f0b` | 20 | +4 | 0 |
| K2 `1aa51c6` | 16 | 0 | 0 |
| **合体（预演树）** | **31** | +16 | −1（改名） |

### 3.2 三方新增通道完整并集清单（每条标来源）

| # | 通道 | 来源 | 说明 |
| --- | --- | --- | --- |
| 1 | `aster.v1.project.list` | K1 | 项目列表 |
| 2 | `aster.v1.session.list` | K1 | 会话列表 |
| 3 | `aster.v1.session.create` | K1 | 新建会话 |
| 4 | `aster.v1.session.rename` | K1 | 重命名会话 |
| 5 | `aster.v1.workspace.pickFolder` | K1 | 目录选择器 |
| 6 | `aster.v1.settings.set` | K1 | **由 `settings.save` 改名** |
| 7 | `aster.v1.model.list` | K1 | 模型清单 |
| 8 | `aster.v1.agent.send` | K1 | 发起回合 |
| 9 | `aster.v1.agent.cancel` | K1 | 取消回合 |
| 10 | `aster.v1.agent.approve` | K1 | 审批应答 |
| 11 | `aster.v1.agent.subscribeEvents` | K1 | 订阅推送 |
| 12 | `aster.v1.agent.unsubscribeEvents` | K1 | 退订推送 |
| 13 | `aster.v1.update.check` | K8 | 检查更新 |
| 14 | `aster.v1.update.status` | K8 | 更新状态 |
| 15 | `aster.v1.update.download` | K8 | 下载 |
| 16 | `aster.v1.update.install` | K8 | 安装 |
| — | `aster.v1.settings.save` | main | **被 K1 改名后不再存在** |

K3 新增 **0 条**（只做错误码登记 + 启动自检，不新增通道）。

**同名通道被两方同时定义：无。** 三方各自新增的集合两两不相交，且 K1 用改名而非"新旧并存"，因此合体后 31 条名称唯一（`contracts.test.ts` 的 `new Set(names).size === names.length` 实测通过）。

### 3.3 K2 需要的 4 条：确实缺失（宿主能力缺口）

取自 `reports/K2-ui/contract-requests.md` §4.1（第 100–103 行）：

| # | 通道 | 请求 | 响应 | 在 K1 27 条内？ | 在 K3/K8 内？ |
| --- | --- | --- | --- | --- | --- |
| 1 | `aster.v1.agent.runStep` | `{taskId, stepId}` | `StepOutcome` | **否** | 否 |
| 2 | `aster.v1.agent.applyDiff` | `{taskId, diffId, checkpointId}` | `null` | **否** | 否 |
| 3 | `aster.v1.agent.revertDiff` | `{taskId, diffId, checkpointId}` | `null` | **否** | 否 |
| 4 | `aster.v1.session.load` | `{taskId}` | `TaskView` | **否** | 否 |

实测核对：在合体树的 `packages/contracts/src/ipc/registry.ts` 中检索 `runStep / applyDiff / revertDiff / session.load`，**四个均为 0 命中**。

**定性**：这**不是 K2 的接线疏漏，而是宿主能力缺口**。理由有三：

1. K2 的 `gateway.ts` 已经按契约名写好调用与错误降级（`aster.v1.` + 动态名），只差被调方存在；
2. `StepOutcome` / `TaskView` 目前只定义在渲染层 `apps/desktop/src/renderer/features/workbench/types.ts:230,288`，**没有**进入 `packages/contracts`，说明契约侧从未受理这四项；
3. 4 条全部落在 `agent` / `session` 域，正是 K1 "27 条宿主装配"的职责范围，K2 无权自造 IPC 名（其文件头第 2 行明确"不自造 IPC 名"）。

**补齐工作面估算（4 条通道 / 4 个面）**

| 面 | 改动 | 体量 |
| --- | --- | --- |
| 契约 | 新增 4 个 `defineIpcChannel`（`agent.runStep/applyDiff/revertDiff` 放 `ipc/product.ts`，`session.load` 同文件）；`StepOutcome`、`TaskView` 从渲染层 types 提升为 contracts 类型（依赖 `ApprovalRequest`、`DiffProposal` 也需一并导出） | 约 4 个定义块 + 2~3 个类型导出；`registry.ts` +4 行；`index.ts` 若新建文件 +1 行 |
| preload | `api.ts` 新增 4 个方法 + `PreloadApi` 类型；`api.test.ts` 的 `NAMESPACES` 不变（agent/session 已存在），但 agent 方法清单要从 6 → 9、session 从 3 → 4 | 4 个方法 + 2 处断言 |
| main handler | `handlers.ts` 的 Map 增加 4 条；`host/agent-turn-host.ts` 需要 `runStep/applyDiff/revertDiff` 三个端口，`host/session-host.ts` 需要 `load`；`HostServiceAdapters` 增字段；未注入时返回 `ASTER-IPC-UNIMPLEMENTED` | 4 条 Map + 2 个 host 端口文件 + 1 个适配器接口 |
| 事件/类型 | `runStep` 的三种停点（`done`/`approval`/`diff`）要与既有 `agent.events` 推送语义对齐（审批与 diff 不能既走返回值又走推送）；`TaskView` 需与 `session.list` 的 `SessionSummary` 区分 | 1 处事件语义对齐 + 类型拆分 |

因为 `ipc-ledger` 只校验**已登记**通道的三面一致（契约↔preload↔main），它**测不出**这 4 条缺口（见 §3.4）。这 4 条必须单独立项，不能靠合并解决。

### 3.4 `gate:ipc-ledger` 合体后预期

```
[ipc-ledger] 契约 31 条，preload 31 条，差集 0 条
{ "ok": true, "contract": 31, "preloadOnly": [], "mainOnly": [], "contractMissing": [] }
exit=0
```

三面均 31、差集为 0；**但这只证明"已登记的 31 条是一致的"，不证明"K2 需要的 35 条齐全"**。要在门禁层拦住这类缺口，需要新增一条"UI 契约需求清单 ↔ 注册表"的比对（现无此门禁），建议作为集成批次的后续事项记录，不在本次预演中实现。

---

## 4. 逐对 `git merge-tree` 原始输出

命令模板：

```bash
git merge-tree --write-tree --name-only <A> <B>   # 0=干净 / 1=冲突
```

实测（新 head）：

```
### origin/main × origin/feat/host-assembly -> exit=0
tree=fdb9e61ee69e0455837ac7db1722d7c9d98d9b0f
### origin/main × origin/feat/product-ui -> exit=0
tree=6565d9cc54e040060eab301c9a1904d0039c1c60
### origin/main × origin/feat/auth-identity -> exit=0
tree=56b5dfb36260a3b2ed5656306a358c03eb6e3190
### origin/main × origin/feat/updater-M4-T14 -> exit=0
tree=a99215c365d4b61005f851adde9dd31a4b6442d8
### origin/main × origin/docs/adm01-status-correction -> exit=0
tree=24f11feb3dc88da72fd2fe1422bd33b854df7ca1
### origin/feat/host-assembly × origin/feat/product-ui -> exit=0
tree=838d53ed27a4fb6ac0da244cb07b3679bd5ad2fd
### origin/feat/host-assembly × origin/feat/auth-identity -> exit=1
tree=535b9ec3b9d84fba12ca74be9a56bfa3717e1fbd
  ! apps/desktop/src/main/index.ts
  ! packages/model-provider/test/contract-alignment.test.ts
### origin/feat/host-assembly × origin/feat/updater-M4-T14 -> exit=1
tree=a9a23eb806b5c7f2a24e9c4ea15e0977c42ed39a
  ! apps/desktop/src/main/index.ts
  ! apps/desktop/src/main/ipc/handlers.ts
  ! apps/desktop/src/preload/api.test.ts
  ! apps/desktop/src/preload/api.ts
  ! apps/desktop/src/preload/index.ts
  ! packages/contracts/src/index.ts
  ! packages/contracts/src/ipc/channel.ts
  ! packages/contracts/src/ipc/registry.ts
  ! packages/contracts/test/contracts.test.ts
  ! packages/model-provider/test/contract-alignment.test.ts
### origin/feat/product-ui × origin/feat/auth-identity -> exit=0
tree=1a48169a6ef58daeb2b2320ff2478ad846269b85
### origin/feat/product-ui × origin/feat/updater-M4-T14 -> exit=1
tree=e6461ab08186cc1f93c34e56219373c69fe60afb
  ! apps/desktop/build/icon.icns
  ! apps/desktop/build/icon.png
### origin/feat/auth-identity × origin/feat/updater-M4-T14 -> exit=1
tree=e6d9cc0e17cbac14cdedcc726465f553fe4683d0
  ! apps/desktop/src/main/index.ts
  ! config/external-deps.manifest.json
  ! packages/contracts/src/errors.ts
  ! packages/model-provider/test/contract-alignment.test.ts
```

**关键观察**：`K1 × K8` 的 `errors.ts` 在**两两预演**里是**自动合并成功**的（`Auto-merging packages/contracts/src/errors.ts`，无 CONFLICT）；但串到 K3 之后再合 K8，它**变成冲突**（因为 K3 的 16 条把追加区域挤到了同一 hunk）。这正是"自动合并成功 ≠ 语义正确"的典型——必须靠 §2.2 的 118/118 配对兜底。

### 4.1 累加预演（推荐顺序）实际执行记录

在 `/tmp/rh2`（分支 `rehearsal/integration-v2`，起点 `origin/main 46a46d1`）依次：

| 步骤 | 命令 | 结果 | commit |
| --- | --- | --- | --- |
| 1 | `git merge origin/docs/adm01-status-correction` | 干净 | `65ba830` |
| 2 | `git merge origin/feat/auth-identity` | 干净（`AUTH=3` 命中、manifest 在） | `fbf096f` |
| 3 | `git merge origin/feat/host-assembly` | 冲突 2（`main/index.ts`、`contract-alignment.test.ts`）→ 101 | `8f50ce0` |
| 4 | `git merge origin/feat/updater-M4-T14` | 冲突 12（见 §5）→ 118 | `eabc4a7` |
| 5 | `git merge origin/feat/product-ui` | 冲突 2（两个图标，取 K2） | `fdb411e` |

最终树：`91694f13878da8a21111cfc73a41b1d695083e43`，`origin/main..HEAD` 共 420 个文件变更（+55278 / −436）。

---

## 5. 逐文件冲突表

| # | 文件 | 冲突方 | 类型 | 解决策略（取哪边/为什么） | 验证方式 |
| --- | --- | --- | --- | --- | --- |
| 1 | `apps/desktop/src/main/index.ts` | K1 / K3 / K8 | content（4 处） | **全并集**：import 取 `app, dialog, powerMonitor` + electron 类型 + `@aster/contracts` 类型 + `node:fs` + 三个 updater 模块 + `DependencyRegistry`；模块变量同时保留 `hostAdapters` 与 `updaterService`；K3 的 `isPackaged` 启动自检块留在 `app.whenReady` 内、`createHostAdapters` 之前；handler 装配对象同时带 `host/approvals/events/pickFolder` 与展开的 `update` 四方法 | `ipc-ledger` 的 main 面 31；`tsc -p` 无未定义符号；启动日志出现 `deps.idp.dingtalk` 分支 |
| 2 | `apps/desktop/src/main/ipc/handlers.ts` | K1 / K8 | content（2 处） | import 与 Map 尾部**并集**，但 `settings` 只留 `settingsSet`（K1 已把 save 改名 set，K8 用旧名），**丢弃 `settingsSave`**；`modelChat/modelList` 保留 K1 第三参 `'ASTER-MODEL-UNAVAILABLE'`；追加 4 条 `update*` | ledger main 面；`handlers.test.ts`；`host-channels.test.ts` |
| 3 | `apps/desktop/src/preload/api.ts` | K1 / K8 | content | import 并集，`settings` 只留 `settingsSet`；保留 `update*` 四方法 | `api.test.ts` 的"方法名都能映射回契约通道" |
| 4 | `apps/desktop/src/preload/api.test.ts` | K1 / K8 | content（2 处） | `NAMESPACES` 由 8/7 → **9**（agent/app/fs/model/project/session/settings/update/workspace）；`settings` 断言 `['get','set']`；`model` 断言 `['chat','list']`；新增 `update` 四键断言 | 同上，测试全绿 |
| 5 | `apps/desktop/src/preload/index.ts` | K1 / K8 | content | import 并集：`UPDATE_EVENT_NAMES/UpdateEventSchema/UpdateEvent` + `IpcRendererEvent` + `PreloadEventSource`；保留 `exposeInMainWorld('aster', api)` 与 `exposeInMainWorld('asterUpdates', …)` 两个桥 | `preload` 单测；ledger preload 面 31 |
| 6 | `packages/contracts/src/index.ts` | K1 / K8 | content | 两条 re-export 并集：`./ipc/product.js` **与** `./ipc/update.js` | `contracts.test.ts`；类型导出可见性 |
| 7 | `packages/contracts/src/ipc/channel.ts` | K1 / K8 | content | `IPC_PERMISSIONS` 并集：K1 的 6 个（`model.read/project.read/session.read/session.write/agent.write/agent.approve`）+ K8 的 2 个（`update.read/update.write`） | 每条通道的 `permission` 都能在数组内命中（`contracts.test.ts` 已断言） |
| 8 | `packages/contracts/src/ipc/registry.ts` | K1 / K8 | content | 数组尾部并集：K1 的 `modelList/agentSend/agentCancel/agentApprove/agentSubscribeEvents/agentUnsubscribeEvents` + K8 的 `updateCheck/updateStatus/updateDownload/updateInstall`；顺序保持"K1 产品面 → K8 更新面" | 长度 31、名称唯一、ledger 31/31/31 |
| 9 | `packages/contracts/src/errors.ts` | K3 / K8（K1 侧自动合并） | content（4 hunk） | **三组都保留**：`AUTH_ERROR_CODES` + `ORG_ERROR_CODES` + `UPDATE_ERROR_CODES`，各自 `ERROR_CODES` 与 `ERROR_META` 的 spread 也三组全留；顺序 main → AUTH → ORG → UPDATE | §2.2 的 118/118 逐域配对；`contracts.test.ts` 元数据键数断言 |
| 10 | `packages/contracts/test/contracts.test.ts` | K1 / K8 | content | 通道数 27/20 → **31**（并加注释说明来源） | 测试通过；ledger 交叉验证 |
| 11 | `packages/model-provider/test/contract-alignment.test.ts` | K3 / K1 / K8 | content | 中间态先 101（K3+K1），合 K8 后 **118**；**最终应按 §2.5 改为派生** | `expect(ERROR_CODES).toHaveLength(new Set(ERROR_CODES).size)` |
| 12 | `config/external-deps.manifest.json` | K3 / K8 | **add/add + 两套 schema** | **双顶层键并集**：保留 K3 的 `dependencies.idp.dingtalk`（含 `modes/profile/contractVersion/requiredEnv`）+ 保留 K8 的 `$schema/schemaVersion/deps[updater]`。两方读取器各自只读自己的键、忽略额外键，因此并集安全 | 启动自检（K3）能解析 `idp.dingtalk`；更新器 config-loader（K8）能解析 `deps[0]`；JSON 合法 |
| 13 | `apps/desktop/build/icon.icns` | K2 / K8 | **binary add/add** | **取 K2**：品牌像素已按 1024×1024 校验，且 K2 额外产出 16/32/64 三尺寸；K8 图标为占位 | 与 `apps/desktop/build/icons/icon-{16,32,64}.png` 像素一致性；`electron-builder.config.cjs` 仍指向 `build/icon.icns` |
| 14 | `apps/desktop/build/icon.png` | K2 / K8 | **binary add/add** | 同上取 K2 | 同上 |
| 15 | `apps/desktop/package.json` | K1 / K2 | 不同区块（**自动合并成功**） | K1 的 `@aster/editor-host`、`@aster/model-provider`、`@aster/workspace-fs` + K2 的 `jsdom` 全部保留（无需人工） | §8 的 frozen-lockfile 会暴露 lock 未跟上 |
| 16 | `packages/contracts/src/ipc/public-api.ts` | K1 / K8 | **自动合并成功** | 无需人工；但需人工确认 `settings` 只有 `get/set`、`update` 四键都在 | `api.test.ts` 暴露面断言 |

**`K1 × K2` 全干净**（`exit=0`）——这也是最危险的地方：见 §9 风险 1，自动合并成功但**运行时整体降级**。

---

## 6. 推荐合并顺序

```
docs → K3 → K1 → K8 → K2
```

| 步 | 分支 | 预期结果 | 理由 |
| --- | --- | --- | --- |
| 1 | `docs/adm01-status-correction` | 干净 | 纯文档，先落避免与代码冲突 |
| 2 | K3 `feat/auth-identity` | 干净 | 它是 K1 的端口前提（`DependencyRegistry` 启动自检）与 manifest 来源；且**不改通道**，先落可把 "16 码 + manifest" 一次性固定 |
| 3 | K1 `feat/host-assembly` | 冲突 2（`index.ts`、`contract-alignment`） | K2 的 UI 依赖 K1 的通道面；先把宿主装配定型，再谈 UI |
| 4 | K8 `feat/updater-M4-T14` | 冲突 12 | 与 K1 共享 5 个面（index/handlers/两个 preload/契约三件套），一次解决；同时顺带清掉 K3×K8 的 `errors.ts`、`manifest` |
| 5 | K2 `feat/product-ui` | 冲突 2（图标） | 最后落，便于在最终树上出截图与视觉验收；此时 `window.aster` 已由 K1+K8 定型，K2 需要的 4 条缺口也暴露得最清楚 |

**不建议**把 K2 提前：K2 的 4 个永久桩依赖宿主通道与 `window.aster` 形状，先落只会让"UI 全绿、宿主全红"的假象更难排查。

**每步后的必查项**：`node scripts/gates/ipc-ledger.mjs`（应逐步 27 → 31）、`node scripts/gates/tests-lock.mjs --verify`（drift 只会增，不得减）、`pnpm -r typecheck`（只读，不打包）。

---

## 7. `tests.lock.json`（**不签、不改**）

实测 `node scripts/gates/tests-lock.mjs --verify`（`locked` 恒为 23，是 main 上已锁定的文件数）：

| ref / 树 | locked | checked | drift（new / changed / missing） |
| --- | --- | --- | --- |
| K1 `4cf7a23` | 23 | 136 | **117** |
| K2 `1aa51c6` | 23 | 139 | **120** |
| K3 `585458d` | 23 | 160 | **141** |
| K8 `7e31f0b` | 23 | 223 | **205** |
| **合体树** | **23** | **262** | **244**（new 239 / changed 5 / missing 0） |

- 合体 `drift` 244 不是 117+120+141+205 的简单相加，因为大量文件被多条线重复新增（去重后 239 个 new + 5 个 changed）。
- `missing=0` 是好消息：没有"登记了但文件被删"的情况。
- **这是一次性动作**：`tests.lock.json` 必须在**最终合体 tree**上由**独立验收方**执行 `--update`（需 ticket）重签一次。任何分支自己签一次都没有意义（下一次合并又会全量漂移）。本预演**未签、未改**该文件。

---

## 8. 根配置与 lock

### 8.1 根配置多方改动

| 文件 | K1 | K2 | K3 | K8 | 结论 |
| --- | --- | --- | --- | --- | --- |
| `vitest.config.ts` | — | — | — | — | **无任何分支改动**（合体后 `tests-lock` 把它判为 `new`，是相对 main 的登记表而言） |
| `package.json`（根） | — | — | — | — | 无改动 |
| `tsconfig.base.json` | **有**（+3 条 paths） | — | — | — | **仅 K1 单方改动**，不构成冲突 |
| `turbo.json` / `pnpm-workspace.yaml` / `eslint.config.js` | — | — | — | — | 无改动 |
| `apps/desktop/package.json` | +3 `workspace:*` | +`jsdom` | — | — | **两方不同区块**，自动合并成功；但导致 lock 失配 |

### 8.2 `pnpm-lock.yaml` 缺口（最新口径）

合体后的 `pnpm-lock.yaml`（K2 已带入 jsdom）：

```
apps/desktop:
  dependencies:
    '@aster/agent-runtime': link
    '@aster/contracts': link
    zod: 3.25.76
  devDependencies:
    electron: 35.7.5
    esbuild: 0.24.2
    jsdom: 25.0.1        ← K2 已补
```

而合体 `apps/desktop/package.json` 还要求 `@aster/editor-host`、`@aster/model-provider`、`@aster/workspace-fs`（K1）。实测：

```
$ pnpm install --frozen-lockfile --ignore-scripts
 ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because
 pnpm-lock.yaml is not up to date with <ROOT>/apps/desktop/package.json
   specifiers in the lockfile ({agent-runtime, contracts, zod, electron, esbuild, jsdom})
   don't match specs in package.json ({…, editor-host, model-provider, workspace-fs})
```

**合体后必须补的 importer 清单**：

| importer | 必补项 | 说明 |
| --- | --- | --- |
| `apps/desktop` | `@aster/editor-host` / `@aster/model-provider` / `@aster/workspace-fs`（三条 `workspace:*` → `link:../../packages/*`） | 唯一失配项 |
| 其余 10 个 workspace 项目 | 无 | 实测未失配 |
| 根 `.` | 无 | K2 已把 `vitest`/`@vitest/coverage-v8` 的 `jsdom@25.0.1` peer 写进 lock |

**操作方式**：在最终合体树上由集成方执行一次 `pnpm install --no-frozen-lockfile`（只允许改 `pnpm-lock.yaml`），然后立即用 `--frozen-lockfile` 复核。**预演阶段不执行**（会写 node_modules 与 lock）。

> 备注：本机 `node_modules/.pnpm` 里目前没有 `jsdom@25.0.1`（K2 的 DOM 用例需重装后才能实跑）。这一条不影响 lock 计算，但会影响"K2 的 8 个 jsdom 测试是否真的能跑"这一验收项——需在集成批次重装后补测。

---

## 9. 尚未消除的风险

1. **【最高】`window.aster.v1` 永远不存在 → K2 整体静默降级**
   K2 `gateway.ts:64` 读 `window.aster?.v1`，而 K1 `preload/index.ts:41` 只 `exposeInMainWorld('aster', api)`（扁平结构，无 `v1` 字段）。`gateway.ts` 用 `as unknown as` 断言，**TypeScript 拦不住**，运行时 `available = false`，所有 4 个永久桩返回"宿主通道未装配"。合并全绿、`ipc-ledger` 全绿、但 UI 全不可用。
   → 集成批次必须二选一：K1 增加 `v1` 子对象，或 K2 改读扁平 `aster`；并补一条"桥形状"断言。

2. **【高】K1 返工在途（`4cf7a23` 还会变）**
   第三轮返工可能继续改 `registry.ts` / `preload` / `index.ts`，本报告的 31/118 目标值与冲突清单会失效。**K1 返工完成后必须重跑本预演**（命令见 §10），不能直接沿用。

3. **【高】错误码/通道计数是"自动合并成功但可能丢码"的静默面**
   `K1 × K8` 的 `errors.ts` 两两自动合并成功、`K1 × K8` 的 `registry.ts` 却报冲突；两者都可能在取错边时丢 5 或 17 条码、丢 4 条通道，而 `tsc` 只会在"某码被删除但仍被引用"时报错。**唯一可靠的兜底是 §2.2 的 118/118 逐域配对 + ledger 31/31/31**。

4. **【中】`config/external-deps.manifest.json` 一文件两 schema**
   并集后同时存在 `dependencies.*` 与 `deps[]`，且 `$schema` 指向**不存在的** `./external-deps.schema.json`。当前两个读取器都能工作，但后续任何人只按一套 schema 编辑都会破坏另一套。建议集成批次补 `external-deps.schema.json` 或删掉 `$schema`，并把"两套键"写进 README。

5. **【中】图标是二进制 add/add + `.gitignore` 矛盾**
   `apps/desktop/build/` 在 `.gitignore` 内，但 K8 的 `electron-builder.config.cjs` 又引用 `build/icon.icns`。预演用 `git add -f` 强制跟踪；实际合并时必须对两个图标都用 `-f`，否则会出现"本地有图标、提交里没有"的构建失败。

6. **【中】K2 的 `settings.save` 已无对应通道**
   `settings-client.ts:59` 调 `preload.settings.save`，合体后 preload 只有 `get/set`。这是**唯一会被 TS 抓到的断点**（`PreloadApi` 类型可见），合入时必然报错——好处是它不会静默，坏处是 K2 的"设置页"必须改为 `set` 的入参形状（K1 的 `settings.set` 请求体与 K2 的 `save` 不同）。

7. **【低】K3 的 16 码无 `ASTER-` 前缀**
   不影响运行（无 `startsWith('ASTER-')` 逻辑），但会影响脚本统计与检索（本报告 §2 已踩过一次）。建议下个批次统一。

8. **【低】4 条缺失通道无门禁保护**
   `ipc-ledger` 只测"已登记三面一致"，测不出"UI 需要但未登记"。补齐 4 条后仍需新增一条需求↔注册表比对，否则下一次还会漏。

---

## 10. 复现与清理

**预演环境**：临时 worktree `/tmp/rh2`（分支 `rehearsal/integration-v2`，基于 `origin/main`）；报告 worktree `/tmp/report`（分支 `reports/integration-rehearsal`）。

```bash
# 逐对预演
git merge-tree --write-tree --name-only origin/main origin/feat/host-assembly

# 累加预演
git worktree add -b rehearsal/integration-v2 /tmp/rh2 origin/main
cd /tmp/rh2
git merge origin/docs/adm01-status-correction        # 65ba830 干净
git merge origin/feat/auth-identity                  # fbf096f 干净
git merge origin/feat/host-assembly                  # 8f50ce0 2 冲突 → 101 码
git merge origin/feat/updater-M4-T14                 # eabc4a7 12 冲突 → 118 码
git merge origin/feat/product-ui                     # fdb411e 2 图标冲突（取 K2）

# 门禁（只读）
node scripts/gates/ipc-ledger.mjs                    # 31/31/31 差集 0
node scripts/gates/tests-lock.mjs --verify           # 23/262/244
pnpm install --frozen-lockfile --ignore-scripts      # 预期且必须失败

# 清理
cd /Users/samqiu/Downloads/LocalAgent
git worktree remove --force /tmp/rh2
git branch -D rehearsal/integration-v2
```

**统计脚本注意事项**：匹配错误码必须同时覆盖 `ASTER-* | AUTH-[0-9]+ | ORG-[0-9]+` 三种前缀，且通道名正则要允许大写（`getVersion`、`readDir`），否则会得到"K3 未改 `errors.ts`""K1 只有 18 条"之类的错误结论（本预演两次踩坑，已修正后重算）。

**边界确认**：未合并 main；未改 `tests.lock.json`；未改 `apps/**`、`packages/**` 源码（只改了临时 worktree 中的冲突解决副本）；未跑 `electron-builder` / `dist:mac`；`main` 与 `origin/main` 未移动。
