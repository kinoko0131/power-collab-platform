# M0 工程基座 — 实现方证据包（待验收）

> 状态：**PENDING-ACCEPTANCE（待验收）**。本文件是实现方提交的证据，不是验收结论；实现方未自签、未合并、未推送 main。

## 0. 交付单元

| 项 | 值 |
|---|---|
| 模块 | `release-engineering`（工程基座；对应 spec/28 §2.1「release-engineering」行） |
| 任务号 | M0-T01、M0-T02、M0-T03、M0-T04（按 `docs/prd/05` 拆解，四任务合为一个交付单元） |
| 需求编号 | **无业务 F 编号映射**：spec/28 §2.1 明确 release-engineering「不对应业务需求；对应 G-* 门禁」；详见 §7 偏离 D-06 |
| 基线提交 | `e15138549c813bab876ab652b1a57934988fee19`（origin/main） |
| 交付提交 | `857dc07153dce9824b8fa5e89591de1199c08abb` |
| 分支 | `feat/m0-scaffold`（分支名与 spec/35 规定 `feat/<模块>-<任务号>` 不符，见 D-02） |
| 远端 | `https://github.com/kinoko0131/power-collab-platform.git`（**与任务描述中的 `kinoko0131/trae-clone` 不同**，见 D-01） |
| 实现方 | TraeCode Agent 会话（model: DeepSeek-V4.1-Flash） |
| 证据路径 | `reports/M0-T04/20261102T171823Z-857dc07/`（按 spec/35 C-4，实现方证据落 `reports/<taskId>/<runId>/`，不写 `docs/acceptance/**`） |

## 1. 提交清单

| # | SHA | 提交信息 |
|---|---|---|
| 1 | `eb94623` | build(repo): 补齐 pnpm workspace 与 G0/G1 门禁 |
| 2 | `4f974a6` | feat(contracts): 建立 IPC 契约与错误码单一来源 |
| 3 | `91aec2d` | feat(agent): 建立 utility 进程骨架与崩溃重启监督 |
| 4 | `20485e0` | feat(desktop): 建立单窗口安全壳与类型化 IPC 路由 |
| 5 | `46ceeb3` | test(m0): 将测试迁入实现方允许路径并覆盖 IPC/安全/监督器 |
| 6 | `96395a3` | fix(build): 修正 vitest 收集范围与契约/安全测试脚本路径 |
| 7 | `857dc07` | fix(agent): seq 仅在投递成功后推进，避免任务被永久判为乱序 |

## 2. 门禁执行（真实复跑，日志见 `logs/`）

| 门禁 | 命令 | 退出码 | 耗时 | 结果摘要 | 日志 |
|---|---|---|---|---|---|
| G0 静态 | `pnpm g0` | 0 | 2488 ms | prettier `All matched files use Prettier code style!`；eslint 0 错误；`tsc -p tsconfig.node.json`、`tsc -p tsconfig.renderer.json` 0 错误 | `logs/G0.log` |
| G1 单元 | `pnpm g1` | 0 | 1351 ms | 8 个测试文件 / 45 用例通过；契约 1 文件 8 用例通过；安全 1 文件 4 用例通过 | `logs/G1.log` |
| G1 覆盖率 | `pnpm test:coverage` | 0 | 798 ms | 8 文件 / 46 用例通过；行 90.78%（788/868）、分支 75.43%（129/171）、函数 90.9%（50/55） | `logs/G1-coverage.log`、`coverage/coverage-summary.json` |
| G3 冒烟 E2E | `pnpm test:e2e` | 0 | 2286 ms | 1 用例通过（1954 ms）：真实 Electron 窗口启动并完成 app.getVersion / app.health / agent.ping 往返，隔离项与导航拦截断言通过 | `logs/G3-e2e.log` |
| G0 依赖安装 | `pnpm install --frozen-lockfile` | **未执行** | — | 本机无全局 pnpm；依赖已就位。**未验证内网/离线可复现**（见 D-07） | — |

环境：macOS（arm64）/ Node **v22.23.2**（spec 参考 22.15.x）/ pnpm 9.12.3（经 corepack shim）/ Electron 35.7.5 / Vitest 2.1.9 / Playwright 1.48.2。
**环境偏差**：Node 版本为 22.23.2 而非 22.15.x，超出 report.json `env.node` 的 `^22.15.` 约束（就地记录，不隐瞒）。

## 3. 覆盖率（分子/分母）

| 指标 | 覆盖 / 总数 | 百分比 | 门槛（spec/33 §3.2） | 判定 |
|---|---|---|---|---|
| 行 | 788 / 868 | 90.78% | ≥70% | 达标 |
| 分支 | 129 / 171 | 75.43% | ≥70% | 达标 |
| 函数 | 50 / 55 | 90.9% | — | — |

覆盖率统计范围（`vitest.config.ts` `coverage.include`）：`packages/contracts/src/**`、`packages/agent-runtime/src/**`、`logger.ts`、`agent-supervisor.ts`、`preload/api.ts`、`ipc/guard.ts`。
**未纳入统计**：`ipc/router.ts`、`main/window.ts`、`main/security.ts`、`ipc/handlers.ts`（见风险 R-03）。因此上表**不代表 IPC 入口已被覆盖 90%**。

## 4. 改动文件

59 个文件，+7380 / -0 行（含 `pnpm-lock.yaml`）。按模块分组：

- 根工程配置（13）：`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`.npmrc`、`.nvmrc`、`tsconfig.base.json`、`tsconfig.node.json`、`tsconfig.renderer.json`、`turbo.json`、`eslint.config.js`、`.prettierrc.json`、`.prettierignore`、`vitest.config.ts`/`vitest.e2e.config.ts`
- `packages/contracts`（16）：IPC 通道定义/注册表/错误码/ID/结果类型/Agent 消息协议 + 8 个契约用例
- `packages/agent-runtime`（4）：worker 实现与 6 个用例
- `apps/desktop`（26）：main（index/window/security/ipc router+handlers+guard/lifecycle logger+supervisor+process-adaptor）、preload（api+index+9 用例）、renderer（html/css/ts）、workers/agent、构建脚本、E2E 冒烟

完整清单与每个文件 sha256 见 `hashes.json`（字段 `changedFiles`）。越界文件 0（`inClaimScope` 全为 true）。

## 5. 测试迁移结论（回应「测试目录冲突」）

- 根 `test/**` 归验收代理独占（spec/35 PAR-02、裁决 C-2）。实现方**未写、未删**根 `test/**`（其中 `test/README.md`、`test/.gitkeep` 保持原样、未提交改动）。
- 实现方测试最终落在：
  - `packages/contracts/test/contracts.test.ts`（8 用例）
  - `packages/agent-runtime/src/agent-worker.test.ts`（6 用例）
  - `apps/desktop/src/main/ipc/*.test.ts`（6 用例）、`main/lifecycle/*.test.ts`（13 用例）、`preload/api.test.ts`（9 用例）、`security/renderer-isolation.test.ts`（4 用例）、`e2e/m0-smoke.test.ts`（1 用例）
- 迁移为**等价搬移 + 路径修正**，未放宽断言、未删除用例；`git diff --diff-filter=DR --name-only` 为空；全仓 `.skip(`/`.only(`/`.todo(` 扫描命中 0。
- **验收代理可复算**：`pnpm g0`、`pnpm g1`、`pnpm test:coverage`、`pnpm test:e2e` 均可在干净工作区直接执行（需 Node 22、pnpm 9.12、可启动 GUI 的 macOS）。`test:contract` / `test:security` 路径已在 `96395a3` 修正。

## 6. 内部代码审查（独立上下文）

- 完整原文：`review/internal-review.md`（审查基线 `96395a3`），定向复审：`review/re-review-seq-fix.md`（审查 `857dc07`）。
- 首轮结论：**BLOCKER 1 / 风险 5 / 建议 3**；阻断项为「seq 在投递前推进，导致投递失败/取消后同 taskId 永久 `ASTER-AGENT-SEQ-INVALID`」。
- 处置：`857dc07` 最小修复（seq 改为投递成功后推进）+ 新增用例「投递失败不占用 seq」。
- 复审结论：**阻断项 CLOSED**，未引入回归；实测 13 用例通过。
- 仍未关闭的风险（**留给验收代理判定，实现方不自行降级**）：
  - R-01 `guard.ts` 用字符串前缀比较 URL，未解析 URL（`index.html#`/`?` 变体依赖 Chromium 归一化）。
  - R-02 `router.ts` 无行为级测试（仅在契约测试中断言源码结构），安全门槛对其为 0 度量。
  - R-03 覆盖率统计未纳入 `router.ts`/`window.ts`/`security.ts`/`handlers.ts`。
  - R-04 门禁工具缺口：无 `coverage.thresholds`、无 `gate:no-skip`/`tests-lock`/`ipc-ledger`/`scan:secrets`/`gate:scope`（spec/33 归口 M0-T04，**未落地**）。
  - R-05 `tsconfig.node.json` 使用 `skipLibCheck:true`，与 spec/11 明文 `false` 冲突；`apps/desktop/tsconfig.json` 单独执行 typecheck 失败。
  - R-06 `tsconfig.node.json` 未 include `src/e2e/**`、`src/security/**`，这两处的类型错误不阻断 G0。
  - R-07 `eslint.config.js` renderer 段丢失两条 `no-restricted-imports`（`@aster/storage`、`@aster/workspace-core`、`@aster/*/src/**`）。
  - R-08 `errorCodes` 仅声明无运行时校验；`ASTER-IPC-UNKNOWN-CHANNEL` 为死码。
  - R-09 worker `ready` 与 `onMessage` 注册存在竞态（静态不可判定，建议运行时压测）；worker 50ms 延迟退出为启发式。

**内部审查不等于验收。**

## 7. 偏离、基线冲突与披露

| 编号 | 事实 | 影响 |
|---|---|---|
| D-01 | 远端实际为 `kinoko0131/power-collab-platform`，**不是**任务描述中的 `kinoko0131/trae-clone`；根 `package.json` name 已由外部进程改为 `powercollab` | 命名按当前基线执行，未强行改回；分支已推送至实际远端 |
| D-02 | 分支名 `feat/m0-scaffold` 不符合 spec/35 `feat/<模块>-<任务号>`，也不满足 report.json `git.branch` 正则 | 按用户明确指定分支名执行；schema 校验会因此失败 |
| D-03 | 无 `green/<taskId>/<runId>` tag（仓库当前 0 个 tag），M0 为首个模块，无前置依赖 tag | report.json `git.baseGreenTag` 无法如实填写 |
| D-04 | 提交粒度超 spec/35 上限（≤10 文件/≤400 行）：`eb94623` 13 文件、`4f974a6` 9 文件/1021 行、`91aec2d` 13 文件、`20485e0` 13 文件；整体 59 文件 +7380 行 | 未重写历史（避免 force push 与钩子绕过）；由验收代理判定是否需拆分 |
| D-05 | 工作区存在**外部进程**改动的多份 `docs/**`（M）与若干未跟踪文档；实现方未暂存、未提交、未回滚 | 未覆盖任何既有 docs 提交；`git status` 可复核 |
| D-06 | 提交信息中引用 `F-ACC-01`（钉钉扫码登录）、`F-AGT-01`（任务创建）与本交付实际范围不符；M0 基座按 spec/28 不映射业务 F 编号 | 属**引用错误**，如实登记；不改写历史，由验收代理判定是否需返工 |
| D-07 | `pnpm install --frozen-lockfile` 未实跑（本机无全局 pnpm，`corepack enable` 因 `/usr/local/bin` 权限 EACCES 失败；改用 `/tmp/m0-pnpm-shim/pnpm` 注入 PATH 执行门禁） | 「内网/离线可复现」**未验证**，不声明通过 |
| D-08 | Node 实际 22.23.2，spec 参考 22.15.x | 记录环境差异，不隐瞒 |
| D-09 | 证据包落在 `reports/M0-T04/<runId>/` 而非任务描述中的 `docs/acceptance/M0-scaffold/` | 依据 spec/35 C-4（`docs/acceptance/**` 归验收代理独占）；验收代理可复制归档 |

## 8. 待验收声明

- 状态：**待验收（PENDING-ACCEPTANCE）**，不是「完成」「通过」「可合并」。
- 未执行动作：未合并 main、未推 main、未打 tag、未修改验收方用例、未使用 `ALLOW_VERIFIER_WRITE` 或 `--no-verify`。
- 建议验收重点：D-02/D-04/D-06 的合规判定；R-01～R-04 的安全与门禁缺口；D-07 的离线可复现性。
- 外部依赖缺口：全局 pnpm（或 corepack 写权限）、可视化 Electron 会话（E2E 需要 GUI）、内网制品仓（离线安装验证）、spec/33 要求的门禁工具脚本（no-skip / tests-lock / ipc-ledger / secrets / scope 均未提供）。

## 9. report.json 已知不合规项（如实登记，不伪造）

`report.json` 按 spec/33 §5.1 schema 尽力填写，但以下字段**无法如实满足**，因此**本包不能通过 `gate:evidence-verify`**：

| 字段 | 现状 | 原因 |
|---|---|---|
| `reqs` | `[]`（schema 要求 minItems 1 且 `F-xxx`） | 本模块按 spec/28 §2.1 不映射业务 F 编号；强行填写即为伪造（见 D-06） |
| `git.branch` | `feat/m0-scaffold`（不匹配 `feat/<模块>-M0-T04`） | 用户明确指定分支名（见 D-02） |
| `git.baseGreenTag` | `UNRESOLVED`（不匹配 `green/M0-T0x/`） | 仓库无任何 green tag（见 D-03） |
| `claim.claimPath` | `N/A`（`ops/claims/M0-T04.json` 未创建） | 任务早于 spec/35 生效，未执行领取协议（见 D-10） |
| `cases` | `[]`（schema 要求 minItems 1） | 未采集用例级 `assertionCount`/`durationMs`（工具未落地），不编造数值 |
| `signoff.acceptance` | 缺失 | **验收代理尚未验收**；实现方填写即为自签（禁止） |
| `hashes.testsLockSha256` | 缺失 | 无 tests 哈希锁（工具未落地，spec/33 归口 M0-T04，未交付） |

另：`pnpm gate:evidence-verify` 脚本不存在，无法机器校验，需验收代理人工逐字段核对（符合 spec/33 §5.2「脚本缺失时手工填写并由 verifier 核对」）。

补充披露 D-10：未创建 `ops/claims/M0-T04.json`、未申请文件锁、未打 green tag —— 这些协议在本次任务启动时尚未落到仓库主干，实现方未事后补造。

