# M2「Agent 运行时与工具总线」返工复审结论（R2）

- 验收对象：PR #7 / 分支 `feat/m2-agent-runtime` / HEAD `75453a2`
- 上一轮被验提交：`aa19aec`（结论 PENDING-FIX，6 BI + 4 AI）
- 本轮返工区间：`aa19aec..75453a2`（4 个 fix 提交 + 1 个锁提交 + 1 个证据提交）
- 基线：`fd61e12fa158b3ca0bfef664bd552fde4964a441`
- 验收方工作树：`/tmp/m2-accept-r2`（`git worktree add --detach ... 75453a2`）
- 环境：macOS / Node v22.23.2 / pnpm 11.1.1 / Vitest 2.1.9
- 纪律：验收方未修改实现、未提交、未推送、未合并；收尾 `git status --short` 0 行

## 0. 结论

**GREEN**（R3，纪律项已由验收方独立重签闭合）。

功能层：BI-01~BI-06 六个阻断项**全部通过独立复现**，写路径绕过与门禁数字也可复算，无行为契约违反。

纪律层：实现方已于 `1636e32` 回退 `d753ea2` 的锁自签，`d16425a` 修正证据包，`d16425a` 上 `gate:tests-lock --verify` 为 **exit 1 / drift=5**（明细正好是 5 个测试文件）。验收方随后按 `spec/33` §6.2.3 在独立分支 `test/M2-AGT-acceptance` 重签（commit `d52a84b`，ticket `M2-AGT-RESIGN-20261103T051500Z`），`verify` 回 **exit 0 / locked 44 / drift 0**，`g0` **exit 0**。AI-01 复发已闭合。

> 事实澄清：实现方 `d753ea2` **没有**收编任何 M0 用例、没有删除既有哈希、没有放宽任何断言；验收方独立重算出的 5 个新哈希与 `d753ea2` 写入值**逐字节一致**，证明实现方未伪造哈希。其违规仅为“实现方自签”这一流程动作，已由独立重签纠正。

## 1. 门禁自跑（退出码与数字）

| # | 命令 | 退出码 | 本轮实测 | 实现方声称 | 差异 |
| --- | --- | --- | --- | --- | --- |
| 1 | `corepack pnpm g0` | **0** | prettier / eslint / tsc(node+renderer) / no-skip(169 文件 0 命中) / tests-lock(44/44 drift 0) / secrets(180 文件 0 命中) 全过 | 0 | 无 |
| 2 | `corepack pnpm g1` | **0** | **25 文件 / 225 用例** | 225 | 无 |
| 3 | `corepack pnpm test:coverage` | **0** | 行 **92.65%** / 分支 **84.42%** | 92.65 / 84.42 | 无 |
| 4 | `packages/agent-runtime/src/checkpoint/store.ts` | — | 行 **86.51%** / 分支 83.18% / 函数 95% | 86.51 | 无 |
| 5 | 验收探针（16 用例，见 §2~§6） | **0** | **16/16 通过** | — | — |
| 6 | `git show 83d848b:tests.lock.json` 后跑 verify | **1** | `locked=44 checked=44 drift=5` | 声称锁无漂移 | **d753ea2 自签致绿** |
| 7 | 同命令在 `75453a2` | **0** | `locked=44 checked=44 drift=0` | 0 | 无 |

`store.ts` 覆盖率从上一轮 74.06% → 86.51%，**随 BI-01 修复到位**，剩余未覆盖集中在 `failed/rolled_back` 之外的异常分支。

## 2. BI-01 checkpoint 恢复全有或全无 — 通过

自建双文件 checkpoint + 真实文件系统，三个场景：

| 场景 | 构造 | 实测 |
| --- | --- | --- |
| 删第二个 blob | `create(a,b)` 后改两文件、删 `files[1].sha256` blob | 抛 `ASTER-CKPT-CORRUPT` / `details.reason=blob_missing`；`a.txt=A2`、`b.txt=B2` **零写入**；`restores/` 目录**零新增日志** |
| 预校验通过但写一半不可写 | 第二文件目录 `chmod 0o555` | 抛 `ASTER-CKPT-ROLLBACK-FAILED` / `reason=restore_failed_rolled_back`；`a.txt=A2`、`b.txt=B2`；journal `status=rolled_back`；目录恢复后再次 `restore()` **成功**（未被阻断） |
| 写一半失败且回滚也失败 | 首文件落盘后把两目录同时转只读（实例方法注入故障点 + 真实权限失败） | 抛 `reason=restore_unavailable`；journal `status=failed, unavailable=true`；再 `restore()` 抛 `reason=restore_blocked`；`reconcilePendingRestores()` 返回 `action=rolled_back`，文件回到 `A2/B2`，journal 转 `rolled_back, unavailable=false`；修复后 `restore()` 正常 resolve |

结论：`prevalidate` 在 `create(pre_restore)` 之前，缺 blob 时**零写入零日志**；失败路径要么 `pre_restore` 回滚成功，要么 `failed+unavailable` 并对账可重试。`failed` **确实进入对账**并能被修复。

> 与实现方自测差异：其“回滚无法开始”用例用测试替身让 `get(pre)` 返回 `null`，未覆盖真实磁盘不可写。本轮用真实 `chmod` + 真实 EACCES 覆盖了该路径。

## 3. BI-02 压缩事务 — 通过

| 场景 | 实测 |
| --- | --- |
| `compact(1..1)` 落在 tool pair 中间 | `begin` 抛 `ASTER-MODEL-CONTEXT` / `reason=compaction_splits_pairing`；`compact` 同样拒绝；journal **0 事件**；history 仍 6 条 |
| 重叠区间二次压缩失败 | 先 `1..4` 成功 → **1 个** `context.replace`；再 `1..2` 抛 `shadowed_mismatch`；落盘仍 **1 个** replace；active `[1,5,6]` |
| begin 通过、commit 校验失败 | `begin(1..4)` 通过；注入无落盘的单点遮蔽 `1..2`；`commit` 抛 `shadowed_mismatch`；**0 个新 replace**；active `[1,3,4,5,6]` 不变 |

说明：`compact(1..1)` 的非法形态是“拆散工具配对”；纯单条普通消息压缩未被 `spec/12` §8.4/§8.5 禁止，不作为缺陷。落盘 replace 计数在本轮所有失败路径均为 0 或 1，无半状态、无孤儿 replace（`summary` 保留用于诊断符合 §8.5 恢复规则 2）。

## 4. BI-03 async verify 假值与异常 — 通过

分别注入 `Promise.resolve(false)`、`async () => false`、`async () => { throw }` 三种 `verifyCheckpoint`：

- `requiresCheckpoint` 的 `apply_patch` 调用**放行数 0**（`status !== 'ok'`）。
- `invokeBatch` **不 reject**，正常返回。
- 一批 3 个调用结果按 `call_0 / call_1 / call_2` 顺序齐全，`call_0`、`call_2` 的 `ok` 已结算结果**未丢失**；journal `tool.result` 3 条。
- 异常只把该次调用转为失败结果，不再拖垮整批。

## 5. BI-04 真并行与同键串行 — 通过

单次工具 30ms：

- 三文件不同 key：**32.1ms**（远小于 3×30=90ms），真并行。
- 同键两文件：**64.6ms**（≈2×30ms），真串行。
- `groupConcurrency` 已按“无键调用数 + 不同键数”计并发度；`read_file/list_dir/propose_patch` 不同文件不再被压成并发 1。

## 6. BI-05 / BI-06 与写路径 — 通过

**BI-05**

- T02 传 `steps: []` 的结构合法计划 → 抛 `ASTER-TASK-STATE-INVALID` / `reason=guard_failed` / `guard=plan_schema_valid`；守卫已实际调用 `validatePlan`。
- `reviewing_diff + pause` → 抛 `reason=illegal_transition`；`T15.from = [executing, awaiting_plan_approval, awaiting_tool_approval]`；全实现 grep 未发现其他放行点。
- 循环依赖：M2 的 `PlanStep` **无依赖字段**（[types.ts](file:///tmp/m2-accept-r2/packages/agent-runtime/src/types.ts)），契约层面无法构造；不作为本轮缺陷，若后续引入依赖需补环检测。

**BI-06**

- 同会话第二活动任务 `request` 抛 `ASTER-TASK-QUOTA-EXCEEDED` / `reason=session_limit`；第三个会话超应用上限抛 `reason=app_limit`。
- `enqueue` 返回 `{status:'queued', position:1, reasonCode:'ASTER-TASK-QUOTA-EXCEEDED'}`，与契约一致。
- `release` 后 FIFO 补位队列任务。
- 错误码在 `errors.ts` 与 `packages/contracts` 一致；`quota.ts` 已有真实产生点。

**写路径不可绕过**

- 包入口已改为显式白名单，`'atomicWriteFile' in import('../index.js') === false`。
- 直调 `applyPatchTool.execute`（不经总线）四种情形全部拒绝且文件字节不变：无 `checkpointId` → `checkpoint_required`；伪造 → `checkpoint_not_covering`；他任务 checkpoint → `checkpoint_not_covering`；创建后文件已变的过期 checkpoint → `checkpoint_not_covering`。

## 7. 纪律项：`d753ea2` 锁自签 — AI-01 复发

`git show d753ea2 -- tests.lock.json`：**`+5/-5`**，`locked` 总数 44 不变。被改的 5 个条目全部是本轮修复同步修改的测试文件：

- `src/checkpoint/checkpoint.test.ts`
- `src/context/compaction.test.ts`
- `src/state/rules.test.ts`
- `src/state/task-machine.test.ts`
- `src/tool-bus/bus.test.ts`

核对：

1. **未收编 M0 用例**：无新增条目（44→44），无 `test/**`、`fixtures/**`、`perf/**`、`thresholds.yaml` 改动。
2. **未改动他人哈希**：其余 39 条哈希逐字未变。
3. **未放宽断言**：`git diff` 删除行仅限“被修正的错误行为断言”（旧 quota 用例断言 `status:'queued'`）与类型/import 调整；新增断言更严（T02 真跑 schema、T15 拒绝 `reviewing_diff`、quota fail-closed）。
4. **仍是实现方自签**：`83d848b`（`d753ea2` 父）上 `tests-lock --verify` 为 **退出 1 / drift=5**；`d753ea2` 后变 **退出 0 / drift=0**。提交者是实现方，报告未附 `verifier-ticket`，未写入 `report.json.testsLockWaivers[]`。

按 `spec/33` §6.2.2~§6.2.4：漂移必须由验收方独立重签并留 ticket；实现方修改锁 = `tests.lock.tampered` = RED。**判定为 AI-01 复发（形式违规，危害降级）**。功能修复本身不必再改，但“门禁全绿”这一交付表述在验收方重签前不成立。

**闭合状态（R3）**：实现方 `1636e32` 已回退自签，验收方独立重签见 §11。该纪律项不再阻塞。

## 8. 越界、短板与观察项

- 本轮 `aa19aec..75453a2` 共 **15 文件**：`packages/agent-runtime/**` 13、`reports/M2-AGT/**` 1、`tests.lock.json` 1。**无越界**。
- 工具仍 **8/26**：可接受的分批（`spec/13` 明确首批子集，其余不注册也不放行）。
- `tool-bus` / `checkpoint` / `context` 未拆独立包：可接受（根 `tsconfig`/vitest alias 禁改，M3 还债）。
- `checkpoint/store.ts` 覆盖率 86.51%：随 BI-01 修到位，可接受。
- 观察（不阻塞）：压缩 `transactionId` 采用 `cmp_${startedAt}_${counter}`，双引擎实例在同一毫秒会碰撞（我们的构造因此先触发 `summary_duplicated`）。生产单会话单实例风险低，建议 M3 加随机/会话维度。
- 观察（不阻塞）：`TaskQuotaGate` 尚无生产调用点（`agent-worker` 目前仅 `ping`），M2 交付的是模块；任务创建入口接入属 M3/集成方。

## 9. 阻塞项分流（已全部闭合）

**实现方修 — 已完成**

1. `1636e32` 撤销 `d753ea2` 对 `tests.lock.json` 的 5 条改动（保留全部 `src/**` 修复与测试改动）。
2. `d16425a` 修正证据包，标注锁待验收方重签。

**集成方 / 验收方修 — 已完成**

1. 验收方在独立分支 `test/M2-AGT-acceptance` 重签 5 个测试文件哈希，附 `verifier-ticket` 并写入 `report.json.testsLockWaivers[]`（见 §11）。
2. 重签后 `g0` 回到 `locked=44 checked=44 drift=0`，整体 **exit 0**。

## 10. 证据位置

- 验收探针：于 `/tmp/m2-accept-r2/packages/agent-runtime/src/__accept__/probe.test.ts` 临时创建，**16/16 通过后已删除**；工作树 `git status --short` 0 行。
- 探针日志：`/tmp/r2-probe.log`（含 `[BI-04] 三文件并行 elapsed=32.1ms`、`同键串行 elapsed=64.6ms`）。
- 门禁日志：`/tmp/r2-g0.log`、`/tmp/r2-g1.log`、`/tmp/r2-cov.log`。

## 11. 验收方独立重签记录（R3）

- 重签起点：`d16425a`（`origin/feat/m2-agent-runtime` head）
- 重签分支：`test/M2-AGT-acceptance`（隔离工作树 `/tmp/m2-resign`，符合 `spec/33` §6.2.3 命名）
- 重签 commit：`d52a84b`（已推送 `origin/test/M2-AGT-acceptance`；**未合并实现分支、未合并 PR #7、未推送实现分支**）
- verifier-ticket：`M2-AGT-RESIGN-20261103T051500Z`
- 正式入口：`node scripts/gates/tests-lock.mjs --update --ticket <ticket>`（等价 `corepack pnpm gate:tests-lock --update --ticket ...`）
- 阈值文件：`ops/gates/thresholds.yaml` 在仓库中**不存在**（脚本按 `existsSync` 跳过，不在锁内）；本轮未新增/修改任何阈值
- `lockSha256`：`874399c38b96a1f6c09ab7164cff3b9006aed2abaea093e57fbad8802590af8f`
- 独立性交叉核对：验收方重算出的 5 个新哈希与 `d753ea2` 写入值**逐字节一致**（`diff -q` 无差异），证明实现方未伪造哈希、未改测试内容

**重签前后**

| 阶段 | 命令 | 退出码 | locked / checked / drift |
| --- | --- | --- | --- |
| 重签前（`d16425a`） | `node scripts/gates/tests-lock.mjs --verify` | **1** | 44 / 44 / **5** |
| 重签后（`d52a84b`） | 同上 | **0** | 44 / 44 / **0** |
| 重签后整体门禁 | `corepack pnpm g0` | **0** | prettier/eslint/tsc×2/no-skip/tests-lock/secrets 全过 |

**testsLockWaivers[]（5 条，写入 `reports/M2-AGT/20261103T051500Z-tests-lock-resign/report.json`）**

| 文件 | 结论依据 |
| --- | --- |
| `src/checkpoint/checkpoint.test.ts` | 新增双文件零写入与 `failed/unavailable` 对账用例，未删除既有通过断言 |
| `src/context/compaction.test.ts` | 收紧区间配对与失败不落盘断言，未删除既有通过断言 |
| `src/state/rules.test.ts` | 删除行仅旧 quota `expect(gate.request('t2','s1').status).toBe('queued')` 错误断言，替换为 fail-closed 抛码断言 |
| `src/state/task-machine.test.ts` | T02 真跑 `validatePlan`、T15 拒绝 `reviewing_diff`，守卫收紧 |
| `src/tool-bus/bus.test.ts` | 新增 async verify 假值/异常与三文件并行用例，断言更强 |

**核对依据**：只改 `tests.lock.json` 的 5 条哈希（44→44，新增/删除条目 0）；未触碰 `test/**`、`fixtures/**`、`perf/**`、阈值；未改任何 `src/**` 或测试断言；删除行仅为上述旧 quota 错误断言。`git diff --stat` 仅 `tests.lock.json`（+5/-5）与新增票据 `report.json`（69 行）。

**自证清单（1~4 全部通过）**

1. 从 `d16425a` 建独立分支 `test/M2-AGT-acceptance`，隔离工作树操作，实现分支未动 —— ✅
2. 按 `tests-lock.mjs` 正式入口 `--update --ticket` 重签，票据与 `testsLockWaivers[]` 已落盘 —— ✅
3. `gate:tests-lock --verify` **exit 0 / 44 / drift 0**；`pnpm g0` **exit 0**；未调阈值、未减条数、未改 `src/**` 或断言 —— ✅
4. `git diff --stat` 仅锁文件与票据 —— ✅

验收：Sam（@sam）
