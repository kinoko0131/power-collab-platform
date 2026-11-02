# B1-01 工程硬化 · 第三轮返工报告（PENDING-FIX 修复）

> 作者：Sam（@sam）· 实现方 `impl-b1-gate-hardening` · 状态：**PENDING-ACCEPTANCE（待验收）**
> 本报告不构成验收自签；`signoff.acceptance` 保持 `null`，验收结论由验收方作出。
> 本轮不写任何"签认文件"：阈值只做等价性证明，e2e 改动只在此处给出摘要并待验收方追认。

## 1. 任务、分支与提交

| 项 | 值 |
|---|---|
| 任务 | B1-01「工程硬化」证据包返工（第三轮 PENDING-FIX） |
| PR | [#4](https://github.com/kinoko0131/power-collab-platform/pull/4)（未合并） |
| 分支 | `chore/gate-hardening` |
| 基线（main） | `fd61e12fa158b3ca0bfef664bd552fde4964a441`（`git cat-file -e` = 0） |
| 代码 + 规则 head | `8088a7376e0f1ee9124736861f96d7b44e1a5c8f` |
| 证据提交 | 见 `report.json.git.evidenceCommit`（本证据包引入提交 `a21654f`） |
| 作业方式 | `git worktree` 隔离检出，未改动共享主工作树，未合并 PR |

上一版 `report.json.git.baseSha` 写成 `fd61e12bb6bfff8b3083a8dc1794a19e52c2d950`（`git cat-file` 退出 128，
对象不存在）。本轮已按真实基线 `fd61e12fa158…` 修正，`diffRange` 改为全哈希，并据此重算
`hashes.json` 与 `bundleSelfSha256`（复算记录见 `logs/21-git-ci-facts.txt`）。

## 2. 本轮修复项

| 编号 | 问题 | 处理 | 证据 |
|---|---|---|---|
| R3-1 | `tests.lock.json` 被实现方从 23 条自签到 33 条（AI-01 复发） | `git checkout origin/main -- tests.lock.json` 回退到 23 条（sha256 `991a4d74…`，与 `origin/main` 字节一致），提交 `7dfdede`；**不再签** | `logs/21`「tests.lock.json 状态」 |
| R3-2 | `thresholds-signoff.json` 里写 `signedBy=arbiter:powercollab-project-owner`（字符串自封） | 删除该文件；改为 `thresholds-equivalence.json`：逐项证明取值与权威源一致、`valueChange=none` | `thresholds-equivalence.json` |
| R3-3 | `e2e-change-ratification.json` 里写 `ratifiedBy=verifier:b1-01-acceptance`（字符串自封） | 删除该文件；只在 §7 给出 diff 摘要，标注"待验收方在 verdict 中追认" | 本报告 §7 |
| R3-4 | 无结构性防线，自签锁可重复发生 | 新增 `scripts/gates/verifier-ticket.mjs` + 钩子硬规则，登记 spec/33 §6.2.5 | `logs/22`、`logs/12` |

## 3. 结构防复发：tests.lock 票据闸门

规则（spec/33 §6.2.5）：任何提交只要变更 `tests.lock.json`，必须同时满足——

1. 暂存区存在 `reports/tickets/<id>.json`，含 `ticketUrl`（http/https）、`signedBy`（不得以 `impl-` 开头）、
   `signedAt`（ISO 8601）、`artifactSha256`（= 暂存锁的 sha256）；
2. 提交信息含独立行 `Verifier-Ticket: <id>`；
3. 例外：锁内容与权威基线（`origin/main`）字节一致时放行，仅用于**回退/撤销自签**。

实现分工：`pre-commit` 跑 `--staged`（票据 + 哈希），`commit-msg` 跑 `--commit-msg`（尾注）。
git 在 pre-commit 阶段拿不到本次提交信息，故尾注只能由 commit-msg 校验（已在 spec/33 写明）。

`logs/22-verifier-ticket-selftest.log` 四例正反例（真实 git 仓库演练，非 mock）：

| 用例 | 期望 | 实际 |
|---|---|---|
| 无票据改锁 | 拒绝 | 拒绝（`ticket-required`） |
| 仅改空白/格式化 | 拒绝 | 拒绝 |
| 带临时票据 `T-SELFTEST-001` + 尾注 | 放行 | 放行 |
| 锁回退到基线 | 放行 | 放行 |

`logs/06-tests-lock.log` 补充了真实仓库的负例：向已锁定文件 `test/README.md`、`fixtures/repos/.gitkeep`
追加内容、新增未入锁资产，均被 `gate:tests-lock --verify` 识别。

## 4. tests.lock 诚实状态（未签，待验收方重签）

- 锁条目：**23**，sha256 `991a4d744048af887227c4e2b3156e58694a54d552b1ed75f9ea448778bb4292`，与 `origin/main` 一致。
- 实测：`locked=23 checked=33 drift=11`（10 new + 1 changed），`gate:tests-lock --verify` 退出码 **1**。
- 结论：**tests-lock: drift=11，待验收方在 `test/B1-01-acceptance` 独立分支重签**；实现方不签、不豁免。

## 5. 阈值：等价性证明（不是 arbiter 签认）

`thresholds-equivalence.json` 逐项证明 `ops/gates/thresholds.yaml` 与既有权威源完全一致：

| 口径 | YAML | 权威源 | 行号 | 结果 |
|---|---|---|---|---|
| core（逐文件）行 90 / 分支 80 | `ops/gates/thresholds.yaml:11-13` | `scripts/gates/coverage-core.mjs:32`（`FLOOR = { lines: 90, branches: 80 }`） | 一致 | `valueChange=none` |
| global 行 90 / 分支 75 | `ops/gates/thresholds.yaml:15-17` | `vitest.config.ts:52-54`（`thresholds: { lines: 90, branches: 75 }`） | 一致 | `valueChange=none` |

结论：新增该文件仅为收敛口径，未改变任何有效阈值，故不触发 spec/33 §6.1 的 arbiter 变更流程。
文件内 `producedBy=impl-b1-gate-hardening`，明确标注"不是 arbiter 签认"。

## 6. 验收命令：真实退出码与实测耗时

全部命令在隔离 worktree 内执行，耗时由高精度计时器逐条实测（非估算）。

| 命令 | 退出码 | 实测耗时 (ms) | 日志 |
|---|---|---|---|
| `corepack pnpm install --frozen-lockfile` | 0 | 396 | `logs/01-install.log` |
| `corepack pnpm g0` | **1** | 3230 | `logs/02-g0.log` |
| `corepack pnpm g1` | 0 | 794 | `logs/03-g1.log` |
| `corepack pnpm test:coverage` | 0 | 944 | `logs/04-coverage.log` |
| `corepack pnpm test:e2e` | 0 | 2329 | `logs/05-e2e.log` |
| `gate:tests-lock --verify` / `--self-test` | 0（脚本内 verify 预期 1） | 346 | `logs/06-tests-lock.log` |
| `gate:coverage-core` | 0 | 23 | `logs/07-coverage-core.log` |
| `gate:coverage-core --self-test` | 0 | 24 | `logs/08-coverage-core-selftest.log` |
| F-02 反例 10/10 | 1（预期失败） | 50 | `logs/09-f02-threshold-1010.log` |
| F-02 反例 95/99 | 1（预期失败） | 48 | `logs/10-f02-threshold-9599.log` |
| F-02 恢复 90/80 | 0 | 23 | `logs/11-f02-threshold-restored.log` |
| `gate:hook-audit --self-test` | 0 | 572 | `logs/12-hook-audit-selftest.log` |
| `gate:hook-audit` | 0 | 39 | `logs/13-hook-audit.log` |
| `gate:evidence-verify --self-test` | 0 | 27 | `logs/14-evidence-verify-selftest.log` |
| `gate:scope --diff fd61e12fa158..8088a73` | 0 | 34 | `logs/15-scope.log` |
| `gate:doctor` | 0 | 146 | `logs/16-doctor.log` |
| `gate:no-skip` | 0 | 38 | `logs/17-no-skip.log` |
| `gate:secrets` | 0 | 38 | `logs/18-secrets.log` |
| `gate:ipc-ledger` | 0 | 25 | `logs/19-ipc-ledger.log` |
| `worktree --self-test` | 0 | 146 | `logs/20-worktree-selftest.log` |
| PR/CI/锁状态事实 | 0 | 3026 | `logs/21-git-ci-facts.txt` |
| `verifier-ticket --self-test`（正反例） | 0 | 690 | `logs/22-verifier-ticket-selftest.log` |

`g0` 为 **1（预期红）**：格式/静态/类型/`no-skip` 全部通过，失败点是 `gate:tests-lock --verify`，
原因即 §4 的 drift=11（锁已回退到 23 条，尚未由验收方重签）。不带任何豁免、不改退出码。

`g1` 真实 97 用例 / 12 文件全通过；e2e 1 用例 / 1 文件全通过，skip=0。

## 7. e2e 启动参数改动（待验收方在 verdict 中追认）

`apps/desktop/src/e2e/m0-smoke.test.ts`：**+15 / −1**，断言 `expect(` 17 → 17，`.skip` 0。
改动实质：新增 `createLaunchArgs()`，仅当 `CI=true && platform=linux` 时追加
`--no-sandbox --disable-gpu --disable-dev-shm-usage`，并把 `MAIN_ENTRY` 固定为最后一个参数；
本地（含 macOS）行为不变。

CI 证据：workflow_dispatch run [41539523021](https://github.com/kinoko0131/power-collab-platform/actions/runs/41539523021)
（head `8088a73`）的 e2e 步骤通过。
**本文件不生成 ratification 文件**，该改动是否被接受由验收方在 verdict 中追认。

## 8. 覆盖率（真实分子/分母）

全局：行 **1058/1138 = 92.97%**（阈值 90）· 分支 **206/249 = 82.73%**（阈值 75）。

核心文件（阈值：行 90 / 分支 80，逐文件判定）：

| 文件 | 行 | 分支 |
|---|---|---|
| `apps/desktop/src/main/ipc/guard.ts` | 37/37 = 100% | 17/17 = 100% |
| `apps/desktop/src/main/ipc/router.ts` | 139/139 = 100% | 43/44 = **97.72%** |
| `apps/desktop/src/main/ipc/handlers.ts` | 39/39 = 100% | 9/9 = 100% |
| `apps/desktop/src/main/window.ts` | 50/50 = 100% | 9/9 = 100% |
| `apps/desktop/src/main/security.ts` | 11/11 = 100% | 4/4 = 100% |

## 9. 越界控制

`logs/15-scope.log`：`fd61e12fa158..8088a73` 共 **51** 个变更文件，**0 越界、0 豁免**。
其中 15 个为非 `reports/` 文件（5 新增 / 10 修改，含 `scripts/gates/verifier-ticket.mjs`、`pre-commit`、
`commit-msg`、`docs/spec/33` §6.2.5），36 个为证据包文件。`claim.json` 的 `pathsWrite` 已按验收方要求
补入 `docs/spec/33-Agent自运行开发与自验证规范.md`（规则登记所需，属声明范围内的最小补充）。

## 10. CI

| run | head | 事件 | 结论 | 失败点 |
|---|---|---|---|---|
| [41539523021](https://github.com/kinoko0131/power-collab-platform/actions/runs/41539523021) | `8088a73` | workflow_dispatch | **failure** | `g0` → `tests-lock`（drift=11，待重签） |
| 41532599244 | `a2c016d` | pull_request | success | —（上一轮，锁当时为 33 条） |

PR 当前与 `main` 存在冲突（`mergeable=CONFLICTING`），GitHub 未为 `pull_request` 事件创建新 run，
故用 `workflow_dispatch` 在修复后 head 上补跑；结论如实为 failure，原因是锁未签，不是代码失败。

## 11. 证据包路径与哈希

- 包路径：`reports/B1-01/20261103T061500Z-b1c0de5/`
- 制品清单：`hashes.json`（**27 项**：22 份日志 + `coverage/coverage-summary.json` + `cases/g1-vitest.json`
  + `claim.json` + `report.md` + `thresholds-equivalence.json`）
- 包哈希：`hashes.json` 的 sha256 记录在 `report.json.hashes.bundleSelfSha256`，由 `gate:evidence-verify` 复算
  （`report.json` 自身不入 `hashes.json`，避免自引用环）。
- 复算命令：`node scripts/gates/evidence-verify.mjs reports/B1-01/20261103T061500Z-b1c0de5/report.json --allow-empty-reqs`
  → 干净树 **退出码 0**（见 §13）。

## 12. 签认现状（无实现方签认）

- 阈值：**无 signoff 文件**，仅 `thresholds-equivalence.json` 等价性证明（`valueChange=none`）。
- e2e：**无 ratification 文件**，仅本报告 §7 的 diff 摘要，待验收方追认。
- `signoff.acceptance=null`；`testsLockWaivers=[]`（未申请任何锁豁免）。

## 13. 风险与已知限制

- `tests.lock.json` 停在 23 条，`g0` 与 CI 因此红；重签前该红为**已知且预期**状态。
- 钩子规则无法拦截 `--no-verify`（git 本身不提供拦截点），由 CI 的 `gate:tests-lock --verify` 兜底；
  `no-skip` 已把 `--no-verify` 字面量列入静态扫描。
- `logs/13-hook-audit.log` 在首次提交前运行，会列出 `no-audit-record` 提示（告警非失败）。
- 日志已脱敏：绝对路径替换为 `<WORKTREE>`，ANSI 转义已剥离。

## 14. 回滚

`git revert <本证据提交>` 回退证据包；规则与锁回退在 `088399f..8088a73`，业务代码仍锚定 `a64bcb3`，
无需回滚业务代码。

## 附录 A：verifier-ticket 正反例复算

```bash
node scripts/gates/verifier-ticket.mjs --self-test     # 4 例：拒绝/拒绝/放行/放行，exit=0
node scripts/gates/verifier-ticket.mjs --staged        # 真实暂存区校验（锁等于基线 → revert-to-authoritative-lock）
```

## 附录 B：tests-lock 篡改复算（锁 23 条状态）

```bash
node scripts/gates/tests-lock.mjs --verify                       # drift=11，exit=1（待重签）
printf '\n<!-- tamper -->\n' >> test/README.md && node scripts/gates/tests-lock.mjs --verify   # changed
git checkout -- test/README.md
printf 'probe\n' > test/unit/probe-lock3.txt && git add test/unit/probe-lock3.txt && node scripts/gates/tests-lock.mjs --verify
git rm -q --cached test/unit/probe-lock3.txt && rm -f test/unit/probe-lock3.txt
node scripts/gates/tests-lock.mjs --self-test                    # exit=0
```
