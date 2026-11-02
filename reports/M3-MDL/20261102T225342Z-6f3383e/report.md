# M3-MDL 证据报告 · 第四轮复核修复

| 项目 | 值 |
| --- | --- |
| 任务 | M3-MDL（模型网关 / 能力降级 / 设置与密钥 / 钉钉登录骨架 / UI 骨架） |
| 轮次 | r4：`docs/acceptance/M3-MDL/2026-11-03-m3-r4/verdict.md`（PENDING-FIX）修复 |
| runId | `20261102T225342Z-6f3383e` |
| 分支 / HEAD | `feat/m3-gateway-identity` @ `6f3383e`；合并提交 `32b3527`（父：`1d35e55` + `b1c6d42`） |
| 合并方式 | `git fetch` + `git merge origin/main`，**merge commit，未 rebase、未 force push** |
| 合并冲突 | **0 个**（`vitest.config.ts` 由 main 版本直接快进式合入，无冲突标记） |
| 状态 | **待验收（PENDING-ACCEPTANCE）**；`tests.lock.json` 未签，待验收方重签 |
| 环境 | macOS arm64、Node v22.23.2、Vitest 2.1.9、契约错误码 80 条 |

> 上一轮证据包 `reports/M3-MDL/20261102T221516Z-354717b/` 的 `git.headSha` 为 `354717b`。
> 本轮**重采全部证据**（门禁、覆盖率、哈希全部对应 `6f3383e`），旧包的差异说明以
> `amendments` 追加，不直改原始字段。

## 1. 合入 main（契约 PR #9）

| 项 | 结果 |
| --- | --- |
| 合并前 main | `b1c6d42`（PR #9：`ASTER-MODEL-STREAM-MALFORMED` 的 `retryable` 由 `true` 改为 `false`；`spec/14 §4.4` 新增现象行；ADR-026） |
| 合并提交 | `32b3527`（父 `1d35e55` + `b1c6d42`） |
| 冲突文件 | **无**（`git merge` 自动合并全部文件） |
| `vitest.config.ts` | 直接采用 main 版本：`include` 含 `services/**/*.test.ts`，`coverage.include` 含 `packages/{model-provider,settings,identity-client}/src/**`、`apps/desktop/src/main/services/**`、`services/**/src/**`；M3 所需分母**未被覆盖掉** |
| 契约 / preload / 根配置 | **未修改** `packages/contracts/**`、`apps/desktop/src/preload/**`、根 `tsconfig.*` |
| `tests.lock.json` | 无冲突，保持 main 的 23 条；**未修改、未签署** |

## 2. `STREAM-MALFORMED`：一律不可重试

依据：`spec/14 §4.4`（流内帧非法时流已部分消费，重试会重复输出）+ **ADR-026**。

| 检查项 | 结果 |
| --- | --- |
| 契约 `retryable` | **`false`**（`packages/contracts/src/errors.ts` 的 `MODEL_ERROR_META`） |
| 实现 `retryableHint` | **`false`**（提交 `6f3383e` 将 `d3a43a8` 的 `true` 改回 `false`，不要求契约回退） |
| `recoverActions` | 仍含 `retry`，但语义是**用户显式触发**；契约 `retryable=false` 表示网关不得自动重试 |
| 对账用例 | `packages/model-provider/test/contract-alignment.test.ts`：`vitest run` **exit 0**（6 用例全绿） |
| 网关运行时 | `gateway.ts` 在 `response.body === null` 时直抛 `ASTER-MODEL-STREAM-MALFORMED`，`attempt` 仅透传；主进程/渲染目录**无 retry 循环** |
| 运行时用例 | `gateway.test.ts`：2xx 无响应体 → 该码，`retryableHint=false`、`partial=false`、`transport.calls === 1`（只出网一次） |

partial 与非 partial 两条路径都断言为不可重试，不再存在「可重试但 partial 时禁止」的分裂表述。

## 3. 错误码双向对账（B1）

`MODEL_ERRORS` 保留本地分类表（`errorClass` 属实现语义），但用**双向断言**兜底：

| 方向 | 断言 | 失败条件 |
| --- | --- | --- |
| 正向 | `MODEL_ERRORS` 每个键都在契约 `ERROR_CODES` 内，`retryableHint === ERROR_REGISTRY[code].retryable` | 未登记码 / 任一重试性漂移 |
| 反向 | `Object.keys(MODEL_ERRORS)` 与 M3 实际抛出码集合（`M3_MODELLED_CODES`，18 个，由源码 grep 导出）**完全相等** | 删任一被登记码 / 表内出现僵尸码 |

变异自测（真实执行后恢复，`vitest run packages/model-provider/test/contract-alignment.test.ts`）：

| 变异 | 期望 | 实测 |
| --- | --- | --- |
| 删除 `ASTER-MODEL-CASSETTE-MISS` | 红 | **exit 1**：`本地分类表漏登记 M3 实际抛出的码：ASTER-MODEL-CASSETTE-MISS` |
| `ASTER-MODEL-RATE-LIMIT` 的 `retryableHint` true→false | 红 | **exit 1**：重试性漂移清单非空 |
| 恢复原文件 | 绿 | **exit 0**（6 用例） |

注释已修正：不再称 contracts 为「唯一来源」，改为「契约是码集与重试性的规范来源，本表是实现侧分类映射，重试性由逐项对账保证一致」。

## 4. 门禁实测（真实退出码，日志见 `logs/`）

| # | 门禁 | 命令 | 退出码 / 结果 |
| --- | --- | --- | --- |
| 1 | tsc（主进程） | `tsc -p tsconfig.node.json --noEmit` | **0** |
| 2 | tsc（渲染进程） | `tsc -p tsconfig.renderer.json --noEmit` | **0** |
| 3 | tsc（身份服务） | `tsc -p services/identity/tsconfig.json --noEmit` | **0** |
| 4 | ESLint | `eslint .` | **0** |
| 5 | Prettier（分支改动） | `git diff --name-only origin/main...HEAD … \| prettier --check` | **0** |
| 6 | Vitest（根配置） | `vitest run` | **0**：**54 文件 / 467 用例 / 0 skip** |
| 7 | 覆盖率 | `vitest run --coverage` | **0** |
| 8 | `gate:doctor` | `node scripts/gates/doctor.mjs` | **0** |
| 9 | `gate:no-skip` | `node scripts/gates/no-skip.mjs` | **0** |
| 10 | `gate:secrets` | `node scripts/gates/secrets.mjs` | **0** |
| 11 | `gate:ipc-ledger` | `node scripts/gates/ipc-ledger.mjs` | **0** |
| 12 | `gate:coverage-core` | `node scripts/gates/coverage-core.mjs` | **0** |
| 13 | `gate:scope` | `scope.mjs --claim … --diff origin/main...HEAD` | **0**：变更 **166**，范围内 **166**，越界 **0** |
| 14 | `gate:tests-lock` | `tests-lock.mjs --verify` | **1（红，真实 drift）**：`locked=23 checked=105 drift=85`，**待验收方重签** |
| 15 | 身份包脚本 | `pnpm -C services/identity test` | **0**：**4 文件 / 28 用例** |

### 4.1 `gate:tests-lock` drift 85 归因（未自签）

| 类别 | 数量 | 说明 |
| --- | --- | --- |
| `new`：M0 历史 | 8 | `docs/acceptance/M0-scaffold/**/cases/*.test.ts` |
| `new`：M3 新增 | **57** | model-provider / model-gateway / settings（含 `apps/desktop/src/main/services/settings/settings-service.test.ts`）/ identity-client / services/identity / fixtures |
| `new`：main 其他模块既有 | **17** | `editor-host`、`workspace-fs`、renderer、ipc 等 tests.lock 未登记的基线文件 |
| `changed` | 3 | main 侧契约 PR 修改：`apps/desktop/src/main/ipc/handlers.test.ts`、`apps/desktop/src/preload/api.test.ts`、`packages/contracts/test/contracts.test.ts` |
| 合计 | **85** | `locked=23` / `checked=105` / `testFiles=63` |

> 口径（r5 修正）：8 + 57 + 17 = 82 条 new，加 3 条 changed 得 85；此前写 8+56+18 系把
> `apps/desktop/src/main/services/settings/settings-service.test.ts` 误归 main 其他。

实现方**未修改、未签署** `tests.lock.json`；本轮不声称该项通过。

## 5. 覆盖率（根配置，main 的 include 分母）

| 指标 | covered / total | 百分比 | 门槛 | 判定 |
| --- | --- | --- | --- | --- |
| 行 | 6297 / 6708 | **93.87%** | ≥90 | 达标 |
| 分支 | 1577 / 1898 | **83.08%** | ≥75 | 达标 |
| 函数 | 380 / 401 | **94.76%** | — | — |

分母由 main 的根配置提供（含 `packages/model-provider/src`、`packages/settings/src`、`packages/identity-client/src`、`apps/desktop/src/main/services/**`、`services/**/src/**`），M3 各包**未被 exclude 排除**。

## 6. `evidence-verify`

新包生成 `report.json` + `hashes.json` 后执行
`node scripts/gates/evidence-verify.mjs reports/M3-MDL/20261102T225342Z-6f3383e/report.json`
→ **exit 0**（artifacts / gates 哈希、`testsLockSha256`、`bundleSelfSha256` 全部复算一致）。

旧包 `20261102T221516Z-354717b/report.json` 的 `git.headSha=354717b` 与交付 HEAD 相差 7 个 docs 提交
（代码树 0 行差异，见该包 `amendments` 追加的 `AMD-12/AMD-13`），原始字段未直改。

### 6.1 证据包状态（分支内旧 4 个 + 本轮 r5，共 5 个）

| 包 | head | 状态 | 说明 |
| --- | --- | --- | --- |
| `20261102T201359Z-701c639` | — | **作废** | r1 早期包，无 `report.json` / `hashes.json` |
| `20261103T051500Z-af6fcb0` | `564fb41` | **作废** | r1/r2 包，已加 `SUPERSEDED.md` |
| `20261102T221516Z-354717b` | `354717b` | **作废** | r3 包，`SUPERSEDED.md` + `AMD-12/13` 说明 head 与表述变更 |
| `20261102T225342Z-6f3383e` | `6f3383e` | **作废** | 本包（r4）；由 r5 包取代 |
| `20261102T233524Z-d546e17` | `d546e17` | **有效** | r5 包（源码派生对账 + 合并 PR #7 后重采） |

## 7. 已知限制（截至本轮）

| # | 限制 | 影响 | 处理 |
| --- | --- | --- | --- |
| L-01 | 渲染层 UI 未落地（`preload`/`contracts` 禁改，无 IPC 通道） | 登录页/设置页只有视图模型 + 静态预览 | 预览见 [ui-preview.html](./ui-preview.html)；CR-01 |
| L-02 | `usage_records` 未落 SQLite | 计量可验证但不持久 | CR-02 |
| L-03 | 无真实联网（按任务要求用 cassette / live mock） | 上游字段漂移靠 probe 与诊断计数 | 接受 |
| L-04 | 二维码有效期 spec 冲突（180s vs 60s） | 从 `timing.json` 读取（180s） | CR-06 请求裁决 |
| L-05 | fixture 路径口径差异 | 按 `spec/31 D-EXT-03` 落地 | CR-05 |
| L-06 | `tests.lock.json` drift 85 | `gate:tests-lock` 红 | 验收方重签 |

## 8. 姿态

本包为**待验收**材料：实现方完成合入、契约回退、双向对账与回归；验收结论由验收方给出。
不含自签 GREEN，`signoff.acceptance = null`。
