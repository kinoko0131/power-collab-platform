# M0 工程基座 · 第三轮验收结论（目标提交 `5507a51`）

> 作者：独立验收代理（Sam @sam）  
> 验收日期：2026-11-03  
> 仓库：`/Users/samqiu/Downloads/LocalAgent`（只读引用；主工作区他人的未提交改动未触碰、未提交）  
> 隔离工作树：`/tmp/m0-accept-r3`（`git worktree add --detach /tmp/m0-accept-r3 5507a51`，验收后移除）  
> 干净克隆：`/tmp/r3-clone`（`git clone --branch feat/m0-scaffold-r3 --single-branch`）  
> 环境：Node `v22.15.1` + pnpm `9.12.3`（corepack shim）  
> 目标分支：`feat/m0-scaffold-r3`；代码提交 `415087b`；证据 runId `20261102T183827Z-415087b`

---

## 一、结论

**`GREEN`**（可在人工签核后进入下一批）

本轮 8 组复核全部亲自动手完成，未采信证据包结论。上一轮 2 个阻塞项（B-07 / B-08）与 3 个观察项（O-1 / O-3 / O-4）均已实测闭合；证据包 35 个 artifact + 26 条 gate 日志 + `tests.lock` + `hashes.json` 全部自算一致。

| 类别 | 结果 |
| --- | --- |
| 阻塞项 | 0（B-07、B-08 均已闭合） |
| 通过组 | 8（B-07 / B-08 / O-1 / O-3 / 门禁整体 / 证据包 / 历史与钩子 / 泄漏） |
| 新增观察项 | 2（阈值配置文件未被门禁锁住；`--no-verify` 无法从历史证伪） |
| 需人工签核 | 4 项（见 §八） |

建议 green tag：**`green/M0-T04/2026-11-03-415087b`**（符合 `^green/M[0-4]-T[0-9]{2}/` 命名约束，可作为后续批次的 `baseGreenTag`）。

---

## 二、提交链与历史一致性

| 核对项 | 实测 |
| --- | --- |
| r3 提交链 | `85f8147` → `415087b`（实现）→ `e0a0048`（归档证据）→ `8788fa1`（补克隆复现）→ `5507a51`（修正克隆地址并重建哈希） |
| 与 r2 的一致性 | `git merge-base --is-ancestor 85f8147 415087b` 成立；`origin/feat/m0-scaffold-r2` 仍为 `85f8147`，未被改写 |
| `415087b` 变更面 | 9 文件 +421/−101：`guard.ts(+14)`、`guard.test.ts(+21)`、`coverage-core.mjs`、`doctor.mjs`、`ipc-ledger.mjs`、`scope.mjs`、`tests-lock.mjs`、`tests.lock.json`、`vitest.config.ts`（仅注释行） |
| 受保护目录 | `git diff 85f8147..415087b -- test/ fixtures/ perf/` 为空（0 文件） |
| 远端引用 | `git reflog show origin/feat/m0-scaffold-r3` 仅两条 `update by push`（`8788fa1`→`5507a51` 为快进，父提交链连续），**未见 force push 痕迹** |
| 重复/孤儿 | 推送历史线性，无重复内容、无 orphan 提交；旧 r2 证据包从未入库（`git ls-tree 857dc07 reports` 为空），不存在"删旧包"式改写 |
| `--no-verify` | **无法证伪、也无法证实**。可证事实：`core.hooksPath=scripts/git-hooks` 存在且 `pre-commit` 保护 `test/ fixtures/ perf/` 与 main，上述目录确未被触碰；4 条提交信息全部命中 `commit-msg` 的 Conventional Commits 正则 → 与"钩子生效"一致。Git 不记录 `--no-verify`，故只能记为"无迹象" |

证据包 `amendments[]` 第 8 条自述"首次提交误用 `-c core.hooksPath=.git-hooks-unused` 绕过钩子，已 `reset --soft` 撤销后重提为 `415087b`"，第 10 条外的 `SUPERSEDES` 亦与历史吻合：**实现提交只有一条 `415087b`**，没有残留的重复提交，与"soft reset 后重提"的描述一致；提交树中不存在 `.git-hooks-unused` 目录。

---

## 三、门禁整体复跑（`/tmp/m0-accept-r3`）

| # | 命令 | 退出 | 耗时 | 实测 |
| --- | --- | --- | --- | --- |
| 1 | `pnpm install --frozen-lockfile` | 0 | 841 ms | **命中本机 store**：`reused 278, downloaded 0`，`Done in 791ms`，全程无网络下载 |
| 2 | `pnpm g0` | 0 | 4043 ms | prettier / eslint / tsc×2 / no-skip / tests-lock / secrets 全通过 |
| 3 | `pnpm g1` | 0 | 1379 ms | **自数 12 文件 / 97 用例**（与报告 97 一致）；仓库共 13 个测试文件，e2e 1 个被单测排除 |
| 4 | `pnpm test:coverage` | 0 | 910 ms | **自算行 1058/1138 = 92.97%、分支 206/249 = 82.73%**（直读 `coverage-summary.json` 求和） |
| 5 | `pnpm test:e2e` | 0 | 3657 ms | 构建后真实启动 Electron，1 文件 / 1 用例通过 |
| 6 | `pnpm build`（已清 `.turbo`、`node_modules/.cache`、全部 `dist`） | 0 | 2027 ms | `Cached: 0 cached, 1 total` ✅ |
| 7 | `pnpm sbom` | 0 | — | CycloneDX 1.5，**278 个组件** |
| 8 | `pnpm license:check` | 0 | — | `packagesScanned=278, violations=[]` |

覆盖率（自算，非读报告）：

| 文件 | 行 | 分支 |
| --- | --- | --- |
| `guard.ts`（本轮新纳入 core） | **100%** | **100%** |
| `router.ts` | 100% | 97.72% |
| `handlers.ts` | 100% | 100% |
| `window.ts` | 100% | 100% |
| `security.ts` | 100% | 100% |

`scripts/gates/coverage-core.mjs` 的 `CORE_FILES` 已含 `guard.ts`，阈值 90/80 逐文件判定；`vitest.config.ts` 的全局阈值仍为 90/75 且真实生效（r2 已证）。

---

## 四、B-07：tests-lock 是否真锁住 13 个真实测试文件

| 检查 | 命令 | 实测 |
| --- | --- | --- |
| 锁项构成 | `python3` 解析 `tests.lock.json` | **23 条**：13 个 `*.test.ts`（apps/** + packages/**，逐条列出）+ 10 个 `test/ fixtures/ perf/` 夹具占位 |
| 基线 | `node scripts/gates/tests-lock.mjs --verify` | exit 0，输出 `locked=23 testFiles=13` |
| **反例 1：改断言**（选实现方未用过的 `apps/desktop/src/main/window.test.ts`，把一处 `toBe()` 取反） | 同上 | **exit 1**，`drift=1` 指向 `window.test.ts` ✅ |
| **反例 2：删测试文件**（`apps/desktop/src/security/renderer-isolation.test.ts`） | 同上 | **exit 1**，报缺失 ✅ |
| **反例 3：把 `it(` 改成 `it.skip(`**（`apps/desktop/src/main/lifecycle/logger.test.ts`） | `no-skip.mjs` / `tests-lock.mjs --verify` | **两者均 exit 1** ✅（双重拦截） |
| 复原 | `git status --short` | 空 |

日志：`cases/logs/09-b07-counterexamples.txt`。

---

## 五、B-08：干净克隆后 scope 能否零参数复现

| 检查 | 命令 | 实测 |
| --- | --- | --- |
| claim 是否入库 | `git ls-files | grep claim.json`、`git check-ignore -v` | `reports/M0-T04/20261102T183827Z-415087b/claim.json` **在提交中**，`check-ignore` 退出 1（**未被忽略**） |
| 干净克隆 | `git clone --branch feat/m0-scaffold-r3 --single-branch`（`/tmp/r3-clone`，工作区干净） | 克隆成功，`git status` 无改动 |
| **零参数基线** | `node scripts/gates/scope.mjs`（**不带 `--claim`**） | **exit 0**，`claimPath=reports/M0-T04/<最新 runId>/claim.json`、`claimSource="default"`、范围内变更全绿 ✅ |
| 反例 1：未申报的新增文件 | 克隆内写 `scripts/evil-out-of-scope.mjs` | **exit 1**，`越界 1 个` ✅ |
| 反例 2：未申报的已跟踪文件改动 | 克隆内追加 `scripts/sbom.mjs` 一行 | **exit 1**，`越界：scripts/sbom.mjs` ✅ |

日志：`cases/logs/10-b08-clone-scope-default.log`、`11-b08-clone-out-of-scope.log`。

---

## 六、O-1：guard 进 core + 新增绕过向量

`guard.ts` 已进 `coverage-core.mjs` 的 5 文件名单，自算覆盖率 **100% 行 / 100% 分支**；实现改为「解析 URL → 规范化 host + pathname → 全等比较」，`normalizeHost` 参与比较（O-2 同时闭合）。

自建用例 [cases/04-o1-bypass.test.ts](file:///Users/samqiu/Downloads/LocalAgent/docs/acceptance/M0-scaffold/2026-11-03-5507a51/cases/04-o1-bypass.test.ts) 共 13 条断言，其中用户要求的 4 条全拒绝：

| 向量 | 期望 | 实测 |
| --- | --- | --- |
| `FILE://EVILHOST/x`（协议大写 + 远程主机） | 拒绝 | ✅ |
| `file://evilhost/C:/x`（远程主机 + 盘符） | 拒绝 | ✅ |
| `…index.html%252e%252e%252fevil.html`（双重百分号） | 拒绝 | ✅ |
| `…index.html..%5c..%5cevil.html`（混合分隔符） | 拒绝 | ✅ |
| 另加：`file://evilhost/<同路径>`、`%2e%2e%2f`、UNC 反斜杠、`file:///C:/…`、`file://:0/…` | 拒绝 | ✅ 全部拒绝 |
| 对照：本地同源、`#hash`、`index%2Ehtml`（编码后同名） | 放行 | ✅ 全部放行 |

同时把上一轮的"host 不比较"观察用例改写为 **O-2 回归断言（必须拒绝）**，通过。日志：`cases/logs/12-acceptance-cases.log`（**38 条自建用例全通过**：R-01 20 + O-1 11 + 行为 7）。

---

## 七、O-3：doctor / ipc-ledger 自测与我自造的失败

| gate | 自测 | 我的新失败反例 | 结果 |
| --- | --- | --- | --- |
| `doctor` | `--self-test` exit 0（其夹具用"期望 9.9.9 vs 实际 1.2.3"） | 把 `apps/desktop/node_modules/electron/package.json` 版本改为 `40.0.0`（超出声明范围） | **exit 1**，electron 检查项 fail ✅ |
| `ipc-ledger` | `--self-test` exit 0（其夹具用"preload 多注册未登记通道"） | 从 `handlers.ts` 的 Map 删掉 `[agentPing.name, handlePing]`（主进程缺实现） | **exit 1**，`contractMissing: ["aster.v1.agent.ping"]` ✅ |

两者均能对我**未在其自测里出现**的失败模式报红，说明自测不是"只认自己的夹具"。日志：`cases/logs/13-doctor-selftest.log`、`14-ipc-ledger-selftest.log`、`15-o3-counterexamples.txt`。

---

## 八、证据包复算

| 项目 | 结果 |
| --- | --- |
| `artifacts[]` | **35/35** sha256 + bytes 全一致 |
| `gates[].logSha256` | **26/26** 全一致 |
| `hashes.testsLockSha256` vs `tests.lock.json` | 一致（`991a4d74…bb4292`） |
| `hashes.bundleSelfSha256` vs `hashes.json` | 一致（`129895cd…e1e334`） |
| `evidence-verify` | exit 0，`errors=[]`，2 条 warning（`reqs` 为空按 REQ-EXEMPT 放行；`acceptance=null` 按 spec/33 §5.2 不得伪造） |
| 泄漏 | 35 个 artifact + 全部日志中 `BEGIN *PRIVATE KEY / sk- / ghp_ / AKIA / xox` **命中 0 文件** |
| `signoff` | `implementer` 为 `impl-m0-scaffold-r3` + 64 位 hex 自签串 + 时间戳；`acceptance=null`（非占位、不伪造） |

`amendments[]` 10 条与 git 历史逐条对得上：`reqs` 豁免、`acceptance=null`、`baseGreenTag=null`、`diffLines` 占位、**claim 迁移**（B-08）、**tests.lock 扩展 10→23**（B-07）、**guard 入 core**（O-1）、`commit.process`（hooksPath 误用后 soft reset 重提，与"仅一条实现提交"吻合）、`ci.platform`（未实跑）、`r3` 取代 r2。

> 说明：`5507a51` 仅修正证据包内的克隆地址并重建 `hashes.json`/`report.json` 哈希；我在**最终 HEAD** 上重算，仍全部自洽 —— 说明"重建哈希"没有掩盖内容篡改。

---

## 九、CI 与供应链

| 项 | 实测 |
| --- | --- |
| `ci.yml` 语法 | `ruby -ryaml` 解析通过 |
| 阶段顺序 | `checkout → setup-node → corepack enable → install → g0 → g1 → coverage → e2e → build → sbom → license → upload(SBOM/coverage)`，与本地复跑顺序一致；无 `continue-on-error` |
| SBOM | CycloneDX 1.5、278 组件、含 `electron/zod/vitest/turbo/typescript/playwright/prettier/eslint`；默认输出 `reports/sbom/sbom.cdx.json` 与上传路径一致（本地实跑验证） |
| 许可证 | 278 包扫描，0 违规 |
| GitHub 实跑 | **未在 GitHub Actions 真实运行**（如实标注） |

---

## 十、未闭合四项裁决

| 项 | 裁决 | 理由与处置 |
| --- | --- | --- |
| `reqs=[]` | **记录豁免（不阻断）** | M0 发布工程任务无对应 F 编号（spec/33 E-01），`evidence-verify` 以显式 warning 放行。**但** R-14 风险仍在：M0 出口前须补 F→WBS 映射并纳入 `34` 追踪矩阵，否则后续批次无法回溯需求覆盖 |
| `acceptance=null` | **必须人工签核（不阻断代码验收）** | 实现方不得自签（spec/33 §5.2），`status=PENDING-ACCEPTANCE` 时置 null 是正确行为。需项目负责人（或授权验收人）签署后方可流转 |
| `diffLines` 无 green tag | **记录豁免 + 设门槛** | 首个模块天然无基线 tag。建议本次出口即打 `green/M0-T04/2026-11-03-415087b`；**从下一批起 `diffLines` 不得再为 0**，否则增量覆盖率永久失效 |
| CI 未在 GitHub 实跑 | **不阻断本批，阻断出口令的"可复现"一问** | YAML 语法、阶段顺序、命令等价性已在本地逐条等价复跑（含 `Cached: 0`）。出口前需平台侧配置 required checks 并完成至少一次真实绿运行 |

---

## 十一、新增观察项（不阻断）

- **O-5（新）**：`vitest.config.ts` 里的全局阈值（`lines 90 / branches 75`）**未被任何门禁锁定**。我把它改成 `lines 10 / branches 10` 后，`tests-lock`、`coverage-core`、`g0` **全部 exit 0**（`cases/logs/17-o5-threshold-config-tamper.txt`，实验后已复原）。建议把 `vitest.config.ts`（或其中的 thresholds 段）纳入 `tests.lock.json`，或让 `coverage-core` 校验 `vitest.config.ts` 与 `ops/gates/thresholds.yaml` 的一致性。
- **O-6（新）**：`--no-verify` 无法从 Git 历史证伪；本轮只能给出"无迹象"（钩子保护目录未被触碰 + 提交信息全部合规）。若需硬性证据，需引入 `commit.gpgsign` 或钩子写入 trailer。

---

## 十二、M0 出口 4 问：可被代码证明的部分 vs 需人工签核

| 出口问题 | 本批可证明 | 仍需人工 |
| --- | --- | --- |
| 1. 钉钉能否在企业内网完成扫码与令牌交换 | **不可由代码证明**（M0 无钉钉客户端代码） | 需企业网络/租户实测，企业对接人签核（对应 U-03 / D-06） |
| 2. 私有模型是否支持 function calling | **不可由代码证明**（未接真实端点） | 需拿 H-05 端点清单做能力探测，架构负责人签核 |
| 3. 插件隔离在双平台能否阻断越权 | **部分可证**：单平台（macOS）隔离基线已由代码与自建反例证明——`sandbox/contextIsolation/nodeIntegration:false`、renderer 零 Node、IPC 通道白名单 + 来源 URL（host+pathname）全等校验、导航/新窗口/webview 阻断、权限请求恒拒、超时不回流、错误码规范化；覆盖率 5 个安全核心文件 100/100（`router` 分支 97.72%） | **双平台（含 Windows）与插件宿主越权不在 M0-T01~T04 范围**，需 M0-T07/T08 后实测 + 安全负责人签核 |
| 4. 视觉与命名是否通过法务初审 | **不可由代码证明** | 需法务初审结论，项目管理签核 |

即：能被代码证明的是"工程基座可复现 + 安全隔离基线的单平台部分 + 门禁与证据链的自洽性"；4 个出口问题的**实质答案**仍需人工/企业侧签核。

---

## 十三、复核命令与产物

```bash
# 隔离工作树 + 干净克隆
git worktree add --detach /tmp/m0-accept-r3 5507a51
git clone --branch feat/m0-scaffold-r3 --single-branch <repo> /tmp/r3-clone

# 门禁整体（计时见 cases/logs/00-timings.tsv）
pnpm install --frozen-lockfile && pnpm g0 && pnpm g1 && pnpm test:coverage \
  && pnpm test:e2e && pnpm build && pnpm sbom && pnpm license:check

# 自建用例（38 条）
bash docs/acceptance/M0-scaffold/2026-11-03-5507a51/cases/run.sh /tmp/m0-accept-r3

# 反例：cases/logs/09-b07-counterexamples.txt（B-07）
#      cases/logs/10,11-b08-*.log（B-08）
#      cases/logs/15-o3-counterexamples.txt（O-3）
#      cases/logs/16-evidence-verify.log（证据包门禁）
```

产物：

- 本结论：[verdict.md](file:///Users/samqiu/Downloads/LocalAgent/docs/acceptance/M0-scaffold/2026-11-03-5507a51/verdict.md)
- 自建用例：`cases/01-r01-bypass.test.ts`、`02-b05-boundary.test.ts`、`04-o1-bypass.test.ts`、`electron-stub.ts`、`vitest.accept.config.ts`、`run.sh`
- 日志：`cases/logs/`（`00-timings.tsv`、`09-b07-counterexamples.txt`、`10/11-b08-*`、`12-acceptance-cases.log`、`13/14-*selftest*`、`15-o3-counterexamples.txt`、`16-evidence-verify.log` 等）

未做（如实声明）：未提交、未推送、未合并、未打 tag；未在 GitHub Actions 实跑；未对 `5507a51` 之后提交做验收。
