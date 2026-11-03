# B1-01 工程硬化 · 第四轮收尾报告（合入 main 后重锚定重采）

> 作者：Sam（@sam）· 实现方 `impl-b1-gate-hardening` · 状态：**PENDING-ACCEPTANCE（待验收）**
> 本报告不构成验收自签；`signoff.acceptance` 保持 `null`，验收结论由验收方作出。
> 本轮不做任何"签认文件"：阈值只做等价性证明，e2e 改动只在此处给出摘要并待验收方追认。

## 0. 本轮结论（先结论）

| 项 | 结果 |
|---|---|
| 合入方式 | **merge commit** `0c7d5fa7228448d52085eefd1c2401a7720de5a5`（父 `d555b9e` + `b1c6d42`），**未 rebase、未 force** |
| 冲突清单 | **1 个**：`.gitignore`（两侧都为 `reports/**/logs/**` 放行写了不同注释）。其余路径自动合并 |
| 冲突解决 | 保留 main 的 logs 例外注释，同时保留本分支 `reports/**/coverage/**` 例外 |
| `vitest.config.ts` / `tests.lock.json` / `packages/contracts/**` / `preload/**` | 合并结果与 `origin/main` **逐字节一致**（`git diff --stat origin/main -- <paths>` 空输出） |
| 阈值等价性 | **仍成立**：core 90/80、global 90/75 数值均未变；仅 `vitest.config.ts` 阈值段落行号因 include/coverage 扩充由 52-54 后移至 71-72 |
| `g0` | **exit 1**（预期红，唯一失败点 `gate:tests-lock --verify`） |
| `g1` | exit 0（**29 文件 / 307 用例**，Duration 1.03s） |
| `test:coverage` | exit 0（行 **3271/3471 = 94.23%**，分支 **692/809 = 85.53%**） |
| `test:e2e` | exit 0（1 文件 / 1 用例，skip 0） |
| `evidence-verify`（干净树） | **exit 0**，27 制品 0 缺失 |
| drift 实测 | **locked=23 checked=50 drift=31**（4 changed + 27 new），`--verify` exit 1 |
| CI | run [41542228029](https://github.com/kinoko0131/power-collab-platform/actions/runs/41542228029)（head `1bb7a43`）**failure，仅 `g0` 失败** |
| 最终 HEAD | `1bb7a43dc33ae1dc2c95570a246d9dde82ebab29`（合并 `0c7d5fa` + e2e 白名单同步） |

## 1. 任务、分支与提交

| 项 | 值 |
|---|---|
| 任务 | B1-01「工程硬化」证据包返工（第四轮收尾：合入 main 后重锚定） |
| PR | [#4](https://github.com/kinoko0131/power-collab-platform/pull/4)（**未合并**，`mergeable=MERGEABLE`） |
| 分支 | `chore/gate-hardening` |
| 基线（main） | `b1c6d427eec497355a776013de264cc55abdc53a`（`git cat-file -e` = 0） |
| 上一轮基线 | `fd61e12fa158b3ca0bfef664bd552fde4964a441`（已被 main 前进取代，仅作沿革记录） |
| 合并提交 | `0c7d5fa7228448d52085eefd1c2401a7720de5a5` |
| 代码 + 规则 head | `1bb7a43dc33ae1dc2c95570a246d9dde82ebab29` |
| 证据提交 | 见 `report.json.git.evidenceCommit` |
| 作业方式 | `git worktree` 隔离检出，未改动共享主工作树，未合并 PR |

main 在上一轮之后前进两次：`5b34744`（M1 合入）、`b1c6d42`（PR #9 契约修订）。本轮以 merge commit
把 `origin/main` 合入本分支，并把基线、diff 范围与全部证据按新基线重采。

## 2. 合并冲突与解决（逐项）

| 路径 | 冲突 | 处理 | 依据 |
|---|---|---|---|
| `.gitignore` | 两侧都新增了 `reports/**/logs/**` 放行，但注释文本不同 | 保留 main 的 logs 例外注释；同时保留本分支的 `reports/**/coverage/**` 例外 | 用户裁决：两侧例外均需保留，不覆盖 main |
| `vitest.config.ts` | 无冲突（自动合并） | 结果与 main 一致：include 含 `test/**`、`packages/**`、`apps/desktop/src/**`、`services/**`；coverage.include 含 M1 的 workspace-fs / editor-host 与 M3 的 `services/**`；阈值仍 `lines 90 / branches 75` | 不得用旧分支版本覆盖 main |
| `tests.lock.json` | 无冲突（自动合并） | 结果为 main 的 **23 条**，`sha256 991a4d74…` 与 `origin/main` 字节一致，**未签** | 不签、以 main 为准 |
| `packages/contracts/**`、`preload/**` | 无冲突（自动合并） | 取 main | 契约以 main 为准 |

一致性核验命令与结果见 `logs/21-git-ci-facts.txt`「与 origin/main 一致性核验」（空输出 = 完全相同）。

## 3. 结构防复发：tests.lock 票据闸门（沿用第三轮，未改动）

规则（spec/33 §6.2.5）：任何提交只要变更 `tests.lock.json`，必须同时满足——
暂存区存在 `reports/tickets/<id>.json`（含 `ticketUrl`、非 `impl-` 开头的 `signedBy`、ISO 8601 `signedAt`、
与暂存锁一致的 `artifactSha256`）、提交信息含独立行 `Verifier-Ticket: <id>`；
例外：锁内容与权威基线字节一致时放行（仅用于回退/撤销自签）。

实现分工：`pre-commit` 跑 `--staged`，`commit-msg` 跑 `--commit-msg`。
`logs/22-verifier-ticket-selftest.log` 四例正反例（真实 git 仓库演练）全过：无票据拒绝 / 仅改空白拒绝 /
带临时票据放行 / 锁回退基线放行，`--self-test` exit 0。

## 4. tests.lock 诚实状态（未签，待验收方重签）

- 锁条目：**23**，`sha256 991a4d744048af887227c4e2b3156e58694a54d552b1ed75f9ea448778bb4292`，
  与 `origin/main` 字节一致；本轮无任何提交触碰 `tests.lock.json`（审计见 `logs/21`）。
- 实测：`locked=23 checked=50 drift=31`（**4 changed + 27 new**），`gate:tests-lock --verify` **exit 1**。
- drift 由上一轮 11 增至 31，原因是 M1 合入带来 37 个新测试文件与契约变更，属**如实变化**，未做任何豁免。
- 结论：**tests-lock: drift=31，待验收方在 `test/B1-01-acceptance` 独立分支重签**；实现方不签、不豁免。

## 5. 阈值：等价性证明（合入后复核仍成立）

| 口径 | YAML | 权威源 | 合并前后 | 结果 |
|---|---|---|---|---|
| core（逐文件）行 90 / 分支 80 | `ops/gates/thresholds.yaml:11-13` | `scripts/gates/coverage-core.mjs:32`（`FLOOR = { lines: 90, branches: 80 }`） | 未变 | `valueChange=none` |
| global 行 90 / 分支 75 | `ops/gates/thresholds.yaml:15-17` | `vitest.config.ts:71-72`（`thresholds: { lines: 90, branches: 75 }`） | 数值未变，行号 52-54 → 71-72（main 扩充 include/coverage 致段落后移） | `valueChange=none` |

`thresholds-equivalence.json` 已按新事实刷新 `sourceLines`、`sourceSha256`（`be4e962b…`）并新增 `recheck` 段，
结论不变：新增该文件仅为收敛口径，未改变任何有效阈值，不触发 spec/33 §6.1 的 arbiter 变更流程。

## 6. 验收命令：真实退出码与实测耗时（全部在新 head 重采）

| 命令 | 退出码 | 实测耗时 (ms) | 日志 |
|---|---|---|---|
| `corepack pnpm install --frozen-lockfile` | 0 | 405 | `logs/01-install.log` |
| `corepack pnpm g0` | **1** | 4361 | `logs/02-g0.log` |
| `corepack pnpm g1` | 0 | 1394 | `logs/03-g1.log` |
| `corepack pnpm test:coverage` | 0 | 1694 | `logs/04-coverage.log` |
| `corepack pnpm test:e2e` | 0 | 2395 | `logs/05-e2e.log` |
| `gate:tests-lock --verify` / `--self-test` | 0（内层 verify 预期 1） | 440 | `logs/06-tests-lock.log` |
| `gate:coverage-core` | 0 | 27 | `logs/07-coverage-core.log` |
| `gate:coverage-core --self-test` | 0 | 27 | `logs/08-coverage-core-selftest.log` |
| F-02 反例 10/10 | 0（包装；内层 1 为预期失败） | 65 | `logs/09-f02-threshold-1010.log` |
| F-02 反例 95/99 | 0（包装；内层 1 为预期失败） | 51 | `logs/10-f02-threshold-9599.log` |
| F-02 恢复 90/80 | 0 | 27 | `logs/11-f02-threshold-restored.log` |
| `gate:hook-audit --self-test` | 0 | 587 | `logs/12-hook-audit-selftest.log` |
| `gate:hook-audit` | 0 | 42 | `logs/13-hook-audit.log` |
| `gate:evidence-verify --self-test` | 0 | 27 | `logs/14-evidence-verify-selftest.log` |
| `gate:scope --diff b1c6d42..1bb7a43` | 0 | 37 | `logs/15-scope.log` |
| `gate:doctor` | 0 | 171 | `logs/16-doctor.log` |
| `gate:no-skip` | 0 | 58 | `logs/17-no-skip.log` |
| `gate:secrets` | 0 | 42 | `logs/18-secrets.log` |
| `gate:ipc-ledger` | 0 | 27 | `logs/19-ipc-ledger.log` |
| `worktree --self-test` | 0 | 151 | `logs/20-worktree-selftest.log` |
| PR/CI/锁/阈值/一致性事实 | 0 | 3100 | `logs/21-git-ci-facts.txt` |
| `verifier-ticket --self-test`（正反例） | 0 | 702 | `logs/22-verifier-ticket-selftest.log` |

`g0` 为 **1（预期红）**：格式/静态/类型/`no-skip` 全通过，失败点唯一为 `gate:tests-lock --verify`，
原因是 §4 的 drift=31（锁保持 23 条，尚未由验收方重签）。不带豁免、不改退出码。

## 7. e2e 改动（待验收方在 verdict 中追认）

`apps/desktop/src/e2e/m0-smoke.test.ts` 相对 main 累计 **+25 / −3**，分两段：

1. **+15 / −1**（第三轮）：新增 `createLaunchArgs()`，仅当 `CI=true && platform=linux` 时追加
   `--no-sandbox --disable-gpu --disable-dev-shm-usage`，本地（含 macOS）行为不变；
2. **+10 / −2**（本轮）：M1 合入后 preload 暴露面由 2 个扩展为 6 个命名空间
   （`app / agent / workspace / fs / settings / model`），白名单断言同步为 6 项。
   该项改动前 e2e 必红（main 自身该断言亦已过时），属**跟随 main 的契约事实**，非放宽断言。

断言 `expect(` 17 → 17，`.skip` 0。**本报告不生成 ratification 文件**，是否接受由验收方在 verdict 追认。

## 8. 覆盖率（真实分子/分母，新分母）

全局：行 **3271/3471 = 94.23%**（阈值 90）· 分支 **692/809 = 85.53%**（阈值 75）。
分母由 1138/249 扩至 3471/809，因 main 的 `coverage.include` 已纳入 M1 的 `packages/**` 与 M3 的 `services/**`。

核心文件（阈值：行 90 / 分支 80，逐文件判定，`gate:coverage-core` exit 0）：

| 文件 | 行 | 分支 |
|---|---|---|
| `apps/desktop/src/main/ipc/guard.ts` | 37/37 = 100% | 17/17 = 100% |
| `apps/desktop/src/main/ipc/router.ts` | 139/139 = 100% | 45/46 = **97.82%** |
| `apps/desktop/src/main/ipc/handlers.ts` | 74/74 = 100% | 40/40 = 100% |
| `apps/desktop/src/main/window.ts` | 50/50 = 100% | 9/9 = 100% |
| `apps/desktop/src/main/security.ts` | 11/11 = 100% | 4/4 = 100% |

## 9. 越界控制

`logs/15-scope.log`：`b1c6d42..1bb7a43` 共 **51** 个变更文件，**范围内 51、越界 0、豁免 0**。
其中非 `reports/` 文件 15 个（含 `scripts/gates/verifier-ticket.mjs`、`pre-commit`、`commit-msg`、
`docs/spec/33` §6.2.5、`apps/desktop/src/e2e/m0-smoke.test.ts`），其余为证据包文件。
`claim.json` 的 `pathsWrite` 已含 `docs/spec/33-Agent自运行开发与自验证规范.md`（规则登记所需）。

## 10. CI

| run | head | 事件 | 结论 | 失败点 |
|---|---|---|---|---|
| [41542228029](https://github.com/kinoko0131/power-collab-platform/actions/runs/41542228029) | `1bb7a43` | workflow_dispatch | **failure** | 仅 `g0`（`tests-lock`，drift=31，待重签） |
| 41539523021（已作废） | `8088a73` | workflow_dispatch | failure | 旧 head 数据，不参与本轮结论 |

合并前 PR 处于 `CONFLICTING`，GitHub 不为 `pull_request` 事件生成 run，故在合并后 head 用
`workflow_dispatch` 补跑；结论如实为 failure，失败点只有 `tests-lock`，其余步骤通过。

## 11. 证据包路径与哈希

- 包路径：`reports/B1-01/20261103T061500Z-b1c0de5/`
- 制品清单：`hashes.json`（**27 项**：22 份日志 + `coverage/coverage-summary.json` + `cases/g1-vitest.json`
  + `claim.json` + `report.md` + `thresholds-equivalence.json`）
- 包哈希：`hashes.json` 的 sha256 记录在 `report.json.hashes.bundleSelfSha256`，由 `gate:evidence-verify` 复算
  （`report.json` 自身不入 `hashes.json`，避免自引用环）。本报告不内联该哈希字面量，
  避免 report.md ↔ hashes.json 形成二次自引用。
- 复算命令：`node scripts/gates/evidence-verify.mjs reports/B1-01/20261103T061500Z-b1c0de5/report.json --allow-empty-reqs`
  → 干净树 **exit 0**。

## 12. 签认现状（无实现方签认）

- 阈值：**无 signoff 文件**，仅 `thresholds-equivalence.json` 等价性证明（`valueChange=none`，含合入后复核段）。
- e2e：**无 ratification 文件**，仅 §7 的 diff 摘要，待验收方追认。
- `signoff.acceptance=null`；`testsLockWaivers=[]`（未申请任何锁豁免）。

## 13. 风险与已知限制

- `tests.lock.json` 停在 23 条，`g0` 与 CI 因此红；重签前该红为**已知且预期**状态。
- main 的 `pnpm-lock.yaml` 缺 `packages/editor-host`、`packages/workspace-fs` 的 importer 条目，
  `corepack pnpm install` 会自动补写 4 行。该补写不属于本任务改动面，已回退以保持干净树（记入
  `amendments.LOCKFILE-SIDE-EFFECT-EXCLUDED`），建议在 main 侧单独修复。
- 钩子规则无法拦截 `--no-verify`（git 不提供拦截点），由 CI 的 `gate:tests-lock --verify` 兜底，
  `no-skip` 已把 `--no-verify` 字面量列入静态扫描。
- `logs/13-hook-audit.log` 在首次提交前运行，会列出 `no-audit-record` 提示（告警非失败）。
- 日志已脱敏：绝对路径替换为 `<WORKTREE>`，ANSI 转义已剥离。

## 14. 回滚

`git revert <本证据提交>` 回退证据包；规则与锁回退在 `088399f..1bb7a43` 可整体 revert；
如需撤销对 main 的合入，用 `git revert -m 1 0c7d5fa`（合并提交只可 revert，不回写历史）。
业务代码仍锚定 `a64bcb3`，无需回滚业务代码。

## 附录 A：verifier-ticket 正反例复算

```bash
node scripts/gates/verifier-ticket.mjs --self-test     # 4 例：拒绝/拒绝/放行/放行，exit=0
node scripts/gates/verifier-ticket.mjs --staged        # 真实暂存区校验（锁等于基线 → revert-to-authoritative-lock）
```

## 附录 B：tests-lock 篡改复算（锁 23 条状态）

```bash
node scripts/gates/tests-lock.mjs --verify                       # drift=31，exit=1（待重签）
printf '\n<!-- tamper -->\n' >> test/README.md && node scripts/gates/tests-lock.mjs --verify   # changed
git checkout -- test/README.md
printf 'probe\n' > test/unit/probe-lock4.txt && git add test/unit/probe-lock4.txt && node scripts/gates/tests-lock.mjs --verify
git rm -q --cached test/unit/probe-lock4.txt && rm -f test/unit/probe-lock4.txt
node scripts/gates/tests-lock.mjs --self-test                    # exit=0
```

## 附录 C：合入 main 的复算命令

```bash
git fetch origin
git merge --no-ff origin/main          # → 0c7d5fa，冲突仅 .gitignore
git diff --stat origin/main -- vitest.config.ts tests.lock.json packages/contracts apps/desktop/src/preload   # 空输出
node scripts/gates/coverage-core.mjs   # exit=0（core 90/80 仍成立）
node scripts/gates/tests-lock.mjs --verify   # locked=23 checked=50 drift=31，exit=1
```
