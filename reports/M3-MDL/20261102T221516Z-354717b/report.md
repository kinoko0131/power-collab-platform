# M3-MDL 证据报告 · 合入 main 与契约对齐轮

| 项目 | 值 |
| --- | --- |
| 任务 | M3-MDL（模型网关 / 能力降级 / 设置与密钥 / 钉钉登录骨架 / UI 骨架） |
| 轮次 | r3：合入 `origin/main`（`a81f748`，契约 PR #8）并对齐错误码契约 |
| runId | `20261102T221516Z-354717b` |
| 分支 / HEAD | `feat/m3-gateway-identity` @ `354717b`；合并提交 `b9772c9`（父：`c835c54` + `a81f748`） |
| 合并方式 | `git merge origin/main`，**merge commit，未 rebase、未 force push** |
| 状态 | **待验收（PENDING-ACCEPTANCE）**；`tests.lock.json` 未签，待验收方重签 |
| 环境 | macOS arm64、Node v22.23.2、Vitest 2.1.9、契约错误码 80 条 |

> 上一轮证据包 `reports/M3-MDL/20261103T051500Z-af6fcb0/` 的 HEAD 为 `c835c54`（合入前）。
> 本轮**重采全部证据**（不是补写）：runId 与日志、覆盖率、哈希全部对应 `354717b`，避免旧 head 引用。
> 合入前后源码差异：相对 `a81f748` 本分支 **143 文件新增 / +13192 行 / 0 删除**（`git diff --shortstat a81f748..HEAD`）。

## 1. 合入与冲突清单

| 项 | 结果 |
| --- | --- |
| 冲突文件 | **仅 1 个**：`vitest.config.ts`（内容冲突，两侧都改了 include/coverage） |
| 处置 | 按文件所有权取 **main 版本**（`git checkout --theirs`），根配置零改动 |
| 契约 / preload | 无冲突，随 merge 直接取 main；**未修改** `packages/contracts/**`、`apps/desktop/src/preload/**` |
| `tests.lock.json` | 无冲突（本分支未改），保持 main 的 23 条；**未签名** |
| 其他自动合并 | `packages/contracts/src/{errors,index,events}.ts`、`ipc/*`、`tsconfig.{node,renderer}.json`、`.gitignore` 等由 git 自动合并（均为 main 侧新增） |

main 的根配置已含 `services/**/*.test.ts` 与 `packages/{model-provider,settings,identity-client}/src/**`、`apps/desktop/src/main/services/**`、`services/**/src/**` 覆盖率分母，与本分支诉求一致，故无需本地改动。

## 2. 契约对齐（80 码 / 5 个 `ASTER-DEP-*` / retryable）

| 检查项 | 结果 |
| --- | --- |
| 契约码总量 | **80**（`ERROR_CODES` 实测长度 80） |
| `ASTER-DEP-*` | **5 个全部登记**：`CREDENTIAL-MISSING`、`CONTRACT-MISMATCH`、`MODE-ILLEGAL`、`PROFILE-NOT-FOUND`、`ZEROCHANGE-VIOLATION` |
| M3 是否引用契约注册表 | 是：`packages/model-provider/src/errors.ts` 用 `import type { ErrorCode }` + `satisfies Partial<Record<ErrorCode, …>>`，未登记码**编译期失败** |
| 是否存在第二份错误码定义 | **曾存在**（本地 `MODEL_ERRORS` 自带 `retryableHint`）；已加对账用例 `packages/model-provider/test/contract-alignment.test.ts`，逐项比对 `ERROR_REGISTRY`，**发现并修正 1 处漂移** |
| M3 实际抛出的码 | 19 个（17 个 `MODEL-*` + `DEP-CREDENTIAL-MISSING` + `DEP-PROFILE-NOT-FOUND`），**全部在契约闭集内** |
| 身份服务内部 HTTP 码 | `AUTH-2001…2012` 为 mock IdP 的 HTTP 响应体，不进 `AppError` 闭集；其对外错误码用 `ASTER-DEP-PROFILE-NOT-FOUND` |

### 2.1 四项 retryable 对照（契约 vs 实现）

| 错误码 | 契约 `retryable` | M3 实现 `retryableHint` | 判定 |
| --- | --- | --- | --- |
| `ASTER-MODEL-CONTEXT` | false | false（422 + 上下文关键词 → context_overflow） | 一致 |
| `ASTER-MODEL-UNKNOWN` | false | false（未知异常归一化） | 一致 |
| `ASTER-FS-CHANGED` | false | M3 不产生该码（文件域属 M1） | 不适用，契约侧已核对 |
| `ASTER-APPROVAL-EXPIRED` | false | M3 不产生该码（审批域属 M2） | 不适用，契约侧已核对 |

### 2.2 对账中发现的漂移（已修）

| 错误码 | 修前实现 | 契约 | 处置 |
| --- | --- | --- | --- |
| `ASTER-MODEL-STREAM-MALFORMED` | `retryableHint: false` | `retryable: true` | **改为 true**（提交 `d3a43a8`）；对账用例的漂移清单由 `["STREAM-MALFORMED：实现 false，契约 true"]` 变为空 |

## 3. 门禁实测（真实退出码，日志见 `logs/`）

| # | 门禁 | 命令 | 退出码 / 结果 |
| --- | --- | --- | --- |
| 1 | tsc（主进程） | `tsc -p tsconfig.node.json --noEmit` | **0** |
| 2 | tsc（渲染进程） | `tsc -p tsconfig.renderer.json --noEmit` | **0** |
| 3 | ESLint | `eslint .` | **0** |
| 4 | Prettier（分支改动） | `git diff --name-only origin/main...HEAD … \| prettier --check` | **0** |
| 5 | Vitest（根配置） | `vitest run` | **0**：**38 文件 / 319 用例** |
| 6 | 覆盖率 | `vitest run --coverage` | **0** |
| 7 | tsc（身份服务） | `tsc -p services/identity/tsconfig.json --noEmit` | **0** |
| 8 | `gate:doctor` | `node scripts/gates/doctor.mjs` | **0** |
| 9 | `gate:no-skip` | `node scripts/gates/no-skip.mjs` | **0** |
| 10 | `gate:secrets` | `node scripts/gates/secrets.mjs` | **0** |
| 11 | `gate:ipc-ledger` | `node scripts/gates/ipc-ledger.mjs` | **0** |
| 12 | `gate:coverage-core` | `node scripts/gates/coverage-core.mjs` | **0** |
| 13 | `gate:scope` | `scope.mjs --claim … --diff origin/main...HEAD` | **0**：变更 **143**，范围内 **143**，越界 **0** |
| 14 | `gate:tests-lock` | `tests-lock.mjs --verify` | **1（红）**：`locked=23 checked=89 drift=69`，**待验收方重签** |
| 15 | 身份包脚本 | `pnpm -C services/identity test` | **0**：**4 文件 / 28 用例** |

### 3.1 `gate:tests-lock` 红项（drift 69 明细）

| 类别 | 数量 | 说明 |
| --- | --- | --- |
| `new`：M0 历史 | 8 | `docs/acceptance/M0-scaffold/**/cases/*.test.ts`，M2 遗留基线 |
| `new`：M3 新增 | 58 | model-provider / model-gateway / settings / identity-client / services/identity / fixtures |
| `changed` | 3 | main 侧契约 PR 修改：`apps/desktop/src/main/ipc/handlers.test.ts`、`apps/desktop/src/preload/api.test.ts`、`packages/contracts/test/contracts.test.ts` |
| 合计 | **69** | `locked=23` / `checked=89` / `testFiles=47` |

实现方**未修改、未签署** `tests.lock.json`（M2 曾因自签被判 AI-01 复发）；重签由验收方执行，本轮不声称该项通过。

## 4. 覆盖率（根配置，main 的 include 分母）

| 指标 | covered / total | 百分比 | 门槛 | 判定 |
| --- | --- | --- | --- | --- |
| 行 | 4937 / 5235 | **94.3%** | ≥90 | 达标 |
| 分支 | 1138 / 1386 | **82.1%** | ≥75 | 达标 |
| 函数 | 298 / 314 | **94.9%** | — | — |

分母由 main 的根配置提供（含 `packages/model-provider/src`、`packages/settings/src`、`packages/identity-client/src`、`apps/desktop/src/main/services/**`、`services/**/src/**`），M3 各包**未被 exclude 排除**。

## 5. 已知限制（截至本轮）

| # | 限制 | 影响 | 处理 |
| --- | --- | --- | --- |
| L-01 | 渲染层 UI 未落地（`preload`/`contracts` 禁改，无 IPC 通道） | 登录页/设置页只有视图模型 + 静态预览 | 预览见 [ui-preview.html](./ui-preview.html)；需求见契约缺口 CR-01 |
| L-02 | `usage_records` 未落 SQLite | 计量可验证但不持久 | CR-02 |
| L-03 | 无真实联网（按任务要求用 cassette / live mock） | 上游字段漂移靠 probe 与诊断计数 | 接受 |
| L-04 | 二维码有效期 spec 冲突（180s vs 60s） | 从 `timing.json` 读取（180s） | CR-06 请求裁决 |
| L-05 | fixture 路径口径差异 | 按 `spec/31 D-EXT-03` 落地 | CR-05 |
| L-06 | `tests.lock.json` drift 69 | `gate:tests-lock` 红 | 验收方重签 |

## 6. 姿态

本包为**待验收**材料：实现方完成合入、对齐与自测，验收结论由验收方给出；不含自签 GREEN，`signoff.acceptance = null`。
