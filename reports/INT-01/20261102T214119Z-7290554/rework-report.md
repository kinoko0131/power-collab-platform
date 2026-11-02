# INT-01 返工报告（PR #8「集成契约」，基线 97ef533）

- 分支：`chore/integration-contracts`（作业于隔离工作树 `/tmp/integration-contracts`）
- 本轮提交：`7343ca4` → `b4ee8d` → `9fd4db5` → `cc3c94f` → `7290554`（+ 本报告提交）
- 状态：**待验收**（未合并、未自签 `tests.lock.json`、未改任何阈值或 `locked` 条数）

## 一、结论

上一轮 PENDING-FIX 的 6 项中：

| # | 项 | 结论 |
|---|---|---|
| 1 | preload traceId 可被入参覆盖 | **已修**，4 条对抗用例通过 |
| 2 | `monaco-editor` / `jsdom` 无使用点却改锁（SC-6） | **已修**，两依赖删除，锁文件与 main 差异 0 行 |
| 3 | `ASTER-MODEL-CONTEXT/UNKNOWN` 重试性冲突 | **已修**，另按 spec/13 §1.4 追加修 2 项；补弃用计划 |
| 4 | `vitest.config.ts` 未取 M3 并集 | **已修**，服务端测试与源码入分母，无新增 exclude |
| 5 | 锁文件缺 4 个 workspace importer | **无法在本分支正规补齐**（事实见 §三），已复验本分支 `--frozen-lockfile` 不写脏 |
| 6 | `ops/gates/thresholds.yaml` 缺失 | **按纪律不在本分支另造**，记为待 PR #4，阈值来源见 §四 |

额外事实修正：spec/30 §2.4 要求 5 个 `ASTER-DEP-*` 统一码全部登记，原注册表仅 1 个
（M3 identity 已抛未登记的 `ASTER-DEP-PROFILE-NOT-FOUND`），本轮补齐其余 4 个，
错误码总数 76 → **80**，详见 §二-3。

## 二、逐项证据

### 1. preload traceId 覆盖漏洞（阻断项）

- 修复：`apps/desktop/src/preload/api.ts:46-51`、`:109-195` 组包顺序由
  `{ traceId, ...input }` 改为 `{ ...input, traceId }`，全通道统一（`workspace.open`、`fs.*`、
  `settings.*`、`model.chat` 等）；并在 `InputOf` 处写明「类型只在编译期生效，运行时必须靠展开顺序兜底」。
- 用例：`apps/desktop/src/preload/api.test.ts:120-157`
  `preload API 防伪造 traceId`，对 `workspace.open` / `fs.save` / `model.chat` / `settings.save`
  各传一次 `{ traceId: 'attacker' }`，断言：
  1. 最终 `traceId !== 'attacker'`；
  2. 最终 `traceId` 仍是合法 ULID（主进程可接受）。
- 结果：4/4 通过（`vitest` 全量 162 passed，见 §五）。

### 2. SC-6：无使用点的依赖

- 使用点核查：全仓（排除 `node_modules`、`pnpm-lock.yaml`）对 `monaco-editor` / `jsdom`
  的 `import` / `require` / 配置引用命中 **0 处**；`jsdom` 仅出现在 vitest 的可选 peer 声明。
- 处理：`package.json` 删除 `jsdom`，
  `apps/desktop/package.json` 删除
  `monaco-editor`；删除后依赖图与 `origin/main` 等价，故
  `pnpm-lock.yaml` 直接对齐 main。
- 证据：`git diff origin/main --stat -- pnpm-lock.yaml` → **0 行**；原 PR 的 +341 行传递依赖增量消失。

### 3. 错误码重试性（含 76 项全表复核）

修复（`packages/contracts/src/errors.ts`）：

| 码 | 原值 | 现值 | 依据 | 行 |
|---|---|---|---|---|
| `ASTER-MODEL-CONTEXT` | true | **false** | spec/14 §4.4、§7.5（context_overflow → 否） | L323 |
| `ASTER-MODEL-UNKNOWN` | true | **false** | spec/14 §7.5（unknown → 否，保守） | L333 |
| `ASTER-FS-CHANGED` | true | **false** | spec/13 §1.4（FS-CHANGED → 否） | L290 |
| `ASTER-APPROVAL-EXPIRED` | true | **false** | spec/13 §1.4（APPROVAL-EXPIRED → 否） | L261 |

- `ASTER-MODEL-UNKNOWN` 的恢复动作同步由 `['retry','copy_diagnostics']` 改为
  `['copy_diagnostics','manual_takeover']`，避免「不可重试却给 retry 按钮」的自相矛盾。
- 全表复核口径：spec/14 §4.4 错误类映射与 §7.5 重试列、spec/13 §1.4 通用失败重试表、
  spec/30 §2.4 依赖统一码表；76 项中其余码无显式重试规定，保持不变。
- 复核中发现并修正的额外缺口：`ASTER-DEP-*` 规范要求 5 个，实际只登记
  `CREDENTIAL-MISSING`；已补 `CONTRACT-MISMATCH` / `MODE-ILLEGAL` / `PROFILE-NOT-FOUND` /
  `ZEROCHANGE-VIOLATION`（均 `retryable=false`，L343-L347），并用测试锁定
  「`ASTER-DEP-` 前缀闭集 = 这 5 个」，禁止各模块自造码。总数 76 → 80。
- 测试锁定：`packages/contracts/test/contracts.test.ts:238-267`
  三组断言（§14 语义、§13 语义、§30 闭集）。

### 3b. `ASTER-FS-NOT-DIRECTORY` / `ASTER-FS-NOT-A-DIRECTORY` 弃用计划

登记于 `packages/contracts/src/errors.ts:185-200`
`DEPRECATED_ERROR_CODES`（机器可读映射 + 注释内计划）：

1. **保留** `ASTER-FS-NOT-A-DIRECTORY`——与 spec/13 `fs.list_dir` 的 `NOT-A-DIRECTORY` 命名一致；
2. **过渡期**：本 PR 至 M4 契约批次，旧码 `ASTER-FS-NOT-DIRECTORY` 继续登记，仅为让已交付的
   M1 workspace-fs（当前抛旧码）合入时能通过 `ErrorCodeSchema`，**不得新增引用**；
3. **迁移**：M1 在适配层把旧码映射为保留码；映射落地后，本 PR 通道 `aster.v1.workspace.open`
   的 `errorCodes` 由集成方在后续契约批次同步改为保留码；
4. **删除**：全仓（含 M1/M2/M3 与 fixtures）无旧码引用、通道声明全部改用保留码后，于 M4 契约批次
   移除旧码与 `FS_ERROR_META` 行；
5. **静态约束**：测试锁定「引用旧码的通道清单」= `['aster.v1.workspace.open']`，
   任何新增引用即失败（`packages/contracts/test/contracts.test.ts:286-296`）。

### 4. `vitest.config.ts` 并集

`vitest.config.ts:28-32`：
`tests.include` 增加 `services/**/*.test.ts`；
`vitest.config.ts:62-67`：`coverage.include` 增加
`services/**/src/**/*.ts`。未新增任何 `exclude`，M3 包全量入分母。

M2 子模块不漏算：`packages/agent-runtime/src/**/*.ts` 仍在分母内，`checkpoint/` 未被任何
exclude 命中；同时把原先「checkpoint 74% 会把全局阈值打红」的错误注释更正为实测口径
（INT+M2 干净合并树：checkpoint/store.ts 行 74.06 / 分支 75.43，全局 93.27 / 84.55，未触发阈值）。

### 5. lockfile importer（未完成，事实如下）

- 本分支工作区实际只有 4 个 package：`.`、`apps/desktop`、`packages/contracts`、
  `packages/agent-runtime`，锁文件 importer 恰好 4 个；`services/*` 仅有 `.gitkeep`，无 `package.json`。
- 探针验证（`/tmp/lock-probe`，仅拷 `package.json`/锁/workspace 清单）：
  - 放入 `services/identity/package.json` 后执行 `corepack pnpm install --lockfile-only --offline`
    → 锁文件仅新增 `services/identity: {}`（2 行）；其余 3 个 M3 包同理。
  - 反向验证：在本分支锁中手工插入 `services/identity: {}` 后执行同一条正规命令
    → 该 importer 被 **裁剪**，锁回到与 main 0 差异。
- 结论：4 个缺项只能在其 `package.json` 存在的工作树（M3 分支）生成；在本分支预置空 importer
  会在下一次普通 `pnpm install` 被裁剪并写脏锁，属「假补齐」，故不做。
- 集成侧可复验的部分已复验：干净工作树 `/tmp/int-verify`（detached HEAD）执行
  `corepack pnpm install --frozen-lockfile --offline` → **exit 0，`git status` 0 条脏文件**。
- 建议：由 M3 在其 PR 内补 importer（或在本 PR 合入 M3 时由集成方在合并树重跑
  `pnpm install --lockfile-only`），本条在验收中按「M3 归属待办」记录，不视为本 PR 变绿项。

### 6. `ops/gates/thresholds.yaml`

- 事实：main 与 `chore/integration-contracts` 均无 `ops/`；该文件存在于
  `chore/gate-hardening`（PR #4）分支。故不在本分支另造。
- 记录：**待 B1 硬化 PR #4 合入**（合入后由该文件统一提供阈值）。
- 当前覆盖率阈值来源（本分支实际生效值）：
  1. `vitest.config.ts` 全局
     `lines: 90` / `branches: 75`；
  2. `scripts/gates/coverage-core.mjs:scripts/gates/coverage–core.mjs`
     安全核心模块每文件 `--lines 90` / `--branches 80`。

## 三、验证矩阵（真实退出码）

| 命令 | 退出码 | 关键结果 |
|---|---|---|
| `tsc -p tsconfig.node.json` | 0 | 无错误 |
| `tsc -p tsconfig.renderer.json` | 0 | 无错误 |
| `eslint .` | 0 | 无错误 |
| `vitest run --coverage` | 0 | 13 文件 / **162** 用例通过；行 95.99 / 分支 85.61（阈值 90/75） |
| `node scripts/gates/ipc-ledger.mjs` | 0 | 契约 16、preload 16、**差集 0** |
| `node scripts/gates/scope.mjs --claim reports/INT-01/20261102T203712Z-fd61e12/claim.json` | 0 | 无越权文件 |
| `node scripts/gates/no-skip.mjs` | 0 | 扫描 121 文件，0 处跳过 |
| `node scripts/gates/secrets.mjs` | 0 | 扫描 132 文件，0 命中 |
| `node scripts/gates/tests-lock.mjs --verify` | **1** | **预期红**：locked 23 / checked 32 / drift 12 |
| `pnpm install --frozen-lockfile`（干净工作树） | 0 | 0 条脏文件 |

说明：`gate:scope` 不带 `--claim` 时默认读 `reports/M0-T04/**/claim.json`，对任何模块分支都会
报越权（非本次回归）；上表按 INT-01 claim 口径执行，结果 0 越权。

### drift 12 分解（未自签，留待验收方统一重签）

- 基线 8 条（M0 既有，`docs/acceptance/M0-scaffold/*/cases/*.test.ts` 7 条 + 1 条 changed）；
- 本分支 4 条：`handlers.test.ts`（changed）、`host-channels.test.ts`（new）、
  `preload/api.test.ts`（changed）、`contracts.test.ts`（changed）。
- 未调整 `tests.lock.json` 的 `locked` 条数，未调整任何覆盖率阈值。

## 四、提交清单（每个 ≤10 文件 / ≤400 有效行）

| 提交 | 文件 | 变更 |
|---|---|---|
| `7343ca4` | 2 | preload 组包顺序 + 4 条对抗用例 |
| `b4ee8d` | 3 | 删除两个无使用点依赖 + 锁对齐 main（-342 行） |
| `9fd4db5` | 2 | 4 项重试语义 + 弃用计划 + 语义锁定测试 |
| `cc3c94f` | 1 | vitest 并集（services 测试与源码入分母） |
| `7290554` | 2 | spec/30 的 4 个 DEP 统一码 + 闭集测试 |
