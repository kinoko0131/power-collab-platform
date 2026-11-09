# M2-AGT 第三轮验收结论

- 模块 / 里程碑：M2 / AGT（Agent 运行时）
- 分支：`feat/m2-agent-runtime`（PR #7，未合并）
- 复核 HEAD：`41ba0a28`（merge commit `a365f25`，父 `3a358bc` + main `5b34744`）
- 验收日期：2026-11-03（UTC+8）
- 验收方：接受独立复核的 acceptance-agent（与实现方上下文隔离）
- 复核方式：`git worktree add --detach /tmp/m2-r3 41ba0a2` + `corepack pnpm install`，全部命令自跑，不采信实现方自述
- 采集环境：macOS Darwin 25.x，Node `v22.23.2`，pnpm `9.12.3`，Vitest `2.1.9`

---

## 结论

**PENDING-FIX**

代码层面（合入真实性、契约对齐、门禁、行为回归、越界）**全部通过**，无一项可判 RED。
唯一阻塞是**交付证据包不合规**：本轮证据包是 markdown-only（`reports/M2-AGT/20261102T210139Z-d753ea2/` 内仅 `report.md`），无 `report.json` / `hashes.json` / `logs/` / `bundle.sig`，按 `spec/33 §2.2 D1/D3/D6/D7` 与 `§5.4 #3/#6` 属「命中即 RED」的不合格证据包，必须先补齐才能进入验收签署。

> 一句话：**代码可合入，证据不可签**。补齐结构化证据包 + `tests.lock` 统一重签后，本轮即可转 GREEN。

---

## 一、七项必验结论表

| # | 必验项 | 结论 | 关键实测 |
|---|---|---|---|
| 1 | 合入真实性 | **通过** | `a365f25` 双亲 `3a358bc`+`5b34744`；`merge-tree` 自动树 `f24d389` == 实际树 `f24d389`（零冲突零手工）；`3a358bc→a365f25` 对 `packages/agent-runtime` 空 diff；对 `5b34744` 的 contracts/preload/vitest.config/tests.lock 全部 0 行；锁 23 条 |
| 2 | 契约对齐不许回退 | **通过** | 契约 1 文件/15 用例 exit 0；旧码 `ASTER-FS-NOT-DIRECTORY` 在 M2 范围 **0** 命中；10 个点名码 retryable 与注册表逐项一致；3 组变异测试全部变红（硬编码 / 取反 / 未登记码） |
| 3 | 证据包是否合格 | **不通过（唯一阻塞 B1）** | 包内仅 `report.md`；`gate:evidence-verify <dir>/report.json` → **exit 2 / ENV_ERROR / 报告文件不存在**；命中 §5.4 **#3**（覆盖率只有百分比）与 **#6**（签名缺失） |
| 4 | 门禁自算 | **通过** | tsc×2 / eslint / prettier / vitest / coverage / ipc-ledger / no-skip / secrets 全 exit 0；vitest **43 文件 437 用例**；覆盖率 **93.3% / 85.13%**（分子分母自取）；tests-lock exit 1，drift **42 = main 28 + M2 14**（逐条归因） |
| 5 | lock 写脏 | **通过（已还原）** | `install --frozen-lockfile` exit 0 仍追加 `packages/editor-host: {}`、`packages/workspace-fs: {}`；`git checkout -- pnpm-lock.yaml` 已还原，最终工作树干净 |
| 6 | 行为回归 BI-01~BI-06 | **通过 6/6** | 六条关键用例逐条 `-t` 过滤执行，全部 exit 0（双文件原子恢复 2 passed、compact 拆区间外 1、async 假值 1、真并行 1、T02 schema 守卫 1、quota fail-closed 1） |
| 7 | 越界 | **通过** | `5b34744..41ba0a2` 共 57 文件 = 54 `packages/agent-runtime` + 3 `reports/M2-AGT`；根目录文件 **0**；M1 业务目录（workspace-fs / editor-host）命中 **0**；最终提交 `41ba0a2` 仅改 `report.md` |

---

## 二、逐项证据

### 1. 合入真实性（通过）

```
$ git log --parents -1 a365f25
a365f25a237151d8cf5ca4a79ecfee0a4aaf169c 3a358bcddcdc8c4702d972dc0d1b7fedec29365d 5b34744e8139c68241b59711d066d3fa372cfc55
                    ↑ 父1 = M2 时任 HEAD        ↑ 父2 = main

$ git merge-tree --write-tree 3a358bc 5b34744
auto=f24d38981ce47389375998350d22d79c05b956ce
$ git rev-parse a365f25^{tree}
real=f24d38981ce47389375998350d22d79c05b956ce        # 完全相等 → 零冲突、零手工介入

$ git diff 3a358bc a365f25 -- packages/agent-runtime | wc -l
0                                                    # 合入未改 M2 源码

$ git diff 5b34744 41ba0a2 -- <以下 4 路径> | wc -l
packages/contracts 0 / apps/desktop/src/preload 0 / vitest.config.ts 0 / tests.lock.json 0
```

- `tests.lock.json` 条目数 = **23**，与 main 完全一致（`git diff 5b34744 41ba0a2 -- tests.lock.json` 0 行）。
- 实现方自述「冲突 0」「合入前后无 diff」「锁取 main 23 条」**三项均被独立证实**。
- 证据：[merge-verify.txt](logs/merge-verify.txt)

### 2. 契约对齐不许回退（通过）

```
$ corepack pnpm vitest run packages/contracts/test
 Test Files  1 passed (1)
      Tests  15 passed (15)      exit 0
```

- 旧码 `ASTER-FS-NOT-DIRECTORY` 全仓 7 处命中，全部落在 `packages/contracts/src/errors.ts`（弃用登记与注释）与 `packages/contracts/src/ipc/host.ts`；**`packages/agent-runtime` 命中 0**，符合「M2 不引用旧码」。
- 实现层没有第二份 retryable：`packages/agent-runtime/src/errors.ts` 的唯一赋值是 `this.retryable = definition.retryable;`，来源 `ERROR_REGISTRY`。
- 点名码实测值（与契约注册表逐项一致）：

| 错误码 | retryable | 判定 |
|---|---|---|
| `ASTER-MODEL-CONTEXT` | false | 一致 |
| `ASTER-FS-CHANGED` | false | 一致 |
| `ASTER-APPROVAL-EXPIRED` | false | 一致 |
| `ASTER-CKPT-NOT-FOUND` | false | 一致 |
| `ASTER-CKPT-CORRUPT` | false | 一致 |
| `ASTER-CKPT-CONFLICT` | true | 一致 |
| `ASTER-CKPT-ROLLBACK-FAILED` | false | 一致 |
| `ASTER-TASK-QUOTA-EXCEEDED` | true | 一致 |
| `ASTER-TASK-STATE-INVALID` | false | 一致 |
| `ASTER-MODEL-UNKNOWN` | false | 一致 |

- 变异测试（逐条实跑）：

| 变异 | 期望 | 实测 |
|---|---|---|
| `this.retryable = false`（硬编码） | errors.test 红 | **1 failed \| 1 passed**，命中 |
| `this.retryable = !definition.retryable`（取反） | errors.test 红 | **2 failed**，命中 |
| 新增未登记码 `ASTER-MODEL-FOO` | tsc 红 | **exit 2，TS2820 + TS2551**，编译期闭集命中 |

> 说明：变异后均 `git checkout` 还原，工作树最终干净。注意变异 1/2 的「红」依赖 `errors.test.ts` 的**注册表比对路径**，而非绝对值断言——若未来把比对改成纯硬编码期望值，检测力会下降，建议后续保持现有风格。
- 证据：[contract-check.txt](logs/contract-check.txt)

### 3. 证据包是否合格（**不通过，唯一阻塞**）

**实测**：

```
$ ls reports/M2-AGT/20261102T210139Z-d753ea2/
report.md          # 26541B，仅此 1 个文件
$ find reports/M2-AGT -name "*.json" -o -name "hashes*"
（0 命中）

$ corepack pnpm gate:evidence-verify reports/M2-AGT/20261102T210139Z-d753ea2/report.json
[evidence-verify] 证据包不存在：…/report.json
{ "ok": false, "error": "ENV_ERROR", "message": "报告文件不存在：…/report.json",
  "checked": { "artifacts": 0, "gates": 0, "cases": 0 } }
REAL_EXIT=2
```

实现方自述「markdown 形态、无 report.json、evidence-verify exit 2」**属实**（我一开始误记为 exit 1，已修正：传目录才 exit 1 / EISDIR，传规范入参 `report.json` 是 exit 2）。

**规范依据（原文直引，非印象）**：

- `§4.5` 证据包目录结构（L326-340）明确要求：
  `├─ report.json # 唯一真相（schema 见第 5 节）`、`├─ logs/<commandId>.log`、`├─ hashes.json # 除自身外全部文件 sha256`、`└─ bundle.sig # acceptance-agent 对 hashes.json 的签名`
- `§2.2` DoD（L145/147/150/151）：
  - D1「证据包通过机器校验」→ `pnpm gate:evidence-verify docs/acceptance/<module>/<date>-<version>/report.json`
  - D3「覆盖率达标，且数值（含分母）写入证据」→ `report.json coverage.lines 有分子/分母`
  - D6「回滚证据存在」→ `report.json rollback 字段`
  - D7「implementer 与 acceptance-agent 两方签名均在，且身份不同」→ `report.json signoff 两个不同 id`
- `§5.2`（L715-719）：校验命令、`bundle.sig` 签名、`hashes.json` 自哈希、`bundleSelfSha256`。
- `§5.4` 不合格证据包（7 种，命中即 RED）（L737-747）：
  - **#3 覆盖率只有百分比，无分子/分母**
  - **#6 签名缺失，或实现方与验收方 id 相同**
- `§10.1`（L967/970/974）：`覆盖率（行/分支，含分子分母）`、`证据路径 + 包哈希`、`签名` 均为**必填**。

**本轮包的具体命中**：

| 条款 | 命中情况 |
|---|---|
| §5.4 #3 | `report.md` §7 仅写「93.3% / 85.13%」，无分子/分母（验收方自跑 `coverage-summary.json`：lines 6917/7413、statements 6917/7413、branches 1586/1863、functions 394/419） |
| §5.4 #6 | 末尾只有「作者：Sam（@sam）」，无 acceptance-agent 签名位 |
| §2.2 D1 | `evidence-verify` 无法执行（无 report.json） |
| §2.2 D6 | 无 `report.json.rollback` 字段 |
| §10.1 | 无「包哈希」 |
| §5.4 #7 | 无法判定（无 `hashes.json`），不能算通过 |

> **不存在「markdown-only 被许可」的条文**。我通读 `§4.5 / §5.1 / §5.2 / §2.2 / §10.1`，全部以 `report.json` 为机器判据载体；`§6.1` 只规定「implementer 在 `docs/acceptance/**` 只写 `report.md`」，那是**写入权限**约束，不是「只需 report.md」的豁免。

**因此判 PENDING-FIX，须补齐（参照 M1 合规样板 `reports/M1-WKS/20261102T203221Z-dcb58ba/`：`report.json` + `hashes.json` + `logs/` + 截图/claim）**：

1. `report.json`：`schemaVersion=1.0`、`taskId`、`runId`、`milestone=M2`、`status=PENDING-ACCEPTANCE`、`reqs[]`、`claim`、`implementer`、`git{baseSha,headSha}`、`env{...environmentId}`、`changedFiles[]`、`gates[]`（每条含 `exitCode`/`logPath`/`logSha256`）、`cases[]`、`coverage{lines{covered,total,pct},branches{...},thresholds}`、`artifacts[]`、`rollback`、`testsLockWaivers[]`、`hashes{testsLockSha256,bundleSelfSha256}`、`signoff{implementer, acceptance:null}`
2. `hashes.json`：除自身与 `bundle.sig` 外全部文件 sha256。
3. `logs/<commandId>.log`：每条门禁命令一份，含退出码与耗时。
4. 复核通过后由 acceptance-agent 写 `bundle.sig` 与 `signoff.acceptance`（**实现方不得自签**）。

- 证据：[evidence-pack.txt](logs/evidence-pack.txt)

### 4. 门禁自算（通过）

| 门禁 | 命令 | exit | 实测 |
|---|---|---|---|
| tsc(node) | `tsc -p tsconfig.node.json` | 0 | 0 行输出 |
| tsc(renderer) | `tsc -p tsconfig.renderer.json` | 0 | 0 行输出 |
| eslint | `eslint .` | 0 | — |
| prettier | `prettier --check .` | 0 | — |
| vitest | `corepack pnpm g1` | 0 | **Test Files 43 passed / Tests 437 passed** |
| coverage | `corepack pnpm test:coverage` | 0 | lines **93.3%**、branches **85.13%**、functions 94.03%、statements 93.3% |
| ipc-ledger | `corepack pnpm gate:ipc-ledger` | 0 | 16 频道；`preloadOnly=[]` `mainOnly=[]` `contractMissing=[]`（差集 0） |
| no-skip | `corepack pnpm gate:no-skip` | 0 | `hits=[]`，count 0 |
| secrets | `corepack pnpm gate:secrets` | 0 | `scanned=230`，`hits=[]` |
| tests-lock | `corepack pnpm gate:tests-lock --verify` | 1 | `locked=23 checked=62 testFiles=52 drift=42`（39 new + 3 changed） |

**drift 42 逐条归因（含 main 独立复现）**：

- `main@5b34744` 在 `/tmp/m2-main28` 单独检出：`locked=23 checked=48 testFiles=38 drift=28 = new 25 + changed 3`
  - new 25：`apps/desktop` 4 + `docs/acceptance/M0-scaffold` 8 + `packages/editor-host` 4 + `packages/workspace-fs` 9
  - changed 3：`handlers.test.ts`、`preload/api.test.ts`、`contracts.test.ts`
- M2 新增 **14**，**全部**位于 `packages/agent-runtime/src/**`（checkpoint / context / errors / events / fs / state / tool-bus / tools 的 `*.test.ts`）
- 合计：new 25+14=**39**，changed 3（共享不重复计），**42** ✓

> 结论：实现方自述「43 文件/437 用例」「覆盖率 93.3/85.13」「ipc 差集 0」「drift 42 = 28 + 14」**全部被独立复现**。`-t` 过滤出现的 `skipped` 是过滤态，不是 `.skip` 遗留（`no-skip hits=[]` 独立佐证）。
- 证据：[gates-selfrun.txt](logs/gates-selfrun.txt)、[tests-lock.txt](logs/tests-lock.txt)

### 5. lock 写脏（通过，已还原）

```
$ corepack pnpm install --frozen-lockfile --offline
Lockfile is up to date, resolution step is skipped
Done in 378ms                    INSTALL_EXIT=0
$ git status --porcelain
 M pnpm-lock.yaml                # 仍被写脏
$ git diff pnpm-lock.yaml
+  packages/editor-host: {}
+  packages/workspace-fs: {}
$ git checkout -- pnpm-lock.yaml
$ git status --porcelain
（空）                            RESTORED_OK
```

- 事实：pnpm `9.12.3` 在 `--frozen-lockfile` 下、**退出码 0**，仍为 M1 新增的两个工作区包补空 importer。这是 pnpm 行为，不是 M2 实现缺陷。
- 工作树已还原；`tests.lock.json` 与 lock 写脏是**两件不同的事**，后者与 drift 无关。
- 合并 #7 前须注意：该 2 行应随 M1/统一重签 PR 一次性补齐，**不得夹带在 M2 的 lock 变更中**（SC-6）。
- 证据：[lock.txt](logs/lock.txt)

### 6. 行为回归 BI-01~BI-06（通过 6/6）

| 项 | 关键用例 | 文件 | 结果 |
|---|---|---|---|
| BI-01 checkpoint 双文件原子恢复 | `-t "双文件"` | `checkpoint/checkpoint.test.ts` | 2 passed，exit 0 |
| BI-02 `compact(1..1)` 拒绝 | `-t "拆到区间外"` | `context/compaction.test.ts` | 1 passed，exit 0 |
| BI-03 `verifyCheckpoint` async false 放行 | `-t "async 假值"` | `tool-bus/bus.test.ts` | 1 passed，exit 0 |
| BI-04 `barrierKey` 并行 | `-t "真并行"` | `tool-bus/bus.test.ts` | 1 passed，exit 0 |
| BI-05 `plan_schema_valid` | `-t "T02 只有通过 schema"` | `state/task-machine.test.ts` | 1 passed，exit 0 |
| BI-06 quota 抛 `ASTER-TASK-QUOTA-EXCEEDED` | `-t "超额 fail-closed"` | `state/rules.test.ts` | 1 passed，exit 0 |

合入 main（`5b34744`）未改变 M2 行为。
- 证据：[behavior.txt](logs/behavior.txt)

### 7. 越界（通过）

```
$ git diff --name-only 5b34744 41ba0a2 | wc -l
57
  54 packages/agent-runtime/**
   3 reports/M2-AGT/**
根目录文件 = 0
packages/workspace-fs|packages/editor-host 命中 = 0
$ git show --stat 41ba0a2
reports/M2-AGT/20261102T210139Z-d753ea2/report.md | 97 +
```

变更严格落在 M2 范围 + 自证 reports，未触碰 M1 业务目录、未触碰根配置/契约/preload。
- 证据：[merge-verify.txt](logs/merge-verify.txt)

---

## 三、实现方自述与实测的差异（事实勘误）

| 自述 | 实测 | 说明 |
|---|---|---|
| 「evidence-verify exit 2」 | **exit 2**（传 `report.json`） | 属实。验收方一度记成 exit 1（那是传目录的 EISDIR 分支），已修正 |
| `report.md` §3「locked 44 / checked 44 / drift=5」 | 实为 **locked 23 / checked 62 / drift=42** | **报告内部自相矛盾**：§3（第 142 行）仍是第二轮口径；§7.5（第 344 行起）已更新为 42。同一文件两套数字 |
| `report.md` §3「覆盖率 92.65% / 84.42%」 | 实为 **93.3% / 85.13%** | 同上，§3 未同步；§7 第 346 行才是本轮真值 |
| `report.md` 状态「PENDING-RESIGN」 | 不在 `§2.3` 状态枚举内 | 枚举仅 BLOCKED / RED / PENDING-ACCEPTANCE / ACCEPTING / PENDING-FIX / PENDING-REVIEW / GREEN；`PENDING-RESIGN` 属自造状态 |
| runId `20261102T210139Z-d753ea2` | 复核对象 HEAD 为 `41ba0a2` | runId 里固化的是修复轮次 head，非最终 head；`report.json.git.headSha` 须与验收 HEAD 对齐或注明 |

> 以上 4 项**不构成代码 RED**，但都是「证据包不可签」的组成部分，补包时必须一并修正（§2.2 D1 要求「命令与门禁表一致」）。

---

## 四、整改清单

### 实现方须修（阻塞转 GREEN）

1. **B1-1 补结构化证据包**：在 `reports/M2-AGT/20261102T210139Z-d753ea2/`（或按 `§4.5` 迁到 `docs/acceptance/agt/<date>-task-m2/`）补齐 `report.json`、`hashes.json`、`logs/`；字段按 §5.1，覆盖率写分子/分母，`gates[].exitCode` 逐条落，`rollback` 填「不适用 + 理由」或演练记录。
2. **B1-2 修正 report.md 内部矛盾**：§3 的 `locked 44 / drift 5 / 92.65 / 84.42` 与 §7 的 `23 / 42 / 93.3 / 85.13` 必须统一为同一轮口径；状态改为枚举值（建议 `PENDING-ACCEPTANCE`）。
3. **B1-3 明确 head 对应关系**：report.json `git.headSha` = `41ba0a2`，并在 `runId`/说明中标注 runId 的 `d753ea2` 是修复轮 head。

### 集成方/验收方须做

4. **tests-lock 统一重签**：`§6.2` 要求由 verifier 单独 PR（分支 `test/<taskId>-acceptance`）+ `verifier-ticket`，写入 `report.json.testsLockWaivers[]`。禁止实现方自签（本轮 AI-01 已回退，须保持）。
5. **lock 两行 importer**：与 M1 侧/统一重签 PR 合并处理，不夹带进 M2。
6. **签 `bundle.sig` + `signoff.acceptance`**：补齐包复核通过后，由 acceptance-agent 写；`status=GREEN` 只能由 acceptance-agent 在 `verdict=approved` 后写入（§5.2-3）。

---

## 五、合并 #7 对 #6 的影响（参考，本轮非 GREEN）

> 前提：`#6` = `feat/m3-gateway-identity`（当前 HEAD `32b3527`，已含 main `5b34744`）。

| 维度 | 实测结论 |
|---|---|
| 文件交集 | **0**（M2 只动 `packages/agent-runtime` + `reports/M2-AGT`；M3 动 `apps/desktop`/`model-provider`/`settings`/`identity*`/`fixtures`/`docs`/`contracts`） |
| 冲突预演 | `git merge-tree --write-tree feat/m3-gateway-identity 41ba0a2` → 无 CONFLICT 输出，写出树 `31eb6c6` |
| 根配置 | main `a81f748→5b34744` 对 `vitest.config.ts`/`tests.lock.json`/`package.json`/`pnpm-lock.yaml`/`turbo.json`/`eslint.config.js` **均 0 行改动**；M2、M3 相对 main 对这些文件也 **均 0 行** → 合并后根配置仍单一份 |
| tests.lock | 二者都未改锁；合并后 drift 为并集：main 28 + M2 14 + M3 新增（M3 涉 26 个 `*test.ts`，其中多数为新增）→ 只能在最终合并树一次性重签 |
| 覆盖率 | M2 引入 `agent-runtime` 源码/测试；M3 引入 `model-provider`/`settings`/`identity-client` → **合并后覆盖率分母会再变**，#6 已采数字不能直接沿用，须在合并树重采 |
| 契约 | M3 动了 `packages/contracts`（2 文件，含 `STREAM-MALFORMED` 语义修正，尚未闭环见 M3-r4）；M2 对 contracts **0 行** → 合并不会把 M3 的契约改动带回 M2，但合并顺序上建议 **先 #6 后 #7 或反之都不冲突**，最终以合并树跑一次 `vitest run packages/contracts/test` + 契约 80 码对齐为准 |
| 证据包 | 各自证据包 base 不同，合并后需在合并树重跑一次全量门禁，产出**新的 runId 证据包**；旧包保留（§5.2 只允许追加，不得覆盖） |

**风险提示（低）**：
- 二者都新增测试文件，`tests.lock.json` 的 `checked` 基数会从 62 涨到 ~80+，重签时必须用合并树的真实 `testFiles` 清单一次性生成，**禁止分批签**（否则第二批会导致第一批哈希失效）。
- M3 的 `STREAM-MALFORMED` 语义争议（M3-r4 B2）仍在，若先合 #7 再合 #6，不影响 M2，但会在最终合并树引出一次契约复检。

---

## 六、证据文件索引

| 文件 | 内容 |
|---|---|
| [logs/merge-verify.txt](logs/merge-verify.txt) | 父提交、空 diff、merge-tree 相等、锁 23、57 文件、越界 0 |
| [logs/contract-check.txt](logs/contract-check.txt) | 契约 15 用例、旧码命中面、10 码 retryable、3 组变异 |
| [logs/gates-selfrun.txt](logs/gates-selfrun.txt) | 10 项门禁自跑 exit 与数字 |
| [logs/tests-lock.txt](logs/tests-lock.txt) | drift 42 逐条归因 + main 28 独立复现 |
| [logs/evidence-pack.txt](logs/evidence-pack.txt) | 证据包清单、evidence-verify 实际退出码、规范原文、命中条款 |
| [logs/behavior.txt](logs/behavior.txt) | BI-01~BI-06 六条关键用例执行记录 |
| [logs/lock.txt](logs/lock.txt) | `--frozen-lockfile` 写脏复现与还原 |

---

作者：Sam（@sam）
