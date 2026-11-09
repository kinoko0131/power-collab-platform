# M3-MDL 第七轮验收结论

**结论：GREEN。M3 可合入 main，仅剩 tests-lock 统一重签。**

| 项 | 值 |
|---|---|
| 里程碑 | M3 / MDL（模型网关与流式输出） |
| 分支 / PR | `feat/m3-gateway-identity` / #6（未合并） |
| 复核代码 HEAD | `7b1b301`（merge commit，父 `4b311df` + `origin/main` `15d8f20`） |
| 证据 HEAD / 有效包 | `2f1b49c` / `20261103T005356Z-7b1b301` |
| 对照基线 | `origin/main` = `15d8f20`（本地 `main` 指针停在 `fd61e12`，落后一个 PR） |
| 复核方式 | 只读 worktree：`/tmp/m3-r7`（代码 `7b1b301`）、`/tmp/m3-r7-ev`（证据 `2f1b49c`），全部命令自跑 |
| 环境 | macOS / Node v22.23.2 / pnpm 9.12.3 / Vitest 2.1.9 |
| 上一轮 | `2026-11-03-m3-r6`，唯一阻塞 B2 = `STREAM-STALLED` 实现缺失 |

## 一、上一轮阻塞项闭环

r6 的 B2（`ASTER-MODEL-STREAM-STALLED` 从 `MODEL_ERRORS` 移除、网关无任何计时器与抛出点）已闭环：

- `gateway.ts` 内为**真实** `setTimeout` + `AbortController`，默认常量 `{firstByteMs: 30_000, idleMs: 60_000}`（`gateway.ts:32`），可在 `GatewayDeps.streamTimers` 注入；
- 首字节超时 → `ASTER-MODEL-TIMEOUT`（`errorClass=timeout`、`partial=false`、主动 abort 上游）；
- 首字节后空闲/断流 → `ASTER-MODEL-STREAM-STALLED`（`partial = receivedDeltas>0`）；
- EOF 前无 `[DONE]` 且无 `finish_reason` → 断流；仅在"已给 `finish_reason`、仅缺 `[DONE]`"时保留 `MODEL-DONE-MISSING`；
- 该码已重新进入 `MODEL_ERRORS`，`createGatewayError()` 命中（`timeout` / `retryableHint=true`），契约注册表 `retryable=true`。

## 二、必验项结论

| # | 必验项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 计时器是真的、默认 30000/60000 | **通过** | 源码真实 `setTimeout`/`AbortController`；独立注入实测 A/B/C/D/G（`logs/timers.txt`） |
| 2 | 断流判定 | **通过** | C-MDL-06 已改为 `STREAM-STALLED`+`partial`；`finishReason:'length'` 仅存于含 `[DONE]` 的合法截断用例；无其它把断流当正常收敛的测试 |
| 3 | partial 触发瞬间定格 | **通过** | 触发时快照 `firedDeltas`；清理阶段把 `ctx` 改到 99，抛出值仍为 1/0 |
| 4 | lookup / retryable / 首字节映射 | **通过** | 独立用例：码命中、`retryableHint=true`、契约 `retryable=true`；首字节超时为 `timeout`+`partial=false`，符合 `spec/14 §4.4/§7.5` |
| 5 | 合并真实性 | **通过** | `7b1b301` 双亲正确；`15d8f20..2f1b49c` 在 contracts/preload/tests.lock/vitest.config 零差异；与 `15d8f20` 合并 0 冲突 |
| 6 | 门禁与数字 | **通过**（tests-lock 预期红） | 68/604、93.39/83.62、drift 102（98 new + 4 changed）、scope 254/254/0、identity 4/28、secrets 353/0 |
| 7 | 证据 | **通过** | `evidence-verify` 5 个含 `report.json` 的包全 exit 0；`4b311df`/`d546e17` 的 SUPERSEDED 均直指 `7b1b301`；`2f1b49c` 代码 0 行 |
| 8 | 越界 | **通过** | 254 文件 = M3 代码 118 + 证据 136；无根目录/`docs` 变更；`tests.lock.json` 0 差异 |

## 三、详证

### 1. 计时器真实性（自跑，不采信自述）

`gateway.ts` 关键路径：`armKind()` 用 `setTimeout` 布防，`onFire` 内先写入 `firedKind`/`firedDeltas` 快照再 `controller.abort()`；`Promise.race([stepPromise, timer.promise])` 判定 `'fire'` 即抛出。

独立构造替身实测（毫秒级注入，非仓库测试复用）：

| 用例 | 注入 | 实测 |
|---|---|---|
| A | `firstByteMs=40`，首事件延迟 200ms | `ASTER-MODEL-TIMEOUT` / `partial=false` / `receivedDeltas=0` / `transport.aborted=true`；**abort 于 42ms** |
| B | `idleMs=50`，间隔 200ms（已收 1 delta） | `ASTER-MODEL-STREAM-STALLED` / `partial=true` / `receivedDeltas=1` / `aborted=true`；**abort 于 52ms**；usage `status=partial` |
| C | `idleMs=120`，间隔 15ms，20 delta | 22 事件（started+20+done），`finishReason='stop'`，`aborted=false`，`status=success` |
| D | 不注入，首事件延迟 500ms | 未超时、未 abort → 默认阈值远大于 500ms，与源码 `30_000/60_000` 一致 |
| E/F | 触发后清理把 `ctx.receivedDeltas=99` | E：仍 `1`/`partial=true`；F：仍 `0`/`partial=false` |
| G | `transport.open` 挂起 300ms + 40ms 首字节 | `TIMEOUT`/`partial=false`/`aborted=true` |

默认值来路：`gateway.ts:32` 常量，`deps.streamTimers` 缺省时回落（`gateway.ts:241-242`）；测试仅个别用例注入毫秒阈值，不是测试写死。
仓库自带 3 组计时用例（`gateway.test.ts:240-301`）复跑通过；全量 68 文件/604 例全绿。

### 2. 断流判定

`openai-compatible.ts:326-335`：`!sawDone && finishReason===null` → `ASTER-MODEL-STREAM-STALLED`；`MODEL-DONE-MISSING` 只在已有 `finish_reason` 时使用。
`live-mock.test.ts` C-MDL-06 断言为：2 段 delta、`STREAM-STALLED`、`partial:true`、`receivedDeltas:2`、无 `gateway.done`、无 `MODEL-DONE-MISSING`。
全仓 `finishReason:'length'` 仅命中 `cassette-replay.test.ts:107`，其帧序列含 `[DONE]`（合法截断），未把断流当正常收敛。
`deepseek.test.ts` 的"缺失 `[DONE]` 且无 `finish_reason` 判为断流"用例同样通过。

### 3. partial 定格

`firedDeltas` 在 `onFire` 瞬间快照（`gateway.ts:275`），错误对象当场构造；外层 `catch` 对 `GatewayError` 不重建。
独立 E/F 用例证明 `finally` 中 `await iterator.return()` 的清理**不会**把 `partial` 改回 `false`、也不会改写 `receivedDeltas`。

### 4. lookup / retryable / spec 映射

独立用例实测 `createGatewayError({code:'ASTER-MODEL-STREAM-STALLED'})` →
`{ errorClass:'timeout', retryableHint:true, partial:false }`；`MODEL_ERRORS` 条目为 `{timeout,true}`；
契约 `ERROR_REGISTRY[...].retryable === true`，`recoverActions` 含 `retry`。
首字节超时为 `ASTER-MODEL-TIMEOUT` + `errorClass=timeout` + `partial=false`，与 `spec/14 §4.4`（首字节前超时）、`§7.5`（timeout 可重试、`partial=true` 不重试）一致。

### 5. 合并真实性

- `7b1b301` 双亲 = `4b311df`（功能分支）+ `15d8f20`（origin/main，PR #4）。
- `git diff 15d8f20..2f1b49c -- packages/contracts apps/desktop/src/preload tests.lock.json` **为空**；`vitest.config.ts` 亦为空，并集配置仍在。
- `git merge-tree --write-tree 15d8f20 7b1b301` → 0 冲突；本地 `main ⊆ 7b1b301`，分支已含旧 main 全部内容。
- `7b1b301..2f1b49c` 在 `docs`/`reports` 之外 0 行；`15d8f20..7b1b301` 代码侧 118 文件 / 10216 行，全属 M3。

### 6. 门禁与数字（自跑）

| 门禁 | 退出码 | 实测 |
|---|---|---|
| `g0` | **1** | 停在 `gate:tests-lock --verify`（drift 102）；前置 prettier/eslint/tsc×2/no-skip 全绿 |
| `g1` | 0 | **68 文件 / 604 例**，0 skip |
| `test:coverage` | 0 | 行 **10074/10787=93.39%**，分支 **2518/3011=83.62%**，函数 621/658=94.37%，阈值 90/75 生效，`coverage-core` 通过 |
| `gate:ipc-ledger` | 0 | contract 16 / preloadOnly 0 / mainOnly 0 / contractMissing 0 |
| `gate:no-skip` | 0 | 0 |
| `gate:secrets` | 0 | scanned 353 / hits 0 / allowed 0 |
| `gate:scope` | 0 | 254 / 254 / **0** |
| `doctor`、`hook-audit` | 0、0 | — |
| identity 子集 | 0 | **4 文件 / 28 例** |
| `tests-lock --verify` | **1** | locked 23 / checked 121 / testFiles 77 / **drift 102** |

drift 102 构成（自算）：`new 98` = M3 57（fixtures 32、model-provider 8、desktop main/services 5、identity-client 4、settings 4、services/identity 4）+ M0 8 + main 侧 33（agent-runtime 14、workspace-fs 9、editor-host 4、renderer 3、host-channels 1、thresholds.yaml 1、vitest.config 1）；
`changed 4` = `e2e/m0-smoke`、`ipc/handlers`、`preload/api`、`contracts/contracts`，四者在 `15d8f20..2f1b49c` **0 行差异**，属锁定基线早于 main 演进的内容哈希漂移，非 M3 改动。

### 7. 证据

- `evidence-verify`：5 个含 `report.json` 的包全部 **exit 0**（含两个 SUPERSEDED 包）；`701c639`（早期仅 md/html）与 `4b311df`（仅 `SUPERSEDED.md` 的墓碑包）无 `report.json`，不在校验范围。
- 有效包 `status=PENDING-ACCEPTANCE`（等待本裁定）、`artifacts=28`、`amendments=9`（均含 `at`/`signedBy`）、`hashes` 自校验通过（`testsLockSha256` 与工作树一致）。
- `d546e17` 与 `4b311df` 的 `SUPERSEDED.md` 均直接指向 `20261103T005356Z-7b1b301`。
- 证据提交不改代码：`7b1b301..2f1b49c` 在 `docs`/`reports` 外 0 行。

### 8. 越界

254 变更文件 = `reports/` 136 + M3 代码 118（model-provider 28、settings 16、identity-client 14、fixtures 32、services/identity 14、apps/desktop main/services 14）。
无根目录文件、无 `docs` 变更；`tests.lock.json` 相对 `15d8f20` 0 差异。

## 四、观察项（非阻塞，不改变 GREEN）

- **O-1 错误交付延迟**：计时器在 40/50ms 已触发并 abort，但错误要等 `finally` 中 `await iterator.return()` 清理完成才交给调用方（实测 A：abort 42ms / 交付 203ms；B：52ms / 201ms）。真实 HTTP 传输在 abort 后应使流读取立即失败，清理通常很快；若传输层不响应 abort，超时"及时性"依赖其配合。建议后续把清理与抛出错开（或给清理设短上限），由集成方按风险决定是否本轮处理。
- **O-2 连接超时未单列**：`spec/14 §7.3` 的"连接超时 10s"由 30s 首字节守卫覆盖（`gateway.ts:278` 在 `transport.open` 之前布防），连接挂起最长 30s 才判超时。属既存实现口径，本轮必验项未要求。
- **O-3 夹具期望陈旧**：`fixtures/mock/model.*/faults/disconnect-mid.json` 的 `expected` 仍为旧口径 `finishReason:'length'` + `MODEL-DONE-MISSING`；无脚本读取该块，已登记 **CR-11**，需验收方修。
- **O-4 SUPERSEDED 间接链**：`af6fcb0` 包指向 `d546e17`（后者再指向 `7b1b301`），可追溯但非直指。
- **O-5 spec 内部冲突**：`spec/14 §4.2` 与 `§4.4` 对"缺 `[DONE]`"的处置不一致；实现按 §4.4，已登记 **CR-10**。

## 五、合并 #6 的三条注意事项

1. **`__snapshots__` 入锁（CR-09）交由集成方**：`tests.lock.json` 的锁定集合未含 `packages/**/__snapshots__/**`，`vitest -u` 可静默重写抛出点计数快照。统一重签前先由门禁脚本所有者补齐此项，否则变异④防线只靠"CI 不带 -u"的软约束。
2. **`pnpm-lock` 空 importer**：本轮离线安装实测追加 **6 个空 importer**（`editor-host`、`identity-client`、`model-provider`、`settings`、`workspace-fs`、`services/identity`，共 12 行）使 lock 变脏，本验收每次安装后已 `git checkout --` 还原。该现象已由打包线修；合入时确认 `pnpm-lock.yaml` 的唯一变更来源是打包线修复本身，不要把本地安装副作用带入 PR。
3. **覆盖率分母会再变**：本轮 93.39/83.62 的分母已含 main 的 M1/M2 与 M3 全部文件；合入后随 admin-console 等在途分支进入根 `vitest.config.ts` 的 `include`/`coverage.include`，分母与百分比都会变化。跨分支比较不要沿用本轮数字，统一重签时以合入后基线为准。

## 六、证据索引

- `logs/timers.txt` — 计时器源码事实 + 独立注入实测（A–G）
- `logs/stream-stalled.txt` — 断流判定、C-MDL-06、partial 定格、lookup/retryable
- `logs/merge-verify.txt` — 双亲、零差异、merge-tree、代码规模
- `logs/gates.txt` — 门禁退出码、覆盖率分子分母、drift 构成、lock 副作用
- `logs/evidence.txt` — evidence-verify、SUPERSEDED、契约请求
- `logs/scope.txt` — 254 文件目录分布与越界判定

---

作者：Sam（@sam）
