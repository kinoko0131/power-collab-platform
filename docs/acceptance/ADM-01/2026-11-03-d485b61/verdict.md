# ADM-01 第二轮验收（Web 管理后台）

- 验收对象：`feat/admin-console` @ `d485b61`（merge commit `084f104`，父 = `f3f28c3` + `5b34744`）
- 上一轮：`docs/acceptance/ADM-01/2026-11-03-f3f28c3/verdict.md`（B-01~B-08、I-01~I-05）
- 验收方式：独立工作树 `/tmp/adm-accept-r2`（`git worktree add --detach /tmp/adm-accept-r2 d485b61`），自写对抗探针 12 例，自算覆盖率
- 验收人：独立验收方（非实现方）
- 日期：2026-11-03

---

## 1. 结论

**PENDING-FIX**

功能面（审计链、鉴权、审批）三项必验**全部真实通过**，第一轮 6 类阻塞中的 B-01/B-02/B-03/B-04/B-05/B-06 **已修复并可复现证实**。但存在 3 条新的实质阻塞：

| 编号 | 阻塞 | 归属 | 一句话 |
|---|---|---|---|
| **N-01** | 管理端覆盖率 69.92%，纳入根分母后全局由 94.23% 跌到 79.95% | 实现方 | 属"管理端测试不足"，不是分母口径问题；纳入前必须补到 ≥90% |
| **N-02** | 生产构建默认走 Mock 数据层（`resolveApiConfig` 默认 `'mock'`，无 `DEV` 门） | 实现方 | 未显式设 `VITE_ADMIN_API_MODE=http` 时，生产包展示"Mock 数据"标签并可写内存数据 |
| **N-03** | 截图 `01-login.png` 与 `02-unauth-redirect.png` 字节级完全相同（sha256 `c00976…`） | 实现方 | 一张图冒充两份证据，无法证明 8 条路由逐条跳转 |
| **N-04** | 分支基线停在 `5b34744`，main 已到 `b1c6d42`（落后 2 提交） | 集成方 | 试合并无冲突，但合并前需同步并重跑，否则 diff 出现 main 反向变更 |

**未通过的只有"证据充分性"和"门禁占位"，不是功能伪造。** 第一轮判定"审计链是假的"这一最严重指控，本轮已确认修复且不可绕过。

---

## 2. 必验 1：审计链是真的 —— 通过

实现 `apps/admin-console/src/api/auditChain.ts`：`hash = sha256(prevHash + canonical(record))`，`Web Crypto` 真哈希，`canonical` 覆盖 `eventId/at/action/result/detail/actor{id,name,role}/target{type,id,label}`；`buildAuditChain` 对每条强制重算（fixture 不预置 `hash`）；`verifyAuditChain` 逐条校验 `prevHash` 链与重算 `hash`，返回 `{valid, brokenAt, checked}`。

自写探针 `/tmp/adm-accept-r2/test/security/zz-adm-acceptance.probe.test.ts`（12 例全过，`PROBE2_EXIT=0`）：

| 篡改动作 | 断言 | 实测 |
|---|---|---|
| 正常链 | `valid:true` `brokenAt:null` `checked:4` | 通过 |
| 改 `detail`（第 2 条 E2） | `valid:false` `brokenAt:'E2'` | 通过 |
| 改 `actor.name`（第 3 条 E3） | `valid:false` `brokenAt:'E3'` | 通过 |
| 改 `at`（第 2 条 E2） | `valid:false` `brokenAt:'E2'` | 通过 |
| 删中间条（删 E2） | `valid:false` `brokenAt:'E3'`（后一条 `prevHash` 不匹配） | 通过 |
| `listAudit` 每次重算 | `tamperAuditForDemo()` 前 `true`、后 `false` 且 `chainBrokenAt` 非空 | 通过 |

代码核查：`chainValid` 来自 `await verifyAuditChain(this.auditAscending)`（`mockApi.ts:305`），无硬编码、每请求基于完整正序链重算。**B-03 已闭环。**

---

## 3. 必验 2：鉴权 —— 通过（登录维度），数据层另有风险（见 N-02）

- `PROTECTED_ROUTES` 8 条；未认证逐条 `guardRoute(route,false)` → `allowed:false / redirectTo:'/login' / audit:true`（8/8）。
- 有会话 → 全部放行且 `audit:false`。
- 逐条调用 `logAuthEvent({route})` 后：审计 **+8**、`auth.guard` + `deny` 逐路由各 ≥1 条、`chainValid:true`、`chainBrokenAt:null`。
- `App.tsx` 真实接线（约 L280）：`void api.logAuthEvent({route})` + `window.location.hash = '#/login'`，且 `loggedRouteRef` 去重防重复刷审计。
- 生产产物 `apps/admin-console/dist`（`npx vite build` exit 0，`index-BnARKslt.js` 253.74 kB）：

| 敏感串 | 命中 |
|---|---|
| `sessionStorage` | **0**（含 `.js.map` 亦 0） |
| `VITE_ADMIN_MOCK_AUTH` | **0** |
| `MOCK_AUTH_ENABLED` / `isMockAuthEnabled` | **0** |
| `tamperAuditForDemo` | **1**（仅类定义，**调用点 0**，Mock 篡改分支已被 Rollup 消除） |
| `Mock 登录` | 1，但上下文为提示文案"生产构建不提供 Mock 登录；会话由 OIDC 回调写入 HttpOnly Cookie…"，**非按钮** |
| `演练：篡改一条` | 字符串残留，运行时 `demoEnabled=false`（`import.meta.env.DEV` 折叠）不渲染 |

结论：**"Mock 登录"确实只在 `DEV && flag`**（`MOCK_AUTH_ENABLED = import.meta.env.DEV && VITE_ADMIN_MOCK_AUTH==='1'`）。但 `Mock 数据` **不受此门约束**，详见 N-02。

---

## 4. 必验 3：审批 —— 通过

服务端 `decideEntitlement`（`mockApi.ts`，非仅 UI）：

| 场景 | 实测 |
|---|---|
| 理由 `"  急  "`（`trim().length<5`） | `MockApiError` `httpStatus:400` `code:'REASON_REQUIRED'`；`listGrants` / `listAudit` / `request.status` **三态零变化** |
| 允许（正常请求） | 返回 `grantId` 匹配 `/^GRT-/`、`scope.orgId` 非空、`scope.deptIds≥1`、`expiresAt` 非空；`grants+1`、`audit+1`、`chainValid:true` |
| `REQ-2026-1103-006`（`simulateFirstFailure`） | `httpStatus:503`；申请状态 / 生效对象 / 审计 **三态零变化**（异常前无任何写操作） |
| 自审 `REQ-...-005`（申请人=U001） | `403 APPROVAL_SELF_DENIED`（截图 04 亦可见"申请人 = 审批人时服务端返回 403"） |

截图 `04-entitlement-grant.png` 与探针一致：Toast "已生成生效许可 **GRT-0002**；范围 **org-huayuan / D-0201**；到期 **2027-05-02 07:02**；审计已记录"；已生效许可表一行。**B-04/B-05 已闭环。**

---

## 5. 必验 4：SC-4 配置纪律 —— 通过

| 项 | 实测 |
|---|---|
| 私建 `apps/admin-console/vitest.config.ts` | 不存在（`ls` 无） |
| 私建 `apps/admin-console/eslint.config.js` | 不存在 |
| 是否被 gitignore 隐藏 | `git check-ignore -v …` **exit 1**（未被忽略），系真删除 |
| `tsconfig.json` | `extends ../../tsconfig.base.json`，仅补 `lib/jsx/skipLibCheck/types`，**无 `paths` 复制** |
| 根 ESLint 的 5 处 `../../` 报错 | `grep -rn "from '../../" apps/admin-console/src` 无命中；`npx eslint .` **exit 0**（B-01 闭环） |
| admin 用例数（临时 overlay，`*.test.ts*`） | **6 文件 / 52 例全过**（与自报一致） |

**但**：`apps/admin-console/package.json` 的 `test` 指向 `../../vitest.config.ts`，直接执行得 `exit 1 "No test files found"` —— 因根 `include` 尚未纳入 admin。这不是造假，已写入 `contract-requests.md §1`，属**集成方必做**。

---

## 6. 必验 5：根门禁（`g0` 组成逐项）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npx prettier --check .` | 0 | All matched files use Prettier code style |
| `npx eslint .` | 0 | 无输出（无报错） |
| `npx tsc -p tsconfig.node.json --noEmit` | 0 | 探针移出后干净（探针在场时因其 import admin 源码才报错） |
| `npx tsc -p tsconfig.renderer.json --noEmit` | 0 | — |
| `node scripts/gates/no-skip.mjs` | 0 | 扫描 216 文件，命中 0 |
| `node scripts/gates/secrets.mjs` | 0 | 扫描 227 文件，命中 0，豁免 0 |
| `node scripts/gates/tests-lock.mjs --verify` | **1** | `locked=23 checked=54 drift=34`（6 admin 新增 + 28 main 既有） |
| `npx vitest run --config vitest.config.ts`（g1） | 0 | **29 文件 / 307 例**，`apps/admin-console` 命中 **0** |
| `npx vitest run --config vitest.config.ts --coverage` | 0 | 94.23 / 85.53 / 94.28，3471 行，**admin 0 文件** |
| `node scripts/gates/coverage-core.mjs` | 0 | `{"ok":true}`，5 个核心文件全 pass |
| `node scripts/gates/scope.mjs --claim reports/admin-console/claim.json --diff 5b34744..HEAD` | 0 | **变更 57 / 范围内 57 / 越界 0** |

→ **`g0` 唯一红 = tests-lock，与自报完全一致。** 第一轮 B-01（根 ESLint 红）已修复。

---

## 7. 必验 6：覆盖率阻塞判定（重点）

### 7.1 实测口径（净，探针已移出）

| 口径 | 行 | 分支 | 函数 | 行数 |
|---|---|---|---|---|
| 根（不含 admin） | 94.23% | 85.53% | 94.28% | 3471 |
| 临时 overlay（含 admin，`thresholds:{}`） | **79.95%** | 79.31% | 72.89% | **8408** |
| 仅 admin（`coverage-summary.json` 汇总） | **69.92%**（3452/4937） | 67.15%（278/414） | 49.04%（77/157） | 4937 |

> 与自报 80.25% 相差 0.30pp，可解释为 overlay include 细节差异（如是否含 `main.tsx`）。**关键纠正**：自报"Functions 70.02%"是**全局函数覆盖**，不是 admin 行覆盖；admin 真实行覆盖为 **69.92%**。

### 7.2 判定：**管理端测试不足**，不是分母口径问题

- 分母口径本身没错：admin 是被漏掉的真实产品代码，不是"为凑分母塞进去的无关文件"；根配置未 include 是**上一轮 I-03 的遗留缺口**，不是本轮引入。
- 一旦按 `contract-requests.md §1` 把 `apps/admin-console/src/**/*.{ts,tsx}` 加入 `coverage.include`，全局必然从 94.23% 跌到 79.95%，**直接击穿根阈值 90**。
- 因此 **"纳入前是否必须补到 ≥90%"的答案是：必须。** 否则等于把门禁红转嫁给集成方，且历史上已有"用 exclude 绕过分母"的先例（第一轮已明确禁止）。

### 7.3 缺口测算（可执行）

- 目标 A（严格，推荐）：admin ≥90% → 需覆盖 `ceil(4937×0.9)=4444` 行，现 3452 → **补 992 行**。
- 目标 B（最低，仅保全局过线）：全局 ≥90% → 需 7568 行，基线贡献约 3271 → admin 需 4297 行 = **87.04%** → 补 845 行。**无余量，不建议。**
- 结论：按**目标 A（admin ≥90%，补 992 行）**作为下一轮前置条件。

### 7.4 低覆盖文件 Top 5（按未覆盖行数排序）

| # | 文件 | 行覆盖 | 未覆盖/总行 | 需补（按 90% 目标） |
|---|---|---|---|---|
| 1 | `src/pages/EntitlementsPage.tsx` | **0%** | 415/415 | 374 |
| 2 | `src/App.tsx` | **0%** | 253/253 | 228 |
| 3 | `src/api/http/httpApi.ts` | 12.50% | 112/128 | 99 |
| 4 | `src/pages/AuditPage.tsx` | 69.51% | 107/351 | 46 |
| 5 | `src/pages/MembersPage.tsx` | 69.09% | 106/343 | 30 |

> Top5 合计补齐 **777 行**；剩余缺口由 `PackageMarketPage 94`、`TemplatesPage 78`、`LoginPage 77`、`components/States.tsx 31+`、`hooks/useAsync 31`、`lib/download 12` 等填满。

### 7.5 补测工作量估算（实现方下一轮）

- `EntitlementsPage`：列表/筛选/审批弹窗/400/403/503/成功 Toast/生效表 → **8~10 例**
- `App.tsx`：壳层/路由分发/守卫 effect/侧栏/退出 → **6~8 例**
- `httpApi.ts`：8 个端点 ×（2xx/4xx/网络异常）+ `request` 封装 → **8~12 例**
- `AuditPage` 剩余分支（导出二次确认/权限拒/分页） → **5~6 例**
- `MembersPage` 剩余分支 → **5~6 例**
- 合计 **约 32~42 例** 可覆盖 992 行缺口。

---

## 8. 必验 7：越界与纪律 —— 通过（含基线偏差说明）

| 检查 | 实测 |
|---|---|
| `git diff --name-only 5b34744..HEAD \| wc -l` | **57**（与 claim 覆盖数一致） |
| 非 `apps/admin-console/**` + `reports/**` 的变更 | **仅 `pnpm-lock.yaml`**（claim `write` 显式包含） |
| `git diff --stat 5b34744..HEAD -- pnpm-lock.yaml` | **+418 / -0**（与 claim/report "418 行、0 删除"逐字一致，B-08 已闭环） |
| `tests.lock.json` | **0 行差异**（未自签） |
| 根 `vitest.config.ts` / `eslint.config.js` / 根 `tsconfig*` | **未改** |
| 桌面端 / `packages/contracts` / `preload` | **未改** |
| **基线偏差（N-04）** | `git merge-base b1c6d42 d485b61 = 5b34744`；`5b34744..b1c6d42 = 2` 提交（`61eefcb` contracts STREAM-MALFORMED 不可重试 + `b1c6d42` #9 合并，另含 spec/14、spec/17） |

- 用户口径写"已合入 main `b1c6d42`"**不准确**；实现方自己的 `contract-requests.md` 写的是 **`5b34744`**（准确）。
- 试合并检测：`git merge-tree --write-tree d485b61 b1c6d42` → **exit 0，无冲突**。
- 影响：`b1c6d42..d485b61` 的反向 diff 会显示 `packages/contracts/src/errors.ts`、`contracts.test.ts`、两份 spec 被"删除"，属基线落后假阳性。**合并 PR 前须同步到 `b1c6d42` 并重跑 g0/g1/coverage。**

---

## 9. 必验 8：截图 —— 3 真 1 重复

| 文件 | 尺寸 | sha256 | 内容 | 判定 |
|---|---|---|---|---|
| `01-login.png` | 2160×1650, 92039 B | `c00976…` | 登录页；"登录后将返回 **/audit**"；DEV 下显示"钉钉扫码登录（Mock）" | 真实 |
| `02-unauth-redirect.png` | 2160×1650, **92039 B** | **`c00976…`（与 01 完全相同）** | 同 01 | **重复，无效证据（N-03）** |
| `03-audit-tamper.png` | 2160×2331, 845168 B | `27ddfb…` | 审计页；右上红字"**哈希链断裂 @ AUD-20261002-0009**"；按钮"演练：篡改一条（仅 Mock 开发）"；表格含 **"未认证访问 · 未认证访问拦截 · /audit · route · 拒绝"** | 真实，与探针结论一致 |
| `04-entitlement-grant.png` | 2160×1650, 410710 B | `8ee047…` | Toast "已生成生效许可 **GRT-0002**；范围 **org-huayuan / D-0201**；到期 **2027-05-02 07:02**"；自审 403 提示 | 真实 |

`01` 与 `02` 字节级相同（MD5 `7800b259…` 亦相同），只能证明"从 `/audit` 跳登录页"一条；**不足以证明 8 条路由逐条拦截**。需补：至少 3 条不同路由（含 `/workbench`、`/entitlements`、`/matrix`）各自的跳转前后对比截图，或一段带时间戳的连续录像/多帧截图。

---

## 10. 阻塞项与集成项

### 10.1 实现方（下一轮前置，必须修）

| 编号 | 项 | 可复现判据 |
|---|---|---|
| **N-01** | 管理端补测至 **≥90% 行覆盖**（补 ≥992 行，约 32~42 例；Top5 见 §7.4） | 临时 overlay 含 admin 后 `coverage-summary` 中 admin lines ≥90，且全局 lines ≥90 |
| **N-02** | 生产构建禁止默认 Mock：`resolveApiConfig` 在 `DEV===false` 时默认 `http`，或未配置 `VITE_ADMIN_API_MODE` 时 fail-fast；生产不得渲染 `Mock 数据` 标签 | `npx vite build` 产物 grep `Mock 数据` = 0；`import.meta.env.PROD` 下 `mode` 不为 `mock` |
| **N-03** | 补未认证跳转证据（≥3 条不同路由，文件互不相同） | 4 张截图 sha256 两两不同，且 02 类截图显示不同 `targetId` |

（B-07 要求的"登录+审批"截图已补，仅"未认证跳转"这条证据不充分。）

### 10.2 集成方（共享文件，未经批准不得由实现方改动）

1. **根 `vitest.config.ts`**：`test.include` 增加 `apps/admin-console/src/**/*.test.{ts,tsx}`；`coverage.include` 增加 `apps/admin-console/src/**/*.{ts,tsx}`。注意默认 `environment: node`，DOM 用例靠文件头 `// @vitest-environment jsdom`。
2. **覆盖率阈值复核**：纳入 admin 后全局必须仍 ≥90；若实现方只补到 87%，门禁会红 —— 故 N-01 是前置。
3. **`/admin/*` 契约定稿**：8 个接口无逐字段契约（`request<T>` 无 schema 校验），第一轮 I-04 未闭环；需在 `packages/contracts` 定稿并加契约测试（含 `admin.export`、`auth.guard`、`entitlement.decision` 三个审计动作名）。
4. **`pnpm-lock.yaml` importer 并入**：本分支 +418/-0，需在总锁 PR 中复核并统一冻结。
5. **`tests.lock.json` 统一重签**：drift 34（6 admin + 28 main 既有），实现方未自签，须由集成方一次性重签。
6. **基线同步（N-04）**：合并前把分支同步到 `b1c6d42`（含 `61eefcb` contracts 语义变更）并重跑 g0/g1/coverage/scope。
7. **`apps/admin-console` 的 `test` 脚本**：根 include 纳入前恒 `exit 1 "No test files found"`；集成后自然转绿，CI 勿在此之前把 workspace 全量 `test` 设为必需。

### 10.3 合入建议

- **管理端功能代码可合入**（审计链、鉴权、审批三项均已实证，无伪造）。
- **但纳入根 `g1` / `coverage` 前必须先补测到 90%**（N-01）；在此之前根门禁不得不含 admin，否则覆盖率数据失真。
- **N-02（生产默认 Mock）建议与本轮一并修复**：它不影响验收测试，但影响"生产可用性"这一最基本的交付承诺。

---

## 11. 与实现方自报的差异对照

| 自报 | 实测 | 判定 |
|---|---|---|
| 合 main 无冲突，已合入 `b1c6d42` | merge 父 = `5b34744`；`b1c6d42` 非祖先（落后 2 提交）；试合并无冲突 | **口径偏差**（实现方文档写 5b34744 是对的） |
| 锁 23 条 0 差异，drift 34 = 28 + 6 | `locked=23 checked=54 drift=34`，6 条 admin 全列，`tests.lock.json` 0 差异 | 属实 |
| 根 `g0` 唯一失败 tests-lock | prettier/eslint/tsc×2/no-skip/secrets 全 0，仅 tests-lock 1 | 属实 |
| 根 `g1` 29 文件/307 例不含 admin | 29/307，admin 命中 0 | 属实 |
| 覆盖率分母不含 admin，临时 overlay 80.25/79.43/70.02 | 净口径 **79.95/79.31/72.89**；admin 自身 **69.92%** | **部分偏差**：0.30pp 口径差 + "70.02" 被误当 admin |
| admin 6 文件/52 例 | 6/52 全过 | 属实 |
| 审计链真校验 | 四类篡改全部检出，`brokenAt` 正确，无硬编码 | 属实（B-03 闭环） |
| 8 路由未认证跳登录并写审计 | 8/8 deny + 留痕后链 valid | 属实 |
| 生产构建无 `sessionStorage`/Mock 开关 | `sessionStorage` 0、`VITE_ADMIN_MOCK_AUTH` 0、`MOCK_AUTH_ENABLED` 0、tamper 调用点 0 | 属实（但 N-02 数据层默认 mock 未自报） |
| 审批 `"  急  "`→400、允许→`GRT-*`、503 不改状态 | 三者逐一复现，三态零变化 | 属实（B-04/B-05 闭环） |
| 删除私建配置、`tsconfig` 不复制 paths、fixture 迁址 | 全部属实，`check-ignore` exit 1 | 属实（B-01/B-02 闭环） |
| lock `+418/-0` | `+418/-0` | 属实（B-08 闭环） |

---

## 12. 下一轮验收范围（最小集）

1. overlay 含 admin 后：admin lines ≥90 且全局 lines ≥90（`coverage-summary.json` 取证）。
2. 生产构建：`grep "Mock 数据"` = 0；`mode` 在 PROD 下不为 `mock`；`tamperAuditForDemo` 调用点 0。
3. 截图 sha256 两两不同，且覆盖 ≥3 条不同路由的未认证跳转。
4. 分支已同步 `b1c6d42`，`git diff --name-only 5b34744..HEAD` 仍仅 admin/reports/lock，`merge-tree` 无冲突。
5. 复核：审计链 4 类篡改 + 审批三态（本轮已证，只需回归，不需重写探针）。

---

*验收人：独立验收方 · 2026-11-03 · 工作树 `/tmp/adm-accept-r2`*
