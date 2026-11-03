# M3-MDL 第六轮验收结论

- 模块 / 里程碑：M3 / MDL（模型网关与身份）
- 分支：`feat/m3-gateway-identity`（PR #6，未合并）
- 复核 HEAD：`0dd98fa`（merge commit `d546e17`，父 `3eeba37` + main `db996f9`）
- 验收日期：2026-11-03（UTC+8）
- 复核方式：`git worktree add --detach /tmp/m3-r6 0dd98fa` + `corepack pnpm install --frozen-lockfile --offline`，全部命令自跑
- 采集环境：macOS，Node `v22.23.2`，pnpm `9.12.3`，Vitest `2.1.9`

---

## 结论：**PENDING-FIX**

本轮两项返工中，**B1（对账改源码派生）真正闭环**；**B2（`ASTER-MODEL-STREAM-STALLED`）不成立**——
它不是"僵尸登记"，而是**实现缺失**：规范明确要求流空闲 60s 触发该码，实现里 0 个计时器、0 个抛出点。
把它从 `MODEL_ERRORS` 删掉，只是让双向对账变绿，功能缺口仍在。

- 合并真实性、门禁数字、证据包、越界范围：**全部与自报一致，零问题**。
- 唯一阻塞项 **B2**：补检测路径 + 恢复登记后方可转 GREEN。
- B1 残留风险（非阻塞）：抛出点计数快照可被 `vitest -u` 静默重写，目前仅靠"快照入库 + CI 不带 -u + 人工 diff 复核"的流程软约束。

---

## 一、必验结论表

| # | 必验项 | 结论 | 关键实测 |
|---|---|---|---|
| 1 | B1 对账真源码派生 | **通过** | 递归扫 `model-provider/src` + `model-gateway`，剥注释、剔登记块；四组变异全红（M4 仅快照捕获）；无循环自证 |
| 2 | STREAM-STALLED 移除（重点） | **不通过（阻塞）** | `spec/14 §4.4/§7.3` + `spec/12 §5.2` 要求空闲 60s → 该码；实现 0 抛出点、0 计时器；契约仍 `retryable=true` |
| 3 | 合并真实性 | **通过** | `d546e17` 双亲确认；对 main 的 contracts/preload/tests.lock/vitest.config **0 行**；配置并集完整 |
| 4 | 门禁自算 | **通过** | 68 文件/600 例；93.36%（9942/10649）、83.70%（2471/2952）；ipc 16/差集 0；no-skip 0；secrets 348/0；scope 221/221；identity 4/28；drift 99 构成核对一致 |
| 5 | 证据 | **通过** | 4 个可校验包 exit 0；4 个 SUPERSEDED 均指向 `d546e17`；`d546e17..0dd98fa` 代码 0 行；amendments 18 条 `at`/`signedBy` 全非空 |
| 6 | 越界 | **通过** | 221 文件全在 M3 + reports；根级 0 改动；M1/M2 业务目录命中 0 |

---

## 二、重点项详证

### 2.1 B2：移除登记掩盖功能缺失（阻塞）

**规范原文**（`docs/spec/14-模型网关与Provider.md`）：

```
§4.4 第 249 行
| 流空闲超时 / 断流 | 超时 | `ASTER-MODEL-STREAM-STALLED` | `timeout` | 仅当 `partial=false` |

§7.3 第 379 行
| 流空闲超时 | 60s | 同上；按已收 delta 判定 `partial` |
```

`docs/spec/12-Agent运行时协议.md §5.2` 第 261 行：`model.stream` 超时口径为「连接 10s / 首字 30s / **空闲 60s**」。

**实现事实**（全仓检索 `STALL|idle|60_000|60000`）：

| 位置 | 命中 |
|---|---|
| `packages/model-provider/src` | 仅 `errors.ts:34` 一行注释 + `cassette.ts` 夹具节奏 `firstByteDelayMs` |
| `apps/desktop/src/main/services/model-gateway` | 0 |
| `packages/agent-runtime/src` | 仅会话状态机 idle 30s，与模型流无关 |

`gateway.ts` 的 `streamChat()` 只做 `await deps.transport.open(...)` 与 `for await (parseStream)`，**没有任何计时器**；外部 `AbortSignal` 原样透传。首字节超时同样缺失——`live-mock.test.ts:108` 是用测试侧 `AbortSignal.timeout(200)` 模拟的，不是网关内 30s 守卫。

**加重证据：断流路径与规范直接冲突**

`fixtures/mock/model.deepseek-v1/faults/disconnect-mid.json` 期望 `finishReason: "length"`、`partial: true`；
`live-mock.test.ts` C-MDL-06 断言末事件是 `gateway.done { finishReason: 'length' }`，仅产生 `MODEL-DONE-MISSING` 诊断。
而 `spec/14 §4.4` 把「断流」明确归入 `ASTER-MODEL-STREAM-STALLED`——实现当成了正常截断，连错误码都不产出。

**连带后果**：契约 `packages/contracts/src/errors.ts:333` 仍登记 `['ASTER-MODEL-STREAM-STALLED', '模型流式输出停滞', true, ['retry'], true]`。
实现 `lookup()` 未命中时回落 `{ errorClass:'unknown', retryableHint:false }`——一旦该码产生，实现给出与契约相反的重试性，
且因对账只比较"已登记键"，这个缺口**永远不会被用例发现**。

**实现方自述已承认**：`report.md:38` 写"没有任何抛出点"，`report.md:134` L-07 写"流空闲超时未实现 … 后续实现后加回登记"。
> 这属于"先删断言再变绿"，不是"僵尸登记清理"。按验收纪律，功能未交付不能通过删登记表收口。

**应补的检测路径（整改要求）**：
1. 首字节 30s 守卫：超时 → `ASTER-MODEL-TIMEOUT`，`partial=false`；
2. 收到首块后，每收一块重置 60s 空闲计时器；超时 → abort 上游 → 抛 `ASTER-MODEL-STREAM-STALLED`，
   `partial = receivedDeltas > 0`（`spec/14 §4.4` 第 254 行）；
3. 断流（EOF 前未见 `[DONE]`）按 `spec/14 §4.4` 归 `STREAM-STALLED`（`partial=true` 时不自动重试）；
4. 恢复 `MODEL_ERRORS` 登记（`retryableHint` 与契约一致），并补一条锁定 60s 停滞路径的行为用例。

### 2.2 B1：对账已真源码派生（通过）

`packages/model-provider/test/contract-alignment.test.ts` 的实现方式经读码确认：

- `walk()` 递归扫 `packages/model-provider/src` + `apps/desktop/src/main/services/model-gateway`；
- `stripComments()` 剥离 `//`、`/* */`，保留字符串字面量；
- `withoutRegistryBlock()` 从 `export const MODEL_ERRORS` 截到 `} as const satisfies …;` 整块剔除 → **登记表不参与派生**；
- 正则抽 `'ASTER-*'` 字面量 → 集合 + 逐码计数；
- 双向：源码 ⊆ 表（反向），`keys(MODEL_ERRORS) === 源码集合`（正向）；
- 身份域独立：`services/identity/src` 派生集合 === `M3_DEP_CODES`（1 码）。

四组变异实测（每次 `git checkout` 还原）：

| # | 变异 | 退出码 | 失败用例 |
|---|---|---|---|
| M1 | 删 `MODEL_ERRORS` 的 `CASSETTE-MISS` 键 | 1（红） | 双向对账 |
| M2 | `RATE-LIMIT` 的 `retryableHint` true→false | 1（红） | retryableHint 逐项一致 |
| M3 | `cassette.ts` 源码码字面量改名 | 1（红） | 双向对账 + 计数快照 + 契约闭集 |
| M4 | 删 3 处 `TOOL-ARGS-INVALID` 抛点之一 | 1（红） | **仅计数快照**（集合仍相等） |

> M4 证明计数快照是集合相等之外的必要兜底；实现方"仅快照捕获"的自述成立。

**快照可被 `-u` 绕过（事实，非阻塞）**：变异 M4 后跑 `vitest run -u` → `EXIT 0`，`.snap` 被自动重写（`2 insertions, 2 deletions`）。
现有防护仅为软约束：快照已入库（改动必进 PR diff）、CI 的 `pnpm g1` 用 `vitest run` 不带 `-u`、仓库内无快照完整性门禁。
建议补一条硬门禁（例如 `tests-lock` 纳入 `__snapshots__/**`，或用独立脚本复算计数并与快照比对），见整改清单。

### 2.3 合并真实性（通过）

```
$ git log --parents -1 d546e17
commit d546e1736dc89199565a3e6154697d4994d8630d 3eeba37e17fd88f6a440c10b9b029499d5b31570 db996f9e2391f008a8f614e24a9f54bdbe4f8def

$ git diff --stat db996f9..0dd98fa -- packages/contracts apps/desktop/src/preload tests.lock.json
（空）EXIT 0

$ git diff --stat d546e17..0dd98fa -- . ':(exclude)docs' ':(exclude)reports'
（空）→ 代码 0 行

$ git diff --stat db996f9..0dd98fa -- vitest.config.ts
（空）→ 与 main 完全一致
```

`vitest.config.ts` 并集逐项（相对 main 零差异，仅列全貌）：

- `include`：`test/unit` / `test/contract` / `test/security` / `packages/**` / `apps/desktop/src/**` / `services/**` ✓
- `coverage.include`：`contracts`、`agent-runtime`(M2)、`preload/api`、`lifecycle/logger`、`lifecycle/agent-supervisor`、
  `ipc/guard`、`ipc/router`、`ipc/handlers`、`window`、`security`、`workspace-fs`(M1)、`editor-host`(M1)、
  `model-provider`(M3)、`settings`(M3)、`identity-client`(M3)、`main/services/**`(M3)、`services/**/src/**`(M3) ✓

### 2.4 门禁自算（通过，数字与自报一致）

| 项 | 实测 | 退出码 |
|---|---|---|
| tsc node / renderer | — | 0 / 0 |
| eslint / prettier / doctor | — | 0 / 0 / 0 |
| vitest | **68 文件 / 600 用例**，0 skip | 0 |
| coverage | 行 **9942/10649 = 93.36%**；分支 **2471/2952 = 83.70%**（阈值 90/75） | 0 |
| ipc-ledger | contract 16，preloadOnly/mainOnly/contractMissing 均 0 | 0 |
| no-skip | count 0，hits 0 | 0 |
| secrets | scanned 348，hits 0 | 0 |
| scope | changed 221，outOfScope 0，inScope 221 | 0 |
| identity | `services/identity` 4 文件/28 例；`identity-client` 4 文件/33 例 | 0 |
| tests-lock | drift **99** | 1（预期，未重签） |

**drift 99 构成自算**（`locked 23 / checked 119 / testFiles 77`）：

- `new 96`：
  - M3 分支新增 **57** = `fixtures/mock` 32 + `model-provider` 8 + `apps/desktop` 5 + `identity-client` 4 + `settings` 4 + `services/identity` 4
  - M0 历史 **8** = `docs/acceptance/M0-scaffold/**/cases/*.test.ts`
  - main 其他 **31** = `agent-runtime` 14 + `workspace-fs` 9 + `apps/desktop` 4 + `editor-host` 4
- `changed 3`：`ipc/handlers.test.ts`、`preload/api.test.ts`、`contracts/test/contracts.test.ts`
  —— 三者在 `db996f9..0dd98fa` 均为 **0 行差异**，属 main 演进导致的内容哈希漂移，非 M3 改动。

### 2.5 证据（通过）

- `evidence-verify`：4 个含 `report.json` 的包全部 `EXIT 0`；`701c639` 为早期 markdown-only 包（无 report.json），已作废，见观察项。
- SUPERSEDED：4 个包均写明"有效证据包：`reports/M3-MDL/20261102T233524Z-d546e17/`"。
- 有效包 `d546e17`：`acceptance=null`；`signoff.implementer` 有 `at`/`sig`；`amendments` 18 条，`at` 与 `signedBy` **全部非空**（非 null）。
- 哈希：`hash(tests.lock.json)=991a4d74…` 与 `hashes.testsLockSha256` 一致；`hash(hashes.json)=922be92c…` 与 `bundleSelfSha256` 一致；24 个 artifacts 复算通过。
- `d546e17..0dd98fa` 代码 0 行。

### 2.6 越界（通过）

`db996f9..0dd98fa` 共 221 文件：
`model-gateway` 12、`settings(服务)` 2、`fixtures` 32、`packages/model-provider` 28、`packages/settings` 16、
`packages/identity-client` 14、`services/identity` 14、`reports/M3-MDL` 103。
根级文件 0 改动；`workspace-fs`/`editor-host`/`agent-runtime` 命中 0。

---

## 三、整改清单

### 实现方修（阻塞）

| # | 项 | 要求 |
|---|---|---|
| F-01 | 网关空闲超时 | `streamChat()` 内对 `adapter.parseStream` 施加 60s 空闲计时器（每块重置），超时 abort 后抛 `ASTER-MODEL-STREAM-STALLED`，`partial=receivedDeltas>0` |
| F-02 | 首字节守卫 | 30s 首字节计时器 → `ASTER-MODEL-TIMEOUT`，`partial=false`（当前仅靠测试侧 abort 模拟） |
| F-03 | 断流归类 | EOF 前无 `[DONE]` 时按 `spec/14 §4.4` 产出 `STREAM-STALLED`；不得继续以 `finishReason=length` 正常收尾 |
| F-04 | 恢复登记 | `MODEL_ERRORS` 加回 `ASTER-MODEL-STREAM-STALLED`，`retryableHint` 与契约 `retryable=true` 对齐（`partial=false` 才可重试的判定放在运行时刻） |
| F-05 | 行为用例 | 新增"首字节后停滞 > 阈值即中止并报 STREAM-STALLED""partial=true 时不得自动重试"两条用例，且 update `tests.lock`（verifier 工单） |

### 集成方修（非阻塞，建议）

| # | 项 | 要求 |
|---|---|---|
| I-01 | 快照硬门禁 | 将 `packages/model-provider/test/__snapshots__/**` 纳入 `tests.lock` 范围，或在 CI 中禁用 `-u` 并以独立脚本复算计数，防止"跑一次 -u 就转绿" |
| I-02 | tests-lock 重签 | 最终合并树一次性 `--update --ticket <verifier工单>`，把 M3 57 + M0 8 + main 31 全部纳入（drift 99 → 0） |
| I-03 | 历史包清理 | `701c639` 为 markdown-only 包，无 `report.json`/`exitCode`，建议移入 `archive/` 或补齐壳文件 |

---

## 四、转 GREEN 的条件

完成 F-01 ~ F-05 后重采证据包（新 runId，旧包标 SUPERSEDED），并复跑本节门禁；届时可判为
**GREEN → M3 可合入，仅剩 tests-lock 统一重签（drift 并集）**。

---

## 五、证据索引

同目录 `logs/`：

| 文件 | 内容 |
|---|---|
| `logs/merge-verify.txt` | 双亲、零差异、配置并集、M1/M2 目录 |
| `logs/reconciliation.txt` | B1 派生方式读码 + 四组变异原始结果 + `-u` 绕过实测 |
| `logs/stream-stalled.txt` | 规范原文、实现检索、断流冲突、连带后果 |
| `logs/gates.txt` | 全部门禁命令、退出码、覆盖率分子分母、drift 99 构成 |
| `logs/evidence.txt` | 5 包校验、SUPERSEDED、amendments、哈希逐项 |
| `logs/scope.txt` | 221 文件分类、scope 门禁、越界 0 |

---

作者：Sam（@sam）
