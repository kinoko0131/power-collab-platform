# M3-MDL 第三轮定点复核（m3-r3）验收结论

- **复核对象**：PR #6 / 分支 `feat/m3-gateway-identity` / head `c835c54e6a818ea969fee9602d9a6d6fd4c17ea6`（未合并）
- **上一轮基线**：`38a7bc3`（r2，见 `../2026-11-03-m3-r2/verdict.md`）
- **隔离工作树**：`/tmp/m3-r3`（detached at `c835c54`，工作树干净）
- **复核范围**：仅两处增量（身份包 `test` 脚本、证据包补报 `gate:scope` / `gate:tests-lock`）。BI-1~BI-6 行为面已在 r2 通过，本轮不重跑
- **复核方式**：**新建 `2026-11-03-m3-r3/`，不追加到 r2**。因为 r3 是「增量定点复核」，口径与 r2 的全量行为复验不同；保留 r2 原文不动，便于逐轮追溯
- **复核人**：Sam（@sam）
- **结论：`GREEN`**（唯一红项 `gate:tests-lock` 归「合并阶段统一重签」，不属实现方返工）

> **M3 功能面可合入，锁留合并阶段统一签。**

---

## 0. 本轮独立实测汇总

| # | 核验点 | 命令 | 退出码 | 实测结果 |
| --- | --- | --- | --- | --- |
| 1 | 身份包测试真跑 | `corepack pnpm -C services/identity test` | **0** | **4 文件 / 28 用例**全过 |
| 2 | 根配置字节未变 | `git diff 38a7bc3..c835c54 -- vitest.config.ts \| wc -l` | 0 | **0 行**，字节未变 |
| 3 | 无第二套阈值 | 全仓 `vitest.config.*` 扫描 | — | 仅根 `vitest.config.ts:60` 一处 `thresholds` |
| 4 | 增量越界 | `git diff 38a7bc3..c835c54 --name-only` | 0 | **8 文件**，无 lock/根配置/contracts/preload |
| 5 | 证据包哈希自校验 | 自算 sha256 比对 `hashes.json` | 0 | **20/20 匹配**，0 缺失 0 不符 |
| 6 | 证据包门禁 | `corepack pnpm gate:evidence-verify reports/M3-MDL/.../report.json` | **0** | `ok=true`，`artifacts=20 / gates=15 / cases=8` |
| 7 | 预验收合规 | 读 `report.json.signoff` | — | `acceptance=null`，`status=PENDING-ACCEPTANCE` |
| 8 | tests-lock 非粉饰 | 独立重跑 `corepack pnpm gate:tests-lock` | **1** | `locked=23 checked=87 testFiles=45 **drift=64**` |
| 9 | M0 同源性 | 比对 M2 重签锁 vs M3 树当前文件 | — | **8/8 哈希逐字节一致** |

---

## 1. 声明一：身份包 `test` 脚本（属实）

### 1.1 精确改动

```diff
- "test": "vitest run --config vitest.config.ts"
+ "test": "cd ../.. && vitest run --config vitest.config.ts services/identity"
```

改动的**必要性**成立：`services/identity/` 目录下**没有** `vitest.config.ts`（实测 `ls services/identity/` 仅 `package.json / src / test / tsconfig.json`）。旧脚本在包内 cwd 下解析 `--config vitest.config.ts` 会直接失败（这正是 r2 记录的「脚本悬空 exit 1」）。`cd ../..` 回到仓库根后，配置可解析；末端位置参数 `services/identity` 只把该包用例筛进运行集，不会误跑全仓。

### 1.2 真跑结果（未采信实现方自述）

```
corepack pnpm -C services/identity test
→ EXIT=0
→ Test Files  4 passed (4)
→      Tests  28 passed (28)
```

- 4 个文件：`profile.test.ts(5) / scenarios.test.ts(12) / extra.test.ts(9) / http.test.ts(2)`，合计 28，与声称一致。
- pnpm 版本按 `package.json` 的 `packageManager: pnpm@9.12.3` 解析（`corepack pnpm --version` = 9.12.3），排除「换 pnpm 版本凑绿」。
- 日志：[logs/identity-pkg-test.txt](logs/identity-pkg-test.txt)

### 1.3 未偷偷引入第二套阈值（属实）

- 全仓 `vitest.config.*` 仅 3 类：根 `vitest.config.ts`；`docs/acceptance/M0-scaffold/*/cases/vitest.accept.config.ts`（M0 历史验收夹具，实测**不含** `thresholds`）。
- `grep -rn thresholds` 命中仅 `vitest.config.ts`（第 8/11 行注释 + 第 60 行真实配置）。
- `services/identity/package.json` 无 `coverage` 段、无 `thresholds`，且该脚本是 `vitest run`（非 `--coverage`），不会触发阈值判定。
- 根 `include` 确实已含 `services/**/*.test.ts`（第 32 行），故本分支**无需改根配置**；实测根配置在 `38a7bc3..c835c54` 之间 **0 行变更**。

---

## 2. 声明二：证据包补报（属实）

### 2.1 `report.json` 15 条 gate，唯一红项为 tests-lock

| id | exit | result | log |
| --- | --- | --- | --- |
| G1 | 0 | pass | `logs/01-tsc-node.txt` |
| G1 | 0 | pass | `logs/02-tsc-renderer.txt` |
| G1 | 0 | pass | `logs/07-tsc-identity.txt` |
| G1 | 0 | pass | `logs/03-eslint.txt` |
| G1 | 0 | pass | `logs/04-prettier-branch.txt` |
| G1 | 0 | pass | `logs/05-vitest-main.txt` |
| G3 | 0 | pass | `logs/06-coverage.txt` |
| G4 | 0 | pass | `logs/08-gate-doctor.txt` |
| G4 | 0 | pass | `logs/09-gate-no-skip.txt` |
| G4 | 0 | pass | `logs/10-gate-secrets.txt` |
| G4 | 0 | pass | `logs/11-gate-ipc-ledger.txt` |
| G4 | 0 | pass | `logs/12-gate-coverage-core.txt` |
| G4 | **0** | **pass** | `logs/13-gate-scope.txt` |
| G4 | **1** | **fail** | `logs/14-gate-tests-lock.txt` |
| G1 | 0 | pass | `logs/15-identity-pkg-test.txt` |

- `gate:scope`：`[scope] 变更 140 个，范围内 140 个，越界 0 个`（140/140，exit 0）。
- `gate:tests-lock`：**记为 fail、exit 1**，未被写成 pass，也未被塞进 amendments 洗绿。**不粉饰**成立。

### 2.2 哈希自校验（对用户预期的口径修正）

用户预期「15/15 或 17/17」，**实测为 20 条**：`hashes.json` 的 `files` 覆盖 15 份 gate 日志 + `report.md`、`contract-requests.md`、`ui-preview.html`、`logs/coverage-summary.json`、`claim.json` = **20 个受控产物**。

```
自算 sha256 逐条比对：total=20 ok=20 missing=0 mismatch=0
```

日志：[logs/hashes-selfcheck.txt](logs/hashes-selfcheck.txt)

### 2.3 `evidence-verify` 与 `acceptance=null`

```
corepack pnpm gate:evidence-verify reports/M3-MDL/20261103T051500Z-af6fcb0/report.json
→ EXIT=0
→ {"ok":true,"errors":[],"warnings":["signoff.acceptance 为 null：status=PENDING-ACCEPTANCE 尚未验收，按 spec/33 §5.2 不得伪造验收签名"]}
→ checked:{artifacts:20, gates:15, cases:8}
```

`report.json.signoff = { implementer: {...}, acceptance: null }`，`status = PENDING-ACCEPTANCE`，**符合** spec/33 §5.2 的预验收口径（实现方不得自签）。

> 注：`evidence-verify` 的正确入参是 **report.json 路径**（`--claim` 不是该脚本参数，误用会 exit 2 / ENV_ERROR）。日志：[logs/evidence-verify.txt](logs/evidence-verify.txt)

---

## 3. 增量越界检查（无越界）

`git diff 38a7bc3..c835c54 --name-only` = **8 个文件**：

```
services/identity/package.json
reports/M3-MDL/20261103T051500Z-af6fcb0/report.json
reports/M3-MDL/20261103T051500Z-af6fcb0/report.md
reports/M3-MDL/20261103T051500Z-af6fcb0/hashes.json
reports/M3-MDL/20261103T051500Z-af6fcb0/logs/13-gate-scope.txt
reports/M3-MDL/20261103T051500Z-af6fcb0/logs/14-gate-tests-lock.txt
reports/M3-MDL/20261103T051500Z-af6fcb0/logs/15-identity-pkg-test.txt
reports/M3-MDL/20261103T051500Z-af6fcb0/logs/_meta.tsv
```

- `pnpm-lock.yaml`：**未出现**
- 根配置（`vitest.config.ts` / `tsconfig*.json` / 根 `package.json`）：**未出现**
- `packages/contracts/**`：**未出现**
- `apps/desktop/src/preload/**`：**未出现**
- 统计：8 文件 / +910 / −13，全部落在「身份包脚本 + M3 证据包」范围内，符合 spec/35 SC-6（依赖变更未与源码混提）。

日志：[logs/increment-diff.txt](logs/increment-diff.txt)

---

## 4. drift 64 构成与 M0 同源性

### 4.1 构成（独立重跑复现，非照抄日志）

```
corepack pnpm gate:tests-lock
→ EXIT=1
→ ok=false mode=verify locked=23 checked=87 testFiles=45 drift=64
```

| 类别 | 条数 | 明细 |
| --- | --- | --- |
| M0 历史基线（`docs/acceptance/M0-scaffold/**`） | **8** | 5507a51 ×3、857dc07 ×3、85f8147 ×2 |
| M3 fixtures（`fixtures/mock/**`） | **32** | idp.dingtalk 10、model.deepseek-v1 11、model.private-v1 11 |
| M3 包测试 | **19** | identity-client 4、model-provider 7、settings 4、services/identity 4 |
| M3 主进程服务测试 | **5** | model-gateway 4、settings-service 1 |
| **合计** | **64** | 8 + 32 + 19 + 5 |

日志：[logs/tests-lock-verify-selfrun.txt](logs/tests-lock-verify-selfrun.txt)、[logs/drift-breakdown.txt](logs/drift-breakdown.txt)

### 4.2 8 条 M0 与 M2 重签的 8 条：**同源，且内容逐字节一致**

- M2 验收方重签锁（`d52a84b`，分支 `test/M2-AGT-acceptance`）共 44 条，其中 **M0 条目正好 8 条**，路径与 M3 的 8 条**完全相同**（`diff` 无差异）。
- 用 M2 锁里的 sha256 与 **M3 树当前文件**逐条重算比对：**8/8 一致**，无一条内容变更。

```
M2 锁中 M0 条目数 = 8
M3 锁中 M0 条目数 = 0
与 M2 重签哈希一致 = 8/8
```

日志：[logs/m0-hash-vs-m2-resign.txt](logs/m0-hash-vs-m2-resign.txt)

**结论定性**：这 8 条**不是 M3 引入的漂移**，而是基线锁（main 的 23 条）本来就漏收 M0 验收用例（r2/B1-INT 均已记录「main 基线本身红 8」）。M2 的重签已把它们签进 44 条锁，但该重签位于 `test/M2-AGT-acceptance`；`feat/m2-agent-runtime` 的 PR #7 内并未携带它，因此合入 PR #7 也不会自动消除这 8 条。

---

## 5. 「合并阶段统一重签」具体顺序建议

### 5.1 先合谁

```
#8 chore/integration-contracts  →  #5 feat/m1-workspace  →  #7 feat/m2-agent-runtime  →  #6 feat/m3-gateway-identity
```

理由（依赖关系决定顺序，而非行数）：

1. **#8 INT 先合**：契约（IPC 16 / 错误码 76 / 事件 65）是 M1/M2/M3 的编译前提；B1-INT 结论已写「契约可被 M1/M3 依赖」（两处 MODEL 错误码语义待修，属 #8 实现方修，不阻塞本顺序）。
2. **#5 M1 其次**：`packages/workspace-fs`、`editor-host` 是 M2 工具总线与 M3 保存链路的底座。
3. **#7 M2 再合**：agent-runtime 依赖 INT 契约 + M1 的 fs；同时它带入 44 条锁资产中除 M3 之外的部分（含 8 条 M0）。
4. **#6 M3 最后**：依赖 INT 契约 + M1 fs + M2 的 settings 契约面；其新增测试资产最多（56 条），最后合入可避免反复重签。

### 5.2 锁在哪一步签

- 三条实现分支的 `tests.lock.json` **均未改动**（都保持 main 的 23 条），所以**四次合并过程不会产生锁文件冲突**，也不要在任何单个 PR 内附带锁变更。
- **只在四次合并全部完成后的新 main 上签一次**：
  ```
  从合并后的 main 拉 test/unified-tests-lock-resign
  node scripts/gates/tests-lock.mjs --update --ticket TESTS-LOCK-UNIFIED-<日期>
  node scripts/gates/tests-lock.mjs --verify   → 期望 exit 0 / drift 0
  ```
  以独立 PR 合入该重签（保持「锁变更单独 PR」的纪律）。
- **不要用 M3 的票号签全量**：`M3-MDL/2026-11-03-m3-r3` 只覆盖 M3 的 87 条集合，签全量会误导后续审计；建议全量用独立票号。

### 5.3 `locked` 最终应为多少

| 场景 | `locked` | 说明 |
| --- | --- | --- |
| **仅 M3 分支现在签** | **87** | 23 已锁 + 64 drift 全收（实测 `checked=87`）；这是本轮的「局部正确解」 |
| **四条线全量合并后签** | **117** | 测试文件并集 75 + 资产目录并集 42 = 117（main 基线 31 + M1 增 16 + M2 增 13 + INT 增 1 + M3 增 56） |
| 参照：M2 重签态 | 44 | `test/M2-AGT-acceptance`，含 8 条 M0 |

> 117 是按路径并集逐条加总的**期望值**（非承诺值）；合并过程中若出现文件删除/重命名，最终必须以合并树 `--update` 的实测 `locked` 为准，并把该数字写进统一重签的证据包。日志：[logs/merged-lock-estimate.txt](logs/merged-lock-estimate.txt)

---

## 6. 结论与阻塞项归属

### 6.1 结论：`GREEN`

两项收尾修**全部属实**，且未引入新问题：

1. 身份包 `test` 脚本修复正确、真跑 exit 0 / 4 文件 28 用例；未引入第二套阈值；根 `vitest.config.ts` 与本分支 r2 基线字节未变。
2. 证据包补报如实：`gate:scope` 140/140 pass、`gate:tests-lock` 明确记 **fail**；`report.json` 15 条 gate；`hashes.json` 20/20 自校验；`evidence-verify` exit 0；`acceptance=null` 合规。

### 6.2 阻塞项

| 项 | 归属 | 说明 |
| --- | --- | --- |
| `gate:tests-lock` drift 64（红） | **合并阶段统一重签（集成方）** | 8 条 M0 为基线历史欠账；56 条为 M3 新资产。不得由实现方自签，也不应在 M3 PR 内签（签了也不是最终集合） |
| `pnpm-lock.yaml` 缺 4 个空 importer（r2 遗留） | **实现方（#6 可选修 / 或合并时统一）** | r3 增量未触碰 lock；本地 `--frozen-lockfile` 仍会把 4 个 importer 写入锁，属已知缺陷。因 SC-6 要求依赖变更单独 PR，建议与统一重签同批处理，避免二次污染 |
| `vitest.config.ts` 三线并集 | **集成方（合并时）** | #8 的 renderer 排除 + #6 的 `services/**` 纳入，合并时必须取并集，不得任一分支覆盖另一方 |

### 6.3 明确交付口径

> **M3 功能面可合入，锁留合并阶段统一签。**

- M3 的功能与行为面（BI-1~BI-6，r2 已验 21 条自建用例）无遗留缺陷；
- 唯一红项 `gate:tests-lock` 不是 M3 的代码缺陷，而是「全仓测试资产锁需在合并后一次性重签」的流程项；
- 合并顺序与重签步骤见 §5。

---

## 7. 证据索引（`docs/acceptance/M3-MDL/2026-11-03-m3-r3/logs/`）

| 文件 | 内容 |
| --- | --- |
| [identity-pkg-test.txt](logs/identity-pkg-test.txt) | `pnpm -C services/identity test` 全文 + EXIT=0 |
| [evidence-verify.txt](logs/evidence-verify.txt) | `gate:evidence-verify` JSON + EXIT=0 |
| [hashes-selfcheck.txt](logs/hashes-selfcheck.txt) | 20 个产物 sha256 自校验（20/20） |
| [signoff.txt](logs/signoff.txt) | `signoff.acceptance=null` / `PENDING-ACCEPTANCE` |
| [report-gates.txt](logs/report-gates.txt) | 15 条 gate 明细（唯一 fail=tests-lock） |
| [increment-diff.txt](logs/increment-diff.txt) | 增量 8 文件 + 越界白名单检查（全空） |
| [tests-lock-verify-selfrun.txt](logs/tests-lock-verify-selfrun.txt) | 独立重跑 tests-lock（drift=64） |
| [drift-breakdown.txt](logs/drift-breakdown.txt) | 64 条分类 + M0 同源 diff（IDENTICAL） |
| [m0-hash-vs-m2-resign.txt](logs/m0-hash-vs-m2-resign.txt) | 8 条 M0 与 M2 重签锁哈希比对（8/8） |
| [merged-lock-estimate.txt](logs/merged-lock-estimate.txt) | 合并树锁集合估算（75+42=117） |

> 本轮全部操作在隔离工作树 `/tmp/m3-r3`（detached `c835c54`）完成；**未提交、未推送、未合并**。仓库主工作区仅新增本验收目录。
