# M0 工程基座 · 二次验收结论（目标提交 `85f8147`）

> 作者：独立验收代理（Sam @sam）  
> 验收日期：2026-11-03  
> 仓库：`/Users/samqiu/Downloads/LocalAgent`（只读引用，未改动他人未提交改动）  
> 隔离工作树：`/tmp/m0-accept-r2`（`git worktree add --detach /tmp/m0-accept-r2 85f8147`，验收结束后移除）  
> 运行环境：Node `v22.15.1`（nodejs.org 官方二进制，PATH 前置） + pnpm `9.12.3`（corepack shim）  
> 目标分支：`feat/m0-scaffold-r2`；证据包 runId `20261102T180532Z-9fa5231`

---

## 一、结论

**`PENDING-FIX`**（2 个阻塞项，均可小范围修复；其余复跑项全部通过）

| 类别 | 数量 | 说明 |
| --- | --- | --- |
| 阻塞项 | 2 | `tests-lock` 覆盖面对实际测试文件为零；`gate:scope` 的 claim 未随提交交付 |
| 通过项 | 8 组 | 六项门禁复跑、阈值反证、核心文件纳入统计、证据哈希、R-01 复现、B-05 行为成色、CI/SBOM、泄漏检查 |
| 记录型偏离 | 3 | D-04 提交粒度、D-06 记录更正、CI 未在 GitHub 实跑 |
| 观察项 | 5 | 见 §十 |

不以 `GREEN` 放行的直接理由：用户验收判据明确要求「改一条测试断言 → `tests-lock` 必须失败」，本次实测**改断言后 `tests-lock --verify` 仍 exit 0**，该判据未达成，测试被放宽无法被机械发现。

---

## 二、提交与证据包关系（先核对再复跑）

| 核对项 | 实测 |
| --- | --- |
| `85f8147` 内容 | `docs(evidence): 归档 M0-T04 r2 返工证据包（待验收）`，29 个新增文件全部位于 `reports/M0-T04/20261102T180532Z-9fa5231/` |
| `9fa5231` 与 `85f8147` | `git merge-base --is-ancestor 9fa5231 85f8147` 成立；代码提交 = `9fa5231`，证据提交 = `85f8147`（runId 内嵌 `9fa5231`，与 `git.codeSha` 一致） |
| 旧证据包 `20261102T171823Z-857dc07` | `git ls-tree 857dc07 reports` 为空 → 旧包从未入库，本次以 `amendments[]` + 新 runId 取代，**不存在"直改旧包字段"** |
| `report.json` | `status=PENDING-ACCEPTANCE`、`git.branch=feat/m0-scaffold-r2`、`amendments=9`、`artifacts=25`、`gates=19`、`cases=13`、`signoff.acceptance=null` |

---

## 三、门禁复跑（全部在 `/tmp/m0-accept-r2` 内）

命令：`bash docs/acceptance/.../cases/rerun-gates.sh /tmp/m0-accept-r2 <日志目录>`，逐条落盘退出码与耗时（`cases/logs/00-timings.tsv`）。

| # | 命令 | 退出码 | 耗时 | 关键实测 |
| --- | --- | --- | --- | --- |
| 1 | `pnpm install --frozen-lockfile` | 0 | 405 ms | **命中本机 store**：首次装完 0.86 s（无任何下载步骤），复跑输出 `Lockfile is up to date, resolution step is skipped / Already up to date`，全程未联网拉包 |
| 2 | `pnpm g0` | 0 | 3690 ms | prettier + eslint + tsc(node/renderer) + no-skip + tests-lock + secrets 全通过；`[no-skip] 扫描 115 文件命中 0`；`[tests-lock] locked=10 checked=10 drift=0`；`[secrets] 扫描 125 文件命中 0` |
| 3 | `pnpm g1` | 0 | 1009 ms | **自数：12 个测试文件 / 94 条用例**（仓库共 13 个 `*.test.ts`，其中 `apps/desktop/src/e2e/m0-smoke.test.ts` 被 `vitest.config.ts` 的 `exclude` 排除在单测之外，故 13−1=12，与证据一致） |
| 4 | `pnpm test:coverage` | 0 | 868 ms | **自算**：行 1046/1132 = **92.4%**，分支 200/246 = **81.3%**（直接读 `coverage/coverage-summary.json` 求和，与报告的 covered/total 数字完全一致） |
| 5 | `pnpm test:e2e` | 0 | 2212 ms | 先构建 `dist/main·preload·workers·renderer` 再跑 1 条冒烟：`M0 冒烟：隔离基线 + 版本/健康 + ping seq + CSP + 导航拦截`，1.64 s，**真实启动 Electron**（非模拟） |
| 6 | `pnpm build` | 0 | 1506 ms | turbo 构建成功 |

与实现方证据比对：`g0/g1/coverage/e2e/build` 的退出码、用例数（12/94）、覆盖率（92.4/81.3）**逐项一致**；耗时差异属机器差异，不计入结论。

---

## 四、阈值是否真生效（自证，非采信）

| 反证 | 做法 | 实测 |
| --- | --- | --- |
| 全局阈值真实 | 临时把 `vitest.config.ts` 的 `thresholds` 改为 `lines: 99 / branches: 99` | `test:coverage` **exit 1**，输出 `ERROR: Coverage for lines (92.4%) does not meet global threshold (99%)`、`ERROR: Coverage for branches (81.3%) …` |
| 安全核心真实入统计 | 临时把 `apps/desktop/src/main/ipc/router.ts` 从 `coverage.include` 删除 | `test:coverage` **exit 1**，`coverage-core` 报 `未纳入覆盖率统计` |
| 复原 | `git checkout -- vitest.config.ts` | `git status --short` 为空，无残留 |

阈值配置真实存在于 [vitest.config.ts](file:///Users/samqiu/Downloads/LocalAgent/vitest.config.ts)（`thresholds: { lines: 90, branches: 75 }`），安全核心单文件阈值由 [coverage-core.mjs](file:///tmp/m0-accept-r2/scripts/gates/coverage-core.mjs) 逐文件判定（`lines 90 / branches 80`），并非只打印。

四个安全核心文件均真在统计内（自算值）：

| 文件 | 行 | 分支 | 判定 |
| --- | --- | --- | --- |
| `router.ts` | 100% | 97.72% | 通过 |
| `handlers.ts` | 100% | 100% | 通过 |
| `window.ts` | 100% | 100% | 通过 |
| `security.ts` | 100% | 100% | 通过 |
| `guard.ts`（R-01 修复文件，未列入 core） | 80.64% | 78.57% | **低于 90/80**，见观察项 O-1 |

---

## 五、七个 gate 的真实有效性（含自建反例）

| gate | 正常实跑 | 我的反例 | 判定 |
| --- | --- | --- | --- |
| `doctor` | exit 0；校验 node/pnpm/electron/vitest/playwright 版本约束 | 未构造失败反例：其版本探测不读 PATH 中的伪造 pnpm（实测仍报 9.12.3），改 package.json 属侵入式改动，未做 | 代码可见为真实版本比对，**未证伪** |
| `no-skip` | exit 0，扫描 115 个受控文件 | 在 `guard.test.ts` 写入 `it.skip(` → **exit 1** | 有效 |
| `tests-lock` | exit 0，`locked=10 checked=10 drift=0` | 在 `guard.test.ts` 把一条 `toBe(true)` 改成 `toBe(false)` → **exit 0（未发现）** | **无效（阻塞 B-01）** |
| `ipc-ledger` | exit 0，契约 3 通道与 preload/main 一致、`contractMissing=[]` | 无 `--self-test` 模式，未构造漂移反例 | 静态一致性检查，未证伪 |
| `secrets` | exit 0，扫描 125 文件 | 写入 `AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE` 并 `git add` → **exit 1** | 有效（仅扫受控文件，未跟踪文件不覆盖，合理） |
| `scope` | 需 `--claim`；对交付 claim 跑 `--diff 857dc07..85f8147` → exit 0（51 个变更全在范围内） | 越界文件 `docs-out-of-scope.md` → **exit 1**；缺 `--claim` → exit 2 | 有效，但输入未交付（阻塞 B-02） |
| `evidence-verify` | exit 0（25 artifact + 19 gate 日志）；`--self-test` exit 0 | 篡改 `logs/02-g0.log` 追加 1 字节 → **exit 1**，同时报 `artifacts[1].sha256` 与 `gates[1].logSha256` 不一致 | 有效 |

`tests-lock` 无效的根因（代码位置）：[tests-lock.mjs](file:///tmp/m0-accept-r2/scripts/gates/tests-lock.mjs) 的 `COVERAGE_DIRS` 只含 `test/`、`fixtures/`、`perf/`；而 `tests.lock.json` 的 10 条全部是这些目录下的 `.gitkeep` / `README.md` 占位。实际 13 个测试文件全部位于 `apps/desktop/src/**` 与 `packages/**`，**一条都不在锁内**，因此改断言、删断言、放宽断言都不会被门禁发现；`claim.pathsWrite` 又包含 `apps/desktop/src/**`，`scope` 也不会拦。

---

## 六、证据包哈希（独立重算，25 个 artifact + tests.lock）

用 `hashlib.sha256` 逐文件重算（非调用实现方脚本）：

| 项目 | 结果 |
| --- | --- |
| `artifacts[]`（25 条） | **25/25 一致**（sha256 与 bytes 全部匹配，无缺失文件） |
| `gates[].logSha256`（19 条） | **19/19 一致** |
| `hashes.testsLockSha256` vs 仓库 `tests.lock.json` | **一致** |
| `hashes.bundleSelfSha256` vs `hashes.json` | **一致** |
| 修正方式 | `amendments[]` 共 9 条（REQ-EXEMPT / SUPERSEDES-1808 / B-06 记录更正 / ACCEPTANCE-NULL / HASHES-MANIFEST / DIFF-COV-NA / GIT-SCHEMA / ENV-RERUN / CI-UNVERIFIED），原始字段未被直接改写；旧包未入库，无篡改可能 |

---

## 七、R-01 独立复现（自写绕过用例）

用例：[cases/01-r01-bypass.test.ts](file:///Users/samqiu/Downloads/LocalAgent/docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/01-r01-bypass.test.ts)，共 20 条断言，对 `isTrustedSourceUrl` 直接驱动（不经过实现方测试）。

| 向量 | 期望 | 实测 |
| --- | --- | --- |
| `index.html.bak` | 拒绝 | ✅ 拒绝 |
| `index.html/../../evil.html` | 拒绝 | ✅ |
| `index.html%2F..%2Fevil.html`（URL 编码） | 拒绝 | ✅ |
| `index.html%2F..%252Fevil.html`、`%2F%2e%2e%2F`（双重/点段编码） | 拒绝 | ✅ |
| `INDEX.HTML`（大小写） | 拒绝 | ✅ |
| `index.html/`（尾斜杠） | 拒绝 | ✅ |
| `index.html/.`、反斜杠穿越、`%00`、`https/data/javascript` 协议、相邻目录 `renderer-evil/`、目录本身、空串 | 拒绝 | ✅ 全部拒绝 |
| 正常 `index.html`、`#hash`、`?query`、`#/route?x=1` | 放行 | ✅ 全部放行 |
| 空前缀 / 空前缀列表 | 拒绝 | ✅ |

修复方式经代码复核真实有效：[guard.ts](file:///tmp/m0-accept-r2/apps/desktop/src/main/ipc/guard.ts) 改为 `URL` 解析 + `decodeURIComponent(pathname)` 后**全等比较**（不再用 `startsWith` 前缀匹配），非法 URL 与解码失败均 fail-closed。

观察：guard 只比较 `pathname`，不比较 `file:` URL 的 host（`file://evilhost/.../index.html` 会判为可信）。本机 Chromium/Electron 对 `file://<host>` 不作为本地文件加载，风险低，作为纵深防御项记录（O-2）。

---

## 八、B-05 行为测试成色 + 我的补充用例

**成色判定：行为断言，非静态扫描**（逐文件抽查）

| 文件 | 判定依据 |
| --- | --- |
| `router.test.ts`（21 用例） | 注入替身 `ipcMain`，用契约里的**真实 `timeoutMs` + fake timers** 断言 `ASTER-TIMEOUT` 与下游 `AbortSignal` 已 abort；构造六类伪造 senderFrame（frame/process/url 各种不匹配）断言 `ASTER-IPC-DENIED`；让 handler 抛 `ZodError`/非法 schema，断言返回规范化错误码而非 `undefined` |
| `window.test.ts` | 真实调用 `createMainWindow`（electron 打桩），断言 `webPreferences` 逐项、`setWindowOpenHandler` 返回 `deny`、`will-navigate` 对越界地址调用 `preventDefault`、`will-attach-webview` 被阻断 |
| `security.test.ts` | 权限请求回调恒 `false`、权限检查恒 `false`、白名单仅一条且不带尾斜杠 |
| `handlers.test.ts` | 100% 行/分支，含 handler 抛非 Error 值时的消毒路径 |
| `renderer-isolation.test.ts` | **静态源码扫描**（检查 `nodeIntegration:false` 等字面量），仅作为补充手段；行为层由 window/router 用例覆盖 |

**我补充的 7 条用例**（[cases/02-b05-boundary.test.ts](file:///Users/samqiu/Downloads/LocalAgent/docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/02-b05-boundary.test.ts)，用验收目录自带的 [`electron-stub.ts`](file:///Users/samqiu/Downloads/LocalAgent/docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/electron-stub.ts) 通过 alias 注入，不启动真实窗口）：

1. `webPreferences`：`contextIsolation=true / nodeIntegration=false / sandbox=true / webSecurity=true / allowRunningInsecureContent=false / webviewTag=false / devTools=false`
2. `window.open` 恒 `deny`；外链与 `index.html/../../evil.html` 均被 `preventDefault`；正常 `#hash` 不拦截；`will-attach-webview` 被阻断
3. 权限请求/检查恒 `false`；白名单精确到 `index.html`
4. **通配通道 `*` 与未登记通道名 `evil.channel` 不会被注册**，注册面恰为 `app.health`
5. **超时后迟到的成功值不得把信封改写为成功**（推进 `timeoutMs` 后仍为 `ASTER-TIMEOUT`）
6. handler 返回夹带 `pwn` 未声明字段时，渲染进程拿不到该字段（schema 校验兜住）
7. 来源 `INDEX.HTML` / `index.html/../../evil.html` / `index.html.bak` / 目录地址 → 一律 `ASTER-IPC-DENIED`

**用例合计：27 条（20 条 R-01 + 7 条行为/攻击），全部通过**，证据 `cases/logs/20-acceptance-cases.log`。  
执行方式：`bash cases/run.sh /tmp/m0-accept-r2`，用例临时复制到工作树 `.accept/`，跑完即删除，未写 `test/**`、未改 `apps/**`。

---

## 九、CI 与 SBOM

| 项 | 实测 |
| --- | --- |
| `ci.yml` YAML 语法 | `ruby -ryaml` 解析通过（`jobs` 可枚举） |
| 阶段顺序 | `checkout → setup-node(22.15.x) → corepack enable → install(--frozen-lockfile) → g0 → g1 → coverage → e2e(xvfb-run) → build → sbom → license → upload SBOM/coverage`，与文件头注释一致；无 `continue-on-error`、无 `|| true` 兜底 |
| required checks | 文件注释已明确：GitHub 分支保护只能由管理员在 Settings 配置，workflow 无法声明——**如实标注，未在 GitHub 实跑** |
| SBOM 输出路径一致性 | `scripts/sbom.mjs` 默认 `reports/sbom/sbom.cdx.json`，与 `upload-artifact` 的 `path` 一致（我在隔离树实跑确认生成成功，278 个组件） |
| SBOM 内容 | CycloneDX 1.5，278 个组件；`electron / zod / vitest / turbo / typescript / playwright / prettier / eslint` 均存在；JSON 可解析 |

---

## 十、泄漏检查与 signoff

| 检查 | 结果 |
| --- | --- |
| 证据包 + 日志明文密钥 | `BEGIN RSA/OPENSSH/EC/PRIVATE`、`sk-`、`ghp_`、`AKIA`、`xox[baprs]-` 命中 **0 个文件** |
| 日志中的环境信息 | 仅路径/版本号，无 token、无 cookie、无凭据 |
| `signoff.implementer` | `sam-implementer:M0-T04:r2:9fa5231:20261102T180532Z`（实现方自签字符串，非占位文本） |
| `signoff.acceptance` | `null`，与 `status=PENDING-ACCEPTANCE` 一致；`evidence-verify` 以**警告**放行并在输出中写明"不得伪造验收签名"——**未伪造** |

---

## 十一、阻塞项与最小修复路径

### B-01（阻塞）`tests-lock` 覆盖面对实际测试文件为零

- 事实：`tests.lock.json` 仅锁 `test/ fixtures/ perf/` 下 10 个占位文件；13 个真实测试文件在 `apps/**`、`packages/**` 中；改断言后 `tests-lock --verify` 仍 exit 0（日志 `cases/logs/24-counterexample-summary.txt` 第 1 项）。
- 影响：B-05 的 94 条用例（含全部安全行为断言）可被放宽而无人发现，`g0` 形同虚设。
- 最小修复：
  1. `scripts/gates/tests-lock.mjs` 的 `COVERAGE_DIRS` 增加 `apps/desktop/src/`、`packages/`（或直接锁 `git ls-files "*test.ts"` 集合）；
  2. 重算 `tests.lock.json`（预计 13 条），并把"改断言必 drift"纳入 `--self-test`；
  3. 在隔离树重跑 `pnpm g0` 并采集日志入新 runId 证据包。

### B-02（阻塞）`gate:scope` 的 claim 未随提交交付，证据不可由提交复现

- 事实：`.gitignore` 忽略 `/ops/**`；`git ls-files` 无 `ops/`；隔离树 `node scripts/gates/scope.mjs` → **exit 2**（缺 `--claim`）；证据 `logs/13-gate-scope.log` 的 `CWD: /Users/samqiu/Downloads/LocalAgent`，使用的是本地未提交 claim。
- 影响：任何人从 `85f8147` 克隆后**无法复现**该门禁结论；scope 的"越界防护"证据只存在于实现方本机。
- 最小修复：把 claim 落到受控路径（建议 `reports/M0-T04/<runId>/claim.json`，或在 `.gitignore` 放行 `ops/claims/`），`scope.mjs` 支持默认读取该路径；重跑并归档日志。

---

## 十二、记录型偏离（已受理，但必须显式列出）

| 编号 | 偏离 | 实测数据 | 处置 |
| --- | --- | --- | --- |
| D-04 | 提交粒度超 `spec/29` 的 ≤10 文件 / ≤400 行 | 返工提交 `6819499` = 22 文件 +3767；证据提交 `85f8147` = 29 文件 +3637；整体 `e151385..85f8147` = **117 文件 +14792 −18** | 项目负责人已给边界（不重写历史、不 force push），**记录为已受理偏离**，不作为阻塞 |
| D-06 | 旧记录误引用 F 编号 / 用例数与粒度数字不准 | 已由 `amendments[]` 第 3 条更正；我复核：`g1` 12 文件 94 用例 ✓；`eb94623 16/13/9/13/8/3/2` 与 git 实测一致 ✓ | 已更正，记录豁免 |
| — | CI 未在 GitHub 实跑 | 文件头与 `amendments` 第 9 条均如实声明；本地已完成 YAML 解析 + 阶段顺序核对 | 需平台管理员配置 required checks 后由人工签核 |

---

## 十三、观察项（不阻塞）

- **O-1** `guard.ts`（R-01 修复承载文件）覆盖率 80.64% 行 / 78.57% 分支，未列入 `coverage-core` 的 4 文件；未覆盖行 24-25（空前缀短路）、37-38（URL 解析失败）、49-50（解码失败）三条防御分支。建议纳入 core 并补 3 条用例。
- **O-2** `isTrustedSourceUrl` 不比较 `file:` URL 的 host（`file://evilhost/...` 判为可信），纵深防御建议加 host 校验。
- **O-3** `doctor`、`ipc-ledger` 无失败反例与自测模式（`tests-lock`、`evidence-verify` 有 `--self-test`），建议补齐自测。
- **O-4** 证据包的全部门禁在**脏主工作区**运行（`gates[].cwd` 可见），建议后续在隔离树采集，避免未提交文件影响结论。
- **O-5** `coverage.exclude` 含 `**/index.ts`、`**/public-api.ts`，导出层不计入分母；本期无实质影响，但可能掩盖未来导出层回归。

---

## 十四、未验证 / 无法验证（如实声明）

1. **未在 GitHub Actions 实跑**；分支保护与 required checks 需平台配置。
2. `doctor` 的失败路径未构造反例（其探测源不受 PATH 伪造影响，未做侵入式改动）。
3. `ipc-ledger` 的漂移检测未构造反例（脚本无自测模式）；仅确认其输出与契约/预加载/主进程三处一致。
4. 未对 `85f8147` 之后的提交做验收（本结论仅覆盖 `85f8147`）。

---

## 十五、复核命令与产物

```bash
# 1. 隔离工作树（验收结束已移除）
git worktree add --detach /tmp/m0-accept-r2 85f8147

# 2. 六项门禁复跑（落盘退出码与耗时到 cases/logs/00-timings.tsv）
bash docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/rerun-gates.sh /tmp/m0-accept-r2 \
     docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/logs

# 3. 验收代理自建用例（27 条）
bash docs/acceptance/M0-scaffold/2026-11-03-85f8147/cases/run.sh /tmp/m0-accept-r2

# 4. 反例（tests-lock / scope / evidence-verify / no-skip / secrets）
#    结果汇总见 cases/logs/24-counterexample-summary.txt
# 5. 阈值与核心文件纳入统计的反证：cases/logs/25-threshold-core-proof.txt
```

产物：

- 本结论：[verdict.md](file:///Users/samqiu/Downloads/LocalAgent/docs/acceptance/M0-scaffold/2026-11-03-85f8147/verdict.md)
- 自建用例：`cases/01-r01-bypass.test.ts`、`cases/02-b05-boundary.test.ts`、`cases/electron-stub.ts`、`cases/vitest.accept.config.ts`
- 复跑脚本：`cases/run.sh`、`cases/rerun-gates.sh`
- 日志与反例证据：`cases/logs/`（`00-timings.tsv`、`24-counterexample-summary.txt`、`25-threshold-core-proof.txt` 等 27 份）
