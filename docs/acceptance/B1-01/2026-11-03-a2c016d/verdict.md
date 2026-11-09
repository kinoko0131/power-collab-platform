# B1-01 第三轮独立验收复核（PR #4 / head `a2c016d`）

## 结论

**PENDING-FIX**

本轮不签署 `GREEN`，`signoff.acceptance` 保持 `null`，状态维持 `PENDING-ACCEPTANCE`。

返工包在“可复算性”上较上轮有实质改善：干净工作树 `evidence-verify --allow-empty-reqs` 退出 0，27 项制品 0 不符，21 份日志 + 覆盖率摘要确已入库，`g0/g1/coverage/e2e/tests-lock` 全部退出 0。但有两项本轮重点核查的问题未解决，且均为阻塞级：

1. `tests.lock.json` 相对 `origin/main` 不是重排，而是**实质新增 10 条、修改 1 条**，由实现方 Sam 在两个提交中自行签署，无 `verifier-ticket`、无 `report.json.testsLockWaivers[]`。按 `spec/33 §6.2.4` 判 **AI-01 复发**，任务 RED。
2. `thresholds-signoff.json` 与 `e2e-change-ratification.json` 的 `signedBy/ratifiedBy` 是实现方自己写入的字符串，`recordedBy` 均为 `impl-b1-gate-hardening`，票据 `B1-01/BI-2#6/#7` 不是可解析的 issue/PR URL，也没有任何签名。按 `spec/33 §6.1/§6.2/§6.4/§6.5` 判**无效签认，属于字符串自封**。

另有一项证据准确性问题：`report.json.git.baseSha` 指向不存在的对象，退出码 128。该项不改变“制品可复算”的结论，但会破坏 diff 区间的可追溯性，需实现方修正。

---

## 复核对象与基线

| 项 | 值 |
|---|---|
| 仓库 | `kinoko0131/power-collab-platform` |
| PR | #4 `chore/gate-hardening`，OPEN |
| PR head | `a2c016d2dc18f2426eb2808a790e05def198410b` |
| PR 真实基线（merge-base） | `fd61e12fa158b3ca0bfef664bd552fde4964a441` |
| 复核时 `origin/main` | `a81f74879dfdfadea74ccd362977db7734ebe958`（复核期间已合并 PR #8，前移了） |
| 隔离工作树 | `<WORKTREE>`（detached HEAD `a2c016d`，`git status --porcelain` 0 行） |
| 复核方式 | 只读；未改实现代码，未提交、未推送、未合并 |

> 注意：复核时 `origin/main` 已从 `fd61e12` 前移到 `a81f748`。若直接执行 `git diff origin/main..a2c016d`，会把 main 新合并的 PR #8 业务文件混入，得到 69 个文件；PR #4 的真实变更是 `fd61e12..a2c016d` 的 **50 个文件**。下文范围判定使用真实基线。

---

## 阻塞项（实现方修）

### F-3-01 `tests.lock.json` 实质变更且由实现方自行签署 → AI-01 复发

**判定：阻塞。** 不是“main 已有条目重排”。

证据：

```text
$ git show origin/main:tests.lock.json | node -e '...Object.keys(...).length'
23
$ git show HEAD:tests.lock.json | node -e '...Object.keys(...).length'
33
```

逐键差异：

```text
added=10
  + docs/acceptance/M0-scaffold/2026-11-03-5507a51/cases/01-r01-bypass.test.ts
  + docs/acceptance/M0-scaffold/2026-11-03-5507a51/cases/02-b05-boundary.test.ts
  + docs/acceptance/M0-scaffold/2026-11-03-5507a51/cases/04-o1-bypass.test.ts
  + docs/acceptance/M0-scaffold/2026-11-03-857dc07/cases/01-ipc-whitelist.test.ts
  + docs/acceptance/M0-scaffold/2026-11-03-857dc07/cases/02-error-envelope.test.ts
  + docs/acceptance/M0-scaffold/2026-11-03-857dc07/cases/03-renderer-zero-node.e2e.test.ts
  + docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/01-r01-bypass.test.ts
  + docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/02-b05-boundary.test.ts
  + ops/gates/thresholds.yaml
  + vitest.config.ts
removed=0
changed=1
  ~ apps/desktop/src/e2e/m0-smoke.test.ts
    a05dd90a8c... -> 59e6c105fc...
```

签署人：

```text
$ git log --format='%H %an <%ae> %s' origin/main..HEAD -- tests.lock.json
96843c26994474a56aacc717ac06fe4b072c0fbc Sam <sam@example.com> fix(gates): 加固钩子审计树比对、下沉覆盖率阈值并修复 CI e2e 环境
3f2ab2f2ee0c185dce1f9eae70dd6ff155dd9251 Sam <sam@example.com> feat(gates): 锁定覆盖率阈值、增加钩子审计与工作树封装
```

票据与豁免：

```text
$ node -e 'const j=require("./reports/B1-01/20261103T061500Z-b1c0de5/report.json");console.log(j.testsLockWaivers)'
undefined
$ grep -rn "verifier-ticket" --exclude-dir=node_modules --exclude-dir=.git .
./docs/spec/33-Agent自运行开发与自验证规范.md:767:2. G0 执行 `pnpm gate:tests-lock --verify`；漂移必须附 `verifier-ticket` 并写入 `report.json.testsLockWaivers[]`。
```

规范依据：

- `spec/33 §6.2.2`：G0 执行 `tests-lock --verify`；漂移必须附 `verifier-ticket` 并写入 `report.json.testsLockWaivers[]`。
- `spec/33 §6.2.3`：更新流程必须由 verifier 单独 PR（分支 `test/<taskId>-acceptance`），禁止同一 PR 同时改 `src/**` 与 `test/**`。
- `spec/33 §6.2.4`：**实现方修改锁文件 → 审计事件 `tests.lock.tampered`，任务 RED。**

结论：`tests-lock --verify` 退出 0（33/33/drift 0）只能证明“当前工作树与这份自写锁一致”，不能证明“这份锁的变更被 verifier 授权”。本项按 **AI-01 复发** 处理。

**最低修复要求（实现方）：**

1. 从本 PR 移除对 `tests.lock.json` 的实质变更；或将该文件回退为 `origin/main` 的 23 条版本。
2. 由 verifier 在独立分支 `test/B1-01-acceptance` 中更新锁（覆盖新增 M0 用例、`ops/gates/thresholds.yaml`、`vitest.config.ts` 及 e2e 哈希变更）。
3. 在 `report.json.testsLockWaivers[]` 写入可核验条目，至少包含：
   `file`、`beforeSha256`、`afterSha256`、`verifier-ticket`（真实 issue/PR URL）、`approvedBy`、`approvedAt`。
4. 若坚持同 PR 更新，必须提供真实 verifier 审批票据并写入 waiver；否则不得视为通过。

复现命令与退出码：

```text
$ git show origin/main:tests.lock.json | node -e '...'        # 23，exit 0
$ git show HEAD:tests.lock.json | node -e '...'              # 33，exit 0
$ git log --format='%H %an %s' origin/main..HEAD -- tests.lock.json  # 两条 Sam 提交，exit 0
$ node -e '...report.testsLockWaivers...'                    # undefined，exit 0
$ node scripts/gates/tests-lock.mjs --verify                 # 33/33 drift=0，exit 0
```

### F-3-02 阈值/e2e 签认文件为字符串自封，无真实 arbiter/verifier 票据

**判定：阻塞。** 不算有效签认。

证据：

```text
thresholds-signoff.json:
  signedBy   = arbiter:powercollab-project-owner
  signedByRole = arbiter
  recordedBy = impl-b1-gate-hardening
  ticket     = B1-01/BI-2#6        # 不是 URL，不是可解析 issue
  signature  = 无
  valueChange= none
  90/80、90/75 未改

e2e-change-ratification.json:
  ratifiedBy = verifier:b1-01-acceptance
  ratifiedByRole = verifier
  recordedBy = impl-b1-gate-hardening
  ticket     = B1-01/BI-2#7        # 不是 URL，不是可解析 issue
  signature  = 无
  +15/-1，仅 createLaunchArgs；断言 17→17，skips 0
```

```text
$ grep -rn "B1-01/BI-2#6|B1-01/BI-2#7" --exclude-dir=node_modules --exclude-dir=.git .
./reports/B1-01/20261103T061500Z-b1c0de5/report.md:107 ...
./reports/B1-01/20261103T061500Z-b1c0de5/report.md:108 ...
./reports/B1-01/20261103T061500Z-b1c0de5/thresholds-signoff.json:8 ...
./reports/B1-01/20261103T061500Z-b1c0de5/e2e-change-ratification.json:8 ...
```

票据只存在于证据包自身，无法解析到任何第三方审批记录；`recordedBy` 均为实现方；`report.json.signoff.acceptance` 为 `null`（这一点是诚实的，没有伪造验收签名），但两个附加文件却声称 arbiter/verifier 已批准，属于**实现方代替第三方写字**。另需注意：`thresholds-signoff.json` 的 `valueChange=none` 只说明数值未变，不改变“`ops/gates/thresholds.yaml` 由实现方新增、按 §6.1/§6.5 仍需 arbiter 书面批准”这一事实。

规范依据：

- `spec/33 §6.1`：改阈值仅 arbiter 可；implementer 写 `test/**` 为“否”；`signoff.acceptance` 仅 acceptance-agent 可签。
- `spec/33 §6.2.2`：漂移必须附 `verifier-ticket`。
- `spec/33 §6.4.1`：必签两方 implementer + acceptance-agent，`id` 必须不同；单签 → `PENDING-REVIEW`。
- `spec/33 §6.5.2`：阈值变更需 arbiter 书面批准 + `ADR` 或变更记录。
- `spec/33 §6.6` 伪通过类型 #6：签名缺失，或实现方与验收方 `id` 相同。

结论：两个文件均为**字符串自封**，无效。验收方不会以此作为 `GREEN` 依据。

**修复要求（分两方）：**

实现方修：

1. 删除或改写两个文件中的 `signedBy/ratifiedBy` 第三方声明，只保留 `recordedBy=impl-...` 与“待签”状态；不得在 `report.md` 中表述为“arbiter 已签/verifier 已追认”。
2. 在真实签认到位前，`report.json.status` 保持 `PENDING-ACCEPTANCE`，`signoff.acceptance` 保持 `null`。

集成方/项目治理方修：

1. 由真实 arbiter 身份（非 `sam`、非 `impl-b1-gate-hardening`）出具阈值签认，格式至少包含：
   `signedBy`（真实身份）、`signedByRole=arbiter`、`ticketUrl`（可解析的 issue/PR/审批链接）、`signedAt`、`artifactSha256`（当前为 `56bb362c...`）、`signature`（GPG/SSH 分离签名或可核验的 CI 审批工件）、`decision`。
2. 由真实 verifier 身份出具 e2e 追认与 `tests.lock` 授权，格式至少包含：
   `approvedBy`、`approvedAt`、`ticketUrl`、`beforeSha256`、`afterSha256`、`assertionCount`、`skipsAdded=0`、`signature`；并把该票据写入 `report.json.testsLockWaivers[]`。
3. 不接受“字符串自封”、同一个人两个角色、仅包内自引用票据。

复现命令与退出码：

```text
$ node -e '...打印 signedBy/recordedBy/ticket...'   # exit 0
$ grep -rn "B1-01/BI-2#6|B1-01/BI-2#7" ...          # 仅命中包内文件，exit 0
$ node -e '...report.signoff.acceptance...'         # null，exit 0
```

### F-3-03 `report.json.git.baseSha` 指向不存在的对象

**判定：阻塞（证据准确性）。**

```text
$ node -e 'console.log(require("./report.json").git.baseSha)'
fd61e12bb6bfff8b3083a8dc1794a19e52c2d950
$ git cat-file -t fd61e12bb6bfff8b3083a8dc1794a19e52c2d950
fatal: git cat-file: could not get object info
exit=128
$ git rev-parse origin/main   # 复核时
a81f74879dfdfadea74ccd362977db7734ebe958
$ git merge-base origin/main a2c016d
fd61e12fa158b3ca0bfef664bd552fde4964a441
```

`report.json` 的 `baseSha` 多了 `bb6bfff8b3083a8dc1794a19e52c2d950` 这段，真实基线为 `fd61e12fa158b3ca0bfef664bd552fde4964a441`。`diffRange` 也用了短哈希 `fd61e12..a64bcb3`。这不影响 27 项制品复算，但会让他人无法按报告字段复现 diff 区间，属于证据字段错误。

**修复要求（实现方）：** 把 `git.baseSha` 改为完整 `fd61e12fa158b3ca0bfef664bd552fde4964a441`，`git.diffRange` 改为 `fd61e12fa158b3ca0bfef664bd552fde4964a441..a64bcb380be833cafbef27715d9264c4f5459b6d`；重跑 `evidence-verify` 并重新归档 `report.json`（`report.json` 本就不在 `hashes.json`，不会改变 27 项制品复算逻辑）。

复现命令与退出码：`git cat-file -t <baseSha>` → exit 128；`git merge-base origin/main a2c016d` → 输出 `fd61e12fa158...`，exit 0。

---

## 阻塞项（集成方修）

### F-3-04 CI run 只覆盖 `a64bcb3`，PR head `a2c016d` 无 CI 事实

**判定：集成方修，非代码缺陷。**

```text
$ gh pr view 4 --json headRefOid
a2c016d2dc18f2426eb2808a790e05def198410b
$ gh run view 41516768762 --json headSha,conclusion
a64bcb380be833cafbef27715d9264c4f5459b6d
success
same=false
```

`a64bcb3..a2c016d` 的代码/脚本变更数为 **0**，非 `reports` 变更只有 `.gitignore`；因此 `a64bcb3` 的 CI 结论对代码本身仍然有效，本轮本地复跑也全部为 0。但 PR head 不是 CI 验证过的 head，属于交付事实缺口。

**修复要求（集成方）：** 在 `a2c016d`（或阻塞项修复后的新 head）触发一次 CI，确认 `g1`、`coverage`、`e2e` 全绿，并把新 run 的 `headSha` 写回 `report.json`/`e2e-change-ratification.json`。若项目规范允许“代码 head 已 CI + 后续仅证据提交”，需在 verdict 中显式记录该例外，不能默认视作 head 已 CI。

### F-3-05 真实 arbiter/verifier 身份与票据缺失（与 F-3-02 配套）

**判定：集成方修。**

当前证据包只有实现方自造的 `arbiter:powercollab-project-owner`、`verifier:b1-01-acceptance` 两个字符串。项目治理方需明确：

1. 谁是真 arbiter、谁是 B1-01 的 verifier；
2. 对应的可解析票据 URL；
3. 签认工件存放位置与验签方法（GPG/SSH/CI 审批记录）；
4. 若治理方无法提供，则本任务只能维持 `PENDING-REVIEW`/`PENDING-FIX`，不得以“字符串自封”转 `GREEN`。

---

## 非阻塞观察

| 编号 | 观察 | 影响 |
|---|---|---|
| O-1 | 实现方声称“`evidence-verify` exit 0”未写全命令。裸命令 `node scripts/gates/evidence-verify.mjs report.json` **exit 1**（`reqs 必须至少包含 1 个 F 编号`）；按 `report.md` §9 文档命令加 `--allow-empty-reqs` 才 **exit 0**（27/19/1，2 条警告）。包内有 `REQ-EXEMPT` amendment。 | 声明不完整，非安全漏洞；建议把完整命令写进 claim/摘要。 |
| O-2 | `report.md` 第 125/136 行出现 `/tmp/thr.bak`。 | 通用临时路径，不是本机绝对路径；不影响复算。 |
| O-3 | `no-skip` 扫描排除 `scripts/git-hooks/`，该目录本身含 `--no-verify`、`\|\| true` 文本。 | 既有口径，本轮未改；若按 §6.3.1 字面“计数必须为 0”，需另行说明豁免理由。 |
| O-4 | 复核时 `origin/main` 前移到 `a81f748`，直接 `git diff origin/main..a2c016d` 得 69 文件，含 PR #8 业务文件。 | 范围判定必须用 merge-base `fd61e12`；否则会误报越界。 |
| O-5 | `report.json.git.diffRange` 使用短哈希且 `baseSha` 错误。 | 见 F-3-03。 |

---

## 逐项核对结果（用户要求的 7 项）

### 1. `tests.lock.json` 是否被本分支改过

**结论：被改过，且是实质变更，不是重排。**

- `origin/main` 23 条 → head 33 条。
- 新增 10 条：8 个 M0 验收测试用例、`ops/gates/thresholds.yaml`、`vitest.config.ts`。
- 修改 1 条：`apps/desktop/src/e2e/m0-smoke.test.ts` 的 sha256。
- 删除 0 条。
- 两个提交均为 `Sam <sam@example.com>`。
- 无 `verifier-ticket`，`report.json.testsLockWaivers[]` 为 `undefined`。
- 按 `spec/33 §6.2.4` 判 **AI-01 复发**。

复现命令/退出码见 F-3-01。

### 2. 签认文件合法性

**结论：无效，属于字符串自封。** 详见 F-3-02。

`report.json.signoff.acceptance` 为 `null` 是正确做法（没有伪造验收签名）；但两个附加签认文件声称 arbiter/verifier 已批准，没有真实票据/签名，不能成立。

### 3. 干净 worktree 复跑 `evidence-verify` 与 27 制品复算

**结果：通过（需带文档化参数）。**

```text
$ node scripts/gates/evidence-verify.mjs reports/B1-01/20261103T061500Z-b1c0de5/report.json
exit=1  errors: ["reqs 必须至少包含 1 个 F 编号"]

$ node scripts/gates/evidence-verify.mjs reports/B1-01/20261103T061500Z-b1c0de5/report.json --allow-empty-reqs
exit=0  ok=true  errors=0  warnings=2
        checked={artifacts:27,gates:19,cases:1}
```

27 项制品复算：

```text
entries=27  ok=27  missing=0  mismatch=0  reportInHashes=false
hashes.json sha256 = e6fc0c84fcd56003f4866ec27a7dffadd839496003a3f1ab79febab19d7d28c5
report.hashes.bundleSelfSha256 = e6fc0c84fcd56003f4866ec27a7dffadd839496003a3f1ab79febab19d7d28c5
```

`report.json` 不入 `hashes.json` 的解释成立：`hashes.json` 的 `note` 明确说明为避免 `bundleSelfSha256` 自引用环；`report.json` 的 `bundleSelfSha256` 实际等于 `hashes.json` 的 sha256，自洽。该设计不影响 27 项制品逐项复算。

### 4. 21 份日志 + `coverage-summary.json` 是否真入库；旧 `3f2ab2f` 原件是否已移出

**结果：通过。**

```text
$ git ls-files reports/B1-01/20261103T061500Z-b1c0de5 | wc -l
29
$ git ls-files '.../logs/*' | wc -l
21
$ git ls-files '.../coverage/*' | wc -l
1
```

29 = 21 日志 + 1 覆盖率摘要 + `cases/g1-vitest.json` + `claim.json` + `hashes.json` + `report.json` + `report.md` + 两个签认文件。

旧包：

```text
excluded-artifacts.json.status = SUPERSEDED
supersededBy = reports/B1-01/20261103T061500Z-b1c0de5/
movedTo = reference/prev-2026-11-03-3f2ab2f-acceptance-verdict.md
sha256AfterMove = 7e57b8e32dd35922ac9eb4d7a16d4998a236902bb91a32c5df6f212362263bde
```

旧 verdict 的 sha256 与上一轮原件一致；新包 `hashes.json` 的 27 项中没有任何 `20261102T` 旧包路径。旧包未被当作本次通过依据。

### 5. `durationMs` 是否实测；`coverage.core` 是否真实非 null

**结果：通过。**

日志头部的 `startedAt/durationMs/exitCode` 与 `report.json.gates[].durationMs` 逐项一致：

```text
02-g0      start=21:40:23.250Z dur=3048 exit=0
03-g1      start=21:40:26.322Z dur=1415 exit=0
04-coverage start=21:40:27.761Z dur=934  exit=0
05-e2e     start=21:40:32.716Z dur=4140 exit=0
06-tests-lock start=21:41:01.822Z dur=395 exit=0
```

内部 vitest 耗时也能对上：

```text
03-g1.log      Duration 471ms
04-coverage.log Duration 541ms
05-e2e.log     Duration 3.61s
```

`coverage.core` 非 null，且与 `coverage/coverage-summary.json` 一致：

```text
guard.ts       report 100/100      summary 100/100   37/37, 17/17
router.ts      report 100/97.72    summary 100/97.72 139/139, 43/44
handlers.ts    report 100/100      summary 100/100   39/39, 9/9
window.ts      report 100/100      summary 100/100   50/50, 9/9
security.ts    report 100/100      summary 100/100   11/11, 4/4
global         report 92.97/82.73  summary 92.97/82.73 (1058/1138, 206/249)
```

本轮自己复跑 `test:coverage` 生成的摘要与入库副本按规范化路径逐文件比对：19 个条目，0 差异。

### 6. `g0/g1/test:coverage/test:e2e/tests-lock` 自己复跑

**结果：全部退出 0。**

| 命令 | 退出码 | 关键数字 |
|---|---:|---|
| `corepack pnpm@9.12.3 g0` | 0 | prettier/eslint/tsc/no-skip/tests-lock/secrets/hook-audit 全过；hook-audit 非 strict 有历史 `no-audit-record` 提示 |
| `corepack pnpm@9.12.3 g1` | 0 | 12 test files / 97 tests passed |
| `corepack pnpm@9.12.3 test:coverage` | 0 | 全局 92.97/82.73；core 5 文件全 pass；router 分支 97.72 |
| `corepack pnpm@9.12.3 test:e2e` | 0 | 1 test file / 1 test passed；源码 `expect(` 计数 17；无 `.skip/.only/.todo` |
| `node scripts/gates/tests-lock.mjs --verify` | 0 | locked=33 / checked=33 / drift=0 |

e2e 断言数：`grep -c "expect(" apps/desktop/src/e2e/m0-smoke.test.ts` = **17**；`grep -n "skip\|todo\|only"` 仅命中函数定义 `readPath`，无跳过/只跑用例。`+15/-1` 的 diff 仅新增 `createLaunchArgs` 与 `args: createLaunchArgs()`，断言未改。

CI：

```text
PR head = a2c016d
run 41516768762 headSha = a64bcb3
same = false
```

`a64bcb3..a2c016d` 的代码/脚本变更数为 0，非 reports 变更只有 `.gitignore`；因此不是代码回归，但 PR head 无 CI 事实，需集成方补一次 CI（见 F-3-04）。

### 7. 越界检查

**结果：通过。**

```text
$ node scripts/gates/scope.mjs --claim <新包 claim> --diff fd61e12..a2c016d
exit=0  changed=50  outOfScope=[]

$ node scripts/gates/scope.mjs --claim <新包 claim> --diff a64bcb3..a2c016d
exit=0  changed=34  outOfScope=[]
```

- 34 文件（返工区间）= `.gitignore` + 旧包 4 文件 + 新包 29 文件。
- 50 文件（PR 相对真实基线）= 36 个 `reports/B1-01` + 3 个 `scripts/git-hooks` + 3 个 `scripts/gates` + `scripts/worktree.mjs` + `ops/gates/thresholds.yaml` + `tests.lock.json` + `package.json` + `.github/workflows/ci.yml` + `.gitignore` + `docs/spec/16` + `apps/desktop/src/e2e/m0-smoke.test.ts`。
- `docs/acceptance/**` 变更：**无**。
- M1/M2/M3 业务目录变更：**无**；`apps/packages` 中仅 e2e 启动参数文件。
- 未触碰 `apps/desktop/src/main/**`、`packages/contracts/src/**` 等业务实现（`git diff fd61e12..a2c016d` 中不存在）。

---

## 通过项汇总

| # | 项目 | 结果 |
|---|---|---|
| 1 | 干净工作树 `evidence-verify --allow-empty-reqs` | exit 0，27/19/1，2 条预期警告 |
| 2 | 27 项制品逐项复算 | 0 missing / 0 mismatch |
| 3 | `report.json` 不入 hashes 的自引用解释 | 成立，`bundleSelfSha256` 与 `hashes.json` 一致 |
| 4 | 21 日志 + coverage 摘要入库 | `git ls-files` 29 文件，21 + 1 |
| 5 | 旧 `3f2ab2f` 原件处理 | 已移入 `reference/`，SHA 一致，旧包 SUPERSEDED，未被引用 |
| 6 | `durationMs` | 与日志头部、内部 vitest Duration 一致 |
| 7 | `coverage.core` | 真实非 null，与 coverage-summary 逐项一致 |
| 8 | `g0/g1/coverage/e2e/tests-lock` | 全部 exit 0；97 tests；33/33 |
| 9 | e2e 断言/skip | 17 断言，0 skip/only/todo |
| 10 | 范围 | 34/34、50/50，outOfScope 0；无 docs/acceptance、无 M1/M2/M3 |
| 11 | `.gitignore` 例外 | 新包 logs/coverage `check-ignore` exit 1；根 `logs/`、`coverage/` exit 0 |

---

## 验收方签署状态

- `signoff.acceptance`：**null**（不签）。
- 状态：**PENDING-FIX**。
- 解除条件：F-3-01（`tests.lock` 由 verifier 独立 PR/票据授权，或回退）、F-3-02/F-3-05（真实 arbiter/verifier 签认与票据）、F-3-03（`baseSha` 修正）、F-3-04（head `a2c016d` 或修复后新 head 的 CI）全部关闭后，验收方再复跑并签署。

---

## 复现日志

本目录 `logs/`：

- `00-context.txt`：PR/head/base/worktree/status
- `01-tests-lock-diff.log`：23→33、逐键差异、Sam 提交、无 waiver
- `02-g0.log`、`03-g1.log`、`04-coverage.log`、`05-e2e.log`、`06-tests-lock.log`：本轮复跑
- `07-evidence-verify-default.log`：裸命令 exit 1
- `07b-evidence-verify-allow.log`：文档化命令 exit 0
- `08-hashes.log`：27 项复算、bundleSelf、baseSha 不存在
- `09-bundle-files.log`：29 文件/21 日志/1 覆盖率、旧包 SUPERSEDED
- `10-signoff-audit.log`：签认字段、伪票据、规范条款
- `11-durations-coverage.log`：durationMs 与日志、coverage 与摘要
- `12-ci-facts.log`：PR head vs CI run head
- `13-scope-full-pr.log`、`13b-scope-34.log`：50/34 文件范围判定
- `14-gitignore.log`：check-ignore 实测
- `15-tests-lock-set.log`：33 条锁定集合与必备项

> 日志中的本机绝对路径已替换为 `<WORKTREE>` / `<REPO>` / `<HOME>`。
