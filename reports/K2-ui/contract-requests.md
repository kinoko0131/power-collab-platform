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

## 6. K1 → K2：钉钉设备码登录契约结论（2026-11-03）

> 来源：`feat/auth-identity` @ `f393d5c` 的设备码登录实现；契约侧核实记录见 `docs/spec/15 §7.2.1`。

### 6.1 `window.aster.v1` 暴露面：三个方法 + 一个取消子方法 + 一个只读查询

- auth 面为 `auth.login`（可调用，并挂 `.cancel()`）、`auth.logout`、`auth.me`、`auth.startupState`；
  `Object.keys(api.auth)` 由 3 条变为 4 条（`cancel` 是 `login` 的子方法，不计入顶层键）；
- `auth.login.cancel()` 对应通道 `aster.v1.auth.login.cancel`；
  `auth.startupState()` 对应通道 `aster.v1.auth.startupState`；
- **不存在** `login.start` / `login.poll`（`gateway-login.test.ts` 仍显式断言这些名字不出现）；
- 设备码的 begin / poll 收在主进程 `AuthService` / `DeviceFlow` 内部，渲染层只调用一次 `auth.login`。

因此 `gate:bridge-shape` 的 `PreloadApi` ↔ `IPC_CHANNELS` 双向差集仍为 0；K2 现有
`window.aster.v1` 网关类型需要补两处签名：

```ts
login: {
  (): Promise<IpcResult<AuthLoginResult>>;
  cancel(): Promise<IpcResult<{ ok: true }>>;
};
startupState(): Promise<IpcResult<{ state: 'idle' | 'restoring' | 'ready' | 'unauthenticated' | 'offline' }>>;
```

### 6.2 语义变化：`auth.login` 变为最长 330s 的阻塞调用，可中途取消

- 生产模式下 `auth.login` 内部执行：申请设备码 → 打开系统浏览器到 `verificationUri` →
  按 interval 轮询，直到 `authorized` / `denied` / `expired` / `used` / `unknown`；
- 服务端设备码事务有效期 **300s**；契约超时已从 `180_000` 调整为 `330_000`（300s + 30s 会话落地余量）；
- K2 要求：
  1. 不得在 UI 层设置短于 330s 的客户端超时，也不要把 3 分钟内未完成当成失败；
  2. 点击登录后展示“等待浏览器授权”，不要重复触发 `auth.login`（`idempotent:false`）；
  3. 失败码沿用既有 `AUTH-2001…2013`，其中 `AUTH-2005` 为用户取消、`AUTH-2004` 为设备码过期、
     `AUTH-2013` 为启动期回调端点不可用（装配期即失败，不会等到 `login` 才出现）。

### 6.3 `auth.login.cancel` 已可用（K2 可直接接取消按钮）

**契约已登记**：`aster.v1.auth.login.cancel`（`packages/contracts/src/ipc/auth.ts`），
preload 暴露为 `window.aster.v1.auth.login.cancel()`。

- 请求：仅 `traceId`；响应 `{ ok: true }`；超时 5s；`idempotent: true`；
- 语义：中断进行中的设备码轮询并立即返回；仍在途的 `auth.login` 以
  `{ ok: false, error: { code: 'AUTH-2005' } }` 收尾，不是抛异常；
- 取消后：不再发起 token 轮询、不建立会话、不留 refresh 凭证或待吊销标记；
  若取消恰好发生在会话落盘期间，主进程会 `discard()` 丢弃刚建立的会话；
  客户端不持有 deviceCode / 事务任何状态（服务端事务自行过期）；
- 回环监听：生产设备码路径不启动本机回环；开发回环路径在 `login` 的 `finally` 中
  `receiver.close()`，取消同样会关闭监听端口；
- 无进行中登录时调用同样返回 `{ ok: true }`，不改变任何状态。

K2 接界面建议：用户点击“取消” → `await window.aster.v1.auth.login.cancel()`，
再把原 `login` Promise 的 `AUTH-2005` 视为“用户主动取消”（不要弹错误、不要自动重试）。

`userCode` 仍不外露：核对码已包含在系统浏览器打开的 `verificationUri` 中。
当前**没有** `auth.login.state` 通道；等待态由 UI 在发起 `login` 后本地展示即可。

### 6.4 `auth.startupState` 已就绪（K2 用它区分“离线”与“网关拒绝”）

**契约已登记**：`aster.v1.auth.startupState`，preload 暴露为
`window.aster.v1.auth.startupState()`。

- 请求：仅 `traceId`；响应：仅 `{ state }` 一个字段，无凭证、无内部错误细节；
- `state` 字面量（5 个）：`idle` / `restoring` / `ready` / `unauthenticated` / `offline`；
- 只读内存状态，不触发网络探测，超时 5s，`idempotent: true`，权限 `auth.read`；
- 语义与界面动作：

| `state` | 含义 | K2 界面动作 |
|---|---|---|
| `idle` | 尚未触发恢复（测试装配/启动极早期） | 按“加载中”处理，不要重扫 |
| `restoring` | 恢复进行中 | 展示“正在恢复登录”，禁用需要身份的操作 |
| `ready` | 恢复成功，会话可用 | 正常进入工作台 |
| `unauthenticated` | 无本地凭证或网关明确判定无效 | 静默回登录页，要求重新登录 |
| `offline` | 网关不可达，本地凭证保留 | 提示“网络不可用，稍后重试”，**绝不要求重扫** |

关键点：`offline` 与 `unauthenticated` 必须分开处理。之前用 `AUTH-2002` 近似判断会把
“离线但凭证保留”的用户误判为需要重扫；现在以 `startupState` 为准。登录页展示前先查一次
`startupState`，`restoring` 期间不要并发发起 `auth.me` 之外的登录动作。

作者：Sam（@sam）
