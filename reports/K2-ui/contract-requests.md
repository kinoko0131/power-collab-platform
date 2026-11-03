# K2 → 其他所有权方：契约/补丁请求

> 作者：Sam（@sam）｜申请日期 2026-11-03｜来源任务 K2-UI

本次品牌 logo 接入（`--pn-brand-*` token、标记资源、使用规范）只落在：

- `packages/ui-kit/src/tokens/**`（token 与说明）
- `apps/desktop/src/renderer/**`（登录页、首屏、空状态、加载态）
- `apps/desktop/build/**`（应用图标，`git add -f` 因为 `.gitignore` 有 `build/`）
- `docs/spec/21` 的 B-01–B-04 段（用户明确要求补 logo 使用规范）
- `reports/K2-ui/**`

**未触碰**：`apps/admin-console/**`、`apps/desktop/src/main/**`、`preload/**`、`packages/contracts/**`、根配置、`tests.lock.json`。

## 1. 管理后台（apps/admin-console）

### 1.1 现状

`apps/admin-console/src/main.tsx` 已 `import '@powercollab/ui-kit/tokens/theme-light.css'`，因此 **token 会自动继承**，不需要管理后台再复制一份色值；本次不需要为色值单独提交补丁。

### 1.2 需要的改动（若管理后台希望展示品牌标记）

最小补丁（两处）：

**a. 复制标记资源**（源文件 `apps/desktop/src/renderer/features/workbench/assets/logo.ts` 为 data URI，管理后台可直接复用同一份 base64）：

```ts
// apps/admin-console/src/assets/logo.ts（新建）
// 品牌标记（透明 PNG，裁切未改色）。作者：Sam（@sam）
export const LOGO_MARK =
  'data:image/png;base64,<与 desktop/renderer/assets/logo.ts 相同的 base64>';
```

**b. 顶栏左侧加入 28px 标记**（示例落在 `apps/admin-console/src/components/AppHeader.tsx`，实际文件名以现有实现为准）：

```diff
+ import { LOGO_MARK } from '../assets/logo.js';
+
  export function AppHeader() {
    return (
      <header className="admin-header">
+       <img
+         alt="电力协作平台标记"
+         className="admin-header__mark"
+         height={28}
+         src={LOGO_MARK}
+         width={28}
+       />
        <span className="admin-header__title">电力协作平台 · 管理后台</span>
      </header>
    );
  }
```

**c. 样式**（追加到 `apps/admin-console/src/styles/foundation.css` 或组件样式，不要改写 ui-kit token）：

```css
/* 标记：等比缩放，四周净空 ≥0.25×高度（28px → 7px） */
.admin-header__mark {
  display: block;
  flex: none;
  width: 28px;
  height: 28px;
  margin-right: 12px;
  object-fit: contain;
}
```

### 1.3 管理后台可用的新 token

```css
--pn-brand-deep: #05427e; /* 10.06:1，可用于文字 */
--pn-brand-primary: #1569b1; /* 5.70:1，可用于文字 */
--pn-brand-light: #47a0d9; /* 2.88:1，仅图形 */
--pn-brand-leaf: #68a73d; /* 2.92:1，仅图形 */
--pn-brand-surface: #eaf3fb; /* 图标底板 */
--pn-brand-line: #05427e33;
--pn-brand-gradient-start: #2e89c9;
--pn-brand-gradient-end: #05427e;
```

硬约束：`--pn-brand-light` / `--pn-brand-leaf` 不得用于文字或按钮文字；主按钮仍用 `--pn-color-brand`（#2A5C96，6.84:1）。

## 2. 契约层（packages/contracts）

无新增 IPC。logo 是渲染层静态资源（data URI 内嵌，`apps/desktop/scripts/build.mjs` 只复制 html/css，不复制二进制），不涉及通道。

## 3. 主进程 / 预加载

无改动。应用图标只是构建资源（`apps/desktop/build/icon.png`、`icon.icns`、`icons/icon-{16,32,64}.png`），未运行 electron-builder。

## 4. 四个永久桩：待 K1 合入后接线的通道契约

现状：`origin/main` 的 `IPC_CHANNELS` 仍为 **16 条**，K1 的 27 条尚未合入（PR #14 开着）。因此以下四项在真实通道里仍是 missing，渲染层现在**只能**返回 `ASTER-IPC-UNIMPLEMENTED`，不使用 demo 数据伪装成功。K1 合入后请按下列签名接线。

### 4.1 通道清单

| 渲染层桩 | 建议通道 | 请求形状 | 响应形状 | 渲染层调用点 |
| --- | --- | --- | --- | --- |
| `runStep` | `aster.v1.agent.runStep` | `{ taskId: string; stepId: string }` | `StepOutcome`（见 4.2） | `gateway.ts` `runStep`；`controller.ts` `pump()` 逐步调用 |
| `applyDiff` | `aster.v1.agent.applyDiff` | `{ taskId: string; diffId: string; checkpointId: string }` | `null`（失败走 `IpcResult` 错误） | `gateway.ts` `applyDiff`；`controller.applyDiff()` |
| `revertDiff` | `aster.v1.agent.revertDiff` | `{ taskId: string; diffId: string; checkpointId: string }` | `null` | `gateway.ts` `revertDiff`；`controller.revertDiff()` |
| `loadTask` | `aster.v1.session.load` | `{ taskId: string }` | `TaskView`（见 4.3） | `gateway.ts` `loadTask`；`controller.selectSession()` |

约定：请求**不携带 `now`**，时间戳由宿主写入；渲染层只用本地时钟做倒计时展示。所有响应沿用现有 `IpcResult<T>` 信封（`{ok:true,value,traceId}` / `{ok:false,error}`），错误码保持 `AppErrorSchema`。

### 4.2 `runStep` 的返回与审批/diff 停点

```ts
type StepOutcome =
  | { kind: 'done'; summary: string }
  | { kind: 'approval'; request: ApprovalRequest }
  | { kind: 'diff'; diff: DiffProposal }
  | { kind: 'failed'; error: UiError };
```

- `approval` 停点必须返回完整 `ApprovalRequest`：`approvalRequestId / taskId / stepId / callId / tool / risk / summary / preview / policySource / allowTaskScope / askedAt / expiresAt`，其中 `expiresAt` 是宿主时钟的绝对毫秒；渲染层不再自行加 300s。
- `diff` 停点必须返回 `diffId / taskId / checkpointId / files[]`；`checkpointId` 缺失时渲染层禁用「应用变更」。
- `failed` 必须带可读 `UiError`（`code / message / recoverAction`），不能只返回空对象。

### 4.3 `loadTask` 返回的会话快照

`TaskView` 至少包含：`taskId / title / goal / createdAt / updatedAt / runtimeStatus / plan / messages / activities / approvals / preauth / diff / diffAppliedAt / diffRevertedAt / terminal / summary / pendingApproval`。

关键要求：

1. `runtimeStatus` 必须是宿主真实状态；若审批已超时，应返回 `failed` 或 `settled`，不能继续返回 `executing`。
2. `approvals[]` 必须保留已决行（含 `decision / scope / reason / at`），这是 spec/37「保留已决行」的恢复依据。
3. `pendingApproval` 为 `null` 或完整对象；若仍在等待，`expiresAt` 不得早于宿主当前时间，否则渲染层会立刻按超时收口。

### 4.4 `AgentUiEvent` 缺失的事件类型

当前联合类型只有 `text / text.end / plan / activity / terminal / settled`，真实链路还缺以下事件（若 K1 选择纯事件驱动，可替代 `runStep` 的轮询式推进）：

```ts
| { type: 'step'; taskId: string; stepId: string; status: 'running' | 'done' | 'failed'; summary?: string; at: number }
| { type: 'approval'; taskId: string; phase: 'requested'; request: ApprovalRequest }
| { type: 'approval'; taskId: string; phase: 'resolved'; approvalRequestId: string; decision: 'allowed' | 'denied'; scope: 'once' | 'task'; reason: 'user' | 'timeout' | 'policy'; at: number }
| { type: 'diff'; taskId: string; phase: 'proposed'; diff: DiffProposal }
| { type: 'diff'; taskId: string; phase: 'applied'; diffId: string; checkpointId: string; at: number }
| { type: 'diff'; taskId: string; phase: 'reverted'; diffId: string; checkpointId: string; at: number }
```

没有这些事件时：批准计划后无法真实推进到下一个 L0；允许后无法产出真实 diff；应用/回退后无法收口；会话恢复只能读 demo 内存。

### 4.5 超时收口的上游配合

渲染层现在会在 300s 到期时调用 `aster.v1.agent.approve`：

```ts
{ taskId, approvalRequestId, decision: 'denied', scope: 'once' }
```

本地同时写 `denied/timeout` 已决行、把当前步骤置 `failed`、`runtimeStatus` 置 `failed`。请宿主：

1. 接受这类超时拒绝，停止本轮并结束 `executing`；
2. 通过 `diff` / `approval` / `settled` 事件或 `loadTask` 把最终状态回传；
3. 若宿主已先行超时，也应保留同一条已决行，避免双写冲突（建议以 `approvalRequestId` 幂等）。

## 5. K8 更新浮层：事件与取消通道（本轮只登记，不改契约）

### 5.1 已复用、无需新增的通道

`window.aster.v1.update` 现有四个通道已足够驱动六态：

| 用途 | 通道 | 当前调用 |
| --- | --- | --- |
| 启动/轮询状态 | `aster.v1.update.status` | 每 1s 轮询一次（页面隐藏时跳过） |
| 手动检查 | `aster.v1.update.check` | `{ manual: true }`，成功后本次会话忽略 skippedVersion |
| 下载 | `aster.v1.update.download` | forced/available 状态下点击「更新」 |
| 重启安装 | `aster.v1.update.install` | `{ confirmQuit: true }`，ready 状态点击「更新」 |

事件（`UpdateEventSchema` 的五个名字）当前由主进程 `webContents.send` 直接发出，但 **preload 没有 `onEvent` 转发**，所以渲染层只能轮询 `status`。这不影响六态正确性，只影响进度刷新粒度。

### 5.2 建议新增：`update.onEvent`

契约里已有 `UpdateEventBridge`，建议 preload 按现有白名单订阅并暴露：

```ts
// apps/desktop/src/preload/api.ts（建议形状）
update: {
  // ...现有 check/status/download/install
  onEvent(listener: (event: UpdateEvent) => void): () => void;
}
```

约束：

1. 只订阅 `UPDATE_EVENT_NAMES` 五个 channel，不开放任意 channel 名；
2. `unsubscribe` 必须幂等；
3. 渲染层使用后可以把轮询从 1s 降到 10s，仅作为事件丢失的兜底；
4. `update.progress` 已带 `receivedBytes/totalBytes/percent`，界面不需要自己算速度。

### 5.3 建议新增：`update.cancel`（下载取消/暂停）

`update.download` 当前 `idempotent:false`，且没有取消通道，所以界面上的「取消」只能**显式禁用**（`title` 写明“宿主未提供取消通道”），不能伪造取消成功。若产品确认需要“可暂停或取消”，建议补：

```ts
// 建议通道
{
  name: 'aster.v1.update.cancel',
  version: 1,
  request: {},                 // 无参数：取消当前下载
  response: UpdateStatusSchema, // 返回取消后的宿主状态
  permission: 'update.write',
  timeoutMs: 5_000,
  idempotent: true,
}
```

渲染层已按 `bridge.cancel?` 可选方法接入：一旦 preload 暴露，按钮自动从禁用变为可用，无需再改组件。

### 5.4 界面判定边界

渲染层**不做**版本比较、灰度判断或静默安装决策：

- `available` 且非强制 → 不弹常驻浮层（避免仅“可更新”就打扰）；
- `required=true` → forced，无 `×`；
- `downloaded` / `restart-required` → ready（下次启动直接进入，不重新下载）；
- `installing` → 无 `×`、主按钮禁用；
- `failed` → 展示宿主 `lastError.message`。

全部来自 `UpdateStatus` 字段，未在渲染层出现 `version < x.y.z` 一类判断。

## 6. K11 登录页：恢复态与取消通道

> 状态更新（2026-11-03，40 通道版本）：§6.2 `auth.startupState` 与 §6.3 `auth.login.cancel` **已就绪并已在渲染层接入**；§6.5 `AUTH-2013` 已补进 `IDENTITY_ERRORS`。以下保留原始申请记录，最终形状以契约实现为准。

### 6.1 现状核对（已更新）

| 用途 | 通道 | 状态 | 渲染层接入 |
| --- | --- | --- | --- |
| 读取当前会话 | `aster.v1.auth.me` | 可用 | 启动兜底；`startupState` 缺失时使用 |
| 发起登录 | `aster.v1.auth.login` | 可用 | 登录主流程；方法与 `.cancel()` 挂载在同一对象上 |
| 退出 | `aster.v1.auth.logout` | 可用 | 本轮登录页未使用 |
| 取消登录 | `aster.v1.auth.login.cancel` | **已就绪已接入** | 点击「取消」→ 回未登录，可再次发起 |
| 启动恢复结论 | `aster.v1.auth.startupState` | **已就绪已接入** | 启动优先读取，五态各自映射 |
| 登录回调错误码 | `AUTH-2013` | 已登记并补进 `IDENTITY_ERRORS` | 按码渲染 |

### 6.2 `auth.startupState`（已就绪已接入）

最终形状（已按实现核对）：

```ts
{
  name: 'aster.v1.auth.startupState',
  request: { traceId: TraceIdSchema },
  response: { state: 'idle' | 'restoring' | 'ready' | 'unauthenticated' | 'offline' },
  timeoutMs: 5_000,
  permission: 'auth.read',
  idempotent: true,
}
```

- 纯内存读取，不触发网络，响应**只有 `state`**（不含 session、不含错误码）。
- 渲染层映射：`idle`/`unauthenticated` → 未登录；`restoring` → 恢复中；`ready` → 交接工作台；`offline` → 离线（只给 `retry`）。
- `offline` 与 `unauthenticated` 严格区分：前者文案「当前离线，稍后重试（无需重新扫码）」，不出现「重新登录」或扫码引导；后者才是「钉钉扫码登录」。
- 原始申请理由（保留）：`auth.me` 只回答“当前有没有会话”，回答不了“凭证还在、只是网关暂时不可达”。若渲染层用 `me()` 推断，会把离线用户显示成未登录页并诱导重新扫码。

**降级策略（旧版主进程 / 通道缺失）**：退回 `auth.me()`；`AUTH-2002` 按错误态渲染，**不再近似为 `offline`**；`ASTER-IPC-UNIMPLEMENTED` 降级为未登录页并注明“登录服务尚未接通”。

### 6.3 `auth.login.cancel`（已就绪已接入）

最终形状（已按实现核对）：

```ts
{
  name: 'aster.v1.auth.login.cancel',
  request: { traceId: TraceIdSchema },
  response: { ok: true },                // 幂等；重复取消同样成功
  timeoutMs: 5_000,
  permission: 'auth.write',
  idempotent: true,
}
```

- 暴露方式：挂在 `auth.login` 上（`auth.login.cancel()`），**没有顶层 `auth.cancel`**。
- `auth.login` 本身是阻塞调用：服务端设备码事务有效 **300s**，契约超时已从 `180_000` 调整为 **`330_000`**（300s + 30s 会话落地余量）；UI 不得设置短于 330s 的客户端超时，也不要把 3 分钟内未完成当成失败。
- 主进程保证：取消后不再轮询 token、不建会话，并清理 refresh 密文与待吊销标记；渲染层**不做任何清理**。
- 若取消恰好落在会话落盘期间，主进程会 `sessions.discard()` 丢弃刚建立的半成品会话，不留凭证残留。
- 回环监听：生产设备码路径不启动本机回环；开发回环路径在 `login` 的 `finally` 中 `receiver.close()`，取消同样会关闭监听端口。
- 渲染层行为：点击「取消」→ 置本地取消标记 `cancelRequested` + 递增 `generation` → 调通道 → 回 `unauthenticated`，可立即再次发起登录。
- `auth.login` 被取消时以 `AUTH-2005` 收尾；渲染层按本地取消标记把它归因为「用户自己取消」，**不渲染「授权被拒绝」**。取消后迟到的成功结果由 `generation` 丢弃，不会二次交接工作台。

### 6.4 可选：`auth.login.state`（仍未接入，非本轮阻塞项）

```ts
{
  name: 'aster.v1.auth.login.state',
  version: 1,
  request: { traceId: TraceIdSchema },
  response: {
    state: 'idle' | 'pending' | 'denied' | 'expired',
    userCode: string | null,        // 设备码流程才需要
    verificationUri: string | null, // 仅用于“打开浏览器”按钮的宿主下发，不在渲染层拼 URL
    expiresAt: number | null,
  },
  permission: 'auth.read',
  idempotent: true,
}
```

当前登录页只显示「请在浏览器完成钉钉授权」，不展示设备码，因此该通道**不是本轮阻塞项**；若后续要展示 `user_code`，请同时明确 `verificationUri` 由宿主下发，渲染层不得直连任何 URL。

### 6.5 `AUTH-2013` 的通道声明缺口（已补齐）

`AUTH-2013`（登录回调配置不可用，仅开发态）已在 `errors.ts` 登记，且在 40 通道版本中已补进 `packages/contracts/src/ipc/auth.ts` 的 `IDENTITY_ERRORS`，`auth.login` / `auth.me` 的 `errorCodes` 声明已包含该码。渲染层已按码渲染，无需再补。

### 6.6 界面判定边界

- 不判断“要不要重新扫码”：`AUTH-2002` 一律“稍后重试、无需重新扫码”；`AUTH-2003/2004/2008` 一律给「重新登录」出口。
- `AUTH-2008`（凭证撤销）与 `AUTH-2004`（会话过期）文案必须区分；前者提示可能是安全事件并建议联系管理员。
- `AUTH-2013` 只给通用不可用文案，不展示回调地址、端口、堆栈。
- 取消按钮仅在 `auth.login.cancel` 存在时可用；缺失时禁用并在 `title` 写明“宿主尚未提供取消通道”。
- 离线态不出现「重新登录」或扫码引导：`offline` 的唯一出口是 `retry`。
- 用户自己取消（本地取消标记）与真正的授权拒绝严格区分，两者都不会混用「授权被拒绝」文案。
