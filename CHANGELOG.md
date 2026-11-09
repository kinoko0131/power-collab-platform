# 电力协作平台 PowerCollab 变更记录（CHANGELOG）

> 格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本遵循 [Semantic Versioning 2.0.0](https://semver.org/lang/zh-CN/)。
> 版本号唯一真源为根 `package.json` 的 `version` 字段；发布与回滚规则见 `docs/spec/29-版本管理与回滚.md`。
> 作者：Sam（@sam） ｜ 最后同步：2026-11-09

## [Unreleased]

**未发布，未创建任何版本 tag。** 本段记录 2026-11-03 至 2026-11-09 已落地的实现与文档变更；实现方不自签验收结论，最近三次独立验收仍为 RED，详见 `docs/acceptance/2026-11-09-*.md` 与 `docs/PROGRESS.md`。

### Added

- M0 工程基座：workspace / TS strict / lint / Electron 安全壳 / 类型化 IPC 契约（3 通道）/ G0+G1 门禁与冒烟 E2E；第三轮独立验收 `GREEN`，green tag `green/M0-T04/2026-11-03-415087b`。
- 新增 `docs/spec/28-交付流程与子代理验收.md`、`docs/spec/29-版本管理与回滚.md`、`AGENTS.md` §12 交付与验收纪律、`docs/incidents/` 事故记录模板。
- 桌面端主实现：登录与组织同步、模型网关端点拒绝、Agent 工具循环与审批、市场三通道与文件入参、本地审计哈希链与导出、预览出网闸门、更新提示、设置策略锁（`apps/desktop/src/main/`，约 210 个 TS 文件）。
- 新增有源码的包：`packages/{workspace-fs,model-provider,editor-host,identity-client,settings}`；服务端 `apps/{admin-server,identity-gateway}` 与 `services/identity`。
- 管理后台：25 条 `ADMIN_ENDPOINTS` 契约端点与服务端路由全覆盖；P0 三页 + 许可审批（`F-ENT-10` / `F-ACC-11`）。
- 门禁：`gate:acceptance`（`pnpm test:acceptance` + `vitest.acceptance.config.ts`）、`gate:package-hygiene`、`gate:install-residual`、`gate:deps-audit`、`gate:repo-hygiene`、`gate:gates-manifest`、`gate:simulation-exclusion`、`egress-bundle-guard` 产物漂移对账；`g0` 链纳入验收面与仓库卫生。
- 发布态仿真剥离链：`apps/desktop/scripts/esbuild-simulation-exclusion.mjs`、`simulation-provider.ts` / `simulation-provider.release-stub.ts`、`scripts/gates/simulation-exclusion-guard.mjs`；`pack`/`dist:mac`/`dist:win` 与 CI 的 `simulation-exclusion-release-build` 强制点；`scripts/gates/__tests__/simulation-exclusion-gate.test.mjs` 回归。
- 新增 `docs/prd/09-完整产品交付基线.md`、`docs/spec/59-完整交付权限与数据边界决策.md`（ADR-030/031/032）、`docs/spec/51-v1范围裁定与里程碑重排.md`（v1 范围 E0–E8 / C-1…C-11）、`docs/design/` UI 审查与约束。
- 新增 `AGENTS.md` §12 单目录迭代条款、`docs/spec/28` §3.1 与 `docs/规范/仓库结构与文件生命周期.md` v1.1 的单目录修订。

### Changed

- `AGENTS.md` §13.3 的「仿真代码从发布产物排除」由文档约束落为**构建期依赖图替换**：`ASTER_EXCLUDE_SIMULATION=1` 时仿真接缝整体换成 fail-closed 替身；开发态保持可回放。
- `ADMIN_ENDPOINTS` 由 12 条扩到 25 条；`marketAuditWrite`（`POST /market/audit/events`）已由服务端 `market-audit-routes.ts` 实现，不再是「契约登记、实现延后」。
- Windows 打包：`electron-builder.config.cjs` 已含 `win`（`nsis/x64`）与 `nsis` 段，不再是「全文无 win/nsis」。
- 验收 runner：`vitest.acceptance.config.ts` + `scripts/gates/acceptance-debt.mjs` 已建成并进入 `g0`，首轮实测 `collected=11 passed=11 reds=0 未登记红=0`。
- 桌面渲染层已提供登录页（`features/auth/`）、模型设置页（`features/workbench/views/settings-model-page.ts`）与设置页，不再是「K2/K3 未合入」。
- `gate:repo-hygiene` 已接入 `g0` 与 CI；`docs/规范/仓库结构与文件生命周期.md` 与门禁脚本头部口径统一。
- 目录索引补齐：`docs/README.md`（design 两份文档）、`docs/spec/README.md`（59）、`docs/acceptance/README.md`（11-08/11-09 三份验收记录）、`docs/design/README.md`。

### Fixed

- **M4-T22 许可审批响应违约**（`F-ENT-10` / `F-ACC-11`，决策见 ADR-033）：
  - `packages/contracts/src/admin-api.ts`：`EntitlementDecisionResponseSchema` 增加 `status ⇔ grant` 关联校验，`approved + null` 与 `denied + grant` 不再通过；修正失实的「spec/25 定稿」注释引用。
  - `apps/admin-server/src/http/routes/entitlement-routes.ts`：显式区分入库 `NewGrant` DTO 与响应 DTO，批准回执补 `effect: 'allow'` + 嵌套 `scope`（与 `toGrant` 同形）；确定部分在业务提交前校验、完整回执在发出前 `parse`，非法形状不再被当成成功。
  - `apps/admin-console/src/api/http/httpApi.ts`：审批响应增加消费侧守卫（不新增运行期依赖），违约成功体抛 `INVALID_DECISION_RESPONSE`，UI 不会把非法回执显示成「审批成功」。
  - 测试：`packages/contracts/test/admin-api.test.ts` 把 `approved+null` 改为反例并补 `denied+grant`、入库 DTO 直出反例；`apps/admin-console/src/api/http/httpApi.test.ts` 补 5 类坏体 + 合法正例。
- **仿真剥离无强制点**（2026-11-05 独立复核 H-1 / M-4 / M-2）：出包链、CI、`config/gates.manifest.json`、`package.json` 四处接线；判定内核覆盖静态 `from` / 动态 `import()` / `require()` 三类直连。
- **`gate:repo-hygiene` 判红**：清理根目录遗留的未跟踪 esbuild 产物 `index.js`（先备份至系统临时区），白名单检查回到 0 错误。
- 根级与子目录 README 的过期描述（「尚无业务实现」「仅含 .gitkeep」「无脚本实现」）与真实实现同步；移除 `packages/README.md` 中已被 `AGENTS.md` §7.13 禁用的第三方扩展名表述。

### Security

- 发布产物不再包含仿真实现本体与合成凭证；产物级正/反例实跑取证见 `reports/exit/artifacts/simulation-exclusion-2026-11-05/2026-11-09-强制点落地取证.json`。
- 预览出网 `ws`/`wss` 过滤器与源码同源对账进入 CI；开发态与发布态产物均已实跑 PASS。

### Notes / 已知限制

- `tests.lock.json` 漂移仍为 **100**，与 2026-11-09 验收记录 BI-01 一致；按 `AGENTS.md` §12 实现方不得自签或刷锁，需独立 `verifier:` 身份在 ADR-032 信任根恢复后重签。
- `gate:package-hygiene --self-test` 在本环境若受 `NODE_OPTIONS` 注入的文件代理 shim 干扰会报 `Brokered file token refused`；清掉该环境变量后 7/7 PASS，非项目缺陷，未改测试。
- 企业策略下发通道、五类 `policy-catalog` 规则消费方、命令/键位 renderer 装载点、干净机安装/卸载残留与 Windows 实机、真实凭证 `G-REAL` 仍未闭合（spec/51 C-9/C-10/C-11、E0）。
- `hook-audit --strict` 因 3 条 11-05 历史提交（`75f79f5` / `b071130` / `b0cdf67`）缺审计记录而 EXIT=1；非 strict 模式 EXIT=0 但 warnings=3。属既有红，实现方不得补写审计记录伪造证据。
- 本轮自测命令与结果摘要见 `docs/PROGRESS.md` §7：格式/lint/typecheck、15 条门禁清单、门禁回归 16/16、判定内核 13 条、包卫生 7/7、仓库卫生 0 错误、验收面 11/11、定向单测 215/215、发布态构建链正/反例均符合预期。全量 `g1` 的 5 个失败文件全部为本环境限制（无 Postgres、禁止 `ps`），与本轮改动无关。
- 本段不构成验收结论；验收三态判定与证据归档见 `docs/acceptance/`。

## 初始化基线（2026-11-02，未发布、无 tag）

### Added

- 初始化本地 Git 仓库，默认分支 `main`；新增 `.gitignore`、`.gitattributes`、`README.md` 与 `CHANGELOG.md`。
- 建立与 `docs/spec/10-仓库结构与开发环境.md` 对齐的最小目录骨架（`apps/`、`packages/`、`services/`、`test/`、`scripts/`、`docs/acceptance/` 等），仅含占位说明，不含业务实现。
- 新增 `docs/spec/28`、`docs/spec/29` 与 `AGENTS.md` §12；新增事故记录目录与模板 `docs/incidents/`。

### Notes

- 无发布版本、无版本 tag；首个 `vX.Y.Z` tag 在首个可交付版本通过发布闸门后按 `docs/spec/29` 打注。
