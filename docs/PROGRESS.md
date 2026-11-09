# 进度看板（基线）

> 更新时间：2026-11-09 ｜ 权威基线：`main`（全分支统一合入后）｜ 维护人：Sam（@sam）
> 状态取值：开工 / 实现中 / 待验收 / 验收中 / 通过 / 不通过；`GREEN` = 独立验收通过，`RED` = 独立验收不通过，`DEFERRED` = 无凭证/无实机而暂缓（**不等于 SKIP，也不等于 PASS**）。
> 本表只登记**已核实**的事实；未确认的进度一律写入「阻塞项」，不写成已完成。实现方不得自签结论，改动本表须附命令输出、验收记录或证据包路径。
>
> **2026-11-09 全分支统一合入**：120 个本地分支与 44 个远端分支的全部 tip 已汇聚到 `main`（经集成分支 + PR），详见 `docs/delivery/2026-11-09-全分支统一合入main记录.md`。合并后 `tests-lock --verify` 为 `drift=167`（`locked=359 checked=477`，见该记录 §4.1）、`hook-audit --strict` 转绿；§7 表格是**合并前基线**的自测证据，保留原值以供溯源，最新实测数据以合并记录为准。本次合并不改变任何 E0–E8 判定与三次独立验收 RED 结论。

## 1. v1 出口条件总览（权威口径：`docs/spec/51`）

v1 只保一条可演示闭环：**能安装、能扫码登录、能在一个真实办公任务上跑通（含文件入参与可导出审计）**。出口条件 E0–E8，能力缺口 C-1…C-11。

| 出口 | 判定 | 依据 |
|---|---|---|
| E1 登录 / E2 办公任务 / E3 市场闭环 / E4 审计导出 / E5 更新提示 / E6 后台三页 | **fixture / 仿真分支取证 PASS**；真实凭证路径 `DEFERRED` | `reports/exit/2026-11-04-E2-E3-E4.md`、`2026-11-05-E1-E5-E6.md`、`2026-11-05-门禁状态.md` |
| E0 能安装 | **DEFERRED** | 无 Windows 实机；干净机「安装→启动→卸载残留 diff」未做；未签名/未公证状态未写入交付说明 |
| E7 门禁可信 | **未成立** | `tests.lock` 漂移 100、scope 越界、ADR-032 验收信任根未恢复、完整 `G0` 未跑 |
| E8 安全底座 | **未整体判定** | 出网闸门与沙箱已有实测；发布产物不含仿真实现本轮已补强制点并实跑取证，但包级复核待发布负责人执行 |

**独立验收结论**：2026-11-08 与 2026-11-09 共三次（`2026-11-09-endpoint-denial-proof.md`、`2026-11-09-product-baseline-resume.md`、单目录协议验收）**全部 RED**。RED 根因集中在验收治理与安全红线，**不是业务功能缺失**。

## 2. M0 工程基座（历史结论：`GREEN`）

| 项 | 值 |
|---|---|
| 验收结论 | `GREEN`（第三轮，2026-11-03） |
| 验收覆盖的代码提交 | `5507a51` |
| green tag | `green/M0-T04/2026-11-03-415087b`（注解 tag，指向 `5507a51`） |
| 合并提交（M0 入 main） | `32291c0`（PR #1，`--merge`，未 squash / 未 rebase） |
| 验收目录 | `docs/acceptance/M0-scaffold/2026-11-03-5507a51/`（verdict + 6 个用例） |
| 证据包 | `reports/M0-T04/20261102T183827Z-415087b/`（26 条 gate 日志 / 35 个 artifact / `tests.lock` / `hashes.json`） |

| 任务 | 状态 | 证据 |
|---|---|---|
| M0-T01 工程脚手架（workspace / TS strict / lint / build） | **GREEN** | `32291c0` |
| M0-T02 Electron 安全基座 | **GREEN** | 同上；`coverage-core` 逐文件达标 |
| M0-T03 类型化 IPC 契约 | **GREEN** | 同上；`ipc-ledger` 门禁 |
| M0-T04 测试与门禁 G0/G1 + 冒烟 E2E | **GREEN** | 第三轮 `verdict.md` + 证据包 |
| 文档线 / 验收体系 | 通过（本分支同步入库） | `docs/sync-governance` 提交；钩子修复 PR #2 `f9bcbfd` |

> M0 出口条件「工作区干净、`pnpm install` + `pnpm build` 可复现、目录与规范一致」已满足。该 `GREEN` 只覆盖 M0 时点的提交，不覆盖本表 §1 的 v1 出口。

## 3. 已落地的关键实现（截至 2026-11-09，非验收结论）

| 主题 | 落点 | 说明 |
|---|---|---|
| 桌面主实现 | `apps/desktop/src/main/`（约 210 个 TS 文件） | 认证、模型网关、Agent 工具循环、市场三通道、本地审计、预览出网闸门、更新、策略锁 |
| 有源码的包 | `packages/{contracts,agent-runtime,extension-host,workspace-fs,model-provider,editor-host,identity-client,settings}` | 契约唯一源、Agent 运行时、沙箱、工作区、模型适配、编辑器宿主、身份客户端、设置 |
| 服务端 | `apps/{admin-server,identity-gateway}`、`services/identity` | 25 条 `ADMIN_ENDPOINTS` 全有路由；`assertContractAlignment` 启动时强制核对 |
| 门禁 | `scripts/gates/`、`config/gates.manifest.json`（15 条） | `g0` 链、`gate:simulation-exclusion`、`egress-bundle-guard`、`gate:gates-manifest` 四处对账 |
| 验收面 | `vitest.acceptance.config.ts` + `scripts/gates/acceptance-debt.mjs` | 首轮 `collected=11 passed=11 reds=0 未登记红=0`，已进 `g0` |
| 发布态仿真剥离 | `apps/desktop/scripts/esbuild-simulation-exclusion.mjs`、`scripts/gates/simulation-exclusion-guard.mjs` | 出包链 + CI + 清单 + 回归四处强制点；发布态产物实测 5 类载荷 0 命中，开发态反例判红 |
| 许可审批契约 | `packages/contracts/src/admin-api.ts`、`apps/admin-server/src/http/routes/entitlement-routes.ts` | 本轮修复 M4-T22，决策见 ADR-033；**待独立验收** |

## 4. 当前阻塞项（按对 v1 出口的影响排序）

| 编号 | 阻塞 | 责任方 | 状态 |
|---|---|---|---|
| BI-01 | `tests.lock.json` 漂移 100；11 条 `TC-*.test.ts` 未纳入锁定集合 | 独立 `verifier:` + ADR-032 信任根恢复 | 未解除；实现方按 §12 **不得自签、不得刷锁** |
| BI-02 | 完整 `G0` 未跑、scope 越界 | 独立验收方 | 未解除；三次 RED 均含此项。`hook-audit --strict` 另有 3 条 11-05 历史提交 `no-audit-record`（`75f79f5`、`b071130`、`b0cdf67`），非 strict 模式 EXIT=0 但 warnings=3；实现方不得补写审计记录伪造证据 |
| BI-03 | E0：干净机安装/启动/卸载残留 diff、Windows 实机、未签名标注 | 发布负责人 | `DEFERRED` |
| BI-04 | 企业策略下发通道不存在（当前 `policy-not-configured`）；五类规则无消费方；键位注册表未接 renderer | 需 ADR（§9.3） | 未闭合（spec/51 C-11） |
| BI-05 | C-10 架构分叉：`packages/*` 空壳与 `test/**` 空目录 | 技术负责人 | 本轮已把文档对齐到真实落点；是否补齐实现/正式修订 §2 待裁定 |
| BI-06 | 真实凭证 `G-REAL`（钉钉 AppKey、模型端点、签名证书） | 权责方 | `DEFERRED`，`dueMilestone` 到期自动升级 FAIL（§13.5） |
| BI-07 | GHSA-mrhx-c7xc-m3w5 依赖漏洞处置 | 依赖负责人 | `DEFERRED`（§13.5 已登记） |
| BI-08 | 组织同步 `org-sync.ts` 的 `roles` 留空（权限矩阵无输入）；`extension-host/host.ts` 版本解析用 `installedAt` 兜底代替 active 指针；`agent-worker.ts` 协议只登记 `ping` | 对应模块负责人 | 已登记为**实现取舍/能力边界**，不属于 v1 出口必做项；本轮未擅自扩大实现（§9.3 / §10） |

> 另有三处「命令层弱不一致」不构成判红，本轮按最小改动原则未调整：`gates-manifest.mjs` 的 `CONFIG_NAME_RE` 不含 `acceptance` 后缀（该配置已由清单显式 `configFile` 纳管）；CI 三个步骤名与 gate id 不同名（校验器按 `pnpm <script>` 文本匹配，故不判红）；`sbom` / `license:check` 在 CI 用 `node scripts/...` 直调而非 `pnpm` 脚本。三者均由 `gate:gates-manifest` 15 条全绿覆盖，改动收益低于回归风险。

> **交付前台账**：需项目负责人逐项确认的决策、待独立复核事项与建议处理顺序，见 `docs/delivery/2026-11-09-交付前待确认问题清单.md`（P0 八项 / P1 六项 / P2 八项）。本表仍为进度账本，台账不构成验收结论。

## 5. 待办登记

> 命名定稿：显示名「电力协作平台」、英文标识 `powercollab`、仓库 slug `power-collab-platform`、应用 ID `com.powercollab.desktop`、插件扩展名 `.pcplug`。

1. ~~`productName` / `appId` 与 `.pcplug` 在仓库中尚不存在~~ → **已关闭**：`apps/desktop/electron-builder.config.cjs` 已含 `appId='com.powercollab.desktop'`、`productName='电力协作平台'`，并已配置 macOS `dmg/zip` 与 Windows `nsis/x64`；`.pcplug` 扩展名在 spec/51 C-10 口径中登记，未作为本轮实现项。
2. **B1-01**：覆盖率阈值未被门禁锁定（`vitest.config.ts` 的 `coverage.thresholds` 改小后门禁仍全绿）。需阈值基线校验 + 「改小即红」反例自测。未开工。
3. **B1-02**：`--no-verify` 不可证伪；需在证据包记录钩子执行证据或下沉 CI 复验。未开工。
4. **B1-03**：B1 批次启动待任务清单与里程碑下发。未开工。
5. **M4-T22 后续**（本轮已修实现，未验收）：独立子代理三态验收；`docs/spec/34` 追踪映射已补 `F-ENT-10`/`F-ACC-11`；事务/审计分裂与并发审批另案评估（不并入本修复）。

## 6. K 线（历史口径，2026-11-03）

> 下表状态取自 2026-11-03 用户口径，**未重新独立核实**，不得当作当前进度。当前能力状态以 §1 / §3 为准。

| 编号 | 项 | 11-03 状态 | 当时证据 |
|---|---|---|---|
| K1 | 宿主装配与 IPC 通道 | 返工中 | 分支 `feat/host-assembly`（`d5efe8a`）；PR #14 |
| K2 | 桌面端产品界面 | 独立验收中 | 分支 `feat/product-ui`（`844dcb6`）；PR #15 |
| K3 | 钉钉登录与密钥加密 | 返工中 | 分支 `feat/auth-identity`（`2daa7b8`）；PR #11 |
| K5 | 安装包打包 | 已验证能力，冻结为参考产物 | 分支 `feat/packaging`（`6d4442b`）；PR #10 |
| K8 | 版本更新与客户端升级 | 进行中 | 当时无交付分支 |
| ADM-01 | Web 管理后台 | 已合入 main | 合入提交 `11dd004`；当时 `g0` 在 tests-lock 处中断导致 CI 后续步骤 skipped |

## 7. 本轮验证证据（2026-11-09，实现方自测，非验收结论）

| 命令 | 结果 |
|---|---|
| `prettier --check .` / `eslint .` / `pnpm typecheck` / `git diff --check` | 全部 EXIT=0 |
| `pnpm gate:gates-manifest` | EXIT=0；15 条清单、package.json 与 CI 全覆盖、独立配置 3 个已纳管 |
| `pnpm gate:gates-regression` | EXIT=0；16/16 |
| `pnpm gate:simulation-exclusion` / `pnpm gate:install-residual` | EXIT=0；13 条 / 10 条判定 |
| `pnpm gate:repo-hygiene` | EXIT=0；错误 0 项，剩余告警 11 条均为「文档超 800 行」（规范 §8 要求保留，不得调阈值消除） |
| `pnpm test:acceptance` | EXIT=0；11/11、未登记红 0 |
| `no-skip` / `ipc-ledger` / `bridge-shape` / `gov-ticket` / `secrets` | 全部 EXIT=0 |
| `env -u NODE_OPTIONS node scripts/gates/package-hygiene.mjs --self-test` | EXIT=0；7/7（本环境 `NODE_OPTIONS` 注入的文件代理 shim 会干扰 `@electron/asar`，清掉后即等价 CI） |
| 定向测试（contracts + admin-console api/pages，单 worker） | 17 文件 / 215 用例全过 |
| 服务端审批回执函数级探针（无真库） | allow / deny 回执均被 `EntitlementDecisionResponseSchema` 接受；`approved+null`、`denied+grant` 均判红 |
| 发布态构建链 | `ASTER_EXCLUDE_SIMULATION=1` build EXIT=0 → guard EXIT=0（标记 1、5 类载荷 0 命中、违规 0）→ `egress-bundle-guard` EXIT=0 → 恢复开发态；开发态按 release 判 EXIT=1（6 项违规），反例有效 |
| `tests-lock --verify` | **EXIT=1，`drift=100`（`locked=359 checked=413`）**，与 11-09 验收记录 BI-01 一致，本轮未恶化、未签锁 |
| `hook-audit --strict` | **EXIT=1**，3 条 11-05 历史提交缺审计记录（见 BI-02） |
| 全量 `g1`（单 worker） | 219 文件中 214 通过、2064 用例通过；5 文件失败全部为**环境限制**：4 个 `apps/admin-server/test/*` 因 `127.0.0.1:55440` 无 Postgres 而 `ECONNREFUSED`（测试本身 fail-closed 设计，CI 有 postgres service）；1 个 `terminal-service.test.ts` 因本环境禁止 `ps` 系统调用导致取证断言失败。均与本轮改动无关，未改测试洗绿 |

## 8. 更新规则

任何人修改本表状态，必须在同一 PR 内附带证据（命令输出、验收记录链接或结果文件路径）；无证据的状态变更视为无效。本表是进度账本，**不是验收记录**：三态结论与证据归档一律走 `docs/acceptance/`，由独立验收方出具；§7 的自测证据亦不构成验收通过。
