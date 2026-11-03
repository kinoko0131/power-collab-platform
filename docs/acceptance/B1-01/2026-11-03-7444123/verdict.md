# B1-01 第三轮独立验收（PR #4 / head `7444123`）

## 结论

**GREEN — B1 可合入。**

上一轮 PENDING-FIX 的三项阻塞全部关闭，本轮新增重点项（e2e 白名单同步）经逐行核对为**合法同步，予以追认**。

唯一红项是 `tests.lock` 的 `drift=31`，这是刻意保留的未签状态（锁仍是 `origin/main` 的 23 条），按 `spec/33 §6.2.3` 重签必须由验收方在独立分支 `test/B1-01-acceptance` 执行，不属于实现方缺陷，**不构成阻塞**。

但必须写明一条硬约束：**合并 #4 后，`main` 的 `g0`/CI 在重签 PR 落地前仍是红的。** `GREEN` 的含义是"实现方交付合格、PR #4 可合入"，不是"主分支已全绿"。

| 维度 | 结论 |
|---|---|
| 冲突解决（`.gitignore`） | 正确：两条例外都在，main 注释未被破坏 |
| 阈值等价性 | 成立：90/75、90/80 逐值一致，哈希指向当前真实内容 |
| 防复发钩子 | 有效：无票据/空白拒绝、带票据/回退放行、自测 4/4 |
| e2e 白名单同步 | **合规，追认**（精确集合，未放宽断言） |
| drift 31 构成 | 清楚：4 changed（3 条来自 main）+ 27 new |
| 证据与门禁 | 通过：evidence-verify exit 0、27/27 哈希 0 不符 |
| CI | g0 唯一失败（tests-lock），g1/coverage/e2e skipped（本地已补跑） |
| 越界 | 无：51 文件全部在 claim 授权内，未碰 M1/M2/M3 |

---

## 合并 #4 后对「统一重签 PR」的影响

重签 PR（分支 `test/B1-01-acceptance`，附 `reports/tickets/<id>.json` + `Verifier-Ticket: <id>` 尾注）必须考虑以下落地顺序：

1. **`ops/gates/thresholds.yaml` 随 #4 首次进入 main。** 这是新文件，重签 PR 要把它的 blob 纳入锁（当前 `sha256=56bb362ce3b040bf983bf6ec51e02500892cbbaf298f555b39b5df3bee909fee`）。同时 `scripts/gates/coverage-core.mjs` 的"读 YAML 单一来源"逻辑一并落地（分支版 `5940f463…`，main 旧版 `dd4a9d28…`）。
2. **`.gitignore` 的 `!reports/**/coverage/**` 例外随 #4 落地**，重签 PR 不要重复添加；根级 `coverage/`、`logs/` 仍按忽略处理（实测 exit 0）。
3. **drift 并集需按合并后的 main 重算。** 本轮 `drift=31` 是基于 `b1c6d42` 与分支 head `1bb7a43` 的并集；若 #4 合并前 `main` 再前进（复核时 `origin/main` 已到 `db996f9`），并集可能大于 31，必须以重签时的真实 `HEAD` 重新计算，并把全部条目写入 `report.json.testsLockWaivers[]`。
4. **31 条中 3 条 changed 是 main 自己的账。** `handlers.test.ts`（`1f4b673`）、`api.test.ts`（`7343ca4`）、`contracts.test.ts`（`61eefcb`）在 `b1c6d42` 已存在且分支零改动，重签时要一并签入，不能算作 B1 的变更。
5. **e2e 文件哈希要按分支版签入**：`apps/desktop/src/e2e/m0-smoke.test.ts` 当前 blob `2aa8478…`（diff `+25/−3`），其内容已由本 verdict 追认。
6. **重签不分场景豁免**：`testsLockWaivers=[]` 当前为空且实现方明确"不申请豁免"，重签时不要补写"实现方自签"的假票据。

---

## 复核对象与基线

| 项 | 值 |
|---|---|
| 仓库 | `kinoko0131/power-collab-platform` |
| PR | #4 `chore/gate-hardening`，**OPEN**、`MERGEABLE` |
| PR head | `74441238ef1c7300bed49173b3807ab7a08fba12` |
| 代码/规则 head | `1bb7a43dc33ae1dc2c95570a246d9dde82ebab29` |
| merge commit | `0c7d5fa7228448d52085eefd1c2401a7720de5a5`（父 `d555b9e` + `b1c6d42`） |
| 基线 | `b1c6d427eec497355a776013de264cc55abdc53a`（新 main） |
| 隔离工作树 | `<WORKTREE>`（detached HEAD `7444123`，`git status --porcelain` 0 行） |
| 复核方式 | 只读；未改实现代码，未提交、未推送、未合并 |

变更面：`git diff b1c6d42..7444123` = **51 文件**（`reports/` 36、`scripts/` 8、`docs/` 2、`ops/` 1、`apps/` 1、根 `package.json`/`.gitignore`/`.github/workflows/ci.yml`）。

---

## 必验 1：冲突解决是否正确

**结论：正确。**

merge commit 的冲突仅 `.gitignore`，且 `git show 0c7d5fa -- .gitignore` 对 merge 默认不输出 patch，改用 `git show -m --first-parent` 取证：

```text
@@ -44,8 +44,8 @@ snapshots/
 checkpoints/
 logs/
 *.log
-# 证据包例外（spec/33 §4.5 AG-1）：reports/** 下的 logs/ 是可复算证据，必须入库；
-# 根级与业务目录的 logs/ 仍按本地产物忽略。否定规则必须写在忽略规则之后。
+# 证据包日志必须入库：上两行是全仓排除，这里对 reports 下的 logs 目录与 *.log 单独放行，
+# 避免只能靠 `git add -f` 才能提交验收证据（纪律要求证据可追溯）。
 !reports/**/logs/
 !reports/**/logs/**
```

即：**main 的 logs 注释原样保留**，只把分支侧同一位置的旧注释替换为 main 版；分支新增的 coverage 例外追加在 `coverage/` 之后。相对 `b1c6d42` 的净增为 **+3 行**：

```text
 coverage/
+# 同上：仅放行证据包内的 coverage 摘要（coverage-summary.json）
+!reports/**/coverage/
+!reports/**/coverage/**
```

实测（`git check-ignore -q`，**注意 `-v` 的退出码不可靠，会打印否定规则但仍 exit 0**）：

```text
reports/x/coverage/a.json => 1   # 1 = 未被忽略
reports/x/logs/a.log      => 1
reports/x/report.md       => 1
logs/x.log                => 0   # 0 = 仍被忽略
coverage/x.json           => 0
$ git status → ?? reports/x/
```

两条例外均在，main 注释未被破坏，根级忽略语义未变。

---

## 必验 2：阈值等价性

**结论：成立，且 `sourceLines/sourceSha256` 指向当前真实内容。**

| 范围 | `ops/gates/thresholds.yaml` | 权威源 | 实测行号 | 实测内容 |
|---|---|---|---|---|
| core | 90 / 80 | `scripts/gates/coverage-core.mjs` | 32 | `const FLOOR = { lines: 90, branches: 80 };` |
| global | 90 / 75 | `vitest.config.ts` | 71-72 | `lines: 90,` / `branches: 75,` |

独立复算哈希（非引用实现方数字）：

```text
56bb362ce3b040bf983bf6ec51e02500892cbbaf298f555b39b5df3bee909fee  ops/gates/thresholds.yaml
5940f463ed741f8b6f3764027a103844465b0e796de19a9d05f972c66ef9147f  scripts/gates/coverage-core.mjs
be4e962bd70d42ea98a1a8e278109379614a46b13d8e96477326559452e44b17  vitest.config.ts
```

三值与 `thresholds-equivalence.json` 中 `sourceSha256` 逐项相同；`global.sourceLines="71-72"` 与实测一致（行号已从旧的 52-54 刷新）。`scripts/gates/coverage-core.mjs` 第 96/101 行仍有 `THRESHOLD_BELOW_FLOOR` 下限拦截，配置只可调高。

`vitest.config.ts` 与 `b1c6d42` 逐字节一致（`be4e96…` 两侧同哈希），说明 main 的 M1/M3 扩充只移动了行号、未动数值。

---

## 必验 3：防复发钩子仍有效

**结论：有效，四例 + 自测全通过。**

在临时工作树 `<HOOKWT>` 造真实暂存场景：

| 例 | 场景 | `verifier-ticket` | `pre-commit` |
|---|---|---|---|
| 1 | 改锁、无票据 | exit 1 `missing-or-invalid-ticket` | **exit 1**（阻断，提示"只能由验收方在 `test/<taskId>-acceptance` 重签"） |
| 2 | 改锁 + `reports/tickets/t1.json` + `Verifier-Ticket: t1` | exit 0 `staged-ticket` | **exit 0** 放行；`commit-msg` 也 exit 0 |
| 3 | 只改空白 | exit 1 | **exit 1** 阻断 |
| 4 | 回退到基线 | exit 0 `no-lock-change` | 放行 |

`--self-test` 复跑 4/4 `passed`、`SELFTEST_EXIT=0`：`no-ticket-rejected` / `whitespace-only-rejected` / `ticket-allowed` / `revert-to-base-allowed`。

票据校验字段（`ticketUrl`/`signedBy`/`signedAt`/`artifactSha256`）随暂存内容变化实时重算（例 1 与例 3 的 `artifactSha256` 不同），说明不是硬编码放行。

---

## 必验 4：e2e 白名单同步是否合规（重点，已追认）

**结论：合规。仅同步白名单 + CI 启动参数，未放宽任何断言。追认。**

`git diff b1c6d42..7444123 -- apps/desktop/src/e2e/m0-smoke.test.ts` = `+25/−3`，逐行构成：

1. **新增 `createLaunchArgs()`（15 行）**：CI 且 `linux` 时追加 `--no-sandbox`、`--disable-gpu`、`--disable-dev-shm-usage`，`MAIN_ENTRY` 始终最后；本地（含 macOS）不追加。属 F-03 CI 无头环境修复，与白名单无关。
2. **`args: [MAIN_ENTRY]` → `args: createLaunchArgs()`（1 行）**。
3. **白名单从精确 2 项改为精确 6 项（3 行）**：

```text
-    expect((await readAsterKeys(page)).sort()).toEqual(['agent', 'app']);
+    expect((await readAsterKeys(page)).sort()).toEqual([
+      'agent', 'app', 'fs', 'model', 'settings', 'workspace',
+    ]);
     expect(await findLeakedGlobals(page)).toEqual([]);
```

关键判据：

| 检查 | 结果 |
|---|---|
| 断言总数 `expect(` | main **17** → head **17**（未删断言） |
| 是否改为 `arrayContaining` / `objectContaining` / 子集匹配 | **0 处**（仍是 `toEqual` 精确集合） |
| 否定断言 `findLeakedGlobals(page)).toEqual([])` | **保留**（Node/`ipcRenderer` 泄露仍在拦） |
| `.skip` / `.only` / `.todo` / `test.fails` | **0** |
| 白名单与 preload 实际暴露面是否一致 | **一致**：`preload/api.ts` 顶层 `Object.freeze` 恰为 `app`(83-84)、`agent`(94)、`workspace`(102)、`fs`(154)、`settings`(176)、`model`(192) |
| 白名单与单元测试口径是否一致 | **一致**：`preload/api.test.ts:171` `NAMESPACES = ['agent','app','fs','model','settings','workspace']`，`Object.keys(api)` 精确比对 |

**追认理由**：M1 合入 `main` 后 preload 暴露面由 2 个命名空间扩为 6 个，`main` 自身该断言（`['agent','app']`）已过时，若不同步则 e2e 必红。同步方式是"把实际暴露面写全"，仍是精确集合断言，安全强度未下降（不是放宽，而是对齐真相）。`E2E-PENDING-RATIFICATION` amendment 与 `report.md` 已如实声明"未生成 ratification 文件，待验收方在 verdict 追认"，本 verdict 即该追认。

---

## 必验 5：drift 31 构成

**结论：构成清楚，锁仍是 main 的 23 条未签。**

```text
locked=23  checked=50  drift=31
tests.lock.json  sha256=991a4d744048af887227c4e2b3156e58694a54d552b1ed75f9ea448778bb4292
                 （main 与 head 同一哈希、23 keys，逐字节一致）
testsLockWaivers=[]
testsLock.signed=false
```

**4 changed**（其中 3 条是 main 自己的改动，分支零 diff）：

| 文件 | 来源 | 分支 diff |
|---|---|---|
| `apps/desktop/src/e2e/m0-smoke.test.ts` | 分支 `1bb7a43`（本轮白名单同步） | 有（+25/−3） |
| `apps/desktop/src/main/ipc/handlers.test.ts` | main `1f4b673` test(main): 每通道覆盖未注册/参数/信封三态 | **0** |
| `apps/desktop/src/preload/api.test.ts` | main `7343ca4` fix(preload): traceId 不可被入参覆盖 | **0** |
| `packages/contracts/test/contracts.test.ts` | main `61eefcb` fix(contracts): STREAM-MALFORMED 不可重试 | **0** |

**27 new** 分布：

| 目录 | 数量 | 内容 |
|---|---:|---|
| `apps/desktop/src/main/ipc/host-channels.test.ts` + `src/renderer/features/**` | 4 | M1 通道/编辑器/文件树/最近项目 |
| `docs/acceptance/M0-scaffold/**/cases/*.test.ts` | 8 | M0 验收用例（3 个 runId 目录） |
| `packages/editor-host/src/*.test.ts` | 4 | M1 编辑器会话/语言/Monaco/保存流 |
| `packages/workspace-fs/src/*.test.ts` | 9 | M1 工作区/路径守卫/原子保存/监听 |
| `ops/gates/thresholds.yaml` | 1 | 本任务新增 |
| `vitest.config.ts` | 1 | 本任务新增（M1 扩充） |

合计 4 + 27 = 31，与 `tests-lock --verify` 输出逐项吻合。**无实现方自签**：`7dfdede` 已把 23→33 的自签回退，`amendments` 中 `SELF-SIGN-REVERTED` 与 `TESTS-LOCK-UNSIGNED` 如实声明。

---

## 必验 6：证据与门禁

### 6.1 干净工作树证据复算

```text
$ node scripts/gates/evidence-verify.mjs <report> --allow-empty-reqs
exit=0  ok=true  errors=[]  warnings=[REQ-EXEMPT, ACCEPTANCE-NULL]
checked={artifacts:27, gates:20, cases:1}

27 哈希：entries=27  ok=27  missing=0  mismatch=0  reportInHashes=false
hashes.json sha256 = 2ceae64a7297e62da4674a5a2c162c1c6e102ffa6452a0a5e568b3aaeae9b534
report.hashes.bundleSelfSha256 = 2ceae64a7297e62da4674a5a2c162c1c6e102ffa6452a0a5e568b3aaeae9b534  ✓ 匹配
bundle=29 文件 = 22 logs + 1 coverage-summary + cases/g1-vitest.json + claim.json + hashes.json + report.json + report.md + thresholds-equivalence.json
```

### 6.2 本地门禁（隔离工作树复跑）

| 门禁 | 结果 | 关键数字 |
|---|---|---|
| `g0` | **exit 1（仅 tests-lock）** | prettier ✓ / eslint ✓ / tsc node ✓ / tsc renderer ✓ / no-skip ✓ / tests-lock ✗（预期）/ secrets、hook-audit 因 `&&` 短路未执行 |
| `gate:secrets`（单跑） | exit 0 | 扫描 183，命中 0，豁免 0 |
| `gate:hook-audit`（单跑） | exit 0 | `checked=20 recorded=0 warnings=20 strict=false`（工作树无 hooks 审计记录，非失败） |
| `g1` | exit 0 | **29 test files / 307 tests passed** |
| `test:coverage` | exit 0 | **3271/3471 = 94.23%** lines、**692/809 = 85.53%** branches（33 文件） |
| `gate:coverage-core` | exit 0 | global 94.23/85.53、router 100/97.82、其余 core 100/100、thresholds 90/80 |
| `test:e2e` | exit 0 | 1 file / 1 test passed |
| `gate:scope`（`--diff b1c6d42..7444123`） | exit 0 | **changed=51 inScope=51 outOfScope=0** |
| `gate:no-skip` | exit 0 | 171 文件，命中 0 |
| `gate:ipc-ledger` | exit 0 | 契约 16 / preload 16 / 差集 0 |
| `gate:doctor` | exit 0 | node v22.23.2、pnpm 9.12.3、electron 1.48.2 全部 OK |

### 6.3 `install --frozen-lockfile` 的写脏是否已还原

```text
$ corepack pnpm install --frozen-lockfile
Scope: all 6 workspace projects / Lockfile is up to date / Already up to date
$ git status →  M pnpm-lock.yaml   (+4 行)
+  packages/editor-host: {}
+  packages/workspace-fs: {}
$ git checkout -- pnpm-lock.yaml
$ git status → (0 行)
```

**已还原、未提交**；`LOCKFILE-SIDE-EFFECT-EXCLUDED` amendment 有记录。这是 `main` 锁文件缺 M1 两个 workspace importer 导致的 pnpm 行为，不属于 B1 改动面。

---

## 必验 7：CI

**结论：g0 唯一失败，g1/coverage/e2e 被 skipped（不是"通过"），本地已补跑。**

| run | head | 触发 | g0 | g1 | coverage | e2e-deps/e2e/build |
|---|---|---|---|---|---|---|
| 41542236181 | `1bb7a43` | pull_request | **failure** | skipped | skipped | skipped |
| 41542228029 | `1bb7a43` | workflow_dispatch | **failure** | skipped | skipped | skipped |
| 41545836008 | `7444123` | pull_request | **failure** | skipped | skipped | skipped |

`--log-failed` 输出中失败信息只有 `[tests-lock] ... -> new/changed` 与 `ok:false` 的 drift 列表，`ELIFECYCLE Command failed with exit code 1`，无其他门禁错误。

因 `g0` 在 `pnpm` 的 `&&` 链中失败，`g1`/`coverage`/`e2e` 在 CI 上**从未真正执行**，因此不能用"CI 绿"作为覆盖率与用例的证明；本轮已在本地隔离工作树完整补跑（见 6.2），结论为 exit 0。

---

## 必验 8：越界

**结论：无越界。**

```text
$ node scripts/gates/scope.mjs --diff b1c6d42..7444123 --claim <B1-01 claim>
[scope] 变更 51 个，范围内 51 个，越界 0 个
exit=0
```

51 文件分布：`reports/` 36、`scripts/` 8、`docs/` 2、`ops/` 1、`apps/` 1、根 `package.json`、`.gitignore`、`.github/workflows/ci.yml`。

- `scripts/` = `gates/coverage-core.mjs`、`gates/hook-audit.mjs`、`gates/tests-lock.mjs`、`gates/verifier-ticket.mjs`、`git-hooks/pre-commit`、`git-hooks/commit-msg`、`git-hooks/post-commit`、`worktree.mjs`，全部在 B1 范围。
- `apps/` 仅 `apps/desktop/src/e2e/m0-smoke.test.ts`；`packages/` **零变更**。
- M1/M2/M3 业务目录（`apps/desktop/src/main/**`、`apps/desktop/src/preload/**`、`apps/desktop/src/renderer/**`、`packages/contracts/src/**`、`packages/editor-host/**`、`packages/workspace-fs/**`）**变更 0**（`git diff --name-only ... -- packages apps | grep -v 'apps/desktop/src/e2e/'` 输出为空）。
- `.github/workflows/ci.yml`、`package.json`、`docs/spec/16`、`docs/spec/33` 均在 claim `paths.write[]` 授权内。

---

## 非阻塞观察

| 编号 | 观察 | 影响 |
|---|---|---|
| O-1 | `report.json.gates[]` 中 `GATE-TESTS-LOCK.exitCode=0/result=pass`，而同条目 `note` 明确写"脚本内部 verify 退出码 1…包装脚本自身退出码 0"，日志 `logs/06-tests-lock.log` 为 `"ok": false`。三处口径靠 `note` 才自洽。 | 不影响结论（`GATE-G0 exit=1/failureClass=TESTS-LOCK-DRIFT-UNSIGNED` 已如实）；建议重签后把该条改为 `exitCode=1`。 |
| O-2 | `git check-ignore -v` 对 `reports/x/coverage/a.json` 会打印否定规则并 **exit 0**，容易被误读为"被忽略"。 | 判定必须用 `-q`（1=未忽略）或实际 `git add`/`git status`。已在 必验 1 中示范。 |
| O-3 | `corepack pnpm install --frozen-lockfile` 仍会为 M1 新增 workspace 补写 `pnpm-lock.yaml` 4 行（main 锁文件缺 importer）。 | 已还原未提交；若后续 CI 的 `install` 步骤因此产生脏树并触发 hook，需集成方在 main 补齐 importer 或允许该副作用。 |
| O-4 | `gate:hook-audit` 在工作树中 `recorded=0 warnings=20`（`no-audit-record`），`strict=false`。 | 属"本机没有提交审计记录"的常态，非失败；若要 strict 需在 CI 或带 hooks 的真实克隆中运行。 |
| O-5 | `no-skip` 扫描排除 `.git/` 与 `scripts/git-hooks/`（后者含 `--no-verify` 文本）。 | 既有口径，本轮未改；按 §6.3.1 字面需在 README/规范注明豁免理由。 |

---

## 追认与签署

- **e2e 白名单同步**：**追认**（理由见 必验 4：M1 后暴露面 2→6，精确集合对齐真相，未放宽断言）。
- **`tests.lock` 未签**：**认可为待办**，重签责任方为验收方（`test/B1-01-acceptance`），不是实现方缺陷，不阻塞合入。
- **`signoff.acceptance`**：本 verdict 即验收方结论。仓库内 `report.json.signoff.acceptance` 仍为 `null`、`status=PENDING-ACCEPTANCE`，按 `spec/33 §5.2` 保留"实现方不得自签"的诚实状态；如需落库，应由验收方在重签 PR 中一并写入（不得由实现方代写）。

**放行条件（唯一）**：合并 #4 后，由验收方发起重签 PR 把 31 条 drift 签入 `tests.lock.json` 并附票据；在此之前 `main` 的 `g0`/CI 维持红色是**预期状态**。

---

## 复现日志

本目录 `logs/`（24 份：`00-23`）：

| 文件 | 内容 |
|---|---|
| `00-context.txt` | PR/head/base/worktree/status |
| `01-gitignore.log` | merge 冲突解决、两侧版本、`check-ignore -q` 实测 |
| `02-g0.log` | g0 链式执行（唯一红 tests-lock） |
| `03-g1.log` | 29 files / 307 tests |
| `04-coverage.log` | 94.23 / 85.53 |
| `05-e2e.log` | 1 file / 1 test |
| `06-tests-lock.log` | locked=23 checked=50 drift=31 |
| `07-evidence-verify.log` | 干净树 exit 0、27/20/1 |
| `08-verifier-ticket-self.log` | 自测 4/4 |
| `09-coverage-core.log`、`10-coverage-core-self.log` | core 门禁与自测 |
| `11-hook-audit.log` | checked=20 recorded=0 |
| `12-doctor.log` | node/pnpm/electron |
| `13-no-skip.log` | 171/0 |
| `14-secrets.log` | 183/0 |
| `15-ipc-ledger.log` | 16/16/0 |
| `16-thresholds.log` | 阈值逐值、哈希复算、行号实测、main 侧 changed 来源 |
| `17-hook-ticket.log` | 四例演练 + 自测 |
| `18-e2e-diff.log` | e2e 逐行 diff、17→17、skip=0、preload 6 命名空间 |
| `19-drift.log` | 31 分类与 4 changed 来源 |
| `20-evidence.log` | 27 哈希、bundleSelf、git 元数据、入库 29 文件 |
| `21-install.log` | frozen-lockfile +4 行与还原 |
| `22-ci.log` | 3 个 run 的步骤结论、g0 失败日志 |
| `23-scope.log` | 51 文件清单、顶层分布、scope exit 0 |

> 日志中的本机绝对路径已替换为 `<WORKTREE>` / `<HOOKWT>`。

---

*验收人：B1-01 acceptance（独立于实现方 `impl-b1-gate-hardening`）*
