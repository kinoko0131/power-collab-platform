# B1-INT 集成契约验收报告（PR #8）

- 验收对象：`chore/integration-contracts`，head `97ef533`，未合并
- 验收方式：隔离工作树 `/tmp/b1-int-accept`（detached at `97ef533`），实现方工作树未触碰
- 验收时间：2026-11-03
- 结论：**PENDING-FIX**
- 关键结论：通道结构、类型、schema 面已可被 M1/M3 依赖（合并模拟 `tsc` 双工程 exit 0、452 用例全绿）；但有 2 个错误码的重试语义与 `spec/14 §7.5` 冲突，且 G0 因 `tests-lock` 为红，修完后方可对外承诺“契约可依赖”。

---

## 0. 事实基线

| 项目 | 实测 | 实现方自述 | 判定 |
|---|---|---|---|
| 变更规模 | 22 文件，+2230 / −123 | 22 文件 / 2230 行 | 一致 |
| 提交粒度 | 17 个提交，单提交有效 diff 最大 360（`bc6f8b5`），文件数 ≤10 | — | 合规 |
| `tsc -p tsconfig.node.json` | exit 0 | 全绿 | 一致 |
| `tsc -p tsconfig.renderer.json` | exit 0 | 全绿 | 一致 |
| `eslint .` | exit 0 | 全绿 | 一致 |
| `vitest run --coverage` | 13 文件 / 154 用例全过，exit 0，行 95.92 / 分支 85.61 | exit 0 / 95.92 | 一致 |
| `gate:ipc-ledger` | 契约 16 / preload 16 / 差集 0，exit 0 | 16/16 | 一致 |
| `gate:secrets` / `gate:no-skip` | exit 0 / 命中 0 | 全绿 | 一致 |
| `tests-lock --verify` | exit 1，drift 12 | 未自述 | **红** |
| `pnpm g0` | exit 1（仅 `tests-lock` 环节） | — | **红** |

证据：`logs/tsc-node.txt`、`logs/tsc-renderer.txt`、`logs/eslint.txt`、`logs/vitest-coverage.txt`、`logs/ipc-ledger.txt`、`logs/tests-lock-verify.txt`、`logs/g0.txt`、`logs/scope-and-commits.txt`。

---

## 1. 覆盖率分母：矛盾点核验（重点 1）

**结论：分母纳入成立；“checkpoint 会让阈值变红”的自述为假，但无阻断性影响。**

### 1.1 实配

`vitest.config.ts`：

- `coverage.include` 含 `packages/agent-runtime/src/**/*.ts`，`exclude` 仅 `**/*.test.ts`、`**/index.ts`、`**/public-api.ts`。
- `packages/agent-runtime/src/checkpoint/**` **没有**被 exclude，glob 层面确实在分母。
- 真实阈值：行 90 / 分支 75；`coverage-core.mjs` 只对 5 个安全核心文件做单文件判定。

### 1.2 当前分支分母（20 文件）

| 目录 | 源文件（非测试） | 进入分母 | 说明 |
|---|---|---|---|
| `packages/contracts/src` | 6 | 5 | `index.ts` 按规则排除 |
| `packages/contracts/src/ipc` | 6 | 6 | — |
| `packages/agent-runtime/src` | 2 | 1 | `index.ts` 排除 |
| `apps/desktop/src/main` | 3 | 2 | `index.ts` 排除；`lifecycle/agent-process.ts` 未纳入 |
| `apps/desktop/src/main/ipc` | 3 | 3 | — |
| `apps/desktop/src/main/lifecycle` | 3 | 2 | `agent-process.ts` 未纳入（既有口径缺口） |
| `apps/desktop/src/preload` | 2 | 1 | `index.ts`（electron 入口）排除 |
| `packages/agent-runtime/src/checkpoint` | **0** | **0** | M2 未合入，当前不存在 |
| M1/M3 新包、`services/**` | 0 | 0 | 未合入 |

当前全局行 95.92 是在 checkpoint 文件数为 0 时算出的，不代表合入后状态；这不是矛盾，但自述把“合入后 95.92”当成当前值会造成误读。

### 1.3 合入 M2 后实测（模拟树 `/tmp/b1-int-merge-sim`，INT + M2 干净合并）

- 分母 58 文件，267 用例全过，**exit 0**
- `checkpoint/store.ts`：行 **74.06** / 分支 **75.43**；`checkpoint/types.ts` 行 100
- 全局：行 **93.27** / 分支 **84.55**，**未变红**

因此自述“checkpoint 74% 会让全局 90% 阈值变红属预期”与实测不符（差 3.27 个百分点）。`checkpoint` 74% 满足 `spec/16` L1“改动包行覆盖 ≥70%”，不需要靠排除文件凑数；建议仅修正注释措辞（非阻断）。

证据：`logs/coverage-denominator.txt`、`logs/merge-sim-M2-coverage.txt`、`logs/merge-sim-M2-summary.txt`、`logs/threshold-probe.txt`。
阈值确实生效：以 `--coverage.thresholds.lines=96` 复跑，进程 exit 1。

---

## 2. 契约三面对齐与 schema 对抗（重点 2）

- `gate:ipc-ledger`：契约 16、preload 16、`preloadOnly/mainOnly/contractMissing` 全空，exit 0。
- 独立计数：`IPC_CHANNELS` 16；preload `invokeChecked` 16；main `new Map` 注册 16；三面无差集。
- 自建用例（`cases/b1-int-schema.test.ts`，5 组 / 覆盖 3 条通道）全部通过：
  - `fs.save`：合法通过；缺 `workspaceId`、`workspaceId` 数字、`path='../escape.ts'`、`path='a/b/../c.ts'`、非法 `expectedSha256`、`content` 数字均拒绝。
  - `model.chat`：合法通过；缺 `request`、`temperature=3`、`role='bot'`、`maxOutputTokens=0` 均拒绝。
  - `app.getVersion`：缺 `traceId`、`traceId='short'` 拒绝。
- **多余字段**：Zod 默认 strip，`safeParse` 成功且未知字段被剥离，不会进入 handler。行为安全，但不是“拒绝”。若验收口径要求“多字段必须报错”，需显式 `.strict()`；本次按“不得透传到业务层”判定通过。

**附带发现（实现方修，P2）**：preload 声称“traceId 一律由 preload 生成，渲染进程无法指定”，但 [api.ts](file:///tmp/b1-int-accept/apps/desktop/src/preload/api.ts) 使用 `{ traceId, ...input }`，渲染进程运行时传入 `traceId` 会覆盖生成值。自建用例 `cases/b1-int-preload.test.ts` 实测被覆盖（断言失败）。影响限于链路 ID 伪造（日志/审计相关性），不涉及鉴权；修复为 `{ ...input, traceId }` 或显式字段白名单，并补一条对抗用例。

---

## 3. 错误码 76 项（重点 3）

- 运行时校验：`ERROR_CODES.length=76`、无重复；`ERROR_REGISTRY` 键集合与清单**完全相等**（1:1，0 缺 0 多）。
- 16 条通道的 `errorCodes` 全部落在闭集内，无未登记码。
- 双目录错误码：`ASTER-FS-NOT-DIRECTORY` 与 `ASTER-FS-NOT-A-DIRECTORY` 元数据完全相同（message/retryable/actions），均登记。判为**合理过渡**，但当前只有一句“后续收敛”注释，**缺少可执行弃用计划**（owner/截止批次/门禁）。建议：指定唯一保留码（建议 `ASTER-FS-NOT-A-DIRECTORY`，与 `spec/11` 命名一致），另一条标记 `@deprecated`，并加一条“新代码不得引用旧码”的静态检查；下一批次删除。
- **语义不一致（阻断，集成方修）**：与 `spec/14 §7.5` 直接冲突 2 项：
  - `ASTER-MODEL-CONTEXT`：契约 `retryable=true`，§7.5 `context_overflow` 明确“否”。
  - `ASTER-MODEL-UNKNOWN`：契约 `retryable=true`，§7.5 `unknown` 明确“否（保守）”。
  这两项会被运行时/UI 当作可重试，违反“冲突取更保守一侧”。
- **跨分支语义漂移（合并前对齐，非契约缺陷）**：M2 的 `errors.ts` 与契约有 10 项 `retryable` 相反（`PLAN-INVALID`、`APPROVAL-EXPIRED`、`NOT-EXECUTED`、`CKPT-CONFLICT`、`FS-CHANGED`、`FS-PATCH-CONFLICT`、`TERM-SPAWN-FAILED`、`TERM-TIMEOUT`、`TODO-VERSION-CONFLICT`、`ASK-EXPIRED`）。M2 合入时必须改读契约，禁止保留双份语义。

自建用例：`cases/b1-int-errors.test.ts`（3+2 组，全过）。

---

## 4. 事件白名单 65 项（重点 4）

- `AGENT_EVENT_NAMES` 65 项、无重复；不含 `tool.invoke`。
- M2 声明 47 项，除 `tool.invoke` 外 46 项全部被 65 项覆盖，无遗漏；65 项中 M2 未用到的属尚未实现，正常。
- `tool.invoke` 在 `spec/12 §5` 是 Agent→Main 的 **RPC 方法名**（§6.2 事件为 `tool.requested`），不是事件。M2 列表中该名从未被 `append` 使用，属死项；要求 M2 删除/改名**合理且低成本**。
- 额外核对：M2 源码另有 `diff.applied_all`、`diff.partially_applied`、`diff.rejected_redo`、`plan.invalid_twice`、`tool.denied_final`、`tool.denied_replan`、`todo.write` 7 个字面量，均为状态机 trigger 或工具名，不是事件，不构成越界。

---

## 5. 配置改动（重点 5）

- `tsconfig.renderer.json`：`skipLibCheck: true`，`exclude: apps/desktop/src/renderer/**/*.test.ts`；`tsconfig.node.json` 新增 `apps/desktop/src/renderer/**/*.test.ts`。
- 注入探针实测：
  1. 在 `apps/desktop/src/renderer/__accept-probe.ts` 写 `const x: number = 's'` → renderer `tsc` **exit 1**（真实源码仍被检查）。
  2. 仅保留 `__accept-probe.test.ts` → renderer `tsc` **exit 0**（测试确被排除）；node `tsc` **exit 1**（测试确由 node 工程检查）。
  3. 删除探针 → 两套 `tsc` 均 exit 0。
- `skipLibCheck` 仅跳过 `.d.ts`，不掩盖项目源码错误；有探针证据。判通过。
- 风险提示：node 工程以 `lib=ES2022` 检查 renderer 测试，若后续 renderer 测试使用 DOM API 会报错；当前无此类测试，暂不影响。

---

## 6. `.gitignore` 证据日志例外（重点 6）

实测（`git check-ignore -v --no-index` + `git add -n`）：

```
.gitignore:50:!reports/**/logs/**  reports/.../logs/run.log
.gitignore:50:!reports/**/logs/**  reports/.../logs/summary.txt
.gitignore:46:*.log                 logs-probe.log        （被忽略）
.gitignore:45:logs/                 logs/probe.log        （被忽略）
```

`reports/**/logs/**` 下文件 `git add -n` 直接列出 `add '...'`，**无需 `-f`**；根目录 `logs/`、`*.log` 仍被忽略。符合预期。证据：`logs/gitignore.txt`。

---

## 7. 越界与粒度（重点 7）

- 22 文件全部落在允许面：`packages/contracts/**`、`apps/desktop/src/preload/**`、`apps/desktop/src/main/ipc/**`（接线）、根配置、`reports/INT-01/**`。
- **未触碰** `packages/agent-runtime`、`packages/workspace-fs`、`packages/editor-host`、`packages/model-provider`、`packages/settings`、`packages/identity-client`、`services/**` 等 M1/M2/M3 业务实现目录。
- `bc6f8b5` 原始 diff 430 行，但 `spec/33 §1.5` 限的是“有效 diff（非空非注释）”：实测 **360 行**，≤400；文件数 2 ≤10。全部 17 个提交均 ≤400 有效行、≤10 文件，**无需受理偏离**。
- 需要单独处理的两项：
  - `apps/desktop/package.json` 新增 `monaco-editor`、根 `package.json` 新增 `jsdom`，但全仓无任何 import/使用点（M1 也未 import monaco）。属推测性依赖，违反最小改动；且同一 PR 出现 `pnpm-lock.yaml` + `src/**`，违反 `spec/35 SC-6`。建议移出本 PR；如确需保留，先走单独 lockfile PR（实现方修，P2）。
  - 分支名 `chore/integration-contracts` 不符 `spec/35 BR-1`（`feat/<module>-M<n>-T<nn>`）；流程项 P3，不阻断。

---

## 8. `tests-lock --verify`（重点 8）

- 本分支：exit 1，drift 12。
- 拆分：**基线既有 8 条**（`docs/acceptance/M0-scaffold/**/cases/*.test.ts`）+ **本分支 4 条**（新增 `host-channels.test.ts`；变更 `handlers.test.ts`、`preload/api.test.ts`、`packages/contracts/test/contracts.test.ts`）。
- 在干净 `origin/main` 工作树复跑：同样 exit 1、drift 8 → **基线本就为红**，不是本 PR 引入。
- 实现方把 `tests.lock.json` 还原到基线是正确纪律（实现方不得自签）。
- 模拟重签（`--update --ticket B1-INT-2026-11-03-97ef533`）后 `--verify` **exit 0**，随后已还原，未提交。

**建议：合并前由验收方在独立分支重签。** 范围：

1. 本分支 4 条：`host-channels.test.ts`（新增）、`handlers.test.ts`、`preload/api.test.ts`、`contracts.test.ts`（变更）；
2. 基线 8 条 M0 验收用例（历史欠账，需在 ticket 说明中标注“非本 PR 引入”）；
3. 合计 12 条，一次 `--update` 覆盖；重签提交需带 `--ticket B1-INT/2026-11-03-97ef533`，并在 verdict 中引用 `logs/tests-lock-resign-verify.txt`。

证据：`logs/tests-lock-verify.txt`、`logs/tests-lock-main-baseline.txt`、`logs/tests-lock-resign-sim.txt`、`logs/tests-lock-resign-verify.txt`。

---

## 9. 合并模拟（对“可被 M1/M3 依赖”的实测）

| 模拟树 | 结果 |
|---|---|
| INT + M2 | 干净合并；58 文件 / 267 用例全过；行 93.27 / 分支 84.55；exit 0 |
| INT + M1 | 干净合并 |
| INT + M1 + M3 | 仅 `vitest.config.ts` 冲突；合并两侧 glob 后 53 文件 / 452 用例全过；`tsc` node/renderer 均 exit 0；行 93.73 / 分支 82.83 |

- 类型面与通道面：M1/M3 合入后双工程 `tsc` 全绿，说明契约改动未破坏 M1/M3 编译，具备被依赖条件。
- **合并注意（集成方修）**：M3 分支在 `vitest.config.ts` 增加了 `services/**/src/**/*.ts` 与 `services/**/*.test.ts`；INT 分支没有。解决冲突时必须**两侧取并集**，否则 `services/identity/src` 会被静默排除在根分母之外（违反“新包不得漏算”）。
- M3 的 `auth.*`、`diagnostics.export` 通道不在本 PR 16 条内。本 PR 只覆盖 `settings/model`，因此“契约已可被 M3 依赖”仅限 settings/model 面，不含登录与诊断导出。

---

## 10. 阻塞项（按责任方）

### 实现方修（PR #8 内）

1. **preload traceId 可被渲染进程覆盖**（P2，安全/审计）。复现：`cases/b1-int-preload.test.ts`；命令：
   `./node_modules/.bin/vitest run --config vitest.accept.config.ts test/acceptance/b1-int-preload.test.ts` → exit 1（断言 `sent.traceId` 被伪造值覆盖）。修法：`{ ...input, traceId }`。
2. **移除未使用依赖** `monaco-editor`、`jsdom` 及对应 lock 变更（P2，SC-6 + 最小改动）。验证：全仓 grep 无使用点。
3. **错误码注释纠正**：将“checkpoint 合入会让全局阈值变红”改为实测口径（合入后 93.27，不红），避免误导后续任务（P3）。

### 集成方修（合并前/契约侧）

1. **错误码重试语义 2 项违反 `spec/14 §7.5`**（P1，阻断“可依赖”承诺）：`ASTER-MODEL-CONTEXT`、`ASTER-MODEL-UNKNOWN` 应为 `retryable=false`；补契约测试锁定。
2. **双目录错误码弃用计划**（P2）：指定唯一码、另一条标 deprecated、加静态检查、给删除批次。
3. **合并冲突处理**：`vitest.config.ts` 保留 INT 与 M3 两侧 glob（尤其 `services/**/src/**/*.ts`），否则 M3 源码漏出分母。
4. **M2 错误语义对齐**（P1，M2 合入时）：10 项 `retryable` 反转必须改读契约；M2 删除 `tool.invoke` 事件死项；M2 的 `AGENT_EVENT_TYPES` 副本删除，改为引用 `@aster/contracts`。

### 验收方动作（合并前）

1. 在独立分支重签 `tests.lock.json`（12 条），使 `pnpm g0` 转绿；
2. 重签后复跑 `pnpm g0` 与 `gate:evidence-verify`，把退出码补入本目录。

---

## 11. 结论

**PENDING-FIX。**

- 通过项：三面 16/16/差集 0；schema 拒绝越界/缺字段（多余字段被剥离不透传）；错误码 76 项结构 1:1；事件白名单 65 项且 M2 仅 `tool.invoke` 一个死项；renderer 类型检查探针；`.gitignore` 例外；无业务目录越界；提交粒度合规。
- 阻断项：`tests-lock` 红（drift 12）；preload traceId 覆盖；契约 2 个模型错误码重试语义与 `spec/14 §7.5` 冲突；合并时 `vitest.config.ts` 需并集处理；未使用依赖需移出。
- 在完成上述“实现方修 1/2 + 集成方修 1/3/4 + 验收方重签”后，可判 GREEN，并可正式声明：**契约（16 通道 / 76 错误码 / 65 事件）已可被 M1/M3 依赖**；当前仅可声明“结构与类型面可依赖”，语义面尚需修正 2 项。
