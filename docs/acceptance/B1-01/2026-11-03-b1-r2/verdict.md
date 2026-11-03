# B1-01 工程硬化返工复检 —— PR #4 @ a64bcb3

- 验收对象：PR #4 / 分支 `chore/gate-hardening` / 交付提交 `a64bcb380be833cafbef27715d9264c4f5459b6d`
- 基线提交：`fd61e12fa158b3ca0bfef664bd552fde4964a441`（`main`）
- 上一轮验收：`docs/acceptance/B1-01/2026-11-03-3f2ab2f/verdict.md`（PENDING-FIX，F-01/F-02/F-03）
- 验收方式：隔离工作树 `<WORKTREE>`（`git worktree add --detach a64bcb3`），只读复核；未修改实现、未提交、未推送、未合并、未打 tag
- 结论：**PENDING-FIX**

> 一句话：F-01/F-02/F-03 的**代码级返工全部通过**，六项必检全部复现成功；阻塞不在功能，而在**交付证据包在隔离树不可复算**（24/27 个被哈希引用的制品缺失，`gate:evidence-verify` exit 1），外加证据包内混入上一轮旧验收记录与错误的 `durationMs`。按 spec/33 §4.3 AG-1，证据无法机器校验时不能判 GREEN。

---

## 1. 复核环境

| 项 | 值 |
|---|---|
| OS | macOS 27.0.1 |
| Node | v22.23.2（满足 `engines.node >=22.15.0 <23`） |
| pnpm | `corepack pnpm@9.12.3`（与 `packageManager` 及 CI 一致） |
| 隔离工作树 | `<WORKTREE>` @ `a64bcb3`（detached），工作树干净（`git status --porcelain` 空） |
| CI | run `41516768762` @ `a64bcb3`：`success`；`g0/g1/coverage/e2e` 四步均 `success` |
| 变更面 | 19 文件，`scope` 判定 `changed=19 / outOfScope=0` |
| 安装 | `corepack pnpm@9.12.3 install --frozen-lockfile` → exit 0（353ms） |

---

## 2. 六项必检结论（全部 PASS）

| # | 必检项 | 实测结果 | 退出码 |
|---|---|---|---|
| 1 | 钩子审计三步伪造 | 正常路径记录双钩子；三步伪造记录 `hooks:[] + trace-tree-mismatch`，`--strict` 告警 | 伪造提交 0；`hook-audit --strict` 1 |
| 2 | 核心阈值真被读取 | `10/10` → FAIL（`THRESHOLD_BELOW_FLOOR`）；`95/99` → FAIL（router 97.72 < 99）；恢复 `90/80` → PASS | 1 / 1 / 0 |
| 3 | `tests-lock` 锁定集合 | `thresholds.yaml`、`vitest.config.ts`、全部 `*.test.ts`、`test/`、`fixtures/`、`perf/` 均在锁内 | `--verify` 0 |
| 4 | 七个 gate 自测真实执行 | 7 个 `--self-test` 全 0；对每个脚本做**语义变异**后自测均失败（exit 1） | 0 ×7；变异 1 ×7 |
| 5 | 门禁数字核对 | `g0` 0；`g1` 12 文件/97 用例；覆盖率 92.97% 行（1058/1138）、82.73% 分支（206/249）；`tests-lock` 33/33/21；`e2e` 1/1 | 全 0 |
| 6 | 越界/验收资产 | 无 M1/M2/M3 业务目录改动；无 `docs/acceptance/**` 改动；19 文件全部在 claim 内 | `scope` 0 |

> 说明：六项“必检”本身全部通过，故**代码级返工可接受**；PENDING-FIX 仅由第 3 节证据归档阻断项决定。

---

## 3. 阻塞项

### BI-1（实现方修）证据包不自洽、在隔离树不可复算

**现象**

1. `hashes.json` 声明 27 个制品，隔离树只存在 3 个，**缺失 24 个**（23 份 `logs/*.log` + `coverage/coverage-summary.json`）；`git ls-files` 对 `reports/.../logs/*` 计数为 **0**。
2. `.gitignore:45` 忽略 `logs/`、`.gitignore:49` 忽略 `coverage/`，导致实现方本机可见、PR 不可见。
3. 证据包内 `acceptance/verdict.md` 是**上一轮 3f2ab2f 的旧验收记录原样拷贝**（sha256 与上轮完全一致 `7e57b8e3…`），结论仍写 PENDING-FIX，且含绝对路径；与新证据包（返工后）语义冲突。
4. `report.json.gates[].durationMs` 全部约为 640 秒（639757–641913ms），与 `startedAt` 的秒级间隔及本次实测严重不符（g0 4.027s / g1 1.179s / coverage 0.983s / e2e 2.285s）。
5. `report.json.coverage.core[].lines/branches` 全部为 `null`，未记录实际逐文件值。

**复现命令与退出码**

```bash
cd <WORKTREE>
node scripts/gates/evidence-verify.mjs reports/B1-01/20261102T195843Z-07654f0/report.json --allow-empty-reqs
# exit 1，errors=15，全部为“logSha256 指向的文件不存在”
git ls-files 'reports/B1-01/20261102T195843Z-07654f0/logs/*' | wc -l
# 0
git check-ignore -v reports/B1-01/20261102T195843Z-07654f0/logs/02-g0.log
# .gitignore:45:logs/
node -e "const h=require('./reports/B1-01/20261102T195843Z-07654f0/hashes.json').files;console.log(Object.keys(h).length)"
# 27；其中隔离树存在 3、缺失 24
```

对照：在实现方原始工作树（`logs/` 本地存在）内同命令 **exit 0**。即“证据在本机成立、在 PR 不成立”，违反 AG-1 与 spec/28 §7.3.4“无法核实即判不通过”。

**修复要求**

- 脱敏后 `git add -f` 补齐 `logs/` 与 `coverage/coverage-summary.json`（去除绝对路径与 ANSI），或改由附件/制品仓归档并在 `report.json` 指向可访问引用。
- 删除/替换旧 `acceptance/verdict.md`，不得把上一轮结论混入本轮证据包；确需保留须标注“历史记录”并纠正绝对路径。
- 按真实命令耗时重写 `durationMs`，补齐 `coverage.core` 逐文件分子/分母。
- 重新生成 `hashes.json`，在交付提交（或新的证据提交）上复跑：
  `node scripts/gates/evidence-verify.mjs reports/B1-01/.../report.json --allow-empty-reqs` → **exit 0**。
- 修正 `report.json.git.headSha` 与交付提交的绑定关系：现为 `f898391`，交付头为 `a64bcb3`（本轮为证据提交），应显式区分 `codeHead` 与 `evidenceCommit`。

### BI-2（集成方修）证据归档策略与角色签认

**现象**

1. `logs/`、`coverage/` 的忽略规则与 spec/33 §4.5/AG-1 的证据包完整性要求冲突；若继续忽略，任何 bundle 在干净克隆都无法通过机器校验。
2. `ops/gates/thresholds.yaml` 由实现方在本 PR 新增（spec/33 §6.1 规定阈值只允许 arbiter 变更）；当前 claim 虽包含 `ops/gates/**`，但缺少 arbiter 签认。
3. `apps/desktop/src/e2e/m0-smoke.test.ts`（已入 `tests.lock`）被实现方修改，`tests.lock` 同步改写该文件哈希。改动仅增加 CI+Linux 启动参数，**未放宽断言**，但按角色分离需 verifier 追认或改走 `test/<taskId>-acceptance` 分支。

**复现命令与退出码**

```bash
cd <WORKTREE>
git diff --name-only fd61e12..a64bcb3 -- ops/gates/thresholds.yaml
# ops/gates/thresholds.yaml；exit 0（事实固定）
git log --oneline fd61e12..a64bcb3 -- ops/gates/thresholds.yaml
# 96843c2 / db2a4b2 等实现提交；exit 0（事实固定）
node -e "const b=require('child_process').execFileSync('git',['show','fd61e12:tests.lock.json'],{encoding:'utf8'});const l=JSON.parse(b);const h=require('./tests.lock.json');console.log(Object.keys(l).length,Object.keys(h).length)"
# 23 33（新增 10、删除 0、变更 1）；exit 0
```

说明：BI-2 没有机器红灯，命令仅用于固定“阈值由实现方新增 / 锁被同 PR 重写”的事实；“无 arbiter 签认、无 verifier 追认”本身即阻塞归档签认。

**修复要求（集成方）**

- 明确证据归档策略：`logs/`、`coverage/` 采用 `git add -f` 例外、附件仓，或在验收时显式声明“bundle 以制品包形式交付”，三者择一并写入 spec。
- 由 arbiter 对 `thresholds.yaml`（90/80 与 90/75）签字确认；确认前该文件不得作为“实现方自定阈值”的依据。
- 对 e2e 用例改动补 verifier 签认，确认“仅环境参数、无断言放宽”。

---

## 4. F-01 钩子审计（通过）

隔离克隆 `<HOOK-CLONE>`，`core.hooksPath=scripts/git-hooks`，逐步实测：

| 步骤 | 命令 | 结果 |
|---|---|---|
| 对照 | `git commit -m 'chore: normal'` | exit 0；记录 `hooks:["pre-commit","commit-msg"]` |
| ① 良性暂存 + 错误 message | `echo benign > PROBE.txt && git add PROBE.txt && git commit -m 'bad message'` | commit exit 1；`aborted.json` 记录 `tree=3cf92296…`，与中止时 `git write-tree` 一致 |
| ② 换成受保护内容 | `echo x > test/unit/.gitkeep && git add test/unit/.gitkeep` | `git write-tree=7651623b…`（与 aborted 树不同） |
| ③ `--no-verify` 提交 | `git commit --no-verify -m 'chore: forged'` | commit exit 0；审计记录 `hooks:[]`、`note:"trace-tree-mismatch"`、`pendingTree=3cf92296…`、`headTree=7651623b…` |

```
{"sha":"a61f737d…","hooks":[],"note":"trace-tree-mismatch",
 "pendingTree":"3cf922969a1102ee8ffb48f19faf19e87bb83c95",
 "headTree":"7651623b9b46ef4cdc6af3896bb98374890875e6"}
```

- `node scripts/gates/hook-audit.mjs --strict` → **exit 1**，输出 `[hook-audit] a61f737d -> trace-tree-mismatch`。
- 变体 A（手工跑 `pre-commit` 后换索引再 `--no-verify`）→ 同样检出 `trace-tree-mismatch`。
- 变体 B（纯 `--no-verify`，无痕迹）→ 记录 `hooks:[] + no-pre-commit-trace`，可检出。

结论：上一轮“先良性暂存、后换内容、再 `--no-verify`”的伪造链已被 `HEAD^{tree}` 比对封堵，F-01 关闭。

残余（非阻塞）：默认模式 `strict=false` 恒 exit 0，仅告警；干净克隆无日志时 g0 仍为绿，不能作为合并阻断。`ALLOW_VERIFIER_WRITE=1` 放行受保护目录且审计记录仍显示“双钩子、零告警”，该环境变量未留痕；`hook-audit` 仅检查最近 20 提交。

---

## 5. F-02 核心阈值（通过）

`thresholds.yaml` 已新增并被 `tests-lock` 锁定；`coverage-core` 读取该文件。

| 操作 | 输出 | 退出码 |
|---|---|---|
| 改为 `lines:10 / branches:10` | `{"ok":false,"error":"THRESHOLD_BELOW_FLOOR","thresholds":{"lines":10,"branches":10},"floor":{"lines":90,"branches":80}}` | **1** |
| 改为 `lines:95 / branches:99` | `ok=false`；`apps/desktop/src/main/ipc/router.ts` 行 100% / 分支 97.72% 未达 95/99 | **1** |
| 恢复 `90/80` | `ok=true`，`thresholds:{90,80}` | **0** |
| 篡改 `thresholds.yaml`（追加注释） | `tests-lock` `drift=1`：`ops/gates/thresholds.yaml -> changed` | **1** |

判断：`10/10` 的失败由下限守卫触发，但 JSON 已回显解析到的 `10/10`，证明配置被真实读取；`95/99` 进一步证明逐文件分支阈值参与判定，不只是读文件。恢复后 PASS。F-02 关闭。

---

## 6. F-03 CI e2e（通过）

- PR #4 最新 run `41516768762` @ `a64bcb3`：`conclusion=success`。
- 步骤：`g0 success / g1 success / coverage success / e2e-deps success / e2e success`。
- 本地 macOS：`corepack pnpm@9.12.3 test:e2e` → exit 0，1 文件/1 用例通过。
- 改动内容：CI 增加 `xvfb` 与 Playwright 依赖安装，Linux CI 下追加 `--no-sandbox/--disable-gpu/--disable-dev-shm-usage`；未改断言、未放宽测试。F-03 关闭。

---

## 7. tests-lock 锁定集合（通过）

基线：`locked=33 checked=33 testFiles=21 drift=0`（exit 0）。

| 篡改 | 结果 | 退出码 |
|---|---|---|
| `thresholds.yaml` 追加注释 | `drift=1`，命中 `ops/gates/thresholds.yaml (changed)` | 1 |
| `vitest.config.ts` `lines:90→85` | `drift=1`，命中 `vitest.config.ts (changed)` | 1 |
| 既有 `guard.test.ts` 追加注释 | `drift=1`，命中 `apps/desktop/src/main/ipc/guard.test.ts (changed)` | 1 |
| 新增 `test/unit/probe-lock2.txt` 并 `git add` | `checked=34`，命中 `test/unit/probe-lock2.txt (new)` | 1 |
| 全部还原 | `drift=0` | 0 |

锁集合覆盖：`ops/gates/thresholds.yaml`、`vitest.config.ts`、21 个 `*.test.ts`、`test/{unit,integration,contract,e2e,security,checkpoint}/.gitkeep`、`fixtures/agent|repos/.gitkeep`、`perf/.gitkeep`；未发现“已跟踪但未入锁”的测试文件。相对基线 `tests.lock.json`：23 → 33（新增 10、删除 0、变更 1），变更项仅为 e2e 用例（见 BI-2）。

---

## 8. 七个 gate 自测真实执行（通过）

| 脚本 | `--self-test` | 语义变异后 `--self-test` | 变异点 |
|---|---|---|---|
| `scripts/gates/coverage-core.mjs` | 0 | **1** | `const ok = rows.every(...)` → `true` |
| `scripts/gates/tests-lock.mjs` | 0 | **1** | `ok: drift.length === 0` → `true` |
| `scripts/gates/hook-audit.mjs` | 0 | **1** | 关闭 `hooks.length === 0` 告警 |
| `scripts/gates/ipc-ledger.mjs` | 0 | **1** | `ok = ...` → `true` |
| `scripts/gates/doctor.mjs` | 0 | **1** | 版本比较恒真 |
| `scripts/gates/evidence-verify.mjs` | 0 | **1** | `ok: errors.length === 0` → `true` |
| `scripts/worktree.mjs` | 0 | **1** | `removeWorktree` 直接 return |

变异实验在一次性克隆 `<MUT-CLONE>` 内完成并 `git checkout --` 还原，未触碰交付工作树。结论：自测不是空跑，正反例真实执行。

补充：`no-skip`、`secrets`、`scope` 三个 gate 未提供 `--self-test`（不属于上述七个），本次由 `g0` 与显式 `gate:scope` 调用覆盖，均 exit 0。

---

## 9. 门禁数字核对（全部一致，但证据数值有瑕疵）

| 门禁 | 实现方声称 | 本次实测 | 一致 |
|---|---|---|---|
| `g0` | exit 0 | exit 0；`locked=33/33/0`；4.027s | 是 |
| `g1` | 12 文件 / 97 用例 | 12 / 97；1.179s | 是 |
| `test:coverage` | 92.97% 行 / 82.73% 分支 | 1058/1138、206/249，同百分比；0.983s | 是 |
| `tests-lock --verify` | 33/33/21 | 33/33/21 | 是 |
| `test:e2e` | 1/1 | 1/1；2.285s | 是 |
| `report.json.durationMs` | 639757–641913ms | 0.983–4.027s | **否**（证据数值错误，计入 BI-1） |
| `report.json.coverage.core` | 全 `null` | 实际逐文件 100% 行 / 97.72%–100% 分支 | **否**（证据缺项，计入 BI-1） |

---

## 10. 越界与测试完整性（通过）

- `git diff --name-only fd61e12..a64bcb3`：19 文件，全部落在 `reports/B1-01/.../claim.json` 的 `write.paths` 内。
- `node scripts/gates/scope.mjs --claim ... --diff fd61e12..a64bcb3` → exit 0，`changed=19 / outOfScope=0`。
- 无 `packages/agent-runtime|contracts|core`、`apps/desktop/src/{main,preload,renderer,workers}`、`services/**` 改动。
- 无 `docs/acceptance/**`（含 M0-scaffold 验收用例）改动；`tests.lock` 只是把已存在的 8 个 M0 验收用例纳入锁定，未改写用例。
- 唯一测试侧改动为 `apps/desktop/src/e2e/m0-smoke.test.ts`：+15/−1 行启动参数，未删除/跳过/放宽断言；已入锁并计入 BI-2 的签认事项。
- 未发现新增 `.skip/.todo`、未发现覆盖率配置或 lint/TS 严格项被放宽（`vitest.config.ts` 未改）。

---

## 11. 观察项（不阻塞代码合并，建议后续处理）

- **O-1** `hook-audit` 默认非 strict，干净克隆恒 exit 0；接入 g0 后仍不能阻断，只是本地提示。
- **O-2** `ALLOW_VERIFIER_WRITE=1` 可放行 `test/fixtures/perf` 且审计记录干净；真正兜底仍是 `tests-lock`。
- **O-3** `hook-audit` 仅扫描最近 20 提交，更早的绕过不会被发现。
- **O-4** `gate:scope` 零参数默认仍指向 M0 claim（上一轮 O-2 未修）；B1 必须显式 `--claim/--diff`。
- **O-5** `tests-lock --update --ticket` 的 ticket 未校验（上一轮 O-1 未变），锁是“漂移可见”而非“防篡改”。
- **O-6** 证据包 `durationMs`/`coverage.core` 失真（已计入 BI-1），说明报告生成器需加校验。

---

## 12. 复现命令汇总

```bash
# 0) 隔离工作树
git worktree add --detach <WORKTREE> a64bcb380be833cafbef27715d9264c4f5459b6d
cd <WORKTREE>
corepack pnpm@9.12.3 install --frozen-lockfile            # 0

# 1) 主门禁
corepack pnpm@9.12.3 g0                                   # 0
corepack pnpm@9.12.3 g1                                   # 0（12 文件/97 用例）
corepack pnpm@9.12.3 test:coverage                        # 0（92.97%/82.73%）
node scripts/gates/tests-lock.mjs --verify                # 0（33/33/21）
corepack pnpm@9.12.3 test:e2e                             # 0（1/1）
node scripts/gates/scope.mjs --claim reports/B1-01/20261102T195843Z-07654f0/claim.json --diff fd61e12..a64bcb3   # 0（19/0）

# 2) F-02 阈值反例（备份后执行，务必还原）
cp ops/gates/thresholds.yaml /tmp/thr.bak
python3 - <<'PY'
p='ops/gates/thresholds.yaml'; s=open(p).read()
s=s.replace('core:\n  lines: 90\n  branches: 80','core:\n  lines: 10\n  branches: 10')
open(p,'w').write(s)
PY
node scripts/gates/coverage-core.mjs                      # 1（THRESHOLD_BELOW_FLOOR）
cp /tmp/thr.bak ops/gates/thresholds.yaml
node scripts/gates/coverage-core.mjs                      # 0

# 3) 三步伪造（一次性克隆）
git clone <REPO> /tmp/b1r2-hook && cd /tmp/b1r2-hook
git checkout a64bcb380be833cafbef27715d9264c4f5459b6d
git switch -c chore/forgery
git config core.hooksPath scripts/git-hooks
echo benign > PROBE.txt && git add PROBE.txt
git commit -m 'bad message'                               # 1；生成 aborted.json
echo x > test/unit/.gitkeep && git add test/unit/.gitkeep
git commit --no-verify -m 'chore: forged'                 # 0；审计记录 trace-tree-mismatch
node scripts/gates/hook-audit.mjs --strict                # 1；该 sha 告警

# 4) 证据包校验
node scripts/gates/evidence-verify.mjs reports/B1-01/20261102T195843Z-07654f0/report.json --allow-empty-reqs
# exit 1，errors=15（缺失 23 份日志；另有 coverage-summary 未入库）
```

---

## 13. 合并意见

- **代码层面**：F-01/F-02/F-03 均已闭环，六项必检全部通过，无功能/安全/数据阻断；不建议因功能问题再返工。
- **归档层面**：在 BI-1/BI-2 闭环前不判 GREEN、不合并 `main`。修复后按 spec/28 §6.2 重新实跑全部门禁与反例抽查，再出具二次验收结论。
- 本验收未提交、未推送、未合并、未打 tag。

## 14. 证据文件

- `logs/00-install.log` — 安装（exit 0）
- `logs/01-g0.log` — g0（exit 0，locked=33）
- `logs/02-g1.log` — g1（exit 0，12/97）
- `logs/03-coverage.log` — 覆盖率（exit 0，92.97/82.73）
- `logs/04-e2e.log` — e2e（exit 0，1/1）
- `logs/05-tests-lock-tamper.log` — 四类篡改与还原
- `logs/06-core-threshold.log` — 10/10、95/99、恢复
- `logs/07-hook-forgery.log` — 三步伪造与 strict 结果
- `logs/08-selftest-mutation.log` — 七脚本自测与变异
- `logs/09-evidence-verify.log` — 证据包 15 条缺失错误
- `logs/10-scope.json` — 19 文件、0 越界
- `logs/11-ci.txt` — CI run 步骤结论

（作者：Sam / @sam）
