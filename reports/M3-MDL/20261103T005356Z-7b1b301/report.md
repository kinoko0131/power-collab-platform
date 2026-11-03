# M3-MDL 证据报告（r6）

- **runId**：`20261103T005356Z-7b1b301`
- **分支**：`feat/m3-gateway-identity`
- **代码 HEAD**：`7b1b301`（`4b311df` 代码改动 + `origin/main` `15d8f20` 合并；证据包随后以仅含 `reports/M3-MDL/**` 的提交入库，见 AMD-06）
- **基线**：`origin/main` = `15d8f20`，已在本分支内（merge commit `7b1b301`，零冲突）
- **状态**：PENDING-ACCEPTANCE（待验收）
- **依据**：`docs/acceptance/M3-MDL/2026-11-03-m3-r6/verdict.md`（唯一阻塞项 B2）

## 1. 结论：B2 已修复

验收判定 `ASTER-MODEL-STREAM-STALLED` 属**实现缺失**（`spec/14 §4.4`、§7.3、`spec/12 §5.2`），本轮补齐计时器、断流判定、登记与契约对齐，全部为源码级实现并有可复现的毫秒级用例。

### 1.1 计时器实现方式（注入点 + 默认值）

| 项         | 实现                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| 注入点     | `GatewayDeps.streamTimers?: StreamTimers`（[types.ts](../../../apps/desktop/src/main/services/model-gateway/types.ts)） |
| 默认值     | `DEFAULT_STREAM_TIMERS = { firstByteMs: 30_000, idleMs: 60_000 }`                                                  |
| 首字节守卫 | `transport.open` 即起算；超时 `controller.abort()` 终止上游 → `ASTER-MODEL-TIMEOUT`（§4.4 首字节前超时行、§7.3 连接超时行） |
| 流空闲     | 首个 chunk/事件到达后由 `firstByte` 切换为 `idle`，**每收到一个 chunk 重置**；超时 → `ASTER-MODEL-STREAM-STALLED`（§4.4、§7.3） |
| 终止上游   | 计时器触发时 `AbortController.abort()`，上游 `signal` 由 `linkAbort` 串联外部取消与内部计时器                       |
| 重试       | 网关内无任何重试循环；单次请求，超时即抛错（`transport.calls` 断言长度 1）                                          |

计时器是**真实 `setTimeout`**，非测试侧 `AbortSignal` 模拟。测试注入 40ms / 50ms / 120ms 阈值真跑，证明网关自身具备计时能力。

### 1.2 断流改判与用例证据

`openai-compatible.ts` 的流收尾逻辑改为：

- EOF 前无 `[DONE]` **且**无 `finish_reason` → 抛 `ASTER-MODEL-STREAM-STALLED`（不再 `finishReason='length'` 正常收尾）；
- 已收到 `finish_reason`、仅缺 `[DONE]` → 仍按已收原因收尾并保留 `MODEL-DONE-MISSING` 诊断（避免误伤省略 `[DONE]` 的私有实现）。

| 用例                                        | 场景                   | 实测结果                                                                 |
| ------------------------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| `deepseek.test.ts`「缺失 [DONE] 且无 finish_reason」 | 单元层断流             | `rejects` 命中 `STREAM-STALLED / timeout / partial:true / receivedDeltas:1` |
| `live-mock.test.ts` C-MDL-06                | HTTP 真断流（2 帧后）  | 先收到 2 段 `text_delta`，随后抛 `STREAM-STALLED / partial:true / receivedDeltas:2`；不再出现 `gateway.done` 与 `MODEL-DONE-MISSING` |

### 1.3 partial 的两种情形

| 情形                   | 码                        | `partial`                    | 用例断言                                                  |
| ---------------------- | ------------------------------------------- | ---------------------------- | --------------------------------------------------------- |
| 首字节前超时（0 delta） | `ASTER-MODEL-TIMEOUT`     | `false`（运行时允许重试）    | `receivedDeltas:0`、`partial:false`、usage `status:error` |
| 首字节后停滞（≥1 delta） | `ASTER-MODEL-STREAM-STALLED` | `true`（禁止自动重试）       | `receivedDeltas:1`、`partial:true`、usage `status:partial` |
| 断流（无 `[DONE]`）    | `ASTER-MODEL-STREAM-STALLED` | 依已收 delta（实测 1 / 2）   | 单元与 C-MDL-06 两处                                     |

`partial` 与 `receivedDeltas` 在计时器**触发瞬间定格**（`firedDeltas`），不会被 `iterator.return()` 清理阶段的上下文变化覆盖。

### 1.4 `lookup()` 命中验证

`ASTER-MODEL-STREAM-STALLED` 已恢复进 `MODEL_ERRORS`（`errorClass: 'timeout'`、`retryableHint: true`）。`contract-alignment.test.ts` 新增用例断言：

- `MODEL_ERRORS[code]` 精确等于 `{ errorClass: 'timeout', retryableHint: true }`；
- `createGatewayError({ code }).errorClass === 'timeout'` 且 `retryableHint === true`（未回落 `unknown/false`）；
- 契约侧 `ERROR_REGISTRY[code].retryable === true`、`recoverActions` 含 `retry`；
- `partial:true` 时 hint 仍与契约一致，是否重试由运行时刻按 `partial` 判定。

### 1.5 新增行为用例（实测）

| 用例                                 | 注入阈值                        | 断言                                                                              |
| ------------------------------------ | ------------------------------- | --------------------------------------------------------------------------------- |
| 首字节守卫                           | `firstByteMs:40 / idleMs:500`   | `TIMEOUT`、`partial:false`、`receivedDeltas:0`、`transport.aborted:true`、usage error |
| 首字节后停滞                         | `firstByteMs:500 / idleMs:50`，事件间隔 200ms | `STREAM-STALLED`、`partial:true`、`receivedDeltas:1`、`transport.calls:1` |
| 每块重置                             | `idleMs:120`，20 个 delta，间隔 15ms  | 20 个 `text_delta` 全量产出、正常 `gateway.done`、`transport.aborted:false`    |

### 1.6 变异自测（五组全红）

| #   | 变异                                   | 目标用例                     | 日志                                        |
| --- | -------------------------------------- | ---------------------------- | ------------------------------------------- |
| ①   | 删 `CASSETTE-MISS` 登记键              | `contract-alignment.test.ts` | `logs/16-mutation-m1-drop-cassette-key.txt` |
| ②   | 改 `RATE-LIMIT` 的 `retryableHint`     | 同上                         | `logs/16-mutation-m2-flip-rate-limit-hint.txt` |
| ③   | 源码把 `CASSETTE-MISS` 改写为 `UNKNOWN` | 同上                         | `logs/16-mutation-m3-rename-cassette-code.txt` |
| ④   | 删除一处 `TOOL-ARGS-INVALID` 抛出点    | 同上（由计数快照捕获）       | `logs/16-mutation-m4-drop-tool-args-throw.txt` |
| ⑤   | 禁用 `resetIdle`（计时器不再重置）     | `gateway.test.ts`            | `logs/16-mutation-m5-disable-idle-timer.txt` |

五组变异 `EXIT=1`，还原后全量回归 `EXIT=0`（见 §4）。

## 2. 事实与格式

- 模型域派生集合恢复为 **17 个 `ASTER-MODEL-*` + 1 个 `ASTER-DEP-*`**（`STREAM-STALLED` 重新具备抛出点：网关空闲超时 1 处 + 适配器断流 1 处，快照计数为 2）。
- 抛出点计数快照同步更新：`ASTER-MODEL-TIMEOUT` 由 3 → 4（新增首字节守卫抛出点）。
- `fixtures/mock/**` 属验收物料（pre-commit 保护），本轮**未修改**；`disconnect-mid.json` 的 `expected` 仍为旧口径，已登记 CR-11 请求验收方更新。
- 本包 `contract-requests.md` 新增 CR-09（快照 `-u` 防护）、CR-10（§4.2 与 §4.4 规范冲突）、CR-11（夹具期望）。

## 3. 基线

`origin/main` 由 `db996f9` 前进到 `15d8f20`（B1-01 门禁加固：`scripts/gates/hook-audit.mjs`、`verifier-ticket.mjs`、`scripts/git-hooks/*`、`scripts/worktree.mjs`、`ops/gates/thresholds.yaml`、`docs/spec/16`、`docs/spec/33`）。本轮 `git fetch` 后以 **merge commit `7b1b301`** 合入（零冲突，未 rebase、未 force push）。

- `packages/contracts/**`、`preload/**`、根 `vitest.config.ts` 均取 main 版本（并集已由 main 提供，含 M1/M2/M3 分母），无覆盖丢失。
- 合并后 `vitest run packages/contracts/test` **EXIT 0**（`logs/17-contracts-test.txt`）；`STREAM-STALLED` 期望值保持 `true`。
- 合并只引入 main 新文件，**未触碰**本轮源码改动，故 `git diff 7b1b301..HEAD -- packages apps services fixtures vitest.config.ts` 为空。

## 4. 门禁（15 项，逐项真实退出码）

| #   | 门禁                | EXIT | 说明                                    |
| --- | ------------------- | ---- | --------------------------------------- |
| 01  | tsc（主进程）       | 0    |                                         |
| 02  | tsc（渲染进程）     | 0    |                                         |
| 03  | ESLint              | 0    |                                         |
| 04  | Prettier（分支改动）| 0    |                                         |
| 05  | Vitest（根配置）    | 0    | **68 文件 / 604 用例 / 0 skip**          |
| 06  | 覆盖率              | 0    | 见 §5                                   |
| 07  | tsc（身份服务）     | 0    |                                         |
| 08  | gate:doctor         | 0    |                                         |
| 09  | gate:no-skip        | 0    |                                         |
| 10  | gate:secrets        | 0    |                                         |
| 11  | gate:ipc-ledger     | 0    |                                         |
| 12  | gate:coverage-core  | 0    | 全局 93.39 / 83.62，核心 5 文件全过     |
| 13  | gate:scope          | 0    | 采集时 221/221/0；证据包入库后 253/253/0（`logs/19-scope-post-commit.txt`）；最终 tip 254/254/0（增量均为证据包自身文件，越界恒为 0） |
| 14  | gate:tests-lock     | 1    | 真实 drift 102，**未自签**（见 §4.1）    |
| 15  | identity 包脚本     | 0    | 4 文件 / 28 用例                        |

### 4.1 tests-lock drift 构成（单一来源：`logs/14-gate-tests-lock.txt`）

`locked=23 checked=121 drift=102`：

- **98 条 new**：8 条 M0 历史 + 57 条 M3 + 33 条 main 其他模块既有（含本轮合并新增的 `apps/desktop/src/main/ipc/host-channels.test.ts`、`docs/acceptance/M0-scaffold/2026-11-03-5507a51/*`、`ops/gates/thresholds.yaml`）；
- **4 条 changed**：`apps/desktop/src/e2e/m0-smoke.test.ts`、`apps/desktop/src/main/ipc/handlers.test.ts`、`apps/desktop/src/preload/api.test.ts`、`packages/contracts/test/contracts.test.ts`。

`tests.lock.json` 未由实现方签署（按验收要求）。重签前该项保持红。

## 5. 覆盖率

| 指标      | 覆盖/总数     | 百分比 |
| --------- | ------------- | ------ |
| Lines     | 10074 / 10787 | 93.39% |
| Branches  | 2518 / 3011   | 83.62% |
| Functions | 621 / 658     | 94.37% |

阈值 lines 90 / branches 75 均满足（`logs/12-gate-coverage-core.txt`：`ok:true`）。分母已含 M2 的 `agent-runtime`。

## 6. 限制与软约束

- **L-07（未变）**：流空闲超时已实现（60s 默认），但**未实现重连/续传**；超时后由 UI 以 `partial` 语义决定是否由用户显式重试。
- **L-08（软约束，CR-09）**：`vitest -u` 可静默重写 `__snapshots__/**`（实测可改 2 行且 EXIT 0）。已将"禁止在 CI/本地使用 `-u`"作为软约束记录在案；`scripts/gates/tests-lock.mjs` 的锁定集合未含快照目录，属门禁脚本所有者范围，已在 `contract-requests.md` 登记请求。
- **L-09**：`spec/14 §4.2` 与 §4.4 对"缺失 `[DONE]`"的表述冲突，实现按 §4.4；已登记 CR-10 请求 spec 修订。

## 7. 证据包状态（分支内实有 7 个）

| 包                          | head      | 状态   | 说明                                          |
| --------------------------- | --------- | ------ | --------------------------------------------- |
| `20261102T201359Z-701c639`  | —         | 作废   | r1，无 `report.json`（`SUPERSEDED.md`）        |
| `20261103T051500Z-af6fcb0`  | `564fb41` | 作废   | `SUPERSEDED.md`                                |
| `20261102T221516Z-354717b`  | `354717b` | 作废   | r3（`SUPERSEDED.md`）                          |
| `20261102T225342Z-6f3383e`  | `6f3383e` | 作废   | r4（`SUPERSEDED.md`）                          |
| `20261102T233524Z-d546e17`  | `d546e17` | 作废   | r5（`SUPERSEDED.md`）                          |
| `20261103T004540Z-4b311df`  | `4b311df` | 作废   | r6 初版，未含 main 合并（`SUPERSEDED.md`）      |
| `20261103T005356Z-7b1b301`  | `7b1b301` | **有效** | r6 合并后重采（本包）                          |

## 8. 姿态

功能、门禁与证据均按 r6 verdict 逐项落地；`tests.lock.json` 未签，`gate:tests-lock` 如实为红。PR #6 保持 OPEN、未合并，状态 **PENDING-ACCEPTANCE**。

> 作者：Sam（@sam）
