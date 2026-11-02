# 进度看板（基线）

> 更新时间：2026-11-03 ｜ 基线分支：`feat/m0-scaffold` ｜ 维护人：Sam（@sam）
> 状态取值：开工 / 实现中 / 待验收 / 验收中 / 通过 / 不通过
> 本表只登记**已核实**的事实；未确认的进度一律写入「阻塞项」，不写成已完成。

| 模块 | 分支 | 状态 | 负责人角色 | 最后更新 | 阻塞项 |
|---|---|---|---|---|---|
| M0 基座（工程脚手架、工作区与桌面壳） | `feat/m0-scaffold` | 实现中 | 架构/工程负责人 | 2026-11-03 | 脚手架文件（`package.json`、`pnpm-workspace.yaml`、`packages/*`、`apps/desktop`）尚未提交；依赖 `pnpm-lock.yaml` 尚未入库 |
| 文档线（调研 / PRD / Spec / 合规 / 基准） | `feat/m0-scaffold` | 实现中 | 文档负责人（Sam） | 2026-11-03 | 文档迁移已完成并提交；`docs/readiness/` 与 `docs/spec/` 存在编号 33/34 的重复副本，需定稿唯一位置 |
| 验收体系（钩子 / 验收记录 / CI 门禁） | `feat/m0-scaffold` | 待验收 | 验收方（只读见证） | 2026-11-03 | 已归档待接入：`scripts/git-hooks` 已启用本地 `core.hooksPath`，但尚未接入远端保护与 CI；`G-REAL` 凭证未到位，相关项按 `DEFERRED` 计 |

## 说明

1. **状态与任务书口径的对应**：任务书中的「文档线＝进行中」对应本表「实现中」；「验收体系＝已归档待接入」对应本表「待验收」。
2. **负责人角色**只写角色，不写具体人名，避免排期歧义。
3. **更新规则**：任何人修改本行状态，必须在同一 PR 内附带证据（命令输出、验收记录链接或结果文件路径）；无证据的状态变更视为无效。
4. **M0 出口**：M0 基座从「实现中」流转到「待验收」需同时满足：工作区干净、`pnpm install` + `pnpm build` 可复现、`docs/spec/10`~`11` 的目录与规范一致。

## 待办登记（身份变更线，2026-11-03）

> 命名已定稿：显示名「电力协作平台」、英文标识 `powercollab`、仓库 slug `power-collab-platform`、应用 ID `com.powercollab.desktop`、插件扩展名 `.pcplug`。
> 下列为**尚未落地**的事实，不计入任何模块的「已完成」。

1. **`package.json` 的 `name` 已在工作树改为 `powercollab`，尚未入库**：该文件属 M0-T01 骨架线产物（当前为未跟踪文件），改名线不单独提交，待 M0 线在自身提交中一并纳入。
2. **`productName` / `appId` 与 `.pcplug` 扩展名在仓库中尚不存在**：根 `package.json` 与 `apps/desktop/package.json` 均无这两个字段，仓库亦无 electron-builder 配置与插件清单；需在 electron-builder 配置落地时补齐 `productName` 与 `appId`（`com.powercollab.desktop`），在插件清单/扩展注册落地时补齐 `.pcplug`。
