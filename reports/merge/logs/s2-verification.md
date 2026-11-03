# S2 合并验证（integ → feat/auth-identity）

- 合并方向：`integration/real-merge-20261103@0eae13f` → `feat/auth-identity@07e3eca`
- **Merge commit：`edcb6db`**
- 合并方式：`--no-ff`，350 文件变更，11 个冲突文件
- 基线修正：开工令写 `b1ed292`，实际 HEAD 已前进到 `07e3eca`（规则 2/3/4/5 已由该线完成）

## 冲突裁决（11 文件）

| 文件 | 裁决 | 依据 |
|---|---|---|
| `auth-host.ts` | 取 `07e3eca`（ours） | 规则 1；已含 `cancelLogin()`/`startupState()` |
| `auth-service.ts` | 取 ours + 补 2 处 abort 检查 + 取消归一 | 规则 1/5；补回 contracts 侧被整文件覆盖的 12 行 |
| `device-flow.ts` / `gateway-client.ts` / `services/auth/index.ts` / `session-manager.ts` / `task-gate.ts` | 取 ours | 规则 1 |
| `gateway-login.test.ts` / `gateway-session.test.ts` | 取 ours | 规则 1 |
| `handlers.ts` | 并集：契约 5 个 auth 适配器 + K1/M2 端口 | 规则未直接覆盖；保留双方，避免丢端口 |
| `index.ts` | 并集：K1 host/approvals/events/sessions/turns + K8 update + M1 profile + K3 auth/revokeHook；字段统一 `startupAuth` | 规则 3 + 装配并集 |
| `auth-host.test.ts` | 自动合并残留 `runtime.startup` → `runtime.startupAuth` | 规则 3（typecheck 发现） |

## 规则逐条判定

| # | 预判 | 现状 → 处理 → 证据 |
|---|---|---|
| 1 | `cancelLogin`/`startupState` 缺失 | `07e3eca` 已实现于 auth-host.ts（`async cancelLogin` / `async startupState`）→ 取 ours，无需手拼 → `greps` 命中 |
| 2 | `startupAuth` vs `startup` | ours 用 `startupAuth`；`auth-host.test.ts` 自动合并残留 `runtime.startup` → 改为 `startupAuth` → typecheck 0 error |
| 3 | `createTaskGate` 缺 `startup` | ours 传 `{ sessions, clock, startup: startupAuth }`；装配层 `taskGate: authRuntime.taskGate` → gateway-session 用例 `restoring → AUTH-2002`、`ready 放行` 均 passed |
| 4 | 台账取错边仍 38 | `gate:ipc-ledger` 原文：**契约 40 条，preload 40 条，差集 0 条** |
| 5 | `toHaveLength(38)` 回退 | `contracts.test.ts:176` = `toHaveLength(40)`，31 例全绿 |
| 6 | spec/15 编号重排 | §7.2 **40 行，编号 1..40 连续**；35/36 = cancel/startupState |
| 7 | 错误码偷改 | 派生：`ASTER-*` 103 + `AUTH-*` 13 + `ORG-*` 4 = **120**，与上轮一致 |
| 8 | PROGRESS 并发 | 实测 auth 分支有 1 条 `e7a7f82`（+1/−1，ADM-01 状态）→ 合并无冲突并入；integ 侧 `e27e973` 保留 |
| 9 | spec/15 §10 版本记录旧数 | v0.2 行保留历史 38/38/38；v0.3 行写明 38 → 40；正文 §7 全部为 40，历史行不回改 |

## 门禁原始输出

```
[ipc-ledger] 契约 40 条，preload 40 条，差集 0 条
[bridge-shape] 契约 40 条，暴露 40 条，缺 0 条，多 0 条
```
`bridge-shape` 的 `contract` 与 `exposed` 两个数组均含 `auth.login.cancel` 与 `auth.startupState`（JSON 第 21/24 行与第 63/66 行）。

```
g1: Test Files 115 passed (115) / Tests 1136 passed (1136)
test:contract: 31 passed
```

## 附加修复（合并引入的缺陷）

1. `auth-service.ts`：`loginViaGateway` / `pollDeviceLogin` 的 catch 归一 `AbortError → AUTH-2005`（新增 `normalizeCancel`）；回环路径补 establish 前后两次 abort 检查 + `sessions.discard()`。
2. `bridge.test.ts`：`collectPaths` 对可调用对象补收子方法，否则 `auth.login.cancel` 在运行时守卫中不可见（contracts 分支自身也会红）。

## 纪律

- `tests.lock.json` 未改动、未重签；本次改动文件均不在锁内（锁 23 条键）。
- 未打包、未推送。
- 主工作区未跟踪的 `docs/spec/47-…` 未触碰。

作者：Sam（@sam）
