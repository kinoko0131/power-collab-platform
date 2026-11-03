# ADM-01 管理后台（Web 管理端）P0 独立验收结论

> 验收方：独立验收代理（非实现方）｜日期：2026-11-03
> 被验对象：`origin/feat/admin-console` @ `f3f28c3`
> 依据：`docs/spec/45` v1.1（§1.5 P0/P1 边界、§2.3 7×14 权限矩阵、§7.3/§7.4、§9）、`docs/spec/20`、`docs/spec/21`、`docs/spec/35`（SC-4/MG-5）
> 方式：隔离工作树 `/tmp/adm-accept`（`git worktree add --detach origin/feat/admin-console`），未改实现代码、未提交、未合并、未推送

---

## 0. 结论（先行）

**PENDING-FIX —— 不予合入。**

P0 的"只读部分"完成度较高（成员/角色、插件、Skills、模板、矩阵均无写按钮，98 格矩阵与 spec 逐格一致，截图真实），但三条 P0 硬要求未达标，且根门禁本身是红的：

1. **`pnpm g0` 实测 exit 1**（根 ESLint 5 个 `no-restricted-imports` 错误），实现方"lint 0"只在应用内私有 eslint 配置下成立；
2. **28 例测试对根门禁不可见**：根 `vitest.config.ts` 的 `include` 不含 `apps/admin-console`，`pnpm g1` 实测 12 文件/97 例、其中 admin-console 计 **0**；覆盖率分母同样不包含管理端（0 处），且私建了 `apps/admin-console/vitest.config.ts`（SC-4 明令禁止）；
3. **审计哈希链是假的**：`MockAdminApi.listAudit()` 硬编码 `chainValid: true`，全仓无任何链校验函数；哈希输入只覆盖 `eventId/at/action/result`，不含 `detail/actor/target`。篡改探针实测：改中间一条 `detail` 后 `chainValid` 仍为 `true`（2 例探针通过=缺陷复现）。故 AC-45-13/AC-45-34「链校验通过」不成立。

另外，P0 的"钉钉登录 ≤5 秒"仅为 Mock 按钮 + `sessionStorage` 标记（未接 `services/identity`），且分支落后 `origin/main` **25 个提交**、`pnpm-lock.yaml` 与 main 不一致（MG-5 违反），锁文件与源码同处一个提交（SC-6 违反）。

**一句话**：只读治理视图达标，P0 的"登录 / 审计可信 / 门禁可见"三项不达标，故 PENDING-FIX；修完并 rebase 后应可 GREEN，P1 写能力留后续里程碑。

---

## 1. 阻塞项（按责任方拆分）

### 1.1 实现方修（本分支内可闭环）

| ID | 阻塞项 | 证据 | 复审判据 |
|---|---|---|---|
| B-01 | 根 `g0` 红：`apps/admin-console` 5 处 `../../` 导入触发根 ESLint `no-restricted-imports`（4 个 fixture + `vitest.config.ts`） | `pnpm g0` exit 1 | 根 `eslint .` exit 0 |
| B-02 | 私建配置（SC-4）：`apps/admin-console/vitest.config.ts`、`tsconfig.json` 内硬编码 `paths` 别名、`eslint.config.js` 局部放宽 | `git diff` 出现重复配置文件名 | 三者删除或降级为申请单，根配置统一收敛 |
| B-03 | 审计链无真校验：`chainValid` 硬编码；哈希不覆盖 `detail/actor/target`；`pseudoHash` 非密码学哈希 | 篡改探针 2/2 复现 | 用 Web Crypto SHA-256 重算并逐条 `prevHash→hash` 校验；篡改中间条 → `chainValid=false` 且有失败用例 |
| B-04 | 必填理由仅前端：`MockAdminApi.decideEntitlement` 不校验 `reason`，空理由直调 API 可通过；无理由校验用例 | 代码审阅 + 测试清单 | 服务端/适配器层强制 ≥5 字并返回错误码；补用例 |
| B-05 | 「生效」未落地：审批仅把 `request.status` 改写，未写入任何许可实例，看不到"申请→审批→生效"的生效对象 | `mockApi.ts` L151-184 | 审批后产生可查询的 `entitlement` 生效记录，并进入审计 |
| B-06 | 导出动作名与规范不符：实现写 `audit.export`，spec §7.3 要求 `admin.export` | 代码 + 截图 | 统一为规范动作名（或先改 spec 再对齐） |
| B-07 | 截图证据缺口：5 张截图无「登录」「许可审批」两页，恰是 P0 四项中最关键的两项 | `git ls-tree` 5 个文件 | 补登录与审批（含确认弹窗/503 回滚）截图 |
| B-08 | 文档数字失真：`contract-requests.md` 称 lock 仅 `+44` 行，实测相对基 `+414`、相对 main `756` 行 diff | `git diff` | 更正为实测值 |

> 说明：B-01/B-02 的"根配置纳入 `apps/admin-console`"本身是共享文件变更，须走 `spec/35` §5 申请；实现方"只在应用内私建配置"的做法正是 SC-4 禁止项。正确路径是提申请 + 集成方落地，实现方删除本地替代。

### 1.2 集成方修（分支外）

| ID | 阻塞项 | 证据 | 复审判据 |
|---|---|---|---|
| I-01 | 分支基线落后：merge-base `fd61e12`，落后 `origin/main`（`a81f748`）**25 个提交**（MG-5） | `git rev-list --count fd61e12..origin/main` = 25 | 分支 rebase 到最新 main |
| I-02 | `pnpm-lock.yaml` 与 main 不一致（diff 756 行）且与 `src/**` 同提交（SC-6） | `git diff main...HEAD -- pnpm-lock.yaml` | lock 单独 PR 先合，业务分支 rebase |
| I-03 | 根 `vitest.config.ts` 的 `include` 与 `coverage.include` 未纳入 `apps/admin-console` | `pnpm g1` 收集 0 个 admin 文件 | 集成方按申请单加 include；此后 `g1` 应出现 4 文件/28 例 |
| I-04 | `services/identity` 等后端目录为空，`/admin/*` 无实现；`/me`、审批、审计接口契约定稿缺失 | `ls services/*` 无源码 | 契约定稿 + 至少一条真实链路可演示（否则 P0 四条只能算 UI 演示） |
| I-05 | `gate:scope` 空跑：默认 claim 指向 `reports/M0-T04/...`，`changed=[]`，对本分支无约束力 | `node scripts/gates/scope.mjs` exit 0 / `changed 0` | 为 `admin-console` 建 claim，再跑越界检查 |

---

## 2. 八项必验逐项判定

### 2.1 基线（不符）

- `origin/feat/admin-console` = `f3f28c3`；`origin/main` = `a81f748`。
- merge-base = `fd61e12`；`merge-base --is-ancestor a81f748 branch` → exit **1**（不是基于 a81f748）。
- 落后提交数 = **25**（含 preload `setTrust/unwatch`、契约错误码、vitest 根配置并集、lock 基线还原等）。
- `git diff --stat origin/main...origin/feat/admin-console`：**55 文件 / +8847**，范围仅 `apps/admin-console/**`（49）、`pnpm-lock.yaml`、`reports/admin-console/**`（6）。**未改桌面端、契约、preload、根配置** —— 这一点合规。
- 但 `pnpm-lock.yaml` 属集成方共享文件，且与 `src/**` 同一提交 → SC-6 违反；相对 main 的 756 行 lock 差异意味着直接合并会丢掉 main 的依赖收敛 → I-02。

### 2.2 P0 边界（部分不达标）

逐条对照 `spec/45 §1.5`：

| P0 能力 | 判定 | 依据 |
|---|---|---|
| 登录进入后台（钉钉 OIDC ≤5s，无独立账号） | **不达标** | 登录页是装饰性二维码 + "钉钉扫码登录（Mock）"按钮；`LoginPage` 仅 `api.getSession()` + `sessionStorage['pc-admin-auth']='1'`；未接 OIDC，无 401 守卫 |
| 成员与角色**只读** | **达标** | 截图 `02-members.png` 仅「查看/刷新」；`pages.test.tsx` 断言无「启用账号/分配角色」；代码注释明确 P0 边界 |
| 许可审批（必填理由、二次确认、自审≠、生效 ≤5min） | **部分达标** | 真流程：`ConfirmDialog requireReason`（≥5 字）、`checkPermission` 自审 → `APPROVAL_SELF_DENIED`、mock 403、`simulateFirstFailure` 503 后 `runOptimistic` 原子回滚、审批写审计。缺：理由仅前端校验（B-04）、"生效"无落地对象（B-05）、后端缺失（I-04） |
| 审计查询与导出（水印/二次确认/导出留痕/链校验） | **部分达标** | 筛选、二次确认 + 必填用途、CSV 首行 `导出人ID|角色|时间|用途声明|traceId`（与 §7.3 五要素一致）、每 100 行水印、导出追加审计 —— 均实现；**链校验为假**（B-03）；导出留痕仅内存数组，无落库/落日志 |

结论：不是"用只读当借口"——许可审批确实写了真交互（允许/拒绝、理由、二次确认、自审阻断、503 回滚都有真实代码与用例），**但"审计可信"这条 P0 硬要求被伪链绕过**，加上登录是 Mock，P0 整体不能判达标。

### 2.3 权限矩阵（达标，且是本次最扎实的一项）

- 我不做抽样，**逐格核对了全部 98 格**：`permissions.ts` 的 `RAW_MATRIX` 14 行 × 7 列与 spec §2.3 表格**逐格一致**（含 `ADM-DEPT/rollout = —`、`ADM-AUD/report = C（全量导出）`、`ADM-USER/review = —`、`ADM-SUPER/rollout = F（吊销需双签）` 等边界格）。
- `permissions.test.ts` 10 例为真用例：98 格总数与唯一性、每角色 14 格、7 个关键格、`APPROVAL_SELF_DENIED`、`SCOPE_DENIED`（兼任部门越级）、`ROLE_ESCALATION_DENIED`、`C` 级 `CONFIRM_REQUIRED`、`leastPrivilegeRoles('member','write') = ['ADM-DEPT']`。
- 缺口：deny-overrides（§2.3 硬规则 1）与 `entitlementOk`/`notDeniedByPolicy`（§2.4 四因子）未实现——前端校验器只做 `roleOk + 两条范围规则`。这属于 P1 后端职责，不构成本期阻塞，但报告不应表述为"完整最小权限校验器"。

### 2.4 审计（不达标）

- **哈希链不是真链**：
  - `mockApi.listAudit()` 返回 `chainValid: true` 字面量，与数据无关；
  - 全仓 grep 无 `verifyChain` 类函数，页面的"哈希链校验通过"只是把该布尔值渲染出来；
  - 链哈希输入为 `prevHash|eventId|at|action|result`，**不含 `detail/actor/target`**；`pseudoHash` 是 32 位混合散列，注释自认"不冒充密码学哈希"。
- **篡改探针（临时文件，运行后已删除）2/2 通过（即缺陷复现）**：
  - 改 `audit[10].detail = 'TAMPERED'` 后 `chainValid` 仍 `true`；
  - 用文档化字段重算哈希与存储值相等，改 `detail` 后重算值不变。
  → AC-45-13「篡改 1 条必须校验失败/冻结导出/告警」不成立。
- **CSV 水印**：五要素齐全，每 100 行插入水印，`\uFEFF` BOM，`traceId` 进文件名 —— 达标。
- **导出留痕**：追加一条 `audit.export`（spec 要求 `admin.export`，命名不一致），仅内存态；刷新即失，无 DB/日志落点 —— 不满足"落库/落日志"（B-06/B-05 同源后端缺失）。

### 2.5 单阈值纪律（SC-4）（违规）

- **私建配置铁证**：
  - `apps/admin-console/vitest.config.ts` 存在（`mergeConfig(rootConfig)`，虽未加阈值，但 SC-4 判据是"`git diff` 无重复配置文件名"，直接命中"私建 `vitest.config`"）；
  - `apps/admin-console/tsconfig.json` 内硬编码 `paths: { "@powercollab/ui-kit/tokens/*": [...] }` → 命中"硬编码路径别名"；
  - `apps/admin-console/eslint.config.js` 局部关闭根规则 → 共享规则本地替代。
- **28 例对根门禁不可见（实测）**：
  - `pnpm g1` → **12 文件 / 97 例**，`grep -c admin-console = 0`；
  - `test:coverage` → 全局 92.97/82.73，日志中 admin-console 出现 **0** 次（分母未纳入）。
- 实现方"test 4 文件/28 例全过"属实（`apps/admin-console` 内 `pnpm test` exit 0，4 files/28 tests），但那是**应用私有配置下的自测**，不进根门禁，不等于 G1 通过。
- 其 `contract-requests.md` 第 2 条已正确识别该问题并申请根配置改动 —— 方向对，但"先私建再等合并"违反 SC-4，应改为申请单 + 集成方落地。

### 2.6 视觉与无障碍（基本达标）

- **主色**：`packages/ui-kit/src/tokens/theme-light.css` `--pn-color-brand: #2a5c96`，注释"白字 6.84:1"；页面 CSS 无裸色值，全部走 token。
- **焦点环**：`foundation.css` `--pn-focus-ring: 0 0 0 2px var(--pn-color-bg-canvas), 0 0 0 4px var(--pn-color-border-focus)`，全局 `:focus-visible` 应用 → 2px 画布 + 4px 主色，达标。
- **reduced-motion**：`main.tsx` 引入 `@powercollab/ui-kit/tokens/motion.css`，其中 `@media (prefers-reduced-motion: reduce)` 有全量降级；应用 CSS 动画使用 motion token。
- **截图真实性**：逐张打开 `01~05`，均为真实渲染（非拼图/占位），数据与 fixture 一致，无 P1 写按钮（只有「刷新/查看/导出 CSV/查询」）。`02-members` 仅「查看」，`05-audit` 显示"哈希链校验通过"但其来源是硬编码（见 2.4）。
- **缺口**：5 张截图缺登录页与许可审批页（B-07）；未做 axe 自动化扫描（报告已自认）。

### 2.7 数据真实性（不达标）

- **未认证可访问（Mock 模式）**：认证态是 `sessionStorage.getItem('pc-admin-auth') === '1'`；Mock 登录不校验任何身份，点击即得 `SESSION`（张启明 ADM-ORG/ADM-AUD）。手工写入该键亦可直达全部 P0 页面。HTTP 模式下靠 `/me` 401 兜底，但本仓无 `/me` 实现 → 当前形态只证明"演示可跑"，不证明"鉴权成立"。
- **`/admin/*` 未定稿字段**：全部集中在 `src/api/http/httpApi.ts`（端点、查询拼装、错误信封一处收口），`contract-requests.md` 已登记 8 个待定稿接口 —— 做法合规。
- **`as any`**：全 `src` grep **0 处**，未用 `as any` 掩盖；但 `request<T>` 直接 `(await response.json()) as T`，无运行时 schema 校验，属未防护的类型断言（非阻塞，记为风险）。

### 2.8 门禁与证据（不达标）

| 命令 | 退出码 | 关键数字 | 与自报对照 |
|---|---|---|---|
| `pnpm g0` | **1** | ESLint 5 errors（no-restricted-imports） | 自报未给 g0；实际红 |
| `gate:tests-lock --verify` | **1** | `locked=23 checked=35 drift=12` | 与自报一致；**未自签属实** |
| `pnpm g1` | 0 | 12 文件 / **97 例**，admin=0 | 28 例未进根门禁 |
| `pnpm test:coverage` | 0 | lines 92.97 / branches 82.73，admin=0 | 管理端无覆盖证据 |
| `gate:scope` | 0 | changed 0（claim 指向 M0-T04，空跑） | 对本分支无约束 |
| `gate:secrets` | 0 | 176 文件 / 0 命中 | 达标 |
| `pnpm typecheck`（根） | 0 | 不含 admin-console（0 命中） | 根 typecheck 未覆盖新应用 |
| `pnpm --filter admin typecheck` | 0 | 本地 `tsconfig.json` | 自报属实 |
| `pnpm --filter admin lint` | 0 | 本地 eslint 配置 | 自报属实，但根 lint 红 |
| `pnpm --filter admin build` | 0 | 65 modules；JS 248.28 kB / CSS 32.20 kB | 自报属实 |
| `pnpm --filter admin test` | 0 | 4 文件 / 28 例 | 自报属实 |
| 审计链篡改探针 | 0（2/2 通过 = 缺陷复现） | 改中间条后 `chainValid` 仍 true | — |

- `tests.lock.json`：与 `origin/main` **实体 diff 0 行**，均为 23 条 → **确未自签**，drift 12 明细 = 4 个本应用测试 + 8 条既有 `docs/acceptance/M0-scaffold/**/cases/*.test.ts`（`reason=new`），与自报完全一致。

---

## 3. 可复算证据（命令与退出码）

```bash
# 基线
git fetch origin
git rev-parse --short origin/feat/admin-console   # f3f28c3
git rev-parse --short origin/main                 # a81f748
git merge-base origin/main origin/feat/admin-console  # fd61e12
git merge-base --is-ancestor a81f748 origin/feat/admin-console; echo $?  # 1
git rev-list --count fd61e12..origin/main         # 25
git diff --stat origin/main...origin/feat/admin-console   # 55 files, +8847
git diff --name-only origin/main...origin/feat/admin-console | grep -vE '^(apps/admin-console/|reports/admin-console/|pnpm-lock.yaml$)'
# → 空（未碰桌面端/契约/preload/根配置）
git diff origin/main origin/feat/admin-console -- tests.lock.json | wc -l   # 0
git diff origin/main origin/feat/admin-console -- pnpm-lock.yaml | wc -l    # 756

# 隔离工作树
git worktree add --detach /tmp/adm-accept origin/feat/admin-console
corepack pnpm install --frozen-lockfile

# 门禁（在 /tmp/adm-accept）
corepack pnpm g0                    # exit 1（5 个 no-restricted-imports）
node scripts/gates/tests-lock.mjs --verify   # exit 1，locked=23 drift=12
corepack pnpm g1                    # exit 0，12 files / 97 tests，admin=0
corepack pnpm test:coverage         # exit 0，92.97 / 82.73，admin=0
node scripts/gates/scope.mjs        # exit 0，changed 0（空跑）
node scripts/gates/secrets.mjs      # exit 0，176 文件 0 命中
corepack pnpm typecheck             # exit 0（不含 admin-console）

# 应用内自证（在 apps/admin-console）
corepack pnpm typecheck             # 0
corepack pnpm lint                  # 0（本地 eslint.config.js）
corepack pnpm build                 # 0，65 modules
corepack pnpm test                  # 0，4 files / 28 tests
```

审计链篡改探针（临时 `src/__probe_chain.test.ts`，运行后已删除）：

```text
RUN v2.1.9 /tmp/adm-accept/apps/admin-console
✓ src/__probe_chain.test.ts (2 tests) 2ms
Test Files 1 passed (1)
Tests      2 passed (2)
```

两例断言的内容正是"篡改不被检出"（`chainValid` 仍 true、`detail` 不入哈希），探针通过 = 缺陷确认。

---

## 4. 复审放行判据（下一轮只需验这些）

1. `pnpm g0` exit 0（含根 ESLint 无 admin-console 报错）；`node scripts/gates/tests-lock.mjs --verify` 仍为预期的受控红（由验收方重签后转绿）。
2. `pnpm g1` 输出中出现 `apps/admin-console` 的 **4 文件 / 28 例**；`test:coverage` 分母包含 `apps/admin-console/src/**` 且给出真实数字；`apps/admin-console/vitest.config.ts`、本地 `paths`、本地 `eslint.config.js` 已删除。
3. 审计链：新增真实 `verifyChain`，篡改中间一条 → `chainValid=false` 且有失败用例；哈希覆盖 `eventId/at/actor/target/action/result/detail` 全字段。
4. 登录：非 Mock 路径可演示 OIDC 回调 → 会话 Cookie → 401 跳转；Mock 仅限显式演示开关，不得作为默认。
5. 许可审批：适配器层强制理由非空；审批后生成可查询的生效记录。
6. 分支 rebase 到最新 `main`；`git diff main...HEAD -- pnpm-lock.yaml` 为空；截图补齐登录与审批页。

## 5. 合入前风险（即使 PENDING-FIX 项全修）

- **后端空窗**：`services/*` 无实现，P0 四条本质仍是"前端 + Mock 契约"，真实鉴权/落库/生效均未证明 → 建议明确"本期为 UI 契约交付"，把端到端验收挂到后端里程碑。
- **契约未定稿**：8 个 `/admin/*` 接口无逐字段契约，`request<T>` 无 schema 校验，后续字段漂移不会被测试捕获。
- **P1 只读视图先于写能力上线**：矩阵/市场/模板页面在 P0 即暴露，需确认产品接受"有页面但不可操作"的观感风险。
- **SC-4/MG-5 是纪律项而非功能项**：本分支当前形态若被合入，会形成"私建配置 + lock 与 src 同提交 + 落后 25 提交"的坏先例，建议先走共享变更申请单再合。

---

## 6. 附：与实现方自报的差异对照

| 自报 | 实测 | 判定 |
|---|---|---|
| `typecheck` 0 | 本地 0 / **根 0 但不含本应用** | 属实但口径不完整 |
| `lint --max-warnings=0` 0 | 本地 0 / **根 `eslint .` 5 错** | 口径误导 |
| `build` 0 | 0 | 属实 |
| `test` 4 文件/28 例全过 | 0，4/28 | 属实 |
| 5 张截图 | 5 张真实，缺登录/审批 | 部分属实 |
| `tests.lock` 未自签，drift 12=8+4 | 一致（lock 与 main 零差异） | 属实 |
| lock 变更 `+44` 行 | 相对基 `+414`，相对 main 756 行 diff | 不实（B-08） |
| "哈希链校验通过" | 硬编码 `true`，篡改不被检出 | **不实**（B-03） |
