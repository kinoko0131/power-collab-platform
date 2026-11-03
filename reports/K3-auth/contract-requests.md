# K3-auth 契约登记请求

## 结论

服务端身份网关（`apps/identity-gateway`）**未修改 `packages/contracts`**。原因是设备码登录所需的 `aster.v1.auth.*` 三面登记在主干上不存在，而 preload / main 两个面不归本任务所有；单方面新增 contracts 会让 `gate:ipc-ledger` 的三面差集从 0 变成非 0，直接判红。

## 现状

- 主干基线（`origin/main` @ `46a46d1`）：`gate:ipc-ledger` 契约 16、preload 16、差集 0。
- 客户端实际实现位于另一分支 `feat/auth-identity` @ `f393d5c`，其中已有：
  - `packages/contracts/src/ipc/auth.ts`：`aster.v1.auth.login`、`aster.v1.auth.logout`、`aster.v1.auth.me`
  - 对应的 preload 暴露与 main handler（`apps/desktop/src/main/ipc/auth-host.test.ts` 等）
- 这些文件尚未合入主干，因此本任务无法在不越界的前提下完成三面登记。

## 请求事项

请 K2（客户端/桌面负责人）与 K1（契约面 owner）签署以下合并顺序：

1. 将 `feat/auth-identity` 的 `packages/contracts/src/ipc/auth.ts`（仅上述 3 条 `aster.v1.auth.*` 通道）合入主干；
2. 同步合并对应的 preload 暴露与 main handler（同一分支已实现）；
3. 在合并完成后运行 `pnpm gate:ipc-ledger`，要求契约 / preload / main 三面差集为 0。

本任务**不新增、不改动**任何其他域（错误码、其他 IPC 面一律未动）。在合并完成前，本任务以 `reports/K3-auth/contract-requests.md`（本文件）登记需求，不改越界文件。

## 影响面

- 若不登记：设备码登录只能通过 HTTP 网关直连，客户端无法通过 `window.aster.auth.*` 暴露登录能力；不影响服务端网关本身的正确性与安全测试。
- 若只加 contracts 不加 preload/main：`gate:ipc-ledger` 失败（`preloadOnly/mainOnly` 为空但 `contractMissing` 非空）。
- 若只加 preload/main 不加 contracts：同样失败（出现 `preloadOnly` / `mainOnly`）。

## 签署方

- K2：桌面客户端负责人（`apps/desktop/src/main/ipc` 与 preload 变更）
- K1：契约台账 owner（`packages/contracts/src/ipc` 变更）

作者：Sam（@sam）
