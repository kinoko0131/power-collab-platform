# M1-WKS 第五轮复核（R4 修正 + 合入 main + 旧码适配）

作者：Sam（@sam）｜验收方（非实现方）｜日期：2026-11-03｜仓库：`/Users/samqiu/Downloads/LocalAgent`

复核对象：`feat/m1-workspace` HEAD `11798e0`（PR #5 `OPEN`，`headRefOid` 实测一致；merge commit `0e8f5dc`）。
隔离工作树：`/tmp/m1-accept-r5`（`git worktree add --detach /tmp/m1-accept-r5 11798e0`）。

---

## 0. 结论

**GREEN。M1 可合入 main，唯一剩余集成项是 `tests.lock.json` 统一重签（drift 28，未自签）。**

6 个必验点全部通过；无跳过的「形式合规」漏洞，非折叠分支经变异证明有真实判别力。

| # | 必验点 | 结论 |
|---|---|---|
| 1 | R4 无 skip、当前平台 `skipped=0`、用例真执行、折叠断言可失败 | **PASS** |
| 2 | 非折叠分支非恒真（强制 `folds=false` 必红） | **PASS** |
| 3 | 合入真实性（双亲 + 关键路径与 main 逐字节一致） | **PASS** |
| 4 | 旧码适配（contracts 测试 0 退出、旧码只剩 3 处） | **PASS** |
| 5 | 证据包 `38df5089…` 复算 0 不符、旧包已作废不参与汇总 | **PASS** |
| 6 | drift 28 = 24 + 4（全为上游 main），scope 换基线未掩盖越界 | **PASS** |

---

## 1. R4：无 skip、真跑、折叠断言可失败

```
$ grep -nE "it\.skip|describe\.skip|skipIf|\.only\(|\.todo\(|test\.fails|process\.platform" \
      packages/workspace-fs/src/path-guard.acceptance.test.ts
（唯一命中为注释 "…不使用 process.platform 开关…"，无 skip/only/条件注册）

$ npx vitest run packages/workspace-fs/src/path-guard.acceptance.test.ts --reporter=verbose
✓ 15 passed (15)          # 含「大小写折叠能力按磁盘实测分支断言」，0 skipped
VERBOSE_EXIT=0

$ npx vitest run
Test Files  29 passed (29)
     Tests  307 passed (307)      # 日志中 "skipped" 出现次数 = 0
FULL_EXIT=0
```

**变异 A（改坏折叠分支断言）**：复制测试文件，将
`expect(upper.value.absolutePath).toBe(lower.value.absolutePath);`
改为 `…toBe(lower.value.absolutePath + "_WRONG")`：

```
$ npx vitest run packages/workspace-fs/src/zz-mut-fold.test.ts
× 折叠分支失败（AssertionError，1 failed）
MUT_FOLD_EXIT=1
```

失败即证明折叠分支的 3 条断言真实执行、非装饰。

---

## 2. 非折叠分支的判别力（本轮最关键伪造点）

**变异 B（模拟 Linux 路径）**：把 `const folds = await filesystemFoldsCase();` 强制替换为 `const folds = false;`，在本机（APFS 折叠磁盘）上运行：

```
$ npx vitest run packages/workspace-fs/src/zz-mut-nofold.test.ts
× AssertionError: expected '.../File.txt' not to be '.../File.txt'
  （非折叠分支的 expect(...).not.toBe(...) 失败）
MUT_NOFOLD_EXIT=1
```

结论：非折叠分支断言**不会在折叠磁盘上永真通过**——它断言「不同路径 / 2 份条目 / 读取不同」，而折叠磁盘三者的实测值恰为「相同 / 1 份 / 相同」，故必红。反向说明该分支在真 Linux 上有判别力。随后已删除两份变异副本，`git status` 干净。

---

## 3. 合入真实性

```
$ git log -1 --format='%h parents=%p' 0e8f5dc
0e8f5dc parents=a849308 a81f748        # 双亲：旧 head 线 + origin/main
$ git merge-base --is-ancestor ea10e07 a849308 && echo YES
YES                                    # R4 修正提交在旧 head 线之上
$ git log --oneline ea10e07..a849308
a849308 fix(M1): 删除 it.skipIf，改为磁盘实测折叠能力分支断言
```

关键路径与 main 逐字节一致（三条命令均空输出、`exit 0`）：

```
$ git diff a81f748..11798e0 -- .gitignore tsconfig.node.json tsconfig.renderer.json \
      vitest.config.ts packages/contracts apps/desktop/src/preload apps/desktop/src/main/ipc
$ git diff 0e8f5dc  a81f748 -- （同上路径）
$ git grep -nE "^<<<<<<< |^>>>>>>> " -- . ':!reports'
（无冲突标记；diff 为空即无文本冲突残留）
```

附注：main 侧也对 `tsconfig.renderer.json` 做了同一处 `skipLibCheck: true` 并新增 `exclude: **/*.test.ts`，合并后与 main 完全一致（不是「M1 例外被合并吞掉」，而是 main 已采纳该修复）。

---

## 4. 旧码适配

```
$ npx vitest run packages/contracts/test/contracts.test.ts
Test Files 1 passed / Tests 通过          CONTRACTS_EXIT=0
```

全仓旧码 `ASTER-FS-NOT-DIRECTORY` 引用文件（排除 `node_modules` / `.git`）：

| 文件 | 性质 | 是否允许 |
|---|---|---|
| `packages/contracts/src/errors.ts` | 弃用登记（`DEPRECATED_ERROR_CODES` 映射 + 旧码元信息 + 兼容注释） | ✅ |
| `packages/contracts/src/ipc/host.ts` | `workspace.open` 通道声明仍用旧码 | ✅（历史声明，待弃用期结束） |
| `reports/INT-01/…/rework-report.md` | main 自带历史报告 | ✅ |

`packages/workspace-fs/src` 实测：新码 `ASTER-FS-NOT-A-DIRECTORY` **5 处**、旧码 **0 处**——workspace-fs 不再产出旧码。

---

## 5. 证据包

```
$ node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261102T221832Z-79592ce/report.json
EVIDENCE_VERIFY_EXIT=0
```

独立复算（Node + crypto，不依赖门禁）：

| 项 | 实测 | 记录 | 不符 |
|---|---|---|---|
| artifacts | 16 | 16 | **0** |
| gate 日志（`gates[].logPath`） | 9 | 9 | **0** |
| `sha256(hashes.json)` | `38df5089…` | `hashes.bundleSelfSha256` 同值 | **0** |
| `sha256(tests.lock.json)` | `991a4d74…` | `hashes.testsLockSha256` 同值 | **0** |

`platformWaivers` 与 `approvedBy` 已删净；顶层字段与 `spec/33 §5.1` 一致（无未知字段）。
旧包 `20261102T213227Z-8e71036/SUPERSEDED.md` 存在且写明作废原因（R4 记录方式不合规 / 用例改为真跑 / 新包替代），`report.md` 汇总口径写明「有效通过数 1」，旧包不计入；`evidence-verify` 只接受显式入参、不扫描目录，不会误算。

---

## 6. drift 28 与 scope 基线

```
$ node scripts/gates/tests-lock.mjs
locked=23 checked=48 drift=28        TESTSLOCK_EXIT=1
```

28 条 = 旧 24 条 + 上游 main 合入的 4 条，逐条核对：

```
changed  apps/desktop/src/main/ipc/handlers.test.ts
new      apps/desktop/src/main/ipc/host-channels.test.ts
changed  apps/desktop/src/preload/api.test.ts
changed  packages/contracts/test/contracts.test.ts
```

这 4 条均在 `fd61e12..a81f748` 变更集内（main 自己的提交），非 M1 新增。

**两种 scope 口径：**

| 口径 | 命令 | 结果 |
|---|---|---|
| A（新基线） | `scope.mjs --diff a81f748..HEAD` | `ok=true`，`outOfScope=[]`，`EXIT=0` |
| B（旧基线） | `scope.mjs --diff fd61e12..HEAD` | `ok=false`，越界 **19**，`EXIT=1` |

B 的 19 条越界项**全部**属于 `fd61e12..a81f748`（main 变更集）：`.gitignore`、`tsconfig.node.json`、`vitest.config.ts`、`packages/contracts`(8)、`apps/desktop/src/preload`(3)、`apps/desktop/src/main/ipc`(3)、`reports/INT-01`(2)。M1 在合并后未再触碰这些文件（A 口径变更集不含它们），所以基线切换**只是把上游变更移出比较窗口，没有掩盖任何 M1 越界**；B 口径的 19 条属「上游文件落在 M1 声明范围外」的预期噪声。

口径差异提示（不影响结论）：`report.md`/门禁日志里的「103 变更」是 G8 在 `79592ce` 时的数字；最终 HEAD `11798e0`（追加证据包与 backfill）实测 122 变更 = 103 + 19（16 artifact + hashes.json + report.json + SUPERSEDED.md）。数字随证据回填变化，属正常，但对外引用应以最终 HEAD 的 122 为准。

---

## 7. 合并 #5 对 #7 / #6 的影响

1. **旧码引用约束**：`packages/contracts/src/ipc/host.ts` 的 `workspace.open` 仍声明 `ASTER-FS-NOT-DIRECTORY`，且 `contracts.test.ts` 锁定了该通道表。#7/#6 新增/修改 IPC 通道时**不得**再引用旧码（应一律用 `ASTER-FS-NOT-A-DIRECTORY`）；旧码删净要等弃用窗口结束，届时同步改 `host.ts` 与 `contracts.test.ts` 并重锁 tests-lock。
2. **覆盖率分母**：根 `vitest.config.ts`（来自 main）已把 `packages/workspace-fs/src/**/*.ts`、`packages/editor-host/src/**/*.ts` 纳入 `coverage.include`，#5 合入后 M1 源码自动进入**全局**分母，并受全局 `lines 90 / branches 75` 约束。M1 证据包中的 92.20/85.49/95.28 是 G2 用 CLI `--coverage.include` 覆盖出来的 **M1 单独口径（1694 行）**，不是全局口径；合入后需由集成方用 `pnpm test:coverage` 复核全局阈值，且**不得**用 exclude 把 M1 包移出分母。渲染层 `features/**/*-model.ts` 仍只在 M1 CLI 口径中，未进根 include —— 这正是待办的 I2「覆盖率分母」。
3. **tests-lock**：`drift=28` 全部由 M1 新增 + 上游 4 条构成；#5 合入后由集成方一次性重签，避免 #7/#6 再叠新漂移。

---

## 8. 未执行动作

未重跑 37 条路径探针；未跑全量覆盖率与 tsc（沿用包内 G1/G2/G3/G4 日志 + 本轮全量 vitest 实跑）；未修改实现代码；未提交/推送/合并；未签 `signoff.acceptance`。
