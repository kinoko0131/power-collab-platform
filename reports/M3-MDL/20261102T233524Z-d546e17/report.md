# M3-MDL 证据报告 · 第五轮复核修复

| 项目 | 值 |
| --- | --- |
| 任务 | M3-MDL（模型网关 / 能力降级 / 设置与密钥 / 钉钉登录骨架 / UI 骨架） |
| 轮次 | r5：`docs/acceptance/M3-MDL/2026-11-03-m3-r5/verdict.md`（PENDING-FIX）修复 |
| runId | `20261102T233524Z-d546e17` |
| 分支 / HEAD | `feat/m3-gateway-identity`；代码 HEAD `d546e17`（merge commit） |
| 合并 1 | `32b3527`（父 `1d35e55` + `b1c6d42`，契约 PR #9） |
| 合并 2 | **`d546e17`（父 `3eeba37` + `db996f9`，PR #7 / M2）**，零冲突，未 rebase / 未 force |
| 状态 | **待验收（PENDING-ACCEPTANCE）**；`tests.lock.json` 未签，待验收方重签 |
| 环境 | macOS arm64、Node v22.23.2、Vitest 2.1.9、契约错误码 80 条 |

## 1. B1：对账改源码派生（方案 A）

`packages/model-provider/test/contract-alignment.test.ts` 不再使用手写常量：

| 机制 | 实现 |
| --- | --- |
| 源码遍历 | `fs.readdirSync` 递归读取 `packages/model-provider/src` + `apps/desktop/src/main/services/model-gateway`（模型域）与 `services/identity/src`（身份域），跳过 `.test.ts` 与 `test-support.ts` |
| 注释剥离 | 自写状态机区分行注释 / 块注释 / 字符串，注释里的码不计入 |
| 防自证 | 剔除 `errors.ts` 中 `export const MODEL_ERRORS … } as const satisfies` 整块，登记表不能证明自己 |
| 双向严格相等 | 模型域：源码派生集合 === `MODEL_ERRORS` 键集合；身份域：源码派生集合 === `M3_DEP_CODES` |
| 抛出点计数 | 计数结果用 `toMatchSnapshot()` 固化（`test/__snapshots__/contract-alignment.test.ts.snap`），覆盖「同码多处抛出点删其一」 |

### 1.1 四组变异实测（日志已入库 `logs/16-mutation-*.log`）

| # | 变异 | 期望 | 实测 exit | 命中的断言 |
| --- | --- | --- | --- | --- |
| ① | `MODEL_ERRORS` 删除 `ASTER-MODEL-CASSETTE-MISS` 键 | 红 | **1** | 漏登记源码抛出的码 |
| ② | `ASTER-MODEL-RATE-LIMIT` 的 `retryableHint` true→false | 红 | **1** | 重试性漂移清单非空 |
| ③ | 源码 `cassette.ts` 把 `CASSETTE-MISS` 改写为 `UNKNOWN` | 红 | **1** | 集合不等 + 计数快照失配 |
| ④ | 源码 `tool-calls.ts` 删除一处 `TOOL-ARGS-INVALID` 抛出点（3→2） | 红 | **1** | 计数快照失配（集合仍相等，证明快照必要） |
| — | 全部恢复 | 绿 | **0** | 9 用例通过 |

### 1.2 实测发现并修正的僵尸登记

`ASTER-MODEL-STREAM-STALLED`（流空闲超时）在 M3 源码中**没有任何抛出点**，仅有登记表条目。
按「源码派生 = 登记表」的严格口径，已从 `MODEL_ERRORS` 移除并加注说明；契约仍保留该码（80 码闭集），
待实现空闲超时检测后再登记。模型域派生结果为 **16 个 `ASTER-MODEL-*` + `ASTER-DEP-CREDENTIAL-MISSING` = 17**，
身份域单列为 `ASTER-DEP-PROFILE-NOT-FOUND` 1 个。这与 r5 verdict 中「17 + 1 = 18」的预期相差 1，
差异来源即上述僵尸码，非对账遗漏。

## 2. B2：事实与格式修复

### 2.1 drift 子项（r4 包 `report.md §4.1`）

| 项 | 修正前 | 修正后（实测口径） |
| --- | --- | --- |
| M0 历史 | 8 | 8 |
| M3 | 56 | **57**（含 `apps/desktop/src/main/services/settings/settings-service.test.ts`） |
| main 其他 | 18 | **17** |
| new 合计 | 82 | 82 |
| changed | 3 | 3 |
| 总 drift | 85 | 85 |

### 2.2 证据包状态（全 4 个）

| 包 | head | 状态 | 说明 |
| --- | --- | --- | --- |
| `20261102T201359Z-701c639` | — | **作废** | r1 早期包，无 `report.json` / `hashes.json` |
| `20261103T051500Z-af6fcb0` | `564fb41` | **作废** | r1/r2 包，新增 `SUPERSEDED.md` |
| `20261102T221516Z-354717b` | `354717b` | **作废** | r3 包，`SUPERSEDED.md` + `AMD-12/13` 说明 head 与表述变更 |
| `20261102T225342Z-6f3383e` | `6f3383e` | **作废** | r4 包，`SUPERSEDED.md` + 修正 §4.1 与实际 amendments |
| **`20261102T233524Z-d546e17`** | `d546e17` | **有效** | 本包（r5） |

### 2.3 amendments 字段

全部包的 `amendments[]` 补齐 `at`（date-time）与 `signedBy`（`implementer:sam`；无验收签署，`signoff.acceptance` 保持 `null`），
并重算 `hashes.json` 的 `files` 与 `report.json.hashes.bundleSelfSha256`、`artifacts[].sha256`。

## 3. 合入 PR #7（M2）

| 项 | 结果 |
| --- | --- |
| 合并前 main | `db996f9`（双亲 `b1c6d42` + `0aa16fe`） |
| 合并提交 | `d546e17`（父 `3eeba37` + `db996f9`） |
| 冲突 | **0 个** |
| `vitest.config.ts` | 采用 main 并集：保留 `services/**/*.test.ts`、`services/**/src/**`、`packages/{model-provider,settings,identity-client,workspace-fs,editor-host,agent-runtime}/src/**`、`apps/desktop/src/main/services/**` |
| `packages/contracts/**` / `preload/**` / `tests.lock.json` | 未修改；`tests.lock.json` 保持 23 条、未签 |
| 契约 `STREAM-MALFORMED` | `retryable=false`，ADR-026 有效，实现期望值保持 `false` |
| `vitest run packages/contracts/test` | **exit 0**（1 文件 / 15 用例） |

## 4. 门禁实测（真实退出码，日志见 `logs/`）

| # | 门禁 | 退出码 / 结果 |
| --- | --- | --- |
| 1 | tsc（主进程） | 0 |
| 2 | tsc（渲染进程） | 0 |
| 3 | tsc（身份服务） | 0 |
| 4 | ESLint | 0 |
| 5 | Prettier（分支改动） | 0 |
| 6 | Vitest（根配置） | **0：68 文件 / 600 用例 / 0 skip** |
| 7 | 覆盖率 | 0 |
| 8 | `gate:doctor` | 0 |
| 9 | `gate:no-skip` | 0 |
| 10 | `gate:secrets` | 0 |
| 11 | `gate:ipc-ledger` | 0 |
| 12 | `gate:coverage-core` | 0 |
| 13 | `gate:scope` | 0：变更 190 / 范围内 190 / 越界 0 |
| 14 | `gate:tests-lock` | **1（真实 drift）**：`locked=23 checked=119 drift=99`（new 96 + changed 3），未自签 |
| 15 | 身份包脚本 | 0：**4 文件 / 28 用例** |

### 4.1 tests-lock drift 99 构成（实测）

| 类别 | 数量 | 说明 |
| --- | --- | --- |
| new：M0 历史 | 8 | `docs/acceptance/M0-scaffold/**/cases/*.test.ts` |
| new：M3 | 57 | model-provider / model-gateway / settings / identity-client / services/identity / fixtures |
| new：main 其他 | 31 | M1（workspace-fs/editor-host/renderer）+ M2（agent-runtime）等 main 既有未登记文件 |
| changed | 3 | `apps/desktop/src/main/ipc/handlers.test.ts`、`apps/desktop/src/preload/api.test.ts`、`packages/contracts/test/contracts.test.ts` |
| 合计 | **99** | 与 verdict 预估「main 既有 42 + M3 57，去重后 99」一致 |

## 5. 覆盖率（重采，M2 的 39 个文件已进入分母）

| 指标 | covered / total | 百分比 | 门槛 | 判定 |
| --- | --- | --- | --- | --- |
| 行 | 9942 / 10649 | **93.36%** | ≥90 | 达标 |
| 分支 | 2471 / 2952 | **83.70%** | ≥75 | 达标 |
| 函数 | 609 / 645 | **94.41%** | — | — |

> 旧数字 93.87% / 83.08% 已作废；本包为合并 `db996f9` 后的重采结果。

## 6. 已知限制（截至本轮）

| # | 限制 | 影响 | 处理 |
| --- | --- | --- | --- |
| L-01 | 渲染层 UI 未落地（`preload`/`contracts` 禁改） | 登录页/设置页只有视图模型 + 静态预览 | CR-01 |
| L-02 | `usage_records` 未落 SQLite | 计量可验证但不持久 | CR-02 |
| L-03 | 无真实联网（cassette / live mock） | 上游字段漂移靠 probe 与诊断计数 | 接受 |
| L-04 | 二维码有效期 spec 冲突（180s vs 60s） | 从 `timing.json` 读取 180s | CR-06 |
| L-05 | fixture 路径口径差异 | 按 `spec/31 D-EXT-03` 落地 | CR-05 |
| L-06 | `tests.lock.json` drift 99 | `gate:tests-lock` 红 | 验收方重签 |
| L-07 | 流空闲超时未实现 | `ASTER-MODEL-STREAM-STALLED` 无抛出点、未登记 | 后续实现后加回登记 |

## 7. 姿态

本包为**待验收**材料；实现方完成对账机制改造、四组变异自证、两轮 main 合入与全量重采。
不含自签 GREEN，`signoff.acceptance = null`。
