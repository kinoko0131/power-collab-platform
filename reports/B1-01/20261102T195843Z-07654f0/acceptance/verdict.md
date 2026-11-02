# B1-01 工程硬化巡检验收 —— 提交 3f2ab2f

- 验收对象：PR #4 / 分支 `chore/gate-hardening` / 提交 `3f2ab2f`（父提交 `fd61e12`，单提交）
- 变更面：10 文件 / +400 / −8（与 PR 声明一致）
- 验收方式：隔离工作树 `/tmp/b1-accept`（`git worktree add --detach 3f2ab2f`），主仓未触碰
- 结论：**PENDING-FIX**

> 一句话：O-5 与 `worktree.mjs` 真的做对了，越界与放宽也没有；但 O-6 的钩子审计可被三步伪造出"完全合规"记录，导致它无法作为"未被 `--no-verify` 绕过"的证据——这是本次唯一阻塞项。

---

## 1. 复核环境

| 项 | 值 |
|---|---|
| 隔离工作树 | `/tmp/b1-accept` @ `3f2ab2f`（detached） |
| 依赖 | `pnpm install --frozen-lockfile` exit 0 / 412ms（"Already up to date"，命中本机 store） |
| Node / pnpm | 22.15.1 / 9.12.3（与 `package.json` engines 及 CI 一致） |
| 主仓 | `fd61e12 [main]`，本次仅新增未跟踪目录 `docs/acceptance/B1-01/`，未提交、未推送、未合并 |

---

## 2. 越界与"偷偷放宽"检查（全部通过）

`fd61e12..3f2ab2f` 的 10 个文件与 `reports/B1-01/20261103T033000Z-gate-hardening/claim.json` 逐条比对，**全部在申报范围内**：

| 文件 | 性质 | 在 claim 范围 |
|---|---|---|
| `docs/spec/16-测试与发布.md` | 文档补充 §8.1.10 | 是（docs/spec/16-测试与发布.md） |
| `package.json` | 仅新增 2 条脚本（`gate:hook-audit`、`wt`） | 是 |
| `reports/B1-01/…/claim.json` | 新增声明 | 是 |
| `scripts/gates/hook-audit.mjs` | 新增 | 是（scripts/**） |
| `scripts/gates/tests-lock.mjs` | 多文件锁定重构 | 是 |
| `scripts/git-hooks/{pre-commit,commit-msg}` | 仅追加留痕，无删改 | 是 |
| `scripts/git-hooks/post-commit` | 新增 | 是 |
| `scripts/worktree.mjs` | 新增 | 是 |
| `tests.lock.json` | 重新生成 | 是 |

**无放宽证据**：

- 全 diff 删除行合计 8 行，均为重构/文案（`EXTRA_FILE` 单值 → `EXTRA_FILES` 数组、自测断言文案、文档条目），**无一条阈值或断言被删弱**。
- `vitest.config.ts` **未被修改**（全局阈值仍 90/75）。
- `tests.lock.json` 相对 `fd61e12`：23 → 32 项，**新增 9 / 删除 0 / 既有哈希变更 0**；新增为 8 个已归档的验收集 `*.test.ts` + `vitest.config.ts`。既有 23 条锁无一被改写。
- `g0` 组成未变（`package.json` 仅追加脚本，未改 `g0`）。

**额外正向发现**：`main` 的 CI 当前是红的，原因正是 `g0 [tests-lock] locked=23 checked=31 drift=8`（8 个归档验收用例未入锁）；本 PR 重生成锁后该漂移归零，**实际修复了主线的红**。

---

## 3. O-5：覆盖率阈值真被锁了吗（通过，含两处残余）

`tests-lock.mjs` 锁定集合现为：`ASSET_DIRS(test/ fixtures/ perf/)` + 任意目录 `*.test.ts|spec.ts(x)` + `EXTRA_FILES = ['ops/gates/thresholds.yaml', 'vitest.config.ts']`。基线 `--verify` 输出 `locked=32 checked=32 drift=0 testFiles=21`。

亲手篡改（每次均先备份、后还原，[07-o5-tamper.txt](logs/07-o5-tamper.txt)）：

| 篡改 | `tests-lock --verify` | 命中路径 |
|---|---|---|
| `coverage.thresholds.lines: 90 → 60`（实现方未试过的值） | **exit 1** | `vitest.config.ts (changed)` |
| 还原 | exit 0 | — |
| `branches: 75 → 50` | **exit 1** | `vitest.config.ts` |
| `coverage.exclude` 追加 `apps/desktop/src/main/window.ts`（想偷偷排除文件） | **exit 1** | `vitest.config.ts` |
| 新增 `ops/gates/thresholds.yaml`（内容 thresholds 10/10） | **exit 1** | `ops/gates/thresholds.yaml (new)` |
| `--update` 不带 `--ticket` | exit 2 | 参数错误 |

判断：**整文件 sha256 锁定粒度足够**，`exclude` 无法偷偷排除文件（任何字节变化都会命中）；`thresholds.yaml` 在本仓并不存在，其条目为"存在即锁"的惰性条目。

残余两点（不阻塞，见 §9 观察项）：

- **O-1**：`--update --ticket FAKE-123` 可把"阈值改小 + 重生成锁"一次性做掉，之后 `--verify` exit 0（实测）。`--ticket` 未与任何工单系统校验，锁是"漂移可见"而非"防篡改"，**必须靠人工审 `tests.lock.json` 的 diff**（本批该 diff 干净）。
- **O-2**：`scripts/gates/coverage-core.mjs` 的**逐文件核心阈值默认值**（`--lines 90` / `--branches 80`）不在锁内。实测改成 `10/10` 后 `tests-lock --verify` exit 0、`coverage-core` exit 0（[11-core-threshold.txt](logs/11-core-threshold.txt)）。即"全局阈值已锁，核心阈值未锁"。

---

## 4. O-6：钩子审计是真信号还是装饰（**阻塞**）

正向（克隆 `/tmp/b1-o6`，`core.hooksPath=scripts/git-hooks`，[08-o6-audit.txt](logs/08-o6-audit.txt)）：

- 正常提交 → `.git/hook-audit.log` 生成，字段可用：`{"sha","ts","branch","hooks":["pre-commit","commit-msg"]}`。
- 单步 `git commit --no-verify` → 记录 `hooks:[], note:"no-pre-commit-trace"`，`gate:hook-audit` 对该 sha 给出 warning，**可区分**。
- 三个钩子二进制权限 `rwxr-xr-x` 均保留；`--self-test` exit 0。

**但三步即可伪造"完全合规"记录：**

1. 暂存一份**能通过 pre-commit** 的良性内容，用**格式错误**的 message 提交 → `commit-msg` 在写 marker 之后才校验格式，提交中止，但 `hook-audit/pending.json` 与 `hook-audit/commit-msg` **残留在 `.git` 里**；
2. 再暂存**受保护目录**的改动（本次用 `test/unit/.gitkeep`）；
3. `git commit --no-verify -m "chore: …"` → `post-commit` 消费残留痕迹，写出 `hooks:["pre-commit","commit-msg"]`。

实测结果（sha `23cdea8`，提交内容含 `test/unit/.gitkeep` 修改）：

```
{"sha":"23cdea8…","hooks":["pre-commit","commit-msg"]}
warnings_for_sha3 = []   recorded = 3
```

即：**被 `--no-verify` 绕过、且改了受保护目录的提交，被审计记为"钩子全跑"且零告警**。此外 `gate:hook-audit` 未接入 `g0`，也不在 `.github/workflows/ci.yml` 中；在干净克隆/新工作树下没有日志，默认 exit 0（只有 warning）。

对用户问题"它是否只是装饰"的结论：**目前是"弱信号"——朴素单步 `--no-verify` 可被发现，但两步残留即可伪造为合规，且不在任何强制流水线中。它不能作为"未绕过钩子"的证据，只能作本地提示。**

最小修法（建议，约 5–8 行）：`pre-commit` 写 `pending.json` 时记录 `tree=$(git write-tree)`；`post-commit` 用 `git rev-parse HEAD^{tree}` 比对，不一致或缺失则写 `hooks:[] + note:"trace-tree-mismatch"`。这样"先良性暂存、后换内容"必然失配。可另在 `commit-msg` 校验失败分支清理痕迹。

---

## 5. `scripts/worktree.mjs`（通过）

[09-worktree.txt](logs/09-worktree.txt)：

| 用例 | 结果 |
|---|---|
| `--self-test` | exit 0（`ok=true`） |
| `add wt-probe` | exit 0；路径固定 `/tmp/<slug>`，分支固定 `work/<slug>`，`baseRef=origin/main` |
| `list` | JSON 可解析，含 `/tmp/b1-o6` 与 `/tmp/wt-probe` |
| 重复 `add` | exit 1，`WORKTREE_PATH_EXISTS`（提示先 remove） |
| 分支已存在时 `add` | exit 1，`BRANCH_EXISTS` |
| `add '../evil'` / `add 'Main'` | exit 1，`INVALID_SLUG`（只允许 `[a-z0-9-]`，天然阻断路径穿越） |
| `remove` 脏（已跟踪改动） | **exit 1**，git 报 `contains modified or untracked files, use --force`，目录仍在 |
| `remove` 仅未跟踪文件 | **exit 1**，同上，目录仍在（不强删） |
| `remove` 干净 | exit 0，目录删除，分支保留并明确提示 |
| 跨仓 `remove`（在 `/tmp/b1-accept` 对同一 slug） | exit 1，`WORKTREE_NOT_FOUND`（只在当前仓库的登记表内操作） |

误删主检出的风险：`remove` 目标恒为 `/tmp/<slug>` 且必须已在 `git worktree list` 登记；slug 不含 `/`，主检出路径不可能成为目标。**不可通过该脚本删除主检出**。

---

## 6. 门禁复跑（全部亲跑，退出码如下）

[06-gates.txt](logs/06-gates.txt)

| 门禁 | exit | 备注 |
|---|---|---|
| `install --frozen-lockfile` | 0 | 412ms，`Already up to date`（命中 store） |
| `g0` | 0 | 含 tests-lock verify（locked=32 / drift=0） |
| `g1` | 0 | **12 文件 / 97 用例**（与实现方一致；自数） |
| `test:coverage` | 0 | 自算 **全局 92.97% 行 / 82.73% 分支**；5 个核心文件全过（guard/window/security/handlers 100/100，router 100/97.72） |
| `test:e2e` | 0 | 1/1（macOS 本地） |
| `gate:doctor` / `--self-test` | 0 / 0 | — |
| `gate:no-skip` | 0 | — |
| `gate:tests-lock --verify` | 0 | `locked=32 checked=32 testFiles=21` |
| `gate:ipc-ledger` / `--self-test` | 0 / 0 | — |
| `gate:secrets` | 0 | — |
| `gate:scope`（零参数） | 0 | **注意**：默认读取的仍是最新 `reports/M0-T04/…/claim.json`，`changed:[]` → 对 B1 是假绿 |
| `gate:scope --claim B1-01/… --diff fd61e12..3f2ab2f` | 0 | `changed=10`，全部在范围内；注入越界文件后 exit 1 |
| `gate:evidence-verify`（裸调用） | **2** | 缺参数（用法错误，不是"红"） |
| `gate:evidence-verify M0 bundle --allow-empty-reqs` | **1** | 见 §7 |
| `gate:coverage-core` | 0 | 5 核心文件全过 |
| `gate:hook-audit` / `--self-test` | 0 / 0 | 隔离树无日志 → 全 warning、默认 0 |
| `gate:hook-audit --strict` | 1 | 因克隆内历史提交无记录（预期） |

---

## 7. `evidence-verify` 为红的独立判断（解释成立，可豁免）

- 裸调用 `node scripts/gates/evidence-verify.mjs` 是 **exit 2**（参数缺失），PR 描述为"红"不够精确；
- 传入 `reports/M0-T04/20261102T183827Z-415087b/report.json --allow-empty-reqs` 时 **exit 1**，输出仅 **1 条 error**：
  `testsLockSha256` 期望 `991a4d74…bb4292`，实际 `ab99d24…`；
- 在 `5507a51` 固定快照工作树（`/tmp/b1-ev`）复跑同一 bundle → **exit 0**。

判断：实现方的解释**事实成立**。该 bundle 按 spec/33 §5 绑定 415087b 的 `tests.lock`，而 B1 合法地重生成锁（新增 9 项、无改写），因此"在 B1 分支上验 M0 旧 bundle"必然失配。这属于**快照绑定导致的预期失败**，应判**豁免**，不要求 B1 回填 M0 bundle；但建议把 PR/文档措辞改为"需显式传 `report.json`；裸调用为 exit 2"，避免后续同类误判。

---

## 8. CI 状态（体外阻断，非本 PR 引入）

- PR #4 唯一 job `quality-and-supply-chain` **fail（44s）**，失败步骤是 `e2e`，信息为 Playwright `Error: Process failed to launch!`（`xvfb-run` 已包一层）；此前 `install/g0/g1/coverage` 均通过。
- 同一分支在 macOS 本地 `test:e2e` **exit 0（1/1）**，且本 PR 未触碰 `apps/**`。
- 主线 `main` 最近三次 run（#1/#2/#3）**全部 failure**，其中 #3 停在 `g0 [tests-lock] locked=23 checked=31 drift=8`——即 `main` 从未跑到 `e2e`。

结论：`e2e` 失败是 **ubuntu runner 环境问题（潜伏已久，因 main 先红在 g0 而未被暴露）**，不是本 PR 引入的回归；但它确实使 PR #4 无法获得绿色 required check。需另立基础设施任务修复（判断方向：Electron 在无头 Linux 启动依赖/沙箱参数），不应让 B1 承担。

---

## 9. 待修项与观察项

### 必须修（阻塞 GREEN）

- **F-01 钩子审计可被"陈旧痕迹"伪造为合规**（§4）。影响：`pre-commit` 保护的 `test/ fixtures/ perf/` 被 `--no-verify` 绕过时，审计仍显示"钩子全跑、零告警"。最小修法见 §4。

### 建议同批修（不单独阻塞，但属 O-5 同类残余）

- **F-02 核心阈值未入锁**：`scripts/gates/coverage-core.mjs` 的 `--lines 90 / --branches 80` 默认值不在 `tests-lock` 范围内，改小不被发现（§3）。建议把核心阈值收敛到 `thresholds.yaml`（并锁入 `EXTRA_FILES`），或把该脚本一并锁入。

### 观察项（记录，不在本 PR 修复范围）

- **O-1** `--update --ticket` 的工单号未校验，锁防不住"同步改配置 + 重锁"，须人工审 `tests.lock.json` diff。
- **O-2** `gate:scope` 默认 claim 目录仍硬编码 `reports/M0-T04`（本轮零参数实测读到 M0 的 claim、`changed:[]` 假绿）；B1 需显式 `--claim` + `--diff`。建议后续按"当前分支任务"或"最新 runId"解析。
- **O-3** `evidence-verify` 必须显式传 `report.json`，裸调用 exit 2 而非"红"。
- **O-4** `hook-audit` 未接入 `g0` 与 CI；干净克隆/工作树无日志时默认恒绿。
- **O-5** CI `e2e` 在 ubuntu 上启动失败（体外环境），见 §8。

---

## 10. 合并意见

- **代码层面**：不越界、不放宽、O-5 与 `worktree.mjs` 达标，且顺带修复了 `main` 的 `g0` 红。
- **不建议现在合并**：F-01 使 O-6 无法提供"未绕过钩子"的证据（这正是 B1 硬化目标之一）；建议修完 F-01（含 F-02）后复审。
- **CI**：`e2e` 需另立任务修复环境，否则 PR 永远拿不到绿 check；合并前需明确 required checks 策略（不应以 `--admin` 越过）。
- 本验收**未提交、未推送、未合并、未打 tag**。

---

## 11. 复核命令（可复现）

```bash
git worktree add --detach /tmp/b1-accept 3f2ab2f
cd /tmp/b1-accept && pnpm install --frozen-lockfile
node scripts/gates/tests-lock.mjs --verify      # locked=32 / testFiles=21 / drift=0
sed -i '' 's/lines: 90/lines: 60/' vitest.config.ts && node scripts/gates/tests-lock.mjs --verify   # exit 1
git checkout -- vitest.config.ts
node scripts/gates/scope.mjs --claim reports/B1-01/20261103T033000Z-gate-hardening/claim.json --diff fd61e12..3f2ab2f
node scripts/gates/evidence-verify.mjs reports/M0-T04/20261102T183827Z-415087b/report.json --allow-empty-reqs  # exit 1（快照失配）
pnpm g0 && pnpm g1 && pnpm test:coverage && pnpm test:e2e
```

O-6 伪造链（克隆内）：

```bash
git clone /Users/samqiu/Downloads/LocalAgent /tmp/b1-o6 && cd /tmp/b1-o6
git checkout 3f2ab2f && git config core.hooksPath scripts/git-hooks
echo benign >> PROBE.txt && git add PROBE.txt && git commit -m "bad message"   # 中止，残留 pending
echo x >> test/unit/.gitkeep && git add test/unit/.gitkeep
git commit --no-verify -m "chore: forged"                                       # 记为 hooks=[]? 实测为全钩子
node scripts/gates/hook-audit.mjs                                                # 该 sha 零 warning
```

## 12. 证据文件

- [logs/01-install.log](logs/01-install.log) — 安装
- [logs/02-g0.log](logs/02-g0.log) / [logs/03-g1.log](logs/03-g1.log) / [logs/04-coverage.log](logs/04-coverage.log) / [logs/05-e2e.log](logs/05-e2e.log)
- [logs/06-gates.txt](logs/06-gates.txt) — 七道 gate 退出码与 self-test
- [logs/07-o5-tamper.txt](logs/07-o5-tamper.txt) — 阈值/分支/exclude/thresholds.yaml/update
- [logs/08-o6-audit.txt](logs/08-o6-audit.txt) — 留痕字段、朴素绕过、两步伪造、主仓 worktree 日志
- [logs/09-worktree.txt](logs/09-worktree.txt) — add/list/remove/脏树/跨仓保护
- [logs/10-history-ci.txt](logs/10-history-ci.txt) — 变更面、提交链、远端、锁 diff、CI
- [logs/11-core-threshold.txt](logs/11-core-threshold.txt) — 核心阈值未入锁实证

（作者：Sam / @sam）
