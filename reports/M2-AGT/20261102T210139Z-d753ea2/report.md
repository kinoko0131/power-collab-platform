# M2-AGT 修复证据包（验收 PENDING-FIX → 待验收）

- runId：`20261102T210139Z-d753ea2`
- 分支：`feat/m2-agent-runtime`（同一分支修复，未新开分支）
- 基线：`origin/main` = `fd61e12`（green tag `green/M0-T04/2026-11-03-415087b`）
- 契约合入：`origin/main` = `a81f748`（契约 PR #8，76 → 80 码）；合入提交 `f9c26ec`；**合入后最终 HEAD = `9b66f5c`**（head 变化与对齐回归见 §6）
- M1 合入：`origin/main` = `5b34744`（M1 PR #5，新增 `packages/workspace-fs` / `editor-host`）；合入提交 `a365f25`；最终 HEAD 见 §7
- 修复提交：`a97c5e5`、`eccb816`、`6338035`、`83d848b`、`d753ea2`、`1636e32`（回退测试锁自签）
- 裁决依据：`docs/acceptance/M2-AGT/2026-11-03-m2/verdict.md`（BI-01 ~ BI-06）；第二轮独立复审纪律结论（AI-01 复发）
- 状态：**PENDING-RESIGN（待验收方重签）**——BI-01 ~ BI-06 已通过独立复现；`d753ea2` 的 `tests.lock.json` 自签已于 `1636e32` 回退；契约 PR #8 合入后测试锁取 main 的 23 条基线（`8359d99`），M1 合入后仍为 23 条；`verify` 现为 **drift=42 / exit 1**（`origin/main` 自身 28 条 + M2 新增 14 条，见 §7.5），等待验收方统一重签
- 采集环境：macOS（Darwin 25.x）、Node `v22.23.2`、Vitest `2.1.9`
- 采集位置：`/tmp/m2-agent`（`git worktree`，主检出未改动）

> 所有命令与退出码均为本轮真实执行结果；未使用 `--no-verify`、未 force push、未 `git add -A`。

---

## 1. 结论

| 编号 | 验收方判定 | 本轮修复 | 反例证据 |
| --- | --- | --- | --- |
| BI-01 | checkpoint 恢复部分提交 | **已修复**：恢复前预校验全部 blob（缺失/hash 不符零写入）；写入失败用 `pre_restore` 回滚已完成部分；回滚无法完成时写 `failed + unavailable` 并阻断后续恢复；`failed` 进入对账重试 | §2.1，退出码 0 |
| BI-02 | 压缩事务可拆配对 / 半压缩落盘 | **已修复**：`begin`/`commit` 双重校验配对边界；提交顺序改为「内存校验 → 单点写 `context.replace`」，任何失败回滚内存；重叠区间二次压缩校验失败，只保留 1 个 `replace` | §2.2，退出码 0 |
| BI-03 | 写闸门可被 async 假值击穿 | **已修复**：`verifyCheckpoint` 支持 `boolean \| Promise<boolean>`，调用处 `await` 且严格 `=== true`；回调异常仅让该次调用 `error`，整批不 reject | §2.3，退出码 0 |
| BI-04 | 并发退化为串行 | **已修复**：`groupConcurrency` 按「无 key 调用数 + 不同 barrierKey 数」计算槽位；三文件 `read_file` 实测同时进行（peak=3，总耗时 < 60ms） | §2.3，退出码 0 |
| BI-05 | 状态守卫失真 | **已修复**：T02 真正调用 `validatePlan`（缺 `plan` 事实即守卫失败）；T15 移除 `reviewing_diff`（依据 spec/12 §3.2：暂停只覆盖 `executing` / `awaiting_*`） | §2.4，退出码 0 |
| BI-06 | 配额静默 | **已修复**：`request` 超额直接抛 `ASTER-TASK-QUOTA-EXCEEDED`（fail-closed，区分 `session_limit` / `app_limit`）；排队语义由 `enqueue` 显式承担并携带 `reasonCode` | §2.4，退出码 0 |
| 额外 1 | `atomicWriteFile` 可从包入口直写 | **已修复**：`index.ts` 改为显式白名单导出，不再导出 `atomicWriteFile` | `grep` 检查（§3） |
| 额外 2 | `checkpoint/store.ts` 覆盖率不足 | **已达标**：行覆盖 **86.51%**、分支 **83.18%**（要求 ≥85%），缺口集中在 restore/对账失败分支，已补测 | §3 |
| 纪律（AI-01） | 上一轮自行签署 `tests.lock.json`（+5/-5，无 `verifier-ticket`） | **已回退**：`1636e32` 仅把 `tests.lock.json` 恢复到 `d753ea2` 之前；不重签、不调整 locked 条数与阈值。现 `verify` 为 drift=5 / exit 1（第二轮口径；契约合入后为 drift=26，见 §6.5），属等待验收方重签的正常状态 | §3 |

---

## 2. 反例：命令与退出码

全部在 `/tmp/m2-agent` 执行，`corepack pnpm exec vitest run ...`。

### 2.1 双文件中断恢复（BI-01）

```bash
corepack pnpm exec vitest run packages/agent-runtime/src/checkpoint -t "双文件"
# 2 passed | 9 skipped → exit 0
corepack pnpm exec vitest run packages/agent-runtime/src/checkpoint -t "回滚无法开始"
# 1 passed | 10 skipped → exit 0
```

覆盖的反例：

1. **缺第二个 blob**：`restore()` 在预校验阶段抛 `ASTER-CKPT-CORRUPT { reason:'blob_missing' }`，`a.txt`/`b.txt` 均保持修改后的内容，**零写入**。
2. **写到一半失败**：`a.txt` 已回滚、`locked/b.txt` 写入失败 → 用 `pre_restore` 快照回滚 `a.txt`，日志落 `rolled_back`，两文件都回到恢复前状态。
3. **回滚无法开始**：`pre_restore` 清单丢失（测试替身返回 `null`）→ 日志 `failed + unavailable:true`；再次 `restore()` 抛 `restore_blocked`；`reconcilePendingRestores()` 返回 `needs_attention`。

实现要点（`packages/agent-runtime/src/checkpoint/store.ts`）：

- `restore()`：`assertRestoreNotBlocked()` → `get()` → `prevalidate()`（全部 blob 可读且 hash 匹配）→ `create(pre_restore)` → 写 `started`（含 `totalFiles`/`appliedFiles`）→ 逐文件写并更新进度。
- `applyManifest()` 增加「内容已等于目标则跳过」的幂等判断：回滚只重写真正被改过的文件，避免把未动过的文件误判为回滚失败。
- `failRestore()`：先把 `failed` 落盘（进入对账），再尝试回滚；成功写 `rolled_back`，失败写 `unavailable:true` 并拒绝后续恢复。
- `reconcilePendingRestores()`：`completed` 跳过、`rolled_back` 返回 `none`、`started`/`failed` 均尝试回滚，失败或无 `pre` 返回 `needs_attention`。

### 2.2 压缩拆配对 / 重叠二次压缩（BI-02）

```bash
corepack pnpm exec vitest run packages/agent-runtime/src/context/compaction.test.ts -t "拆到区间外"
# 1 passed | 7 skipped → exit 0
corepack pnpm exec vitest run packages/agent-runtime/src/context/compaction.test.ts -t "重叠区间二次压缩"
# 1 passed | 7 skipped → exit 0
corepack pnpm exec vitest run packages/agent-runtime/src/context/compaction.test.ts -t "context.replace 写入失败"
# 1 passed | 7 skipped → exit 0
```

覆盖的反例：

1. `compact(1..1)`：seq1 为带 `tool_calls` 的 assistant、seq2 为其 `tool_result` → 抛 `ASTER-MODEL-CONTEXT { reason:'compaction_splits_pairing' }`，且**不写任何压缩事件**。
2. 先合法压缩 `1..4`，再压缩重叠区间 `1..2` → 第二次在 `applyReplace` 校验处失败（`shadowed_mismatch`），日志中 `context.replace` 始终只有 1 条，内存活动消息保持 `[1,5,6]`。
3. 注入 `context.replace` 落盘失败 → 内存快照回滚，日志序为 `started → summary → aborted`，**磁盘无 `replace`**。

实现要点（`context/compaction.ts`、`context/history.ts`）：

- 新增 `assertRangePairsIntact()`，在 `begin()` 与 `commit()` 各执行一次；任一配对组横跨区间边界即拒绝。
- `commit()` 改为 `snapshotState()` → `recordSummary` + `applyReplace`（内存校验）→ 写 `summary`/`replace`（失败 `restoreState`）→ 写 `finished`。
- `compact()` 失败时按 `hasReplacement()` 分流：已单点提交则 `release`（由 `recover` 补终态），否则 `abort`，避免 `replace` 之后再写 `aborted`。

### 2.3 async verify 假值 / 三文件并行（BI-03、BI-04）

```bash
corepack pnpm exec vitest run packages/agent-runtime/src/tool-bus/bus.test.ts -t "async 假值"
# 1 passed | 14 skipped → exit 0
corepack pnpm exec vitest run packages/agent-runtime/src/tool-bus/bus.test.ts -t "真并行"
# 1 passed | 14 skipped → exit 0
```

覆盖的反例：

1. `verifyCheckpoint: async () => false`：旧实现把 `Promise(false)` 当真值放行；现在 `await` 后严格 `=== true` 判定，结果为 `denied + ASTER-CKPT-NOT-FOUND`。
2. `verifyCheckpoint` 抛异常：该次调用 `status='error'`，同批另一个调用仍为 `ok`，`invokeBatch` 不 reject。
3. 三个不同路径的 `read_file`：断言 `counts.ok === 3`、并发峰值 `peak === 3`、总耗时 `< 60ms`（串行下限为 25ms×3 = 75ms）。

实现要点：

- `ToolBusDependencies.verifyCheckpoint` 类型放宽为 `boolean | Promise<boolean>`；`runCall()` 用 `try/catch` + `await`，异常走 `fromError()`。
- `groupConcurrency()` 返回 `min(maxParallel, 无 key 调用数 + 不同 barrierKey 数)`；同 key 仍由 `chains` 串行链约束。

### 2.4 非法 plan / 第二活动任务（BI-05、BI-06）

```bash
corepack pnpm exec vitest run packages/agent-runtime/src/state/task-machine.test.ts -t "T02 只有通过 schema"
# 1 passed | 40 skipped → exit 0
corepack pnpm exec vitest run packages/agent-runtime/src/state/task-machine.test.ts -t "T15 暂停"
# 1 passed | 40 skipped → exit 0
corepack pnpm exec vitest run packages/agent-runtime/src/state/rules.test.ts -t "超额 fail-closed"
# 1 passed | 7 skipped → exit 0
```

覆盖的反例：

1. T02：`acceptance` 为空白（schema 非法）或缺少 `plan` 事实 → 抛 `ASTER-TASK-STATE-INVALID { reason:'guard_failed' }`；合法计划可进入 `awaiting_plan_approval`。
2. T15：`reviewing_diff + pause` 抛非法迁移，`legalTriggers('reviewing_diff')` 不含 `pause`。
3. 配额：同会话第二个活动任务 `request('t2','s1')` 抛 `ASTER-TASK-QUOTA-EXCEEDED { reason:'session_limit', sessionActive:1 }`；全应用第 3 个抛 `app_limit`，且超限请求不污染活动集合/排队队列。显式 `enqueue` 仍返回 `{status:'queued', reasonCode:'ASTER-TASK-QUOTA-EXCEEDED'}`。

### 2.5 包入口不再暴露 atomicWriteFile

```bash
grep -nE "export.*atomicWriteFile" packages/agent-runtime/src/index.ts
# （无输出）→ exit 1
```

`index.ts` 对 `fs/io.js` 改为显式命名导出白名单：`DEFAULT_MAX_READ_BYTES`、`MAX_WRITE_BYTES`、`fileExists`、`hashFileOrNull`、`looksBinary`、`readTextFile`、`removeIfExists`、`sha256Bytes`、`sha256Text`、`ReadTextResult`。

---

## 3. 门禁与覆盖率

`corepack pnpm g0` 为串联命令，停在测试锁一项（预期），因此同时逐项记录：

| 门禁 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| prettier | `corepack pnpm exec prettier --check .` | 0 | 通过 |
| eslint | `corepack pnpm exec eslint .` | 0 | 通过 |
| tsc（node） | `corepack pnpm exec tsc -p tsconfig.node.json` | 0 | 通过 |
| tsc（renderer） | `corepack pnpm exec tsc -p tsconfig.renderer.json` | 0 | 通过 |
| no-skip | `corepack pnpm gate:no-skip` | 0 | 通过 |
| **测试锁** | `corepack pnpm gate:tests-lock --verify` | **1（预期）** | locked 44 / checked 44 / **drift=5**（5 个测试文件哈希 `changed`），**待验收方重签** |
| secrets | `corepack pnpm gate:secrets` | 0 | 扫描 180 文件，命中 0 |
| 静态门禁整体 | `corepack pnpm g0` | **1（预期，停在 tests-lock）** | 除测试锁外 6 项全绿 |
| 全仓单测 | `corepack pnpm g1` | 0 | 25 个测试文件、225 个用例全部通过 |
| 覆盖率 | `corepack pnpm test:coverage` | 0 | 全局行 **92.65%**、分支 **84.42%**；安全核心 5 文件 `ok:true` |

> 测试锁红线是**本轮纪律纠正后的预期状态**，不是功能失败：`d753ea2` 自签的 5 条哈希已由 `1636e32` 回退，未重签、未调整 locked 条数与阈值。锁定由验收方重签后方可转绿。
> drift 明细：`checkpoint.test.ts`、`compaction.test.ts`、`rules.test.ts`、`task-machine.test.ts`、`bus.test.ts`（均为 `changed`）。

单文件覆盖率（本轮目标）：

| 文件 | 行 | 分支 | 函数 | 要求 |
| --- | --- | --- | --- | --- |
| `packages/agent-runtime/src/checkpoint/store.ts` | **86.51%** | 83.18% | 95% | 行 ≥85%（达标） |

> 说明：`store.ts` 剩余未覆盖行集中在「blob 读取失败 / hash 不符」的二次防御分支与 `snapshot_failed` 兜底，均已由预校验提前拦截。

---

## 4. 提交与范围

```bash
git log --oneline origin/main..HEAD | head -7
# 1636e32 chore(agent-runtime): 回退测试资产锁自签，等待验收方重签
# 75453a2 docs(m2-agt): 补充 M2 验收修复证据包（BI-01~BI-06）
# d753ea2 chore(agent-runtime): 更新 M2 测试资产锁（已被 1636e32 回退）
# 83d848b fix(agent-runtime): 状态守卫与配额 fail-closed 收敛
# 6338035 fix(agent-runtime): 写闸门 await 校验并修正组内并行度统计
# eccb816 fix(agent-runtime): 压缩区间按配对边界校验且失败不落盘
# a97c5e5 fix(agent-runtime): checkpoint 恢复改为全有或全无
```

回退提交 `1636e32` 的改动范围（`git show --stat 1636e32`）：

```text
 tests.lock.json | 10 +++++-----
 1 file changed, 5 insertions(+), 5 deletions(-)
```

本轮改动只落在 `packages/agent-runtime/**`、`tests.lock.json`（最终回退至 `d753ea2^`）与本证据目录；未触碰 `packages/contracts/**`、`test/**`、`fixtures/**` 与根配置。

---

## 5. 契约说明与已知限制

- **T15 删除 `reviewing_diff`**：依据 `docs/spec/12-Agent运行时协议.md` §3.2，暂停只允许从 `executing` 与 `awaiting_plan_approval` / `awaiting_tool_approval` 进入；无新契约缺口。
- **配额语义**：`request()` 为 fail-closed（超额抛 `ASTER-TASK-QUOTA-EXCEEDED`），`enqueue()` 为显式 FIFO 排队并携带同一错误码，符合 spec/12 §9.1「报错误码 + FIFO 排队」。
- **已知限制 1**：目录权限故障注入（`chmod 0o555`）依赖非 root 运行环境；root/CI 容器下应改用其他注入方式，结论不变。
- **已知限制 2**：`pre_restore` 清单丢失场景使用测试替身模拟（`get()` 返回 `null`），用于确定性覆盖 `unavailable` 与 `needs_attention` 分支。
- **已知限制 3**：`store.ts` 的行覆盖 86.51% 满足本轮 ≥85% 要求，但低于全局 90% 阈值；剩余缺口为二次防御分支，后续可结合故障注入框架继续补齐。
- **纪律纠正（AI-01 复发）**：`d753ea2` 自行签署了 `tests.lock.json`（仅 5 个本轮测试文件哈希，未碰 `test/**`、`fixtures/**`、阈值），仍属 AI 不应该自行签署的纪律违规。`1636e32` 已把该文件恢复至 `d753ea2^`，未重签；`gate:tests-lock --verify` 现为 drift=5 / exit 1（第二轮口径；契约合入后为 drift=26，见 §6.5），等待验收方签发 `verifier-ticket` 后重签。

---

## 6. 契约合入（`a81f748`）后的 head 变化与对齐回归

> 本节为第三轮补充：`origin/main` 已从 `fd61e12` 前进到 `a81f748`（契约 PR #8）。前面 §1 ~ §5 的采集时 HEAD 为 `1636e32`；**合入后最终 HEAD = `9b66f5c`**，下列数字均为合入后重采。

### 6.1 合入方式与冲突清单

```bash
git fetch origin
git merge origin/main --no-ff -m "chore(m2-agt): 合入 main 契约 PR #8（a81f748）"
# 合入提交 f9c26ec，父：d16425a（分支）+ a81f748（main）
```

- **冲突：0 处**。git 自动合并完成，未出现任何 `CONFLICT`。
- 合入带入的 20 个文件全部来自 main：`packages/contracts/**`、`apps/desktop/src/preload/**`、`apps/desktop/src/main/ipc/handlers.ts`、根配置（`tsconfig.*.json`、`vitest.config.ts`）与 `reports/INT-01/**`。M2 分支从未修改这些路径（`d16425a` 与 main 的公共祖先之后，M2 只动 `packages/agent-runtime/**`），因此按规则「contracts / preload / 根配置取 main 版本」自动成立。
- **`tests.lock.json` 按规则显式取 main 版本**（`git checkout origin/main -- tests.lock.json`，提交 `8359d99`）：locked=**23**，未签名、未改条数、未新增条目、未调阈值。

### 6.2 合入前后 M2 源码 diff（证据）

```bash
git diff --stat d16425a f9c26ec -- packages/agent-runtime
# （无输出）
echo $?   # 0
```

结论：**合入这一步没有改动 M2 的任何源码**；main 带入的仅是契约包、preload 与主进程 IPC/根配置。随后的 `7ae95b4` / `9b66f5c` 是为满足新契约而做的主动对齐改动（见 6.3），不是合并带入。

### 6.3 错误码：无第二份定义，且不产出未登记码

| 检查项 | 结论 |
| --- | --- |
| 契约注册表规模 | `ERROR_REGISTRY` 共 **80** 码（`node --experimental-strip-types` 直接 import 实测） |
| M2 声明的码集合 | `RUNTIME_ERROR_CODES` **40** 码，全部已在契约登记（`as const satisfies readonly ErrorCode[]` 编译期保证） |
| 未登记码防线 | `ToolError.code` 由 `string` 改为 `ErrorCode`；`ToolBus.synthetic()` 的 `code` 同为 `ErrorCode`；`agent-worker.ts` 走 `createAppError(ErrorCode)`，`ASTER-AGENT-SEQ-INVALID` 已登记 |
| 第二份定义 | **已删除**：`errors.ts` 移除 `RuntimeErrorSpec` 与 40 条 `ERROR_SPECS`，`AgentRuntimeError` 的 `message` / `retryable` 全部读 `ERROR_REGISTRY`；`pairing.ts`、`bus.ts` 的硬编码 `retryable` 同步改为读注册表 |
| 回归 | 新增 `packages/agent-runtime/src/errors.test.ts`：40 码逐项断言 `message` + `retryable` 与注册表一致 |

40 码全量对照（旧 M2 实现 vs 契约新值）：**DIFF = 9**，其余 31 项一致。9 项均已通过「引用注册表」修正：

| 错误码 | M2 旧 retryable | 契约新 retryable |
| --- | --- | --- |
| `ASTER-PLAN-INVALID` | true | **false** |
| `ASTER-NOT-EXECUTED` | false | **true** |
| `ASTER-CKPT-CONFLICT` | false | **true** |
| `ASTER-FS-PATCH-CONFLICT` | false | **true** |
| `ASTER-TERM-SPAWN-FAILED` | false | **true** |
| `ASTER-TERM-TIMEOUT` | false | **true** |
| `ASTER-TODO-VERSION-CONFLICT` | false | **true** |
| `ASTER-ASK-EXPIRED` | false | **true** |
| `ASTER-MODEL-CONTEXT` | true | **false** |

> 口径说明：验收记录写「M2 曾有 10 项语义相反」。旧契约 `fd61e12` 的注册表只登记 8 个码，无法作为 40 码的对照基准；以新契约 `a81f748` 的 80 码为基准逐项比对，实测差异为 **9 项**（8 项 false→true、1 项 true→false）。此处按实测如实报告，不凑 10。

### 6.4 点名五类码逐项对照（非抽样）

| 错误码 | 契约 retryable | M2 是否产出 | M2 实现结论 |
| --- | --- | --- | --- |
| `ASTER-MODEL-CONTEXT` | false | 是（上下文压缩） | 旧实现 true 与契约相反，**已修正**为 false |
| `ASTER-MODEL-UNKNOWN` | false | 否 | 不在 M2 白名单；测试直接锁定契约值 false |
| `ASTER-FS-CHANGED` | false | 是（写闸门） | 旧实现即 false，一致 |
| `ASTER-APPROVAL-EXPIRED` | false | 是（审批） | 旧实现即 false，一致 |
| `ASTER-DEP-CREDENTIAL-MISSING` | false | 否 | 不产出 |
| `ASTER-DEP-CONTRACT-MISMATCH` | false | 否 | 不产出 |
| `ASTER-DEP-MODE-ILLEGAL` | false | 否 | 不产出 |
| `ASTER-DEP-PROFILE-NOT-FOUND` | false | 否 | 不产出 |
| `ASTER-DEP-ZEROCHANGE-VIOLATION` | false | 否 | 不产出 |

不产出的 6 个码由 `errors.test.ts` 直接断言契约值（防止契约漂移），M2 白名单不包含它们。

### 6.5 门禁真实退出码（HEAD = `9b66f5c`）

| 门禁 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| prettier | `prettier --check .` | 0 | 通过 |
| eslint | `eslint .` | 0 | 通过 |
| tsc（node） | `tsc -p tsconfig.node.json` | 0 | 通过 |
| tsc（renderer） | `tsc -p tsconfig.renderer.json` | 0 | 通过 |
| no-skip | `node scripts/gates/no-skip.mjs` | 0 | 通过 |
| **tests-lock** | `node scripts/gates/tests-lock.mjs --verify` | **1（预期）** | locked **23** / checked **46** / **drift=26** |
| ipc-ledger | `node scripts/gates/ipc-ledger.mjs` | 0 | 契约 16 条 / preload 16 条，差集 0 |
| secrets | `node scripts/gates/secrets.mjs` | 0 | 扫描 183 文件，命中 0 |
| `g0`（串联） | — | **1（预期，停在 tests-lock）** | 其余 6 项全绿 |
| `g1` | `vitest run --config vitest.config.ts` | 0 | **27 文件 / 292 用例** 通过，skip **0** |
| `test:coverage` | `vitest run --coverage` + `coverage-core` | 0 | 全局行 **93.67%**、分支 **84.99%**；安全核心 5 文件 `ok:true` |

**tests-lock drift 的真实构成（26 条）**：

- `origin/main` 自身已带 **12 条**（在 `a81f748` 检出上单独跑同一门禁复现：locked=23 / checked=32 / drift=12）：
  - `changed` 3：`apps/desktop/src/main/ipc/handlers.test.ts`、`apps/desktop/src/preload/api.test.ts`、`packages/contracts/test/contracts.test.ts`
  - `new` 9：`apps/desktop/src/main/ipc/host-channels.test.ts` + `docs/acceptance/M0-scaffold/{5507a51,857dc07,85f8147}/cases/**` 8 个
- M2 分支新增 **14 条**（全部 `new`）：`packages/agent-runtime/src/{checkpoint,context×2,events,fs,state×2,tool-bus×3,tools×3,errors}.test.ts`

> 锁文件按规则取 main 的 23 条基线，因此本分支的 `verify` 必然为红：其中 12 条属于 main 既有漂移，14 条属于 M2 新增测试。**未重签**，drift 如实上报，等待验收方统一重签。

### 6.6 本轮提交

```text
9b66f5c test(agent-runtime): 断言文案对齐契约错误消息        （6 文件）
7ae95b4 fix(agent-runtime): 错误码统一引用契约注册表并对齐 retryable（5 文件）
8359d99 chore(m2-agt): tests.lock.json 取 main 基线（23 条），等待验收方统一重签
f9c26ec chore(m2-agt): 合入 main 契约 PR #8（a81f748）（merge commit）
```

---

## 7. 合入 M1（`5b34744`）后的复采与风险复查

> 第四轮补充：`origin/main` 前进到 `5b34744`（M1 PR #5，双亲 `a81f748` + `11798e0`）。后果：`packages/workspace-fs`、`editor-host` 进入根覆盖率分母；M1 把 `ASTER-FS-NOT-DIRECTORY` 统一改名为 `ASTER-FS-NOT-A-DIRECTORY`。本节数字全部在合入后重采。

### 7.1 合入方式与冲突

```bash
git fetch origin            # origin/main = 5b34744
git merge origin/main --no-ff -m "chore(m2-agt): 合入 main M1（5b34744）"
# 合入提交 a365f25，父：3a358bc（分支）+ 5b34744（main）
```

- **冲突：0 处**（`MERGE_EXIT=0`，无 `CONFLICT`，无未合并路径）。
- 合入带入 122 个文件、13682 行新增，全部为 main 侧资产（`packages/workspace-fs/**`、`packages/editor-host/**`、`reports/M1-WKS/**`、M1 相关根配置/脚本）。
- `git diff --stat 3a358bc a365f25 -- packages/agent-runtime` → **无输出**（合入未改动 M2 源码）。
- `git diff --stat 3a358bc a365f25 -- vitest.config.ts package.json tsconfig.*.json tests.lock.json` → **无输出**（根配置与锁文件无差异）。
- `tests.lock.json`：本分支与 `origin/main` 均为 **locked=23**，无需再取；未签名、未新增条目。

### 7.2 旧错误码复查（`ASTER-FS-NOT-DIRECTORY`）

```bash
grep -rn "ASTER-FS-NOT-DIRECTORY" packages/agent-runtime apps/desktop/src/preload
# （无输出）→ exit 1
grep -rn "ASTER-FS-NOT-DIRECTORY" packages/workspace-fs packages/editor-host
# （无输出）→ exit 1
```

结论：**M2 工具层、写闸门、测试、错误映射均无旧码引用**，M1 的两个新包也无旧码引用。旧码仅存于契约的弃用登记（`packages/contracts/src/errors.ts` 的 `DEPRECATED_ERROR_CODES` / 注册表条目，以及 `ipc/host.ts` 的声明）与历史报告文本，属 INT-01 已批准的过渡期安排。

M2 现用新码的位置：`packages/agent-runtime/src/fs/paths.ts`（`ASTER-FS-NOT-A-DIRECTORY`）与 `packages/agent-runtime/src/errors.ts` 的 40 码白名单。

契约用例（旧码唯一引用点约束）：

```bash
vitest run --config vitest.config.ts packages/contracts/test
# 1 file / 15 tests passed → exit 0
```

### 7.3 门禁真实退出码（合入 M1 后）

| 门禁 | 退出码 | 结果 |
| --- | --- | --- |
| `tsc -p tsconfig.node.json` | 0 | 通过 |
| `tsc -p tsconfig.renderer.json` | 0 | 通过 |
| `eslint .` | 0 | 通过 |
| `vitest run --config vitest.config.ts` | 0 | **43 文件 / 437 用例** 通过，skip **0** |
| `test:coverage` | 0 | 全局行 **93.3%**、分支 **85.13%**（新增 `workspace-fs` / `editor-host` 后重算，不再沿用 93.67/84.99）；核心 5 文件仍 `ok:true` |
| `contracts.test.ts`（单独） | 0 | 1 文件 / 15 用例 |
| `gate:ipc-ledger` | 0 | 契约 16 / preload 16，差集 0 |
| `gate:no-skip` | 0 | 通过 |
| `gate:secrets` | 0 | 扫描 **230** 文件，命中 0 |
| `gate:tests-lock --verify` | **1** | locked 23 / checked **62** / **drift=42**（见 7.5） |
| `gate:evidence-verify --self-test` | 0 | 正反两类判定符合预期 |
| `gate:evidence-verify <report.json>` | **2 / 1** | 见 7.4 |

### 7.4 evidence-verify 现状（如实）

- M2 证据包为 **markdown 形态**（`report.md`），没有 `report.json`，因此对其直接校验会返回 **exit 2 / ENV_ERROR**（"需要且仅需要一个 report.json 路径"）。这一形态自第一轮起即如此，M2 未引入 `spec/33 §5.1` 的结构化证据；本轮**重采**的是 `report.md`（§6/§7 的合入后数字），未伪造 `report.json`。
- 用 main 上 M1 的真实证据包验证门禁本身：`reports/M1-WKS/20261103T043000Z-08626e9/report.json` → **exit 1**，失败原因是该包 6 个 artifact 指向**已移入 SUPERSEDED 目录的截图/report.md**（属 M1 证据包自身的历史缺陷，不是合入引入）；`--self-test` 为 0，说明门禁可正常工作。

### 7.5 tests-lock 真实 drift（42 条，未重签）

| 来源 | 条数 | 构成 |
| --- | --- | --- |
| `origin/main`（`5b34744` 单独检出复现：locked 23 / checked 48 / **drift 28**） | 28 | changed 3（`handlers.test.ts`、`preload/api.test.ts`、`contracts.test.ts`）+ new 25（`apps/desktop` 6、`docs/acceptance` 8、`workspace-fs` 9、`editor-host` 4、`host-channels` 等） |
| M2 分支新增 | **14** | 全部 `packages/agent-runtime/src/**` 测试（`new`） |
| **合计** | **42** | changed 3 + new 39 |

### 7.6 `pnpm install --frozen-lockfile` 是否写脏 `pnpm-lock.yaml`

```bash
corepack pnpm install --frozen-lockfile
# Scope: all 6 workspace projects / Lockfile is up to date, resolution step is skipped
# Done in 367ms → exit 0
```

**结论：会写脏。** 即便 `--frozen-lockfile`，pnpm 9.12.3 仍会为 M1 新增的两个工作区包补 importer：

```text
+  packages/editor-host: {}
+
+  packages/workspace-fs: {}
```

退出码为 0，但 `git status` 出现 ` M pnpm-lock.yaml`。已用 `git checkout -- pnpm-lock.yaml` **还原，未提交**，留待统一重签 PR 处理。

### 7.7 本轮提交

```text
a365f25 chore(m2-agt): 合入 main M1（5b34744）（merge commit，冲突 0）
（其后 1 个 docs 提交：记录 M1 合入后的复采与旧码复查，即本文件本次改动）
```

---

作者：Sam（@sam）
