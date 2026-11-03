# 进度看板（基线）

> 更新时间：2026-11-03 ｜ 基线分支：`main` ｜ 维护人：Sam（@sam）
> 状态取值：开工 / 实现中 / 待验收 / 验收中 / 通过 / 不通过；本批起用 `GREEN` 表示「独立验收通过」
> 本表只登记**已核实**的事实；未确认的进度一律写入「阻塞项」，不写成已完成。

## M0 工程基座（第三轮独立验收结论：`GREEN`）

| 项 | 值 |
|---|---|
| 验收结论 | `GREEN`（第三轮，可进入下一批） |
| 验收覆盖的代码提交 | `5507a51` |
| green tag | `green/M0-T04/2026-11-03-415087b`（注解 tag，指向 `5507a51`） |
| 合并提交（M0 入 main） | `32291c0`（PR #1，`--merge` 保留 r3 提交链，未 squash / 未 rebase） |
| 验收目录 | `docs/acceptance/M0-scaffold/2026-11-03-5507a51/`（verdict + 6 个用例） |
| 前两轮归档 | `docs/acceptance/M0-scaffold/2026-11-03-857dc07/`（`PENDING-FIX`）、`docs/acceptance/M0-scaffold/2026-11-03-85f8147/`（`PENDING-FIX`） |
| 证据包 | `reports/M0-T04/20261102T183827Z-415087b/`（26 条 gate 日志 / 35 个 artifact / `tests.lock` / `hashes.json`） |

| 任务 | 状态 | 负责人角色 | 最后更新 | 证据 |
|---|---|---|---|---|
| M0-T01 工程脚手架（workspace / TS strict / lint / build） | **GREEN** | 架构、工程负责人 | 2026-11-03 | 合并提交 `32291c0` |
| M0-T02 Electron 安全基座（主进程 / preload / 窗口生命周期） | **GREEN** | 客户端负责人 | 2026-11-03 | 同上；`coverage-core` 逐文件达标 |
| M0-T03 类型化 IPC 契约（3 通道 / zod / 错误码 / preload 类型） | **GREEN** | 架构负责人 | 2026-11-03 | 同上；`ipc-ledger` 门禁 |
| M0-T04 测试与门禁 G0/G1 + 冒烟 E2E | **GREEN** | 验收方 + 工程负责人 | 2026-11-03 | 第三轮 `verdict.md` + 证据包 |
| 文档线（调研 / PRD / Spec / 合规 / 基准） | 通过（本分支同步入库） | 文档负责人（Sam） | 2026-11-03 | `docs/sync-governance` 提交 |
| 验收体系（钩子 / 验收记录 / CI 门禁） | 通过 | 验收方（只读见证） | 2026-11-03 | 钩子修复 PR #2 合并提交 `f9bcbfd`；演练见 PR body |

## 说明

1. **状态与任务书口径的对应**：任务书中的「文档线＝进行中」对应本表「实现中」；「验收体系＝已归档待接入」对应本表「待验收」。M0 四任务在本批统一以 `GREEN` 标注。
2. **负责人角色**只写角色，不写具体人名，避免排期歧义。
3. **更新规则**：任何人修改本行状态，必须在同一 PR 内附带证据（命令输出、验收记录链接或结果文件路径）；无证据的状态变更视为无效。本批证据：green tag + `docs/acceptance/M0-scaffold/2026-11-03-5507a51/verdict.md` + 证据包路径。
4. **M0 出口**：M0 基座已满足「工作区干净、`pnpm install` + `pnpm build` 可复现、`docs/spec/10`~`11` 目录与规范一致」，第三轮独立验收判定 `GREEN`。

## 下一步：B1 待启动项

> B1 范围与任务号尚未下发；下列为**已登记、未开工**的事项，开工时按 `docs/spec/35-并行开发与文件所有权.md` 开 `feat/b1-*` 分支。

| 编号 | 项 | 类型 | 待办内容 |
|---|---|---|---|
| B1-01 | **gate 硬化：覆盖率阈值未被门禁锁定（O-5）** | gate | `vitest.config.ts` 的 `coverage.thresholds` 不受任何门禁约束，把阈值改小后全部门禁仍全绿。需新增阈值基线校验（如 `ops/gates/thresholds.yaml` + `gate:coverage-thresholds`），断言配置阈值不得低于基线；并给「改小阈值即红」的反例自测。 |
| B1-02 | **gate 硬化：`--no-verify` 不可证伪（O-6）** | gate | 提交/推送绕过钩子（`--no-verify`、`ALLOW_*`、改 `core.hooksPath`）在本地无机械留痕，证据包无法自证「未绕过」。需在证据包 `commit.process` 记录钩子执行证据（如 pre-commit 输出哈希）并在 `evidence-verify` 中校验；或下沉到 CI 侧复验，明确「本地钩子不作为唯一证据」。 |
| B1-03 | B1 批次启动 | 计划 | 待 B1 任务清单与里程碑下发后，按验收流程（`docs/spec/28`）产出证据包，状态先记「待验收」。 |

## 待办登记（身份变更线，2026-11-03）

> 命名已定稿：显示名「电力协作平台」、英文标识 `powercollab`、仓库 slug `power-collab-platform`、应用 ID `com.powercollab.desktop`、插件扩展名 `.pcplug`。
> 下列为**尚未落地**的事实，不计入任何模块的「已完成」。

1. ~~`package.json` 的 `name` 已在工作树改为 `powercollab`，尚未入库~~ → **已关闭**：`package.json` 的 `name` 已随 M0 合入 `main`（合并提交 `32291c0`），实测 `name = "powercollab"`。
2. **`productName` / `appId` 与 `.pcplug` 扩展名在仓库中尚不存在**：根 `package.json` 与 `apps/desktop/package.json` 均无这两个字段，仓库亦无 electron-builder 配置与插件清单；需在 electron-builder 配置落地时补齐 `productName` 与 `appId`（`com.powercollab.desktop`），在插件清单/扩展注册落地时补齐 `.pcplug`。

## K 线（并行交付项）

> 本表为新增登记：K 线此前未在本看板成表。**只登记事实**：状态取自 2026-11-03 用户口径；「项」在仓库无直接证据处标注「待确认」，不预写结论。

| 编号 | 项 | 状态 | 说明 | 证据 |
|---|---|---|---|---|
| K1 | 管理后台前端（`apps/admin-console`）※ | 返工中 | 前次交付已合入 main（PR #12，merge `11dd004`）；返工范围本仓库未登记 | `apps/admin-console/`、`reports/admin-console/` 已在 main |
| K2 | 管理后台真实后端（身份服务）※ | 验收中 | 本仓库未见对应实现分支或验收结论，状态取自用户口径 | `pnpm-lock.yaml` 含 `services/identity` importer |
| K3 | AUTH（钉钉登录与密钥加密） | 返工中 | 已有验收结论（本地未入库）；返工项以该结论为准 | `docs/acceptance/K3-AUTH/2026-11-03-9c92435/verdict.md`（本地）、分支 `feat/auth-identity` |
| K5 | 打包能力（`dist:mac` / `pack`） | **已验证能力，冻结为参考产物** | 已实测产出 dmg/zip 且可安装可启动，证明「本机有能力产出可安装包」；**不代表每版都要重新打包**。功能模块验收一律不做打包验证，后续仅在发布候选（RC）阶段由发布负责人复跑一次。 | `feat/packaging`（`6d4442b`，Gatekeeper / 数据目录 / 卸载与产物卫生报告） |
| K8 | 更新器 / 打包配置（M4-T14） | 进行中 | 工作区存在未提交新增，尚未形成分支提交 | 本地分支 `feat/updater-M4-T14`（HEAD `9b862b9`）、worktree `/private/tmp/updater-K8` |

> ※ K1/K2 的「项」取自 `reports/admin-console/contract-requests.md`（`feat/admin-console` 分支版本）所述「管理后台前端与真实后端（K1/K2）」及本轮用户口径；main 当前版本该文件未含 K 编号，故名称属**待确认**。
