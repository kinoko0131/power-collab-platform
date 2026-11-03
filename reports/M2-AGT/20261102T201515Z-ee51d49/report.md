# M2-AGT 证据包：Agent 运行时与工具总线

- runId：`20261102T201515Z-ee51d49`
- 分支：`feat/m2-agent-runtime`（基于 `fd61e12`）
- 基线：`origin/main` = `fd61e12`（green tag `green/M0-T04/2026-11-03-415087b`）
- 代码提交：`ee51d49`（本证据包另起一个提交）
- 状态：**PENDING-ACCEPTANCE（待验收）**，实现方不自签 GREEN
- 采集环境：macOS（Darwin 25.x）、Node `v22.23.2`、corepack pnpm、Vitest `2.1.9`
- 采集位置：`/tmp/m2-agent`（`git worktree` 隔离树，未触碰主检出 `/Users/samqiu/Downloads/LocalAgent`）
- 变更规模：`git diff --shortstat fd61e12..ee51d49` → 54 files changed, 8029 insertions(+), 2 deletions(-)，共 35 个提交

> 所有数字均由下列命令真实产生；退出码逐条记录。实现过程中未使用 `--no-verify`、未 force push、未 `git add -A`。

---

## 1. 结论（先回答验收方指定的三个问题）

| # | 问题 | 结论 | 直接证据 |
| --- | --- | --- | --- |
| ① | 状态机是否 11 状态 / 24 迁移并含不变量守卫、且有全部合法/非法用例 | **是** | `state/task-machine.test.ts` 39 用例：状态表 11、迁移表 24、编号/触发名唯一；24 条合法迁移逐条执行；11 个状态 × 24 触发做非法性穷举；20 条守卫失败；终态不可迁移；INV-01 工具可调用前置校验 |
| ② | Tool Bus 批次屏障与 `not_executed` 合成是否闭合（中断/取消/崩溃三场景） | **是** | `tool-bus/bus.test.ts` 12 用例：exclusive 全局屏障、per_file 串行/跨文件并行、模型顺序返回、abort 中断、取消、崩溃三种场景各自补齐 `not_executed`、`assertPaired` 双向闭合 |
| ③ | `apply_patch` 是否强制有效 `checkpointId` | **是（双层强制）** | 总线层：`bus.ts` 在 `requiresCheckpoint` 时缺 ID 直接 `denied` + `ASTER-CKPT-NOT-FOUND`（`bus.test.ts`「apply_patch 缺少 checkpointId 必失败」）；工具层：`apply-patch.ts` 自身再校验一次（`tools.test.ts`「反例：完全不携带 checkpointId」）。无效/不覆盖当前文件同样拒绝 |

契约层面的缺口（`packages/contracts` 未含 M2 错误码、无 checkpoint/diff schema 等）**未动契约包**，全部登记在 [`contract-requests.md`](./contract-requests.md)。

---

## 2. 交付范围

只写 `packages/agent-runtime/**`（外加门禁托管的 `tests.lock.json` 与本证据目录）。越界检查：

```bash
git diff --name-only fd61e12..ee51d49 \
  | grep -vE "^packages/agent-runtime/|^apps/desktop/src/workers/agent/|^reports/|^tests\\.lock\\.json$"
# 输出为空
```

未修改 `apps/desktop/src/preload/**`、`packages/contracts/**`、`packages/model-provider/**`、`services/identity/**`、根 `tsconfig*`/`vitest.config.ts`/`package.json`、`test/**`、`fixtures/**`。

### 2.1 模块落位（与用户期望目录的差异说明）

用户给出的可写目录包含 `packages/tool-bus/**`、`packages/checkpoint/**`、`packages/context/**`。**未新建这三个独立包**，原因：根 `tsconfig.base.json` 的 `paths` 与 `vitest.config.ts` 的 `resolve.alias` 只登记了 `@aster/contracts`、`@aster/agent-runtime`，而根配置被列为禁改项；新建包将无法被解析，也无法进入覆盖率采集。因此三块能力以子模块形式落在唯一已注册的 `@aster/agent-runtime` 包内：

| 规划包 | 实际路径 | 说明 |
| --- | --- | --- |
| `packages/tool-bus` | `packages/agent-runtime/src/tool-bus/` | 描述符、调度、配对、审批、批次执行 |
| `packages/checkpoint` | `packages/agent-runtime/src/checkpoint/` | 端口契约、内容寻址存储、回滚与对账 |
| `packages/context` | `packages/agent-runtime/src/context/` | 分层构建、token 预算、压缩事务 |
| — | `packages/agent-runtime/src/fs/` | 原子写、路径护栏（工具与 checkpoint 共用） |
| — | `packages/agent-runtime/src/tools/` | 首批 8 个工具 + 注册表 |

### 2.2 状态机（`state/`）

- `task-machine.ts`：`TASK_STATES` 11 项、`TASK_TRANSITIONS` 24 条（T01–T24）、`TRANSITION_TRIGGERS` 24 个。
- 非法迁移与守卫失败统一抛 `ASTER-TASK-STATE-INVALID`，`details.reason` 区分 `illegal_transition` / `guard_failed`。
- `session-machine.ts` / `quota.ts`：会话生命周期、计划审批护栏、**单会话 1 个活动任务、全应用 2 个**并发闸门（FIFO 补位，被会话上限挡住的队首保持原位）。
- INV-01：工具调用必须在 `executing` 且计划已批准。

### 2.3 Tool Bus（`tool-bus/`）

| 能力 | 实现要点 |
| --- | --- |
| 批次调度 | `scheduler.ts` 把调用切成 `parallel` / `per_file` / `per_session` / `per_task` / `exclusive` 组；同 barrierKey 串行，跨 key 并行；`ConcurrencyLimiter` 控制并行度 |
| 屏障 | `exclusive` 为全局屏障：前序全部完成后才开跑，同组串行（`bus.test.ts` 以时间序断言） |
| 结果顺序 | 一律按 `indexInBatch`（缺省为模型调用下标）排序返回，与执行完成顺序无关 |
| 未执行合成 | 三层兜底：信号中断前的调用、批内异常丢失、批末未结算 → 合成 `not_executed` + `settledBy: 'synthesized'` |
| 配对闭合 | `pairing.ts` 纯函数 `completePairing` / `assertPaired`，可脱离总线用于崩溃恢复；`executed-but-not_executed` 视为违约 |
| 审批 | `approval.ts` HMAC-SHA256 绑定 `taskId/callId/tool/argsHash/risk`，R3 只允许 once，nonce 防重放；失败即拒绝 |
| 写路径闸门 | `requiresCheckpoint` 的工具必须携带有效 checkpointId，且 `verifyCheckpoint` 覆盖当前任务 |

### 2.4 首批工具（`tools/`，本批 8/26）

| 工具名 | 风险 | 审批 | checkpoint | 并发 | 关键行为 |
| --- | --- | --- | --- | --- | --- |
| `fs.read_file` | R0 | never | 否 | parallel | 行范围、字节上限、二进制拒绝、sha256 |
| `fs.list_dir` | R0 | never | 否 | parallel | 深度、隐藏项过滤、条目上限 |
| `search.text` | R0 | never | 否 | parallel | 正则/字面量、glob 过滤、非法正则报错 |
| `fs.propose_patch` | R1 | never | 否 | per_file | 只预览，不落盘；基线哈希校验；多处命中报冲突 |
| `fs.apply_patch` | R1 | policy | **是** | exclusive | 必须有效 checkpoint + 基线未漂移；默认 dry-run |
| `term.run` | R2 | policy | 否 | per_file | 命令白名单、元字符拒绝、环境变量白名单、超时 SIGKILL |
| `todo.write` | R0 | never | 否 | per_task | 版本号乐观锁、条目上限 |
| `ask_user` | R0 | never | 否 | parallel | 三态（回答/超时/取消），超时抛 `ASTER-ASK-EXPIRED` |

其余 18 个工具（`spec/13` 全量）按约定留后续批次，注册表对缺失工具明确报 `missing_tools`，不会静默降级。

### 2.5 Checkpoint 与回滚（`checkpoint/`）

- 目录结构：`blobs/<sha256>`（内容寻址）、`manifests/<id>.json`（含 `manifestSha256` 自校验）、`restores/<id>.json`（`started → completed/failed/rolled_back`）。
- 写路径不可绕过：`propose_patch` 只预览 → 需外部拍 checkpoint → `apply_patch` 校验 `verify(checkpointId, taskId, [{path, baselineSha256}])` 后才落盘。
- 崩溃对账：`reconcilePendingRestores()` 对 `started` 无终态的恢复日志，用 `pre_restore` 快照回滚并写 `rolled_back`；找不到快照则输出 `needs_attention`，不静默丢弃。
- 全部写入走 `atomicWriteFile`（同目录 temp → `fsync` → `rename` → 父目录 `fsync`）。

### 2.6 上下文（`context/`）

- 分层：system / rules / repoMap / retrieval / conversation / toolResults，逐层预算（`LAYER_BUDGETS`），总量按窗口 90% 扣输出预留。
- token 估算：ASCII ≈ 4 字符/token，CJK ≈ 1.5 字符/token，代码 +10%，整体 +10% 安全余量；输出预留 `clamp(10%, 4096, 32768)`。
- 降级：默认 → retrieval 20% / repoMap 5% → retrieval 10% / repoMap 5%；仍超限置 `overLimit=true` 并告警，不静默截断关键层。
- 压缩事务：会话级锁 → `context.compaction_started` → 摘要 → `context.compaction_summary` → **单点 `context.replace`** → `context.compaction_finished`；失败发 `context.compaction_aborted`。
- 配对保护：`selectCompactionRange` 以 assistant+tool 消息整组切分，pinned 与最近 N 条受保护，遇到受保护组即停止；`history.ts` 校验 `shadowedSeqs` 一致、重复 replace/summary 一律失败。
- 崩溃恢复：无 replace → `crashed/summary_not_applied`；有 replace 无 finished → 补 `finished`；区间超出 `maxSeq` → `range_mismatch`；摘要损坏 → `summary_corrupt`。

### 2.7 事件流（`events/`）

- `EventJournal`：per-task `seq` 从 1 严格 +1，`UNIQUE(task_id, seq)` 冲突即失败（绝不覆盖），单写者重入哨兵（`journal_reentrant_write`）。
- `sqlite-sink.ts` 提供 `task_events` DDL 与单写者落库；`replay(taskId, afterSeq)` 支持增量重放。
- 事件名全部取自 `events/types.ts` 白名单（47 项，对齐 `spec/12` §6），未知类型直接拒绝，不自造事件名。

---

## 3. 门禁与测试证据

命令均在 `/tmp/m2-agent`（`feat/m2-agent-runtime`，干净工作树）执行。

| # | 命令 | 退出码 | 关键输出 |
| --- | --- | --- | --- |
| 01 | `corepack pnpm exec tsc -p tsconfig.node.json --noEmit` | **0** | 无输出 |
| 02 | `corepack pnpm exec vitest run packages/agent-runtime/src` | **0** | `Test Files 14 passed (14)` / `Tests 119 passed (119)` |
| 03 | `corepack pnpm g0`（prettier + eslint + tsc node/renderer + no-skip + tests-lock + secrets） | **0** | `locked=44 checked=44 testFiles=34 drift=[]`；`[secrets] 扫描 180 个文件，命中 0` |
| 04 | `corepack pnpm g1`（全仓单测） | **0** | `Test Files 25 passed (25)` / `Tests 210 passed (210)` |
| 05 | `corepack pnpm test:coverage` | **0** | `{"ok":true,"global":{"lines":92.13,"branches":83.92}}` |
| 06 | `node scripts/gates/tests-lock.mjs --verify` | **0** | `locked=44 checked=44 drift=[]` |
| 07 | `node scripts/gates/no-skip.mjs` | **0** | 无 skip/todo 用例 |
| 08 | `corepack pnpm format:check` | **0** | `All matched files use Prettier code style!` |
| 09 | `corepack pnpm lint` | **0** | 无告警 |

### 3.1 用户指定「必测」项与用例映射

| 必测项 | 用例 | 断言要点 |
| --- | --- | --- |
| 状态机全部合法/非法迁移 | `state/task-machine.test.ts`（39） | 11 状态、24 迁移；24 条合法逐条 `ruleId/to/state/updatedAt/eventType`；11×24 非法穷举断言 `illegal_transition`；20 条守卫断言 `guard_failed` |
| 工具配对闭合（中断） | `tool-bus/bus.test.ts`「中断场景」+ 真实 `abort` 用例 | 已开始调用完成自身结果，未开始合成 `not_executed/ synthesized/ASTER-NOT-EXECUTED` |
| 工具配对闭合（取消） | 同文件「取消场景」 | `cancelled` 保留、缺失补 `not_executed`、`assertPaired` 通过 |
| 工具配对闭合（崩溃） | 同文件「崩溃场景」 | 零结果 → 全量 `not_executed`，顺序为 `[0,1]` |
| `apply_patch` 无 checkpoint 必失败 | `tool-bus/bus.test.ts` + `tools/tools.test.ts` | 总线层 `denied/ASTER-CKPT-NOT-FOUND`；工具层直接抛错，磁盘内容未变 |
| `kill -9` 后 0 半写文件 | `checkpoint/checkpoint.test.ts`「kill -9 故障注入」 | 见 §5 |
| 压缩事务崩溃回滚 | `context/compaction.test.ts`（5） | 事务顺序、单点 replace、锁互斥、失败不落盘、四类崩溃恢复、重复提交/区间不一致失败 |
| 事件 `seq` 单调与重放一致 | `events/events.test.ts`（5） | 严格 +1、跨任务隔离、重启续写、重放顺序一致、并发写入相同 seq 失败、空洞与损坏检测 |

### 3.2 覆盖率明细（`test:coverage`，阈值全局 lines 90 / branches 80）

| 范围 | Lines | Branches | Funcs |
| --- | --- | --- | --- |
| 全仓 | **92.13%** | 83.92% | 93.46% |
| `agent-runtime/src`（合计） | 95.78% | 84.84% | 94.11% |
| `…/src/context` | 92.82% | 84.06% | 96.49% |
| `…/src/events` | 97.96% | 89.58% | 100% |
| `…/src/state` | 99.22% | 94.11% | 100% |
| `…/src/tool-bus` | 91.36% | 81.37% | 97.29% |
| `…/src/tools` | 91.63% | 80.19% | 78.57% |
| `…/src/fs` | 83.85% | 90% | 93.33% |
| `…/src/checkpoint` | 74.06% | 75.86% | 93.75% |

`checkpoint/store.ts` 为最低项（74.06%），未覆盖分支集中在二进制文件快照（`ASTER-FS-BINARY` 回退原字节）与部分恢复日志异常路径；不影响门禁，已在 §8 如实列为限制。

---

## 4. 崩溃注入结果（`kill -9`）

用例：`packages/agent-runtime/src/checkpoint/checkpoint.test.ts` → 「kill -9 故障注入后目标文件不存在半写内容」

| 步骤 | 内容 |
| --- | --- |
| 初始内容 | 200,001 字节版本 A |
| 子进程 | `spawn(node, ['-e', script])` 循环执行「同目录 temp 写入 → `fsyncSync` → `renameSync`」3 个版本（A/B/C 轮转） |
| 注入 | 运行 120ms 后 `child.kill('SIGKILL')`，等待 `exit` |
| 断言 | `readFile` 内容必须**严格等于 A/B/C 之一**（`expect(versions).toContain(content)`）且长度恒为 200,001（`expect(content).toHaveLength(200_001)`） |
| 结果 | **PASS**：无截断、无 0 字节、无混合内容 |
| 口径说明 | 子进程内联脚本复刻与 `atomicWriteFile` **完全相同**的 temp + `fsync` + `rename` 协议，而非直接 import TS 实现（TS 不能被 `node -e` 直接加载）。断言目标相同：进程任意时刻被 SIGKILL，文件只会是完整旧版或完整新版 |

---

## 5. 事件 `seq` 与重放一致性

| 场景 | 断言 |
| --- | --- |
| 单调递增 | 同一任务 `seq` 从 1 起严格 +1；不同任务互不影响 |
| 重启续写 | 新 `EventJournal` 从持久化 `lastSeq` 续写，`replay` 得到 `[1,2,3]` |
| 增量重放 | `replay(taskId, 1)` 只返回 `seq > 1`，且顺序与写入一致 |
| 单写者 | 第二个写者插入相同 `seq` → `UNIQUE constraint failed`，抛出而不覆盖 |
| 空洞/损坏 | 检测 seq 空洞与存储内容损坏并报规范错误 |
| 白名单 | 未知事件类型被拒绝，事件名不自造 |

---

## 6. 提交组织

35 个提交，按模块拆分，单提交均满足 ≤400 行改动 / ≤10 文件；Conventional Commits + `scope=agent-runtime`：

```
feat/fix/test/style/chore(agent-runtime): <模块级描述>
```

逐提交可见：`git log --oneline fd61e12..ee51d49`。

---

## 7. 复现命令（评审用）

```bash
git -C <repo> worktree add /tmp/m2-review feat/m2-agent-runtime
cd /tmp/m2-review
corepack pnpm install --frozen-lockfile

corepack pnpm exec tsc -p tsconfig.node.json --noEmit   # 期望 0
corepack pnpm exec vitest run packages/agent-runtime/src # 期望 14 文件 / 119 用例
corepack pnpm g0                                        # 期望 0
corepack pnpm g1                                        # 期望 25 文件 / 210 用例
corepack pnpm test:coverage                             # 期望 lines 92.13 / branches 83.92
node scripts/gates/tests-lock.mjs --verify              # 期望 drift=[]
```

---

## 8. 已知限制与诚实声明（请验收方裁决）

1. **工具只做 8/26**：按任务约定，其余 18 个工具留后续批次；注册表对缺失项显式报错，不静默通过。
2. **独立包未创建**：见 §2.1，因根配置冻结而落在 `@aster/agent-runtime` 子目录。若验收方要求物理拆包，需要放行根 `tsconfig.base.json` / `vitest.config.ts`。
3. **契约包缺口未动**：M2 运行时本地登记 40 个错误码（契约包仅 8 个，重叠 3 个），另有 grep engine 枚举、diff/checkpoint schema 缺失，全部写入 `contract-requests.md`，**未修改 `packages/contracts`**。
4. **`tests.lock.json` 更新带来的连带项**：`node scripts/gates/tests-lock.mjs --update --ticket M2-AGT` 为全量重算，除 M2 新增 11 个测试文件外，同时收编了 8 个此前未登记的 M0 验收用例（`docs/acceptance/M0-scaffold/**`）。脚本不支持只锁增量，已如实记录。
5. **`checkpoint/store.ts` 行覆盖 74.06%**：未覆盖为二进制快照回退与少数恢复日志异常分支；核心必测项（回滚、对账、kill -9）均有实证。
6. **模型网关未接线**：M2 只交付运行时与工具总线；`ASTER-MODEL-CONTEXT` / `ASTER-MODEL-TOKEN-DRIFT` 已登记但当前无调用方，待 M3 接入 `spec/14` 适配器后启用。
7. **UI 仅作投影**：本轮未接渲染层；事件经 `EventSink` 落库，`replay` 为唯一回放来源。
8. **未跑真实远端 CI**：证据为本地等价门禁链路；GitHub Actions 运行记录需验收环境复现。
9. **主检出未被改动**：所有开发与采集均在 `/tmp/m2-agent` worktree 内完成。

---

作者：Sam (@sam)
