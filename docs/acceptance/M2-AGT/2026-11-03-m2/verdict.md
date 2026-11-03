# M2「Agent 运行时与工具总线」独立验收结论

- 验收对象：PR #7 / 分支 `feat/m2-agent-runtime`
- 基线：`fd61e12fa158b3ca0bfef664bd552fde4964a441`
- 被验提交：`aa19aec4aeaee3b4948cd9da82bdc59094243b4d`（代码提交 `ee51d49` + 证据提交）
- 验收方工作树：`/tmp/m2-accept`（`git worktree add --detach`，未修改实现、未提交、未推送、未合并；收尾时 `git status --short` 为 0 行）
- 环境：macOS 25.x / Node v22.23.2 / corepack pnpm / Vitest 2.1.9

## 0. 结论

**PENDING-FIX**。

实现方声称的 11 状态/24 迁移、`not_executed` 三场景闭合、`apply_patch` 双层 checkpoint 强制、119/210 用例与 92.13/83.92 覆盖率**均可复算复现**。但独立反例发现 **6 项阻断**，其中 2 项直接违反行为契约（checkpoint 回滚部分提交、压缩事务 C-01/C-05），不能判 GREEN。另有 4 项集成/流程待办。

> 另有 1 项事实纠正：**基线 `fd61e12` 并非 g0 全绿**。在基线工作树执行 `node scripts/gates/tests-lock.mjs --verify` 得到 `locked=23 checked=31 drift=8`，退出码 1（8 个 M0 验收用例此前未入锁）。报告第 5 行称基线为 green tag 不成立。

## 1. 必做项：自跑门禁与数字（退出码逐条）

| # | 命令 | 退出码 | 实测数字 | 实现方声称 | 差异 |
| --- | --- | --- | --- | --- | --- |
| 1 | `pnpm exec tsc -p tsconfig.node.json --noEmit` | 0 | 无错误 | 0 | 无 |
| 2 | `pnpm exec tsc -p tsconfig.renderer.json --noEmit` | 0 | 无错误 | 0 | 无 |
| 3 | `pnpm exec vitest run packages/agent-runtime/src` | 0 | **14 文件 / 119 用例** | 119 | 无 |
| 4 | `pnpm g0` | 0 | `locked=44 checked=44 drift=0` | 0 | 无 |
| 5 | `pnpm g1` | 0 | **25 文件 / 210 用例** | 210 | 无 |
| 6 | `pnpm test:coverage` | 0 | 行 **92.13%** / 分支 **83.92%** / 函数 93.46% / 语句 92.13% | 92.13 / 83.92 | 无 |
| 7 | `node scripts/gates/tests-lock.mjs --verify` | 0 | `locked=44 checked=44 drift=0` | 0 | 无 |
| 8 | 基线同命令（`/tmp/m2-base`） | **1** | `locked=23 checked=31 drift=8` | 声称基线 green | **基线漂移** |

### 1.1 变更规模口径

| 口径 | 提交数 | 文件数 | 行数 |
| --- | --- | --- | --- |
| 代码提交 `ee51d49` | 35 | 54 | +8029 / -2 |
| 分支 HEAD `aa19aec` | 36 | **56** | **+8383** |

实现方报告分别标注了“代码提交 35”与“证据包另起一提交”，未虚报；验收任务书里的“36 提交 / 54 文件 / +8029”是混合口径，需按上表理解。HEAD 相对代码提交多出 2 个 `reports/**` 文件（+354 行）。

### 1.2 越界与验收资产

`git diff --name-only fd61e12..HEAD` 分组：

- `packages/agent-runtime/**`：53 个文件（符合可写范围）
- `tests.lock.json`：1 个文件（**见 AI-01**）
- `reports/M2-AGT/**`：2 个文件

未触碰 `test/**`、`fixtures/**`、`perf/**`、`packages/contracts/**`、`apps/desktop/**`、根配置。`tests.lock.json` 为全量重算：`+22/-1`，仅新增 11 个 M2 测试文件与 8 个既有 M0 用例条目，**未删除或篡改任何既有哈希**。因此不构成“擅自改动测试资产”，但构成“实现方自签锁文件”的流程违规（见 AI-01）。

## 2. 状态机对抗（11 状态 / 24 迁移）

自构造反例，期望均抛 `ASTER-TASK-STATE-INVALID`：`completed + agent.start`、`completed + pause`、`completed + diff.applied_all`、`cancelled + cancel`、`cancelled + agent.start`、`paused + diff.applied_all`、`created + plan.ready`、`planning + agent.start`（重复 started）——**全部按规范抛错**（`details.reason=illegal_transition`）。

守卫分布（自打印 `T01..T24`）：`T05/T14/T18/T24` 为 `always`（与规范“无守卫”一致），其余 20 条均有守卫。但发现：

- **BI-05a**：`T02` 守卫名为 `plan_schema_valid`，实际只判断 `invalidPlanCount`（[task-machine.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/state/task-machine.ts#L127-L132)）。用 `validatePlan` 判定为非法（`steps: []`）的计划调用 `transition(planning, plan.ready, {})` **成功进入 `awaiting_plan_approval`**，未抛 `ASTER-PLAN-INVALID`。守卫名不副实，非法计划可进入审批与执行。
- **BI-05b**：`AWAITING_STATES` 把 `reviewing_diff` 归入 `awaiting_*`（[task-machine.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/state/task-machine.ts#L44-L51)），使 `T15` 允许 `reviewing_diff → paused`；规范 T15 只允许 `executing / awaiting_plan_approval / awaiting_tool_approval`。属越权放宽。
- **BI-06**：并发双活动任务（同会话第二个）不抛 `ASTER-TASK-QUOTA-EXCEEDED`，而是静默返回 `{status:'queued'}`；错误码只在枚举中存在，无任何产生点（[quota.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/state/quota.ts#L51-L64)）。违反 INV-09 与 §9.1 的可观测性要求。

## 3. 工具闭合与批次屏障

通过：abort 后未启动调用合成 `not_executed`（`ASTER-NOT-EXECUTED`）；取消单调用为 `cancelled` 且同批保留；零结果崩溃用 `completePairing(calls, [])` 全量合成 `not_executed`；结果顺序恒等于 `indexInBatch`（完成顺序 50/10/30ms 下仍为 c0,c1,c2）；`exclusive` 全局屏障前后时序正确（`read→term→read`）。

未通过：

- **BI-04（串行化退化）**：`groupConcurrency` 只统计 `barrierKey === null` 的调用（[scheduler.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/tool-bus/scheduler.ts#L122-L127)），而 `read_file`/`list_dir`/`propose_patch` 均被 `hasFileBarrier` 赋了 file key，导致**同一批内 3 个不同文件的读调用并发度=1**，实测 3×40ms 调用耗时 **126.3ms**（规范期望约 40–50ms）。所有 keyed 调用共用一个 size=1 的 limiter（[bus.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/tool-bus/bus.ts#L216-L237)），与 §5.7“相邻且无屏障的调用可并发、同键内屏障”相悖。
  实现方 `bus.test.ts:178` 标题“同文件…串行，不同文件可并行”**只断言了同文件不重叠**，从未断言不同文件并发——标题具有误导性。

## 4. 写路径不可绕过

通过（文件字节均保持不变）：

- 总线层：缺 `checkpointId`、伪造 ID、其他任务 ID、已删除 manifest 的 ID → 全部 `denied` + `ASTER-CKPT-NOT-FOUND`；有效 ID + 基线一致 → 允许写入（对照）。
- 工具层：直接调用 `applyPatchTool.execute` 且无 ID → 抛 `ASTER-CKPT-NOT-FOUND`，字节不变。

未通过：

- **BI-03（双层闸门可被接线击穿）**：`verifyCheckpoint` 声明为同步 `boolean`（[bus.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/tool-bus/bus.ts#L42)），而真实 `CheckpointStore.verify` 是 `async`。以 `(id, taskId) => Promise.resolve(false)` 接线时，`!Promise` 恒为 `false`，`requiresCheckpoint` 闸门**直接放行并执行了工具**。集成方按最自然方式接线即可让“总线层”失效（工具层仍会兜底，但契约声称的双层只剩一层）。
- **BI-03（异常击穿整批）**：`verifyCheckpoint` 抛一次 IO 异常（[bus.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/tool-bus/bus.ts#L302-L311) 未包裹 try/catch），`invokeBatch` 整体 reject，丢失全部已结算结果与 `tool.batch_settled`，违反“单调用失败不污染同批”。
- **AI-04（底层写函数导出）**：包入口 `export * from './fs/io.js'`（[index.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/index.ts#L21)），实测 `atomicWriteFile()` 可绕过总线与 checkpoint 直接改盘（探针将 `alpha` 直写为 `bypass`）。工具内部共用该函数本身合理，但对外导出形成旁路 API。

## 5. 崩溃一致性（kill -9 注入）

实现方证据不足：仅 1 次、固定 120ms，且子进程**复刻协议**而非导入实现（报告 §自证）。规范 G3 要求 `kill -9 ×7 阶段 ×20 次`。

验收方自建两套导入真实实现的注入：

| 注入面 | 次数 | 结果 |
| --- | --- | --- |
| `atomicWriteFile`（临时写→fsync→rename，延迟 20–135ms 覆盖各阶段） | 24 | **0 半写**（内容恒为 A/B/C 三版本之一，长度 200001）；读回+sha256 恢复中位 **0.247ms** |
| `CheckpointStore.create`（改文件→建 checkpoint 循环，延迟 20–115ms） | 20 | **0 失败**；1061 个 manifest 全部通过 `get()` 自校验；51 个 blob 文件名与 sha256 全等；临时残留 0；恢复中位 **2.9ms** |

补充：1MB 单文件 checkpoint `restore()` 5 次中位 **16.6ms**，哈希校验通过。

结论：原子写与 checkpoint 创建本身崩溃安全；**样本不足是证据问题（AI-02），不是实现缺陷**。

## 6. 压缩事务（spec/12 §8.5）

通过：`started+summary` 无 `replace` 崩溃 → `aborted(summary_not_applied)`，摘要不生效、无 `context.replace`；`replace` 后未 `finished` → 补 `finished` 且区间不重复；摘要损坏 → `aborted(summary_corrupt)`。

未通过（**BI-02**）：

- **C-01**：区间拆散 `tool_calls`/`tool_result`（seq1 为 assistant+callId `c1`，seq2 为 tool 结果，仅压缩 `1..1`）**被成功提交**，未拒绝。`begin` 只校验区间非空（[compaction.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/context/compaction.ts#L99-L114)），未做配对完整性校验。
- **C-05**：`commit` 先写 `context.replace` 再 `history.applyReplace`（[compaction.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/context/compaction.ts#L160-L195)）。第二次压缩重叠区间（先 `1..4` 再 `1..2`）时 `applyReplace` 抛错，但日志中已落下第 2 个 `context.replace`，随后又写 `compaction_aborted` —— “失败先落盘、再中止”，正是 C-05 要防止的半压缩状态。

## 7. 事件 seq

通过：per-task `1,2,3` 单调；task B 从 1 独立计数；新 `EventJournal` 续写 task A 得到 4 且 `assertContiguous` 通过；第二写者以相同 seq 写入 SQLite sink → `ASTER-INTERNAL / event_insert_failed`，原记录不被覆盖（模拟 UNIQUE 约束）。

## 8. 回滚失败无部分提交（PBC-AGT-06）

**BI-01**。checkpoint 含 `a.txt`、`b.txt`；创建后两文件改为 v2；删除 `b.txt` 的 blob；`restore()`：

- 抛 `ASTER-CKPT-ROLLBACK-FAILED`（符合预期），
- 但 `a.txt` 已被还原为 **v1**，`b.txt` 仍为 v2 —— **部分提交**。
- 根因：`applyManifest` 逐文件写入（[store.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/checkpoint/store.ts#L262-L287)），失败后只写 `failed` 日志（[store.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/checkpoint/store.ts#L189-L203)），且 `reconcilePendingRestores` 只处理 `started`（[store.ts](file:///Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/checkpoint/store.ts#L212-L216)），不处理 `failed`，不会用 `pre_restore` 快照自动全量回滚。

这直接违反 PBC-AGT-06 与 §4.3“失败 → 全量回滚（不部分提交）”，是本轮最高优先级数据完整性缺陷。

## 9. 阻断项（按修复责任分）

### 9.1 实现方修（合并前必须清零）

| ID | 级别 | 问题 | 最低修复要求 |
| --- | --- | --- | --- |
| BI-01 | 高（数据完整性） | restore 失败部分提交，PBC-AGT-06 | 先校验全部 blob 与 manifest，再做 staging 替换；任一步失败时用 `pre_restore` 反向恢复已写文件，或整体拒绝写；`failed` 也对账 |
| BI-02 | 高（协议 C-01/C-05） | 压缩可拆散配对；失败先写 replace | `begin/commit` 校验区间配对完整；先内存 `applyReplace` 成功后再落 `context.replace`，失败只写 `aborted` |
| BI-03 | 中高（写闸门） | 同步 `verifyCheckpoint` 被 async 接线击穿；异常击穿整批 | 接口改为 `boolean \| Promise<boolean>` 并在 `runCall` 内 `await`；拒绝 thenable/undefined；单调用 try/catch 合成 `denied` |
| BI-04 | 中（并发契约） | 不同文件读/提案被串行化，§5.7 | limiter 并发度应按 `maxParallel`，同键串行只由 chain 保证；补时间重叠断言 |
| BI-05 | 中（状态机守卫） | T02 不校验 plan schema；T15 额外放行 `reviewing_diff` | T02 接入 `validatePlan`；T15 回退到 spec 三状态（若要放宽先改 spec） |
| BI-06 | 中低（配额可观测） | 超限静默 queued，无 `ASTER-TASK-QUOTA-EXCEEDED` | `QuotaDecision` 带 `reasonCode` 或抛规范错误；由调用方上报的路径需存在 |

补充要求：BI-01/BI-02/BI-03 修复必须同时补失败分支用例；`checkpoint/store.ts` 行覆盖 74.06% / 分支 75.43% 的缺口正集中在这些失败路径（见 §10）。

### 9.2 集成方修（不阻塞代码质量，但阻塞“可验收合并”）

| ID | 事项 | 要求 |
| --- | --- | --- |
| AI-01 | `tests.lock.json` 由实现方自签（`--ticket M2-AGT`），违反 spec/33 §6.2-4 | 由验收方在独立验收分支重签锁文件；同时修正“基线 green”表述（基线 drift=8，g0 退出码 1）。未触碰 `test/**`/`fixtures/**`，无需回滚实现 |
| AI-02 | 崩溃闭合只有纯函数 `completePairing`，无运行时恢复接线；G3 `7 阶段 ×20` 未做 | M3 或集成层从 journal 的 `tool.started`/持久化调用重建并合成 `not_executed`；补全 G3 注入矩阵（本次 24+20 通过，可作起点） |
| AI-03 | `tool-bus`/`checkpoint`/`context` 未拆独立包 | 受根 `tsconfig`/`vitest` alias 禁改约束，本期可接受；M3 随根配置变更一并拆包 |
| AI-04 | `atomicWriteFile` 由包入口导出 | 取消导出或加 ESLint 限制（仅 `tools/`、`checkpoint/` 可调用）；消费方禁止直写 |

## 10. 已知短板定性

| 短板 | 判定 | 理由 |
| --- | --- | --- |
| 工具 8/26 | **可接受的分批** | M2 交付核心是运行时与总线；已实现 8 个覆盖 fs/搜索/终端/待办/提问的 P0 代表集，注册表显式登记缺口；补齐应随 M3 工具批次 |
| 未拆 `tool-bus`/`checkpoint`/`context` 独立包 | **可接受的分批（有明确阻塞原因）** | 根 `tsconfig.base.json` paths 与 `vitest.config.ts` alias 仅登记 `@aster/*` 两项且列为禁改；强行拆包不可解析、不可覆盖。但 M3 必须还债（AI-03） |
| `checkpoint/store.ts` 74.06%（分支 75.43%） | **必须本期修（并入 BI-01）** | 全局阈值虽过，但未覆盖分支正是 restore 失败/对账路径，已实证导致部分提交；修 BI-01 时必须补测到 ≥85% 该文件 |

## 11. 复算命令与探针

```bash
# 隔离工作树（分支已被 /tmp/m2-agent 占用，故 detach）
git -C /Users/samqiu/Downloads/LocalAgent worktree add --detach /tmp/m2-accept feat/m2-agent-runtime
cd /tmp/m2-accept && corepack pnpm install --frozen-lockfile

corepack pnpm exec tsc -p tsconfig.node.json --noEmit; echo $?          # 0
corepack pnpm exec tsc -p tsconfig.renderer.json --noEmit; echo $?      # 0
corepack pnpm exec vitest run packages/agent-runtime/src               # 14 files / 119
corepack pnpm g0; echo $?                                              # 0
corepack pnpm g1; echo $?                                              # 25 files / 210
corepack pnpm test:coverage; echo $?                                   # 92.13 / 83.92
node scripts/gates/tests-lock.mjs --verify; echo $?                     # 0, drift=0

# 基线漂移复核
git worktree add --detach /tmp/m2-base fd61e12
cd /tmp/m2-base && node scripts/gates/tests-lock.mjs --verify; echo $?  # 1, drift=8
```

对抗探针为临时文件 `packages/agent-runtime/src/__accept__/probe.test.ts`，运行后**已删除**（工作树 `git status --short` 为 0 行，未污染实现）。关键最小复现：

```ts
// BI-04：三个不同文件的 read_file → groupConcurrency 实际为 1
const entries = ['a','b','c'].map((p,i)=>({call:{...c,args:{path:p},indexInBatch:i},descriptor:readFileDescriptor}));
expect(groupConcurrency(planBatch(entries)[0])).toBe(3); // 实际 1；3×40ms 实测 126ms

// BI-02/C-01：拆散配对仍提交
history = [{seq:1,role:'assistant',toolCalls:[{callId:'c1',tool:'fs.read_file'}]},
           {seq:2,role:'tool',toolCallId:'c1'}, {seq:3,role:'user'}];
await engine.compact({fromSeq:1,toSeq:1,reason:'budget'}); // 期望拒绝，实际提交

// BI-01：恢复半提交
await store.create({taskId:'t1',paths:['a.txt','b.txt'],...});
unlink(blob(b.txt)); await store.restore(id); // 抛错后 a.txt 已变回 v1，b.txt 仍 v2
```

崩溃注入脚本（真实导入编译后的实现，非协议复刻）：`node /tmp/m2-kill-checkpoint.mjs`（20 次，退出码 0）；atomicWrite 24 次见 `/tmp/m2-probe.log` 的 `[kill9] {"rounds":24,"failures":0,"medianRecoveryMs":0.247}`。

---

验收方签名：Sam（独立验收，未参与实现） · 2026-11-03
