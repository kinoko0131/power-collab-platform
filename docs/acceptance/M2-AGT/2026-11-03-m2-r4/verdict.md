# M2-AGT 第四轮独立验收结论

> 验收方：独立验收代理（非实现方）｜日期：2026-11-03
> 被验对象：`origin/feat/m2-agent-runtime` @ `8b57cfb`（merge `4cc3bfc`，父 `41ba0a2` + `b1c6d42`）
> 证据包：`reports/M2-AGT/20261102T230017Z-4cc3bfc/`
> 方式：隔离工作树 `/tmp/m2-r4`（`git worktree add --detach 8b57cfb`），未改实现、未提交、未推送、未合并

---

## 0. 结论

**PENDING-FIX —— 证据包仍不可机器校验，不能判 GREEN。**

第三轮的唯一阻塞（"证据包 markdown-only"）表面已重建，但重建后的包**引用了未入库的文件**：

- `report.json.artifacts` 与 `hashes.json.files` 都登记了 `coverage/coverage-summary.json`（`sha256=0672160e…`）；
- 该文件**不在分支里** —— 被根 `.gitignore:53` 的 `coverage/` 全局规则吞掉，未 `git add -f`；
- 实测 `node scripts/gates/evidence-verify.mjs <report.json>` → **exit 1**：
  `artifacts[10].sha256 指向的文件不存在：…/reports/M2-AGT/…/coverage/coverage-summary.json`。

这正是 `spec/33 §2.2 D1`「证据包通过机器校验」的硬判据（"缺一不可"）。实现方自报"evidence-verify exit 0"在**推送后的分支上不成立**；其自跑时文件还在本地未忽略的目录里，落库时丢失。

除这一项外，其余实质内容（合入结构、号码、门禁、行为回归、seal 诚实性）均复算通过；修掉打包遗漏即可复审转 GREEN。

---

## 1. 阻塞项

### 1.1 实现方修

| ID | 阻塞项 | 证据 | 复审判据 |
|---|---|---|---|
| B-1 | `coverage/coverage-summary.json` 未入库，`evidence-verify` exit 1（D1 失败） | 命令 + 报错原文（见 §2.1） | `git add -f` 原始文件（必须 sha256=`0672160e…`）后 `evidence-verify` exit 0；或去掉时间戳重新生成并同步更新 `hashes.json`/`report.json`（注意：我重建的版本哈希为 `e4813c4c…`，与记录不符，**不能**用它顶替） |
| B-2 | `signoff.acceptance = null`，§4.5 要求的 `bundle.sig` 缺失（D7 未满足） | `report.json.signoff` | 验收方在本结论落定后补签 `bundle.sig` 并追加 `amendments[]`；**不影响本次不判伪造** |

> B-2 定性：`bundle.seal.json` 的 `sha256` 与 `hashes.json` 实际哈希**完全一致**（`b0ef7171…`），`sealedBy=implementer`、`signedByAcceptance=false`，`amendments[0]` 明写"待验收方补签"。**未发现伪造签名**。我**明确接受本轮降级**（seal 代替 `bundle.sig`），依据是 `spec/33 §4.5` 规定 `bundle.sig` 仅由 acceptance-agent 生成、实现侧无密钥；但正式 D7 仍需补签，故与 B-1 一起计入 PENDING-FIX，而非单独阻塞代码合入。

### 1.2 集成方修（非 M2 引入，但阻塞合并干净度）

| ID | 问题 | 证据 | 处理 |
|---|---|---|---|
| I-1 | `pnpm install --frozen-lockfile` 会写脏 `pnpm-lock.yaml`（新增 `packages/editor-host: {}`、`packages/workspace-fs: {}` 两个空 importer） | `git status` → ` M pnpm-lock.yaml`，+4 行 | 这是 **main（M1 合入）** 遗留的 lock 不完整，不是 M2 写的；合并前由集成方统一 `pnpm install` 并提交 lock，否则任何人的 frozen install 都会写脏 |

---

## 2. 八项必验逐项

### 2.1 证据包合规（不达标）

`evidence-verify` 实测：

```text
exit=1
[evidence-verify] 校验失败 1 项
artifacts[10].sha256 指向的文件不存在：…/coverage/coverage-summary.json
warning: signoff.acceptance 为 null（PENDING-ACCEPTANCE，不伪造）
checked: artifacts=12, gates=10, cases=6
```

逐项：

- **`hashes.json` 覆盖**：登记 12 项（10 份日志 + coverage-summary + report.md）。逐项复算：**11 项命中、0 项不符、1 项缺失**。缺失即 coverage。
- **`bundleSelfSha256`**：`hashes.json` 实际 sha256 = `b0ef7171eb16…`，与 `report.json.hashes.bundleSelfSha256` **一致**（true）。
- **`excluded` 自引用解释**：`["report.json","hashes.json","bundle.seal.json"]`。
  - `hashes.json` 排除自身 —— 正确且必要；
  - `report.json` 内含 `hashes.bundleSelfSha256`，若再被 `hashes.json` 收录即形成哈希环，**排除是逻辑必然**；
  - `bundle.seal.json` 承担 `bundle.sig` 角色，按 §5.2"除自身与 bundle.sig"同样应排除。
  - 结论：解释成立，但与 `§5.2`"记录除自身与 bundle.sig 外**全部**文件"有字面偏差，建议 `spec/33` 补一句"含自哈希字段的 report.json 一并排除"，属规范补丁，不判实现违规。
- **D1**（门禁全绿 + 机器校验）：**失败**（唯一原因：缺 artifact）。
- **D3**（coverage 分子/分母入证）：**通过** —— `coverage.lines = {covered:6917,total:7413,pct:93.3}`、`branches = {1586,1863,85.13}`，且带阈值 90/80 与 `pass:true`。
- **D6**（回滚证据）：**通过** —— `rollback.applicable=true`，4 步含 `revert a365f25 4cc3bfc → 3a358bf`、非 force push、136 用例复验、lock 不回退。
- **D7**（两方签名、id 不同）：**未满足** —— implementer `sam-implementer` 在，acceptance 为 `null`。

### 2.2 seal 诚实性（诚实，降级可接受）

- `bundle.seal.json.sha256` = `hashes.json` 实际 sha256 = `b0ef7171…`（复算一致）。
- 无伪造 `bundle.sig`；`missingReason` 引用 `§4.5`，`signedByAcceptance=false`。
- `report.json.amendments[0].reason` 明确"bundle.sig 待验收方补签……未伪造签名"，`signedBy=sam-implementer`。
- 判定：**接受降级，不判伪造**；正式 `bundle.sig` 由验收方在本轮结论后补签（见 B-2）。

### 2.3 数字真实性（通过）

自行复跑 `pnpm test:coverage`：

```text
Test Files 43 passed (43)
Tests      437 passed (437)
All files | 93.3 | 85.13 | 94.03 | 93.3
coverage-summary.json totals: lines 6917/7413 93.3；branches 1586/1863 85.13
```

- 分母包含 M1 新包：`workspace-fs` 9 个文件、`editor-host` 4 个文件、`agent-runtime` 39 个文件（共 72 个文件条目含 total），与自报“含 M1 后不再引用 93.67/84.99”一致。
- 合入 `b1c6d42` 仅改契约 1 行（`STREAM-MALFORMED` 可重试性），不新增/删除被测源文件，**分母不变**是合理的。
- 与上一轮 92.65/84.42 的差异来自分母纳入 M1 新包，不是数字漂移。

### 2.4 单一口径（通过）

- 新包内 grep `92.65|84.42|locked 44`：**0 命中**。
- 旧包 `20261102T210139Z-d753ea2/`：只新增 `SUPERSEDED.md`（+9 行），`report.md` 数字一字未改（diff 仅 SUPERSEDED）。
- 自报“旧包加 SUPERSEDED 不改历史数字”成立。旧包残留旧数字属历史证据，不构成“两套口径”。

### 2.5 合入与代码零改动（通过）

- `4cc3bfc` 双亲 = `41ba0a2` + `b1c6d42`（`b1c6d42` 即 `origin/main`）✓。
- `git diff --stat 4cc3bfc 8b57cfb -- ':!reports'` → **空**（证据提交未动源码）✓。
- `git diff --name-only origin/main origin/feat/m2-agent-runtime -- packages/contracts apps/desktop/src/preload tests.lock.json` → **空** ✓。
- `origin/main...branch` 非 reports 变更 = **54 文件，全部 `packages/agent-runtime/**`** ✓。
- `tests.lock.json` 23 条，`sha256=991a4d74…` 与 `report.hashes.testsLockSha256` 一致，**未自签** ✓。
- 报告 `changedFiles` 59 项中有 2 项 `inClaimScope=false`：`tsconfig.node.json`、`vitest.config.ts` —— 均系**合入 main（M1）带入**，对 main 的 diff 为空，不属 M2 越界写。

### 2.6 门禁自算（通过，G9 预期红）

| 门禁 | 我的退出码 | 数字 | 与自报 |
|---|---|---|---|
| G1 vitest | 0 | **43 文件 / 437 用例** | 一致 |
| G2 coverage | 0 | 6917/7413、1586/1863 | 一致 |
| G3/G4 tsc | 0 | 通过 | 一致 |
| G5 eslint | 0 | 通过（根配置） | 一致 |
| G6 ipc-ledger | 0 | 契约 16 / preload 16 / 差集 0 | 一致 |
| G7 no-skip | 0 | `count=0` | 一致 |
| G8 secrets | 0 | `allowed=0` | 一致 |
| G9 tests-lock | **1（预期）** | `locked=23 checked=62 drift=42` | 一致 |
| G10 contracts | 0 | 1 文件 / 15 用例 | 一致 |
| install | 0 | 但 `pnpm-lock.yaml` 被写脏（I-1） | 自报“已还原”仅指事后手工 revert |

drift 42 归因复算：**M0/`docs/acceptance` 8 条 + 桌面端既有 20 条（= main 28 条）+ agent-runtime 14 条** = 42，与"main 28 + M2 14"一致。

### 2.7 行为回归（通过）

三条指定回归单独复跑（`vitest run` 指定 3 文件）：

```text
✓ packages/agent-runtime/src/checkpoint/checkpoint.test.ts (11 tests)   # BI-01
✓ packages/agent-runtime/src/context/compaction.test.ts  (8 tests)     # BI-02
✓ packages/agent-runtime/src/state/rules.test.ts         (8 tests)     # BI-06
Test Files 3 passed (3)
```

- BI-01：用例标题覆盖「双文件全有或全无：缺 blob 预校验失败、两文件都不动」「写到一半失败用 pre_restore 回滚」「pre 快照丢失标 unavailable 阻断后续恢复」「kill -9 无半写」。
- BI-02：`compact(1..1)` 不得拆散 tool_call 与结果且不写事件；重叠区间只保留第一个 replace；写失败不留 replace。
- BI-06：单会话 1 / 全应用 2 超额抛 `ASTER-TASK-QUOTA-EXCEEDED`，`reasonCode` 同码。

合入 `b1c6d42` 未改坏这三条。

---

## 3. 可复算证据（命令 + 退出码）

```bash
# 结构与范围
git rev-list --parents -n1 4cc3bfc        # 4cc3bfc 41ba0a2 b1c6d42
git rev-list --parents -n1 8b57cfb        # 8b57cfb 4cc3bfc
git diff --stat 4cc3bfc 8b57cfb -- ':!reports'              # 空
git diff --name-only origin/main origin/feat/m2-agent-runtime -- packages/contracts apps/desktop/src/preload tests.lock.json   # 空
git diff --name-only origin/main...origin/feat/m2-agent-runtime | grep -v '^reports/'   # 54，全部 packages/agent-runtime

# 证据包
node scripts/gates/evidence-verify.mjs reports/M2-AGT/20261102T230017Z-4cc3bfc/report.json
# → exit 1：artifacts[10] 不存在（coverage/coverage-summary.json）
# 哈希复算：11/12 命中，0 不符，1 缺失；bundleSelfSha256 = b0ef7171…（一致）
# seal.sha256 = b0ef7171…（一致），sealedBy=implementer，signedByAcceptance=false

# 门禁与数字
corepack pnpm install --frozen-lockfile     # 0，但 pnpm-lock.yaml 被写脏 +4 行（I-1）
corepack pnpm test:coverage                 # 0 → 43 files / 437 tests；93.3 / 85.13
node scripts/gates/tests-lock.mjs --verify  # 1（预期）locked=23 checked=62 drift=42
node scripts/gates/ipc-ledger.mjs           # 0，16/16，差集 0
node scripts/gates/no-skip.mjs              # 0，count 0
node scripts/gates/secrets.mjs              # 0，allowed 0

# 回归
corepack pnpm exec vitest run --config vitest.config.ts \
  packages/agent-runtime/src/checkpoint/checkpoint.test.ts \
  packages/agent-runtime/src/context/compaction.test.ts \
  packages/agent-runtime/src/state/rules.test.ts        # 3 files passed（11/8/8）
```

---

## 4. 复审放行判据

1. `coverage/coverage-summary.json` 进入分支且 sha256 为 `0672160e…`（或重算后同步 `hashes.json`/`report.json` 并重封）。
2. `evidence-verify <report.json>` → **exit 0**（仅允许 `acceptance=null` 警告）。
3. 验收方补签 `bundle.sig`，`signoff.acceptance` 与 `signoff.implementer` 两个不同 `id`（D7）。
4. 其余项无需重验（本轮已逐项通过），只需 `git diff` 确认证据提交未动源码。

满足 1–2 且 3 由验收流程完成后即 **GREEN**；本次因 1 未满足判 **PENDING-FIX**。

---

## 5. 合入 #7 对 #6 的影响（预判，供集成排序）

> #6 = 管理端 `feat/admin-console`（当前落后 main 25 提交、私建 vitest 配置）。

1. **覆盖率分母**：合入 #7 后，根覆盖率分母新增 `packages/agent-runtime` 39 个文件（总 72 条目、6917/7413）。#6 若重算覆盖率，其旧数字不再可比；且 #6 的 `apps/admin-console/src` 目前**不在**根覆盖率 `include` 内（SC-4 待修），合并顺序上应先合 #7、再由集成方一次性把管理端纳入根配置后重采。
2. **文件交集**：两分支源码交集为 **0**（#7 只 `packages/agent-runtime/**`；#6 只 `apps/admin-console/**`）。冲突点集中在共享资产：`pnpm-lock.yaml`、根 `vitest.config.ts`、`tests.lock.json`、`reports/**`。
3. **lock importer**：当前 `pnpm install --frozen-lockfile` 已会为 `editor-host`/`workspace-fs` 补空 importer（I-1）；#6 再引入 `apps/admin-console` importer。两次合并后必须由集成方**一次性**重生成 lock 并提交，否则任何 frozen install 都会写脏。
4. **tests-lock**：合并 #7 后 drift=42（main 28 + M2 14）；再合 #6 增加 4 条 → 建议统一重签为 23 + 46 = **69 条**，避免两次重签。
5. **合并顺序**：#7 已 merge main（`b1c6d42`），#6 仍基于 `fd61e12`。建议 **先合 #7**，再让 #6 rebase 到含 #7 的 main，最后统一处理 lock / 根 vitest / tests-lock 重签。

---

## 6. 与自报差异一览

| 自报 | 实测 | 判定 |
|---|---|---|
| `evidence-verify` exit 0 | **exit 1**（coverage artifact 缺失） | **不实**（本轮唯一阻塞） |
| status=PENDING-ACCEPTANCE | 一致 | 属实 |
| 43 文件 / 437 用例 | 一致 | 属实 |
| 6917/7413、1586/1863 | 一致，含 M1 包 | 属实 |
| 10 条 gates 含 G9 fail | 一致（9 pass + 1 fail） | 属实 |
| `bundle.sig` 未伪造 | 一致（seal 哈希与 hashes 一致） | 属实 |
| 旧包 SUPERSEDED 不改数字 | 一致（仅 +SUPERSEDED.md） | 属实 |
| drift 42 = main 28 + M2 14 | 一致 | 属实 |
| install 写脏已还原 | install 确实写脏；还原是手工 revert | 属实但需集成方根治（I-1） |
| `4cc3bfc` 合入 main | 双亲正确、对 main 源码零差异 | 属实 |
| report.md §7 “evidence-verify exit 0” | 与实测不符 | 需随修复更正 |
| report.md §5 把回滚标为 D7 | spec 中回滚为 D6、D7 为签名 | 文字错误，非实质 |
