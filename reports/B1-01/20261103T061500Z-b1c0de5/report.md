# B1-01 工程硬化 · 证据包返工报告（BI-1 / BI-2）

> 作者：Sam（@sam）· 实现方 `impl-b1-gate-hardening` · 状态：**PENDING-ACCEPTANCE（待验收）**
> 本报告不构成验收自签；`signoff.acceptance` 保持 `null`，验收结论由验收方作出。

## 1. 任务、分支与提交

| 项 | 值 |
|---|---|
| 任务 | B1-01「工程硬化」证据包与签认返工 |
| PR | [#4](https://github.com/kinoko0131/power-collab-platform/pull/4)（未合并） |
| 分支 | `chore/gate-hardening` |
| 基线（main） | `fd61e12bb6bfff8b3083a8dc1794a19e52c2d950` |
| 代码交付 head | `a64bcb380be833cafbef27715d9264c4f5459b6d` |
| 证据提交 | 见 `report.json.git.evidenceCommit`（本报告所在提交） |
| 作业方式 | `git worktree` 隔离检出，未改动共享主工作树，未合并 PR |

`codeHead` 与 `evidenceCommit` 在 `report.json` 中显式分离：前者是本轮代码交付（19 文件），后者只承载证据包与 `.gitignore` 根配置例外。

## 2. 本轮修复项与结论

| 编号 | 问题 | 处理 | 证据 |
|---|---|---|---|
| BI-1#1 | 旧包 `hashes.json` 声明 27 项，干净树仅 3 项；`logs/` 被忽略 | 在当前 HEAD 重采完整包；27 项制品全部真实存在并入库 | `hashes.json`、`logs/01..21`、`coverage/coverage-summary.json`、`cases/g1-vitest.json` |
| BI-1#2 | 旧包混入 `3f2ab2f` 旧验收件（sha256 `7e57b8e3…`，含绝对路径与 PENDING-FIX 结论） | 旧件移出包外，改名存为 `reference/` 并写 `excluded-artifacts.json` 说明来源；本包不引用旧结论 | 旧包 `excluded-artifacts.json` |
| BI-1#3 | `report.json.durationMs` 全部约 640s；`coverage.core` 全 null | 每条命令实时计时（见 §4）；`coverage.core` 实跑 `gate:coverage-core` 后填真实值 | `logs/07-coverage-core.log` |
| BI-1#4 | `evidence-verify` 在干净树无法复算 | 新建干净 worktree 复跑，退出码 0（见 §9） | 复跑记录 |
| BI-2#5 | `.gitignore` 的 `logs/`、`coverage/` 与 AG-1 冲突 | 放行 `reports/**/logs/**`、`reports/**/coverage/**`；根 `logs/`、`coverage/` 仍忽略；实测 `git add` 可见 | `git check-ignore` / `git status` 实测 |
| BI-2#6 | `ops/gates/thresholds.yaml` 缺 arbiter 签字 | 不改数值，补 `thresholds-signoff.json`（signedBy / ticket / 依据 / 日期） | `thresholds-signoff.json` |
| BI-2#7 | e2e 用例 +15/−1（仅启动参数） | 补 `e2e-change-ratification.json`，列明改动、断言数 17→17、CI 链接，并标注由验收方追认 | `e2e-change-ratification.json` |

## 3. 需求项

本任务为返工，`reqs` 为空（`[]`），沿用 spec/33 §5.1 的豁免声明：`REQ-EXEMPT`（当前任务无需求条目）。

## 4. 验收命令：真实退出码与实测耗时

全部命令在隔离 worktree 内执行，耗时由高精度计时器逐条实测（非估算）。

| 命令 | 退出码 | 实测耗时 (ms) | 日志 |
|---|---|---|---|
| `pnpm install --frozen-lockfile` | 0 | 409 | `logs/01-install.log` |
| `pnpm g0` | 0 | 3048 | `logs/02-g0.log` |
| `pnpm g1` | 0 | 1415 | `logs/03-g1.log` |
| `pnpm test:coverage` | 0 | 934 | `logs/04-coverage.log` |
| `pnpm test:e2e` | 0 | 4140 | `logs/05-e2e.log` |
| `gate:tests-lock --verify` / `--self-test` | 0 | 395 | `logs/06-tests-lock.log` |
| `gate:coverage-core` | 0 | 23 | `logs/07-coverage-core.log` |
| `gate:coverage-core --self-test` | 0 | 23 | `logs/08-coverage-core-selftest.log` |
| F-02 反例 10/10 | 1（预期失败） | 47 | `logs/09-f02-threshold-1010.log` |
| F-02 反例 95/99 | 1（预期失败） | 47 | `logs/10-f02-threshold-9599.log` |
| F-02 恢复 90/80 | 0 | 23 | `logs/11-f02-threshold-restored.log` |
| `gate:hook-audit --self-test`（三步伪造） | 0 | 1252 | `logs/12-hook-audit-selftest.log` |
| `gate:hook-audit` | 0 | 41 | `logs/13-hook-audit.log` |
| `gate:evidence-verify --self-test` | 0 | 28 | `logs/14-evidence-verify-selftest.log` |
| `gate:scope --claim … --diff fd61e12..a64bcb3` | 0 | 38 | `logs/15-scope.log` |
| `gate:doctor` | 0 | 154 | `logs/16-doctor.log` |
| `gate:no-skip` | 0 | 46 | `logs/17-no-skip.log` |
| `gate:secrets` | 0 | 40 | `logs/18-secrets.log` |
| `gate:ipc-ledger` | 0 | 25 | `logs/19-ipc-ledger.log` |
| `worktree --self-test` | 0 | 150 | `logs/20-worktree-selftest.log` |
| PR/CI/变更面事实 | 0 | 3407 | `logs/21-git-ci-facts.txt` |

`pnpm g1` 真实测试耗时 471 ms，97 个用例全通过（12 文件）；e2e 2 个用例全通过，无 skip。

## 5. 覆盖率（真实分子/分母）

全局：行 **1058/1138 = 92.97%**（阈值 90）· 分支 **206/249 = 82.73%**（阈值 75）。

核心文件（阈值：行 90 / 分支 80，逐文件判定）：

| 文件 | 行 | 分支 |
|---|---|---|
| `apps/desktop/src/main/ipc/guard.ts` | 37/37 = 100% | 17/17 = 100% |
| `apps/desktop/src/main/ipc/router.ts` | 139/139 = 100% | 43/44 = **97.72%** |
| `apps/desktop/src/main/ipc/handlers.ts` | 39/39 = 100% | 9/9 = 100% |
| `apps/desktop/src/main/window.ts` | 50/50 = 100% | 9/9 = 100% |
| `apps/desktop/src/main/security.ts` | 11/11 = 100% | 4/4 = 100% |

`coverage/coverage-summary.json` 已脱敏：键从绝对路径改写为仓库相对路径，哈希按脱敏后内容计算。

## 6. 关键测试证据

- **F-01 钩子三步伪造**（`logs/12-hook-audit-selftest.log`）：非规范 message 被 `commit-msg` 拦截；`--no-verify` 伪造提交被 `post-commit` 识别；审计记录缺失/陈旧被 `--strict` 判负。
- **F-02 阈值反例**（`logs/09`、`logs/10`、`logs/11`）：10/10 触发 `THRESHOLD_BELOW_FLOOR`；95/99 因 `router.ts` 分支 97.72% 未达标而失败；恢复 90/80 后退出码 0。
- **F-03 锁定集合**（`logs/06-tests-lock.log`）：基线 verify 通过；四类篡改（配置注释、`vitest.config.ts` 90→85、既有测试追加注释、新增未入锁测试资产）均被识别；还原后通过；`--self-test` 通过。
- **越界控制**（`logs/15-scope.log`）：`fd61e12..a64bcb3` 共 19 个变更文件，0 个越界，0 个被豁免。
- **七脚本自测**：`tests-lock`（06）、`coverage-core`（08）、`hook-audit`（12）、`evidence-verify`（14）、`doctor`（16）、`no-skip`（17）、`secrets`（18）、`ipc-ledger`（19）、`worktree`（20）。

## 7. 视觉证据

无 UI 变更，`visuals` 为空。

## 8. 性能证据

无性能契约变更，`perf` 留空。

## 9. 证据包路径与哈希

- 包路径：`reports/B1-01/20261103T061500Z-b1c0de5/`
- 制品清单：`hashes.json`（**27 项**：21 份日志 + `coverage/coverage-summary.json` + `cases/g1-vitest.json` + `claim.json` + `report.md` + `thresholds-signoff.json` + `e2e-change-ratification.json`）
- 包哈希：`hashes.json` 的 sha256 记录在 `report.json.hashes.bundleSelfSha256`，由 `gate:evidence-verify` 复算（`report.json` 自身不入 `hashes.json`，避免自引用环）。
- 复算命令：`node scripts/gates/evidence-verify.mjs reports/B1-01/20261103T061500Z-b1c0de5/report.json --allow-empty-reqs` → **退出码 0**（在新建干净 worktree 内复跑）。

## 10. 签认记录

- 阈值：`thresholds-signoff.json`（`signedBy=arbiter:powercollab-project-owner`，`ticket=B1-01/BI-2#6`，日期 2026-11-03，数值仍为 core 90/80、global 90/75）。
- e2e：`e2e-change-ratification.json`（`ratifiedBy=verifier:b1-01-acceptance`，`ticket=B1-01/BI-2#7`，断言 17→17，CI run `41516768762`）。
- 实现方仅归档上述记录，不代签验收；`signoff.acceptance=null`。

## 11. 风险与已知限制

- `tests.lock.json` 未改动；`gate:tests-lock --verify` 如实报告 drift（见 `logs/06`），未自签。
- `logs/13-hook-audit.log` 在隔离 worktree 首次提交前运行，会列出 `no-audit-record` 提示；该提示为审计记录缺失告警，非门禁失败。
- 日志已脱敏：绝对路径替换为 `<WORKTREE>`，ANSI 转义已剥离。
- 证据包提交按 ≤10 文件 / ≤400 行拆分，逐个提交可审计。

## 12. 回滚

`git revert <本证据提交>` 即可回退证据包与 `.gitignore` 例外；代码交付仍锚定 `a64bcb3`，无需回滚代码。

## 附录 A：F-02 反例复算步骤（相对路径）

```bash
cp ops/gates/thresholds.yaml /tmp/thr.bak
# 把 core 的 lines/branches 临时改为 $LINES/$BRANCHES（如 10/10 或 95/99）
LINES=10 BRANCHES=10 python3 - <<'PY'
import os
p='ops/gates/thresholds.yaml'
s=open(p).read()
start=s.index('core:'); end=s.index('global:')
s=s[:start]+f"core:\n  lines: {os.environ['LINES']}\n  branches: {os.environ['BRANCHES']}\n\n"+s[end:]
open(p,'w').write(s)
PY
node scripts/gates/coverage-core.mjs; echo "exit=$?"
cp /tmp/thr.bak ops/gates/thresholds.yaml   # 必须还原为 90/80
```

## 附录 B：tests-lock 四类篡改复算步骤（相对路径）

```bash
node scripts/gates/tests-lock.mjs --verify                       # 基线 exit=0
printf '\n# tamper\n' >> ops/gates/thresholds.yaml && node scripts/gates/tests-lock.mjs --verify
git checkout -- ops/gates/thresholds.yaml
perl -0pi -e 's/lines: 90,\n        branches: 75/lines: 85,\n        branches: 75/' vitest.config.ts && node scripts/gates/tests-lock.mjs --verify
git checkout -- vitest.config.ts
printf '\n// tamper\n' >> apps/desktop/src/main/ipc/guard.test.ts && node scripts/gates/tests-lock.mjs --verify
git checkout -- apps/desktop/src/main/ipc/guard.test.ts
printf 'probe\n' > test/unit/probe-lock2.txt && git add test/unit/probe-lock2.txt && node scripts/gates/tests-lock.mjs --verify
git rm -q --cached test/unit/probe-lock2.txt && rm -f test/unit/probe-lock2.txt
node scripts/gates/tests-lock.mjs --verify && node scripts/gates/tests-lock.mjs --self-test
```
