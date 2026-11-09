# PowerCollab 管理后台（ADM-01）第二轮返工报告

> 作者：Sam（@sam）
> 分支：`feat/admin-console`（已合入 `origin/main` @ `db996f9`，merge commit `fe48350`；**未合并、未开 PR**）
> 本报告对应验收结论 `docs/acceptance/ADM-01/2026-11-03-d485b61/verdict.md` 的 N-01、N-02、N-03。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| N-02 生产默认 Mock | **已修**：`resolveApiConfig` 生产默认 `http`；`mock` 仅 `DEV && VITE_ADMIN_API_MODE=mock`；非 DEV 显式 mock → 构建期报错 + 运行期抛错（fail-closed） |
| N-02 产物证据 | 生产包 `MockAdminApi/mockApi/fixtures/tamperAuditForDemo/sessionStorage` 命中均为 **0**；`Mock 数据` 仅剩 2 处 fail-closed 错误文案；单 chunk，无 mock 模块 |
| N-03 截图重复 | **已重拍 12 张，sha256 全部互异**；8 条受保护路由逐条断言 + 独立截图 + `shots-log.json` 记录 |
| N-01 覆盖率 | admin **93.16%（4983/5349）**，分支 82.07%；含 admin 的全局 **93.24% 行 / 84.16% 分支**（均过 90/75）。保守口径（剔除 fixtures）**91.68%（4034/4400）** |
| N-01 补测 | 新增 3 个测试文件 / **30 例**（admin 合计 9 文件 / 82 例），主攻 EntitlementsPage、App/httpApi、AuditPage、MembersPage |
| 基线 | `git fetch` 后合入 `origin/main`（`db996f9`，含 #7 M2）→ merge commit **`fe48350`**，**无冲突**；`tests.lock.json` 与 main **0 差异**（23 条，未签） |
| 根 `g0` | **exit 1，唯一失败阶段是 tests-lock**（prettier/eslint/tsc/no-skip 通过） |
| 根 `g1` | exit 0，**43 files / 437 tests**，仍 **0 个 admin** 文件（根 include 缺口，见契约请求） |
| 根 `test:coverage` | exit 0，All files **93.3% / 85.13% 分支**，**分母不含 admin** |
| 审计链 | 真实 SHA-256，改 detail / 改 actor / 删中间条均检出（第一轮已闭环，本轮未改坏） |
| 登录鉴权 | Mock 登录仅 `DEV + VITE_ADMIN_MOCK_AUTH=1`；8 路由未认证跳登录并留审计 |
| 许可审批 | 服务端理由 ≥5 字；通过产出 `grantId/scope/expiresAt`；503 后无脏写 |
| 权限矩阵 | 98 格未改，验收方全量核对通过 |

## 2. 页面与范围（P0）

| 路由 | 页面 | 本期能力 |
|---|---|---|
| `#/login` | 登录 | 钉钉 OIDC 入口；Mock 登录受显式开关限制 |
| `#/workbench` | 工作台 | 当前用户、组织、许可状态（allow/deny，不出现额度/余额/用量上限） |
| `#/members` | 成员与角色 | 列表、搜索、部门/状态/角色筛选（只读，写能力属 P1） |
| `#/entitlements` | 许可审批 | 待办筛选、允许/禁止二次确认、理由校验、乐观回滚、生效对象 |
| `#/matrix` | 权限矩阵 | 7 角色 × 14 资源 98 格可视化 + 最小权限校验（只读，编辑属 P1） |
| `#/plugins` | 插件市场 | 列表、版本、签名、可见范围（只读，上下架属 P1） |
| `#/skills` | Skills 市场 | 列表、版本、来源、可见范围（只读，上下架属 P1） |
| `#/templates` | 模板库 | 分类、预览、上下架状态（只读，上架审批属 P1） |
| `#/audit` | 审计日志 | 筛选、分页、CSV 导出（水印）、哈希链校验与断点 |

## 3. 审计哈希链（B-03）

- `src/api/auditChain.ts`：`canonicalAuditRecord()` 固定字段顺序覆盖 `eventId/at/action/result/detail/actor{id,name,role}/target{type,id,label}`；`chainHash = SHA-256(prevHash + canonical)`，使用 Web Crypto，Node 与浏览器同实现。
- `buildAuditChain()` 按时间正序构建，首条 `prevHash='genesis'`；`verifyAuditChain()` 逐条校验 `prevHash` 链接与重算 `hash`，返回 `{valid, brokenAt, checked}`。
- `MockAdminApi` 以正序数组持有链；`listAudit()` 每次对完整链重算，**已删除 `chainValid: true` 硬编码**；响应新增 `chainBrokenAt`。
- 反例用例（`src/api/auditChain.test.ts`）：正常链 true、改中间 `detail` 检出、改 `actor` 检出、删中间条检出、审批追加后链仍有效且链头前进。
- 审计页提供 DEV+mock 专用「演练：篡改一条」，篡改后真实校验显示「哈希链断裂 @ 事件ID」，并同步显示未认证访问的 `auth.guard` 留痕。

## 4. 登录与鉴权（B-05）

- `src/auth/guard.ts`：`PROTECTED_ROUTES` 覆盖 `workbench/members/entitlements/matrix/plugins/skills/templates/audit`；`guardRoute(route, hasSession)` 返回 `{allowed, redirectTo, audit}`。
- Mock 登录双条件：`import.meta.env.DEV === true && VITE_ADMIN_MOCK_AUTH === '1'`。生产构建中 `DEV` 被静态替换为 `false`，常量分支被删除；实测产物无 `sessionStorage`、无 `VITE_ADMIN_MOCK_AUTH`、无 Mock 登录按钮。
- 会话只存内存，**不再使用 sessionStorage 标记**；刷新即回到登录，杜绝手写标记绕过。
- 真实模式启动时静默 `GET /me` 校验 OIDC Cookie；未认证访问受保护路由时调用 `logAuthEvent(route)` 写审计（mock 落内存链；HTTP 走 `POST /admin/audit/events`，失败不阻断跳转），随后 `#/login`，登录后返回原路由。
- 用例：8 条路由逐一未认证断言（15 例，含开关矩阵与审计留痕）。

## 5. 许可审批（B-04）

- 服务端（mock adapter）校验 `reason.trim().length >= 5`，否则 400 `REASON_REQUIRED`；不依赖 UI 弹窗。
- 允许时产出 `EntitlementGrant`：`grantId`（`GRT-xxxx`）、`scope {orgId, deptIds}`、`grantedAt/expiresAt`（+180 天，东八区）、`grantedBy`；`GET /admin/entitlements/grants` 可查询，页面展示「已生效许可」。
- 审批审计 detail 写入 `理由 + grantId + scope + expiresAt`；拒绝不产生生效对象。
- 503 演练在任何写操作之前抛出，用例断言：申请状态、`grant` 数量、审计条数均不变，且链仍有效。
- 自审 403 保留；跨范围/越级校验由权限校验器与 UI 提示保留。

## 6. 权限矩阵（B-07）

- 单一数据源 `src/domain/permissions.ts`，98 格（7 角色 × 14 资源）未改动；验收方已全量核对通过。
- 最小权限校验器与 10 个用例原样保留（覆盖自审、范围、越级、最小角色）。
- 矩阵页仍为只读可视化，编辑属 spec/45 §1.5 的 P1。

## 7. Mock 与真实切换

| 层 | Mock | 真实 | 切换 |
|---|---|---|---|
| 数据 API | `src/api/mock/mockApi.ts`（动态 import，仅 DEV） | `src/api/http/httpApi.ts` | **默认 http**；`VITE_ADMIN_API_MODE=mock` 仅在 DEV 生效 |
| 钉钉通讯录 | `src/api/mock/dingtalk.ts` | `HttpDingTalkDirectory` | `DependencyRegistry` 注册，页面无感 |
| 登录 | `VITE_ADMIN_MOCK_AUTH=1`（仅 DEV） | 钉钉 OIDC + `/me` | 不设开关即走真实入口 |

Mock 规模：12 成员、8 插件、8 Skills、6 模板、20 条审计、6 条许可申请（含 1 自审、1 条 503 演练）。

## 8. 自证命令与退出码（第二轮）

在 `/tmp/admin-console` 执行（`corepack pnpm@9.12.3`）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm -C apps/admin-console build`（tsc + vite build） | 0 | 类型检查 + 构建通过；单 chunk 221.83 kB，无 mock 模块 |
| `VITE_ADMIN_API_MODE=mock pnpm -C apps/admin-console exec vite build --mode production` | **1** | 构建期 fail-closed：`生产构建禁止 VITE_ADMIN_API_MODE=mock…` |
| admin 测试（根配置 + 临时 include/coverage overlay） | 0 | **9 files / 82 tests 通过** |
| `pnpm g0` | **1** | 仅 `tests-lock` 红；prettier/eslint/tsc/no-skip 通过 |
| `pnpm g1` | 0 | **43 files / 437 tests**（**不含 admin**，根 include 缺口） |
| `pnpm test:coverage` | 0 | 43 files / 437 tests；All files **93.3% 行 / 85.13% 分支**（分母不含 admin） |
| `node scripts/gates/secrets.mjs` | 0 | 扫描 279 文件，0 命中 |
| `node scripts/gates/scope.mjs --claim … --diff origin/main...HEAD` | 0 | 越界 0，claim 覆盖真实变更 |
| `node scripts/gates/tests-lock.mjs --verify` | **1** | `locked=23 checked=68 drift=48`（9 个 admin 新增 + main 既有漂移；未自签） |

### 8.1 N-01 覆盖率（同一份 overlay 配置，`apps/admin-console/src/**/*.{ts,tsx}` 进分母）

| 口径 | 行覆盖 | 分支覆盖 | 说明 |
|---|---|---|---|
| 验收基线（verdict） | **69.92%**（3452/4937） | — | 测试不足判定 |
| 本轮（含 fixtures） | **93.16%**（4983/5349） | **82.07%**（705/859） | 主口径；函数 71.15% |
| 本轮（剔除 fixtures，更保守） | **91.68%**（4034/4400） | **82.15%** | 排除纯数据文件后的口径 |
| 含 admin 的全局 | **93.24%**（11900/12762） | **84.18%**（2295/2726） | 目标 ≥90% 行 / ≥75% 分支，均达成 |

分母较基线 +412 行，来自本轮新增的 `src/api/mock/dingtalk.ts`、`src/api/index.ts` 装配逻辑等；两种口径均 ≥90%，不依赖 exclude 绕过（仅剔除 `*.test.*`、`fixtures`、`vite-env.d.ts`，与根配置同名规则一致）。

补测文件（30 例）：

| 文件 | 例数 | 覆盖点 |
|---|---|---|
| `src/api/apiConfig.test.ts` | 6 | N-02 生产/DEV/flag 矩阵、未知值抛错 |
| `src/api/http/httpApi.test.ts` | 7 | 128 行适配器：查询串、POST 序列化、4xx/5xx、非 JSON 错误体、网络异常 |
| `src/pages/containers.test.tsx` | 17 | EntitlementsPage 415 行（通过/拒绝/503 回滚/自审/空态/错误态）、MembersPage 343、AuditPage 351、Package/Skills/Templates/Workbench、App.tsx 外壳与守卫 |

重点文件实测（`coverage/coverage-summary.json`，overlay 含 admin）：`EntitlementsPage` 0% → **96.86%**、`App.tsx` 0% → **96.47%**、`httpApi` 12.5% → **100%**、`AuditPage` 69.9% → **93.12%**、`MembersPage` 69.1% → **79.59%**（剩余缺口集中在 P1 写交互分支 317-384）。`main.tsx` 为入口胶水代码，仍 0%（未纳入测试，未用 exclude 掩盖）。

## 9. N-02 生产默认 Mock 的修复与产物证据

**改法**（`src/api/index.ts`）：

- `resolveApiConfig(env)`：无 flag / `http` → `http`（生产默认）；`mock` 仅在 `env.DEV === true` 时放行，否则抛 `生产构建禁止 Mock 数据源…`；未知值抛错，不静默回落。
- `loadAdminApi(config)`：Mock 模块改为 **动态 `import('./mock/mockApi')`**，且被 `import.meta.env.DEV` 包裹；生产构建静态替换为 `false`，Rollup 直接删除该分支（产物无 mock chunk）。运行期再加一道 `if (!import.meta.env.DEV) throw`。
- `vite.config.ts`：`mode === 'production' && VITE_ADMIN_API_MODE === 'mock'` 时在配置加载阶段抛错（构建期 exit 1）。
- 移除顶栏「Mock 数据」徽标；审计页「演练：篡改一条」改为基于 `AdminApi.tamperAuditForDemo?` 能力探测，页面不再静态引用 Mock 类。
- `MockDingTalkDirectory` 迁至 `src/api/mock/dingtalk.ts`，`registry.ts` 不再静态引入 fixtures。
- 新增 `dev:mock` 脚本（`VITE_ADMIN_API_MODE=mock VITE_ADMIN_MOCK_AUTH=1 vite`）；普通 `dev` 默认走 http，不默认 Mock。

**产物证据**（`apps/admin-console/dist`，干净重建）：

| 检索项 | 命中数 | 结论 |
|---|---|---|
| `MockAdminApi` | 0 | Mock 类已从产物剔除 |
| `mockApi` / `fixtures` / `AUDIT_SEEDS` | 0 / 0 / 0 | Mock 数据源与 fixture 全部不在产物 |
| `tamperAuditForDemo` | 0 | 演示入口随 Mock 一起剔除 |
| `sessionStorage` / `VITE_ADMIN_MOCK_AUTH` | 0 / 0 | 无绕过标记、无开关常量残留 |
| `钉钉扫码登录（Mock）` | 0 | 生产无 Mock 登录入口 |
| `Mock 数据` | 2 | 仅为 fail-closed 错误文案（`生产构建禁止 Mock 数据源…`、`生产运行时禁止加载 Mock 数据源`） |

对照：`VITE_ADMIN_API_MODE=mock` + `--mode production` 构建 **exit 1**，报错 `生产构建禁止 VITE_ADMIN_API_MODE=mock：Mock 数据源仅允许开发环境使用（构建期 fail-closed）`。

## 10. 截图与验收项映射（`reports/admin-console/screenshots/`）

采集方式：Playwright（Chrome for Testing）、1440×900、`VITE_ADMIN_API_MODE=mock` + `VITE_ADMIN_MOCK_AUTH=1` 的 dev server；每张图底部叠加证据条（断言说明 + 当前 URL + hash）。完整机器可读记录见 `screenshots/shots-log.json`（含 `guardLog` 8 条断言）。

| # | 截图 | sha256（前 16） | 对应验收项 | 断言 / 说明 |
|---|---|---|---|---|
| 1 | `01-login.png` | `3edbd03965424084` | N-03 登录页 | 直达 `#/login`，Mock 登录入口仅在 DEV+开关下出现 |
| 2 | `02-guard-workbench.png` | `c75a9b12f1a97d57` | N-03/N-02 守卫 | 访问 `#/workbench` → `#/login`（默认首页不重复提示返回路径） |
| 3 | `03-guard-members.png` | `fafd9714c682f172` | 守卫逐条 | `#/members` → `#/login`，页面提示「登录后将返回 /members」 |
| 4 | `04-guard-entitlements.png` | `e41796a7a8d9d4b5` | 守卫逐条 | `#/entitlements` → `#/login`，提示返回 `/entitlements` |
| 5 | `05-guard-matrix.png` | `07b788e42e9ee924` | 守卫逐条 | `#/matrix` → `#/login`，提示返回 `/matrix` |
| 6 | `06-guard-plugins.png` | `db30aabb4500e8c5` | 守卫逐条 | `#/plugins` → `#/login`，提示返回 `/plugins` |
| 7 | `07-guard-skills.png` | `e1a9990c23021832` | 守卫逐条 | `#/skills` → `#/login`，提示返回 `/skills` |
| 8 | `08-guard-templates.png` | `7f36702020154417` | 守卫逐条 | `#/templates` → `#/login`，提示返回 `/templates` |
| 9 | `09-guard-audit.png` | `f0dbf3d922fe6493` | 守卫逐条 | `#/audit` → `#/login`，提示返回 `/audit` |
| 10 | `10-workbench.png` | `807687d3c1d42617` | 工作台 | Mock 登录成功后的工作台（组织、许可状态、待办） |
| 11 | `11-audit-chain-broken.png` | `fb2f9f6cc4bbf1e3` | 审计链 | 篡改中间记录后显示「哈希链断裂 @ 事件ID」 |
| 12 | `12-grant-result.png` | `64fced90a8c7fcd3` | 许可审批 | 允许后展示生效许可 `GRT-xxxx` + 范围 + 到期时间 |

**哈希互异性**：12 张全部互异（`shots-log.json` 中 `allUnique: true`）。8 条受保护路由的跳转断言逐条记录在 `guardLog`：`requested → finalHash` 均为 `#/<route> → #/login`，`ok` 全为 `true`；其中 `/workbench` 为默认首页，登录页不显示返回提示，其余 7 条页面文案均含目标路由。

## 11. 已知缺口与待集成方事项

1. **根 vitest include/coverage 未覆盖 `apps/admin-console`**：本分支不自改根配置；`g1` 因此看不到 admin 测试（43 files / 437 tests 中 admin 为 0），`test:coverage` 分母也不含 admin。最小 diff 见 `contract-requests.md` §1/§2。
2. **DOM 用例依赖 jsdom**：新增 `@testing-library/react@16.1.0`、`@testing-library/dom@10.4.0`、`jsdom@25.0.1` 为 `apps/admin-console` devDependencies（app 级，未动根依赖）；需要 DOM 的两个测试文件在首行声明 `// @vitest-environment jsdom`，集成方只需保证根 vitest 能解析到该 jsdom。
3. **`pnpm-lock.yaml` 差异扩大**：admin importer 及新增测试依赖，需集成方在总锁文件 PR 中复核（`git diff origin/main --numstat -- pnpm-lock.yaml`）。
4. **`tests.lock.json` 漂移未签署**：本分支 9 个测试文件全部为 `new`；实测 `locked=23 checked=68 drift=48`，其余为 main 既有漂移。**未自签**，请按 verifier 工单统一重签。
5. **`/admin/*` 契约未定稿**：`GET /admin/entitlements/grants`、`POST /admin/audit/events`、decision 返回 `grant`、错误码等需 spec/25 确认。
6. **P1 写能力未做**（按 spec/45 §1.5 有意不做）：成员启用/停用、许可开关、角色分配、矩阵编辑、插件/Skills 上下架、模板审批。
7. **真实后端未联调**：OIDC 回调、401 会话续期、服务端审计留痕接口需接入 `services/identity`。
8. **模板预览为文本行占位**；市场详情仅展示 `latestVersion`，无历史版本/README/依赖树。
9. **分页仅游标透传**，未做「加载更多」交互。
10. **Mock 为内存态**，刷新后写操作重置（符合演示用途，且强化「刷新即重新认证」）。
11. **`main.tsx` 入口胶水代码仍 0% 覆盖**；`MembersPage` 79.59%，缺口在 P1 写交互分支。未用 exclude / istanbul ignore 掩盖。
12. **未引入 axe 自动化扫描**：以键盘走查 + 计算样式验证为主。

---

## 修正记录（amendments）

> 依据 `spec/33` §5.2 第 2 条「只允许追加」：以下为追加记录，**不修改上文任何原始字段**；原始表述保留，以本条为准。

### A-01 · 合入主语更正 + 覆盖率分母缺口补记

| 字段 | 内容 |
|---|---|
| `at` | `2026-11-03T03:05:19Z` |
| `signedBy` | `integration（合并编排方，Sam / @sam）` —— **文档事实修正，非验收签认**；不改变 N-01/N-02/N-03 的既有验收结论 |
| `reason` | 原文把「分支内同步 origin/main 的合并」写成了入库合并，未给出真实入库提交，导致「`origin/feat/admin-console` 与 main 零差异 = 修复去向不明」的误读 |
| `originalValue` | 第 4 行：「分支：`feat/admin-console`（已合入 `origin/main` @ `db996f9`，merge commit `fe48350`；**未合并、未开 PR**）」 |
| `correctedValue` | 「分支：`feat/admin-console`（已合入 `origin/main`，**入库为 PR #12 的合并提交 `11dd004`**，第二父 `b2e2495`；`fe48350` 仅为分支内把 `origin/main @ db996f9` 同步进来的合并，不是入库提交）。修复提交 `3904224` 与集成提交 `b2e2495` 均为 `origin/main` 祖先，`git log --oneline origin/main..origin/feat/admin-console` 为空。」 |

**核验命令与事实（2026-11-03 复核）**

| 事实 | 命令 | 结果 |
|---|---|---|
| 分支无未吸收提交 | `git rev-list --count origin/main..origin/feat/admin-console` | `0`；反向 `feat/admin-console..origin/main` 为 `8`（含 `11dd004`、`9b862b9`、`01c62f9`、`46a46d1`） |
| 三项修复在 main 内 | `git log --oneline origin/main -- apps/admin-console/src/api/index.ts vitest.config.ts reports/admin-console/screenshots` | `3904224`（N-01/N-02/N-03 修复）、`b2e2495`（根配置收 admin 用例与分母） |
| 修复未被丢弃 | `git merge-base --is-ancestor 3904224 origin/main` | 真（退出码 0） |

**同一修正内的附加事实（覆盖率分母缺口）**

| 字段 | 内容 |
|---|---|
| `originalValue` | 上文未记录该缺口（§11 第 1 条只登记了「根 include/coverage 未覆盖 admin」，已由 `b2e2495` 关闭） |
| `correctedValue` | 根 `vitest.config.ts` 的 `coverage.exclude` 含通用规则 `**/index.ts`，把 `apps/admin-console/src/api/index.ts`（`resolveApiConfig` / `loadAdminApi`，共 70 行）**永久排除在覆盖率分母之外**：`loadAdminApi` 的运行期 `throw`（`if (!import.meta.env.DEV)`）分支既无覆盖、也不计分，现有 6 例只覆盖纯函数 `resolveApiConfig`。处置挂在 **tests-lock 重签 PR 同批**做（该改动会改变分母，必须在同批重跑 `test:coverage` 并复核 90/75 阈值）。 |
| 当前实测（根配置口径） | 干净树 `origin/main` 复跑：admin 37 文件进分母，行 **92.60%**（4580/4946）、分支 **81.55%**（654/802）、函数 **76.32%**（145/190）；全局 All files 行 **93.25%** / 分支 **83.19%**，`test:coverage` 退出码 `0`（不含 `src/api/index.ts` 这 70 行） |
