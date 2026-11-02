# M0 工程基座验收结论（M0-T01～T04）

- 仓库：`/Users/samqiu/Downloads/LocalAgent`
- 分支：`feat/m0-scaffold`；代码 head：`857dc07`；基线：`e151385`
- 实现方证据包：`reports/M0-T04/20261102T171823Z-857dc07/`
- 验收方式：独立工作树 + 独立复跑 + 自建反例（不采信证据包结论）
- 验收代理与实现方无上下文共享；未修改 `apps/**`、`packages/**`，未改实现方证据，未推送/合并
- 作者：验收代理（Sam @sam）

---

## 1. 结论：`PENDING-FIX`（不通过，需返工，不可进入 M0 出口）

**判定依据（每条均有第 4～8 节命令或代码位置支撑）：**

1. **M0-T04 的交付物整体缺失**：`docs/prd/05` 对 M0-T04 的定义是「CI 流水线：lint/type/test/build、SBOM、许可证扫描、依赖锁定」，验收标准是「任一检查失败阻断合并；SBOM 产物可下载」。仓库内**没有** `.github/workflows`（`ls .github` 不存在），`package.json` 中**没有**任何 SBOM/许可证/CI 脚本，证据包 `artifacts[]` 中也**没有** `type:"sbom"` 的产物。该任务的验收标准**一条都未满足**，属 spec/28 §判定表「功能缺失」。
2. **覆盖率门禁是"只打印不生效"**：`vitest.config.ts` 的 `coverage` 段（第 28～40 行）**没有 `thresholds`**。独立证明：在同一配置上追加 `--coverage.thresholds.lines=95` 后，命令**退出码非 0**（`ERROR: Coverage for lines (90.78%) does not meet global threshold (95%)`，见 `cases/logs/08-threshold-proof.log`）。说明阈值机制可用，但默认 `pnpm test:coverage` 永远不会因覆盖率不足而失败。`report.json.coverage.thresholds`（lines 70 / branches 70 / diffLines 80）因此是**声明的阈值而非执行的阈值**，`coverage.pass=true` 属于自证。
3. **证据包按 spec/33 §5.4 判为「不合格」**：`artifacts[]` 中 3/4 条日志的 `sha256` 与实际文件不符（第 6 节），`cases` 为空（schema `minItems:1`），`hashes.testsLockSha256` 缺失（`hashes` 必填项），`signoff.implementer.sig` 为占位串 `pending-acceptance-implementer-signoff`。spec/33 §5.4 第 6、7 条明确「命中即 RED（整包作废）」。因此**即使代码门禁通过，本证据包也不能作为 `GREEN` 的依据**。
4. **规范登记的门禁脚本全部缺失**：`gate:doctor / gate:no-skip / gate:tests-lock / gate:ipc-ledger / gate:secrets / gate:scope / gate:evidence-verify / gate:evidence-sign` 在 `package.json` 中均不存在。其中 `gate:tests-lock` 是证明「测试未被篡改」的机械手段，缺失后只能靠人工 `git diff`（本次由验收代理补做，见第 7 节）。
5. **M0-T03「未注册通道 100% 拒绝」成立**，但第二条款「契约改动触发消费方编译失败」**只部分成立**（见观察项 O-01），不构成单独阻断，但对可追溯性有影响。

**为什么不是 `RED`**：T01～T03 的基座能力经独立复跑与 17 条反例验证均通过（渲染进程零 Node、白名单、错误信封、导航/CSP 全部成立），代码可继续使用；阻断项均可通过「补齐 T04 + 补门禁 + 重建证据包」在有限范围内修复，不需要推倒重来。**为什么不是 `GREEN`**：存在功能缺失与证据不合格，按纪律不得放行。

---

## 2. 隔离环境复跑

### 2.1 隔离手段

```bash
git worktree add --detach /tmp/m0-accept 857dc07
# 工作树内 HEAD=857dc07，git status 干净；与主工作树（存在他人未提交改动）完全隔离
```

pnpm 处理过程（如实记录，未跳过）：

1. `which pnpm` → **未安装**；`which corepack` → `/usr/local/bin/corepack` 可用。
2. 在仓库内执行 `corepack pnpm --version` → **9.12.3**（与 `packageManager: pnpm@9.12.3` 一致）。
3. `corepack pnpm install --frozen-lockfile` → 退出码 0，`reused 278, downloaded 0`（命中本机 pnpm store），耗时约 0.36 s。**注意：因此本次并未验证"干净机器联网安装"**，M0-T01 的"干净机器一条命令安装"仍属未被独立证明（实现方亦未执行该命令，见 D-07）。
4. 发现 `turbo` 在 `corepack pnpm build` 下报 `Unable to find the 'packageManager' binary`（corepack 的 shim 不是真实 pnpm 可执行文件，属环境问题），于是用 `corepack enable --install-directory /tmp/m0-shim pnpm` 生成真实 `pnpm` 可执行文件，`PATH=/tmp/m0-shim:$PATH pnpm build` 通过。**该失败不计为实现缺陷**。

### 2.2 门禁复跑结果（隔离工作树，真实 pnpm，2026-11-03）

| 门禁 | 命令 | 退出码 | 耗时 | 关键输出 | 实现方声明 | 一致性 |
|---|---|---|---|---|---|---|
| 安装 | `pnpm install --frozen-lockfile` | 0 | 358 ms | `reused 278, downloaded 0` | 未执行（D-07） | 由验收代理补齐 |
| G0 | `pnpm g0` | **0** | 3118 ms | `All matched files use Prettier code style!`；eslint 无输出；`tsc` 两套配置 0 错误 | 0 / 2488 ms | 一致（耗时受环境影响） |
| G1 | `pnpm g1` | **0** | 1761 ms | 8 文件 / **46** 用例；契约 1 文件 8 用例；安全 1 文件 4 用例 | 0 / 1351 ms，正文写「45 用例」 | 退出码一致；**用例数文案不符**（实际 46，见 D-05 记录） |
| 覆盖率 | `pnpm test:coverage` | 0 | 859 ms | 行 **90.78%（788/868）**、分支 **75.43%（129/171）**、函数 90.9%（50/55） | 0 / 798 ms；788/868、129/171 | 数值完全一致；**但阈值不参与判定**（第 8 节） |
| E2E | `pnpm test:e2e` | **0** | 2300 ms | 1 文件 1 用例通过（真实 Electron 启动） | 0 / 2286 ms | 一致 |
| 构建 | `pnpm build` | 0 | 1395 ms | turbo 构建成功 | 未跑 | 由验收代理补齐（M0-T01 验收项） |

> 复跑日志已归档于 `cases/logs/01-install.log`～`06-build.log`。所有门禁命令、退出码与实现方证据**在退出码层面一致**；差异仅耗时与用例数文案。

### 2.3 环境事实

- 本机 Node 为 **22.23.2**，而 spec/33 schema 对 `env.node` 要求 `^22\.15\.`。实现方在 `report.json` 中**如实填写** 22.23.2，故证据包的 `env.node` **不合 schema**（第 9 节 E-08）。这属于环境/证据问题，不是代码问题。
- electron 35.7.5、vitest 2.1.9、playwright 1.48.2、pnpm 9.12.3 均与 schema 匹配。

---

## 3. 逐任务判定

| 任务 | 验收标准 | 独立结论 | 依据 |
|---|---|---|---|
| M0-T01 仓库与工程基线 | 一条命令安装并可构建；类型检查 0 错误 | **通过（有环境注记）** | `pnpm install --frozen-lockfile` 0；`pnpm build` 0；`pnpm g0` 中两套 `tsc` 0 错误。注：安装命中本机 store，未验证干净机器联网安装 |
| M0-T02 Electron 安全基座 | 渲染进程 `window.require === undefined`；外部页面无法加载 | **通过（运行时实证）** | 自建 E2E 反例 AC-06 探测 10 个全局量全部 undefined；AC-10/AC-11 外链与 `window.open` 均被阻断；`window.ts` 第 29～32 行 `contextIsolation:true / nodeIntegration:false / sandbox:true`，第 43 行 `setWindowOpenHandler(() => ({action:'deny'}))`，第 46 行 `will-navigate` 拦截 |
| M0-T03 类型化 IPC 契约 | 未注册通道 100% 拒绝；契约改动触发消费方编译失败 | **部分通过** | 未注册通道：AC-01 的 8 个伪造通道名全部 `findIpcChannel===undefined`，AC-08 渲染进程无通用 `invoke`、无 `ipcRenderer`。第二条款见 O-01（通道名改动不会触发任何消费方编译失败，只有 schema 变更会） |
| M0-T04 CI 与供应链门禁 | 任一检查失败阻断合并；SBOM 产物可下载 | **不通过（阻断）** | 无 `.github/workflows`；`package.json` 无 SBOM/许可证/CI 脚本；证据包无 `sbom` 产物；无分支保护所需的 `gate:*` 脚本 |

---

## 4. 自建反例（不采信证据包结论）

用例与执行脚本：`cases/01-ipc-whitelist.test.ts`、`cases/02-error-envelope.test.ts`、`cases/03-renderer-zero-node.e2e.test.ts`、`cases/vitest.accept.config.ts`、`cases/run.sh`。
执行方式：复制到隔离工作树 `<repo>/.accept/cases/` 后运行（不触碰 `apps/**`、`packages/**`，不写入实现方证据目录）；执行后已删除临时目录。

**结果：3 个文件 / 17 个用例 / 17 通过 / 0 失败**（`cases/logs/07-acceptance-cases.log`，耗时 2.98 s，其中 E2E 2.67 s）。

| 编号 | 反例 | 结果 |
|---|---|---|
| AC-01 | 未注册通道：近似名、`/../` 拼接、NUL 注入、大小写、前缀截断、空串（8 个） | 全部被拒；通道清单恰为 3 个 |
| AC-02 | 桥对象暴露面 / 原型 / Proxy：仅 `app,agent`；无 `invoke/ipcRenderer/send/on`；`Object.isFrozen`；`setPrototypeOf` 抛 `TypeError`；属性注入抛 `TypeError`；Proxy 伪造调用器返回缺字段信封被二次校验拦截为 `ASTER-INTERNAL` | 全部成立 |
| AC-03 | 伪造 sender frame：https/data/about/javascript/他目录/空串全部拒绝；空前缀不放行；同页 hash/? 放行 | 全部符合预期；**同时复现 R-01**（见 O-02） |
| AC-04 | 错误码吞没：抛普通异常 / 返回 `undefined` / 缺字段 / 越界类型 / 未登记错误码 → 全部 `ASTER-INTERNAL`，且不含原始异常文本与路径 | 全部成立，**未出现 `undefined` 或空 code** |
| AC-05 | 已登记错误原样保留：`ASTER-AGENT-UNAVAILABLE`、`ASTER-IPC-DENIED` 码值与 `traceId` 不变 | 成立 |
| AC-06 | 渲染进程零 Node（真实 Electron）：`require/module/process/ipcRenderer/__dirname/__filename/Buffer/global/electron/WebView` | 10 项全部 `undefined` |
| AC-07 | 桥面：`Object.keys` 精确、冻结、整体不可替换、`aster.invoke` 不存在、原型替换被阻断 | 全部成立 |
| AC-08 | 未注册通道运行期不可达：`typeof aster.invoke === 'undefined'`、`typeof ipcRenderer === 'undefined'` | 成立 |
| AC-09 | 非法参数：`agent.ping({taskId:123})` → `ASTER-IPC-INVALID-ARGS`，`traceId` 非空、`recoverActions` 为数组 | 成立 |
| AC-10 | `window.open('https://example.com')`：窗口数不增 | 成立 |
| AC-11 | 顶层外链导航：1 s 后 URL 仍为 `file://` | 成立 |
| AC-12 | CSP：内联 `<script>` 不执行；`fetch('https://example.com')` 失败；meta 含 `default-src 'none'`、`script-src 'self'`、`connect-src 'none'`、无 `unsafe-inline` | 全部成立 |

> 断言规模：三个文件静态 `expect` 调用共 61 处（01:25、02:12、03:24），循环体内断言使运行期断言数高于 61。

**未覆盖（如实声明，不写作"通过"）**：

- `router.ts` 的**超时路径**无法从外部验证（模块未导出、无测试钩子、无法制造 handler 挂起）；我方只验证了参数非法与正常路径。
- `router.ts` 对**已注册通道**的 response schema 校验只在 preload 层验证（AC-04），主进程侧未直接验证。
- IPC 通道名以对象身份匹配的**主进程侧**逻辑仅由静态断言（实现方的 `channel-contract.test.ts`）覆盖，未做行为验证。

---

## 5. 测试篡改检查

| 检查 | 命令 | 结果 |
|---|---|---|
| `test/**` 是否被改动 | `git diff e151385..857dc07 -- test/` | **空**（无任何改动） |
| 新增/删除历史 | `git log --diff-filter=AD --name-status e151385..857dc07 -- test/` | **空** |
| 基线 `test/` 内容 | `git ls-tree -r e151385 -- test/` | 仅 `README.md` + 6 个 `.gitkeep`；**基线没有任何测试用例** |
| 跳过用例扫描 | 全仓正则 `.skip(`/`.only(`/`.todo(`/`test.fails` | **0 命中**（排除 `.accept` 验收临时目录） |
| 新增测试清单 | 9 个 `.test.ts`（8 个在 `apps/desktop/src/**`，1 个在 `packages/contracts/test/`，1 个在 `packages/agent-runtime/src/`） | 与 G1 的 8 文件（E2E 排除）一致 |

**关于「把测试迁到包内是否等价」**：基线 `test/**` **没有**任何用例可迁；交付历史中也**从未**在 `test/**` 新增或删除测试文件。因此「迁移等价」在 git 层面**无法成立也无法证伪**——实现方的 `46ceeb3` 提交信息写「将测试迁入实现方允许路径」，实际效果是**直接新写**在包内，不存在被搬移的原用例。结论：**不存在断言被放宽或原用例被漏掉**（因为没有原用例）；但"迁移"这一表述属**证据叙述夸大**，应记录为 D-05 的附属事实，不影响测试有效性。

`g1` 存在一次**重复执行**：`packages/contracts/test/contracts.test.ts` 既被 `packages/**/*.test.ts` 收集，又被显式路径再次执行（8 用例跑两遍）。属冗余，不属篡改，记录为 O-03。

---

## 6. 覆盖率复核

| 项目 | 事实 | 判定 |
|---|---|---|
| 阈值是否真实生效 | `vitest.config.ts` 第 28～40 行无 `coverage.thresholds`；外部注入 `--coverage.thresholds.lines=95` 后退 1（`08-threshold-proof.log`） | **未生效**，阻断（B-02） |
| 数值是否真实 | 788/868=90.78%、129/171=75.43%，与实现方声明完全一致；分子分母齐全（非"只有百分比"，未命中 §5.4 第 3 条） | 数值可信 |
| 统计范围 | `coverage.include` 仅 6 个文件（第 31～38 行），**显式排除** `router.ts/window.ts/security.ts/handlers.ts`；同时 `exclude` 含 `**/index.ts`，即 `preload/index.ts`（contextBridge 曝光点）与 `main/index.ts` **不计入** | **实质缺口** |
| 安全面 ≥90% | spec/16 L1 要求「安全/审批/路径 ≥90%」。当前安全核心 `router.ts`（来源校验、请求/响应 schema、超时）、`window.ts`（沙箱/导航/CSP）、`security.ts`（URL 白名单/权限拒绝）**全部未统计**，等价于这些文件覆盖率计 0，无法证明达标 | **实质缺口，阻断**（B-02/B-05） |
| 未纳入文件的理由是否成立 | 实现方理由是"只统计真实可测文件，避免空目录稀释分母"。但 `router.ts` 可测（可导出 `isTrustedInvocation`/`handleInvocation` 或经 `ipcMain` 注入伪事件），`window.ts`/`security.ts` 也可用 Electron 冒烟覆盖 | 理由**不成立**，属规避而非客观限制 |

**补充事实**：实现方的 `test:security` 只运行 `apps/desktop/src/security/renderer-isolation.test.ts`，该文件是**静态源码扫描**（读文件正则断言），并非行为测试。我方 E2E 反例（AC-06～AC-12）是当前唯一对渲染进程隔离的**运行时**验证，且它不在任何门禁命令中（`vitest.e2e.config.ts` 只跑 `m0-smoke`）。

---

## 7. 证据包合规复核（spec/33 §5.1/§5.4）

逐条核对 `reports/M0-T04/20261102T171823Z-857dc07/report.json`：

| # | 字段 | 事实 | 违反条款 | 判定 |
|---|---|---|---|---|
| E-01 | `reqs` | `[]` | schema `minItems:1` + `^F-[A-Z]{3}-[0-9]{2}$` | **阻断（证据不合 schema）**；M0 任务无业务 F 编号，属 schema 与任务体系冲突，可由 owner 以 `amendments` 记录豁免，但当前文本状态不合规 |
| E-02 | `git.branch` | `feat/m0-scaffold` | schema 要求 `...-M[0-4]-T[0-9]{2}` | **阻断（schema）**；属 D-02 已受理偏离（负责人指定分支名 + 不重写历史），建议 owner 书面豁免 |
| E-03 | `baseGreenTag` | `UNRESOLVED：仓库无任何 green/* tag` | schema 要求 `^green/M[0-4]-T[0-9]{2}/` | **阻断（schema）**；首个模块天然无前置 tag，可记录豁免；M0 出口前必须补 `green/M0-T01/...` 等 tag |
| E-04 | `claim` | `claimPath:"N/A：..."`，`pathsWrite` 齐备 | `claimPath` 仅要求 string，**本身不违反 schema** | **不阻断**；属流程偏离（无 `ops/claims/M0-T04.json`），记录豁免（D-10） |
| E-05 | `cases` | `[]` | schema `minItems:1`，且每项必填 `tcId/gate/status/durationMs/assertionCount` | **阻断**：无逐用例证据（无法核对"跑了哪些用例、多少断言"），也无法支撑 A-05 |
| E-06 | `signoff.acceptance` | 缺失 | 必填；§5.4 第 6 条「签名缺失」 | **当前阻断，但责任在验收方**：验收方只在 `GREEN` 时补签；因结论为 `PENDING-FIX`，本次**不签**，记录为待补项（复验通过后由 acceptance-agent 补 `verdict:approved/conditional`）。另：`signoff.implementer.sig` 是占位串，非真实签名 → 该项**阻断** |
| E-07 | `hashes.testsLockSha256` | 缺失（仅有 `bundleSelfSha256`） | `hashes` 必填两项 | **阻断**：无测试锁即无机械防篡改；本次以 `git diff` 人工替代，但不可长期替代 |
| E-08 | `env.node` | `22.23.2` | schema `^22\.15\.` | **阻断（schema）**；需在 Node 22.15.x 上重跑证据 |
| E-09 | `artifacts[].sha256` | `G1.log`、`G1-coverage.log`、`G3-e2e.log` 三条与**实际文件哈希不符**（`gates[].logSha256` 反而正确） | §5.4 第 7 条「文件哈希与实际内容不符」→ 整包作废 | **阻断（最高优先级）**：证据包不可作为任何结论依据 |
| E-10 | `coverage.thresholds` 与 `coverage.pass` | 声明 70/70/80 且 `pass:true`，但配置无阈值 | §5.4 第 5 条精神（记录与实际不一致） | **阻断**：`pass:true` 是未经执行的结论 |

哈希实测（本机 `shasum -a 256`）：

```
G1.log          gate=eb6102c52b69...  actual=eb6102c52b69...  OK
                artifacts=11ff03b3b62a...                    MISMATCH
G1-coverage.log gate=cfddcb6577af...  actual=cfddcb6577af...  OK
                artifacts=c9e052db83cc...                    MISMATCH
G3-e2e.log      gate=69d9b64559f8...  actual=69d9b64559f8...  OK
                artifacts=4bf19cb98d61...                    MISMATCH
```

**结论**：证据包 `artifacts[]` 元数据错误，按 spec/33 §5.4 第 7 条为「不合格证据包」。修复必须走 `amendments[]`（只允许追加、带原因与签名），不得直接改原始字段。

---

## 8. 阻断项清单与最小修复范围

| 编号 | 阻断项 | 证据 | 最小修复范围 |
|---|---|---|---|
| **B-01** | M0-T04 交付物缺失：无 CI、无 SBOM、无许可证扫描、无"失败即阻断合并" | 无 `.github/workflows`；`package.json` 无相关脚本；证据包无 `sbom` 产物 | 新增 `.github/workflows/ci.yml`（`install --frozen-lockfile` → `g0` → `g1` → `test:coverage`（含阈值）→ `test:e2e` → `build`）；新增 `scripts/sbom.mjs`（CycloneDX）与 `scripts/license-check.mjs`，产物入 `artifacts`；在分支保护中把 CI 设为 required checks |
| **B-02** | 覆盖率阈值未生效 + 安全面未统计 | `vitest.config.ts` 第 28～40 行；`08-threshold-proof.log` | 在 `coverage` 增加 `thresholds:{lines:70,branches:70}`；把 `main/ipc/router.ts`、`main/window.ts`、`main/security.ts`、`main/ipc/handlers.ts` 纳入 `include`（或说明并给出替代度量）；对安全面设 `perFile` ≥90；让 `test:coverage` 在真实不足时失败 |
| **B-03** | 规范登记门禁脚本全部缺失 | `package.json` scripts 无 `gate:*` | 补 `gate:doctor / no-skip / tests-lock / ipc-ledger / secrets / scope / evidence-verify / evidence-sign`，并纳入 `g0` 与 CI；新增 `tests.lock.json` 与 `ops/gates/thresholds.yaml` |
| **B-04** | 证据包不合格（哈希不符、cases 空、testsLock 缺、签名占位、node 版本不符） | 第 7 节 E-05～E-09 | 用 `gate:evidence` 重新生成；`report.json` 以 `amendments[]` 追加修正；补齐 `cases[]`（tcId/gate/status/durationMs/assertionCount/evidencePath）、`hashes.testsLockSha256`、真实签名；在 Node 22.15.x 上复跑 |
| **B-05** | 安全核心无行为测试，`test:security` 仅静态扫描 | `renderer-isolation.test.ts` 内容；`router.ts` 无测试 | 为 `router.ts`（来源拒绝、schema 拒绝、超时、未知通道）与 `window.ts`（导航/CSP/权限拒绝）补行为测试；把现有 E2E 冒烟纳入门禁 |
| **B-06** | 证据叙述与实际不符（D-04 数字、G1 用例数、"迁移"表述） | 第 10 节实测 | 修正 `report.md` 的 D-04 数字（见下）、G1 用例数 46，并把"迁移"改为"新增"；属文书记录修正，不改代码 |

> B-01～B-04 为**发版阻断**；B-05 为**安全度量阻断**；B-06 为**记录修正**（可与 B-04 一并完成）。

---

## 9. 偏离豁免清单（显式列出，不静默放过）

| 编号 | 事项 | 实测事实 | 裁决建议 |
|---|---|---|---|
| D-01 | 远端名 `origin` 与文档 `docs` 不一致 | 证据包记录的远端命名与仓库实际不同 | 记录豁免（不影响代码） |
| D-02 | 分支名 `feat/m0-scaffold` 不符 schema 命名 | 负责人指定；不重写历史/不 force push | **已受理偏离**，需 owner 书面确认；后续任务按规范命名 |
| D-03 | 无 `baseGreenTag` | 仓库无任何 `green/*` tag | 记录豁免；M0 出口前必须补首个 green tag |
| D-04 | 提交粒度超 spec/29「≤10 文件 / ≤400 行」 | **实测**：`eb94623` 16 文件（剔锁 15）/ +3456（剔锁 +302）；`4f974a6` 13/+560；`91aec2d` 9/+1021；`20485e0` 13/+990；`46ceeb3` 8/+1322；整体 **59 文件 / +7380 / −6**。即 **3 个提交超文件数、4 个提交超行数（剔锁文件）** | **已受理偏离**（不重写历史）。但 `report.md` 的 D-04 数字与提交**错位**（写 `eb94623` 13 文件、`4f974a6` 9 文件/1021 行、`91aec2d` 13 文件），须按实测更正（B-06） |
| D-05 | 实现方未执行 `--frozen-lockfile` | 本次由验收代理补跑，退出码 0（store 命中） | **关闭**；但"干净机器联网安装"仍未验证，建议 CI 首次运行即验证 |
| D-06 | 提交信息误引 `F-ACC-01` / `F-AGT-01` | `46ceeb3` 引 `F-ACC-01`（钉钉扫码登录，M1-T07）、`857dc07` 引 `F-AGT-01`（任务创建，非 M0 范围） | **已受理偏离**（不改历史）；在验收记录中显式保留，后续提交禁止引用无关 F 编号 |
| D-07 | 环境 Node 22.23.2 ≠ 22.15.x | 见 E-08 | 不豁免；证据需在 22.15.x 重跑 |
| D-08 | 证据包存放于 `reports/M0-T04/...` 而非拿证约定位置 | spec/28 允许实现方证据目录 | 记录豁免 |
| D-09 | 无 `ops/claims/M0-T04.json` | `claim.claimPath` 为说明性字符串 | 记录豁免（首个模块）；后续任务必须建 claim 文件 |
| D-10 | `report.md` 声明 G1 "45 用例"、G1 覆盖率 "46 用例" | 实测两次均为 46 | **不豁免**，属记录错误，随 B-06 修正 |
| D-11 | 风险 R-01～R-04 由实现方自认 | R-01 前缀比较、R-02 router 无行为测试、R-03 覆盖率排除、R-04 门禁缺失 | 与 B-02/B-03/B-05 合并处理；R-01 见 O-02 |

---

## 10. 观察项（不阻断，但需跟进）

- **O-01 M0-T03 第二条款**：全仓检索显示通道字面量仅存在于 `packages/contracts` 与测试，消费方使用通道**对象**；因此"契约改动触发消费方编译失败"仅在 **schema/类型**变更时成立，**通道重命名不会**触发任何编译错误。建议在 contracts 导出字面量联合类型（如 `IpcChannelName`）并让 preload/router 签名约束，或修订该验收表述。
- **O-02 R-01 复现**：`guard.ts` 第 13 行仅做 `url.startsWith(prefix)`。反例证明 `file:///tmp/app/dist/renderer/index.html.bak` 与 `.../index.html/../../evil.html` 均返回 `true`。真实可利用性受"攻击者需能在 dist 目录落文件"限制，属**低危**；建议改为解析 `URL` 后比较 `protocol/file pathname` 精确相等（允许 query/hash 差异）。
- **O-03**：`g1` 中 `packages/contracts/test/contracts.test.ts` 被判重执行两次（8 用例 ×2），属冗余执行，建议去重。
- **O-04**：`test:security` 只做静态源码扫描，不具备行为验证能力；建议更名为 `test:security-static`，并新增行为安全测试集（与 B-05 合并）。
- **O-05**：`tsconfig.node.json` 的 `include` 不含 `apps/desktop/src/security/**` 与 `apps/desktop/src/e2e/**`，这两处的类型错误不会让 G0 失败（`skipLibCheck:true` 亦见 R-05）。建议纳入。

---

## 11. 复现方式

```bash
# 1) 隔离
git worktree add --detach /tmp/m0-accept 857dc07

# 2) 依赖（pnpm 未全局安装时）
corepack pnpm install --frozen-lockfile
corepack enable --install-directory /tmp/m0-shim pnpm   # 供 turbo 找到真实 pnpm
PATH=/tmp/m0-shim:$PATH pnpm g0
PATH=/tmp/m0-shim:$PATH pnpm g1
PATH=/tmp/m0-shim:$PATH pnpm test:coverage
PATH=/tmp/m0-shim:$PATH pnpm test:e2e
PATH=/tmp/m0-shim:$PATH pnpm build

# 3) 验收反例（自动复制到 <repo>/.accept/，不改实现代码）
bash docs/acceptance/M0-scaffold/2026-11-03-857dc07/cases/run.sh /tmp/m0-accept

# 4) 阈值生效性反证（应失败）
cd /tmp/m0-accept && pnpm exec vitest run --config vitest.config.ts \
  --coverage --coverage.thresholds.lines=95
```

---

## 12. 归档

- 本结论：`docs/acceptance/M0-scaffold/2026-11-03-857dc07/verdict.md`
- 验收用例：`docs/acceptance/M0-scaffold/2026-11-03-857dc07/cases/`（3 个用例文件 + 配置 + `run.sh`）
- 复跑日志：`docs/acceptance/M0-scaffold/2026-11-03-857dc07/cases/logs/`（01-install～08-threshold-proof）
- 未提交、未推送、未合并；未修改 `apps/**`、`packages/**` 与实现方证据
