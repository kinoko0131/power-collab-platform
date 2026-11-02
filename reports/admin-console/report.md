# PowerCollab 管理后台（ADM-01）返工报告

> 作者：Sam（@sam）
> 分支：`feat/admin-console`（基于 `origin/main` `5b34744`，**未合并、未开 PR**）
> 本报告对应验收结论 `docs/acceptance/ADM-01/2026-11-03-f3f28c3/verdict.md` §4 的 B-01~B-08、I-01~I-05。

## 1. 结论摘要

| 项 | 结果 |
|---|---|
| 合入 `origin/main` | **无冲突**（自动合并）；`packages/contracts/**`、`preload/**`、根配置保持 main 内容 |
| `tests.lock.json` vs main | **0 行差异**（23 条基线），未新增/修改；drift 如实上报 |
| SC-4 私建配置 | 已删除 `apps/admin-console/vitest.config.ts`、`apps/admin-console/eslint.config.js`；`tsconfig.json` 继承根配置且不再复制 `paths` |
| 根 `g0` | **exit 1，唯一失败阶段是 tests-lock**（prettier/eslint/tsc/no-skip 均通过；secrets 单独运行 exit 0） |
| 根 `g1` | exit 0，但 **29 files / 307 tests，未包含 admin-console**（根 include 缺口，见契约请求 §1） |
| 根 `test:coverage` | exit 0，**分母不含 admin**（根 coverage.include 缺口，见契约请求 §2） |
| admin 本地用例 | **6 文件 / 52 例全部通过**（用根配置 + 临时 include 覆盖，覆盖文件跑完即删、未入库） |
| 审计链 | 真实 SHA-256，`chainValid` 由 `verifyAuditChain()` 重算；改 detail / 改 actor / 删中间条均被检出 |
| 登录鉴权 | Mock 登录仅 `DEV + VITE_ADMIN_MOCK_AUTH=1`；生产产物无 `sessionStorage` 绕过；8 条路由未认证跳登录并留审计 |
| 许可审批 | 服务端校验理由 ≥5 字；通过产出 `grantId/scope/expiresAt` 并写审计；503 后请求状态、生效对象、审计均无脏写 |
| 权限矩阵 | 98 格全对未改；最小权限校验器 10 例保留 |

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
| 数据 API | `src/api/mock/mockApi.ts` | `src/api/http/httpApi.ts` | `VITE_ADMIN_API_MODE=http` + `VITE_ADMIN_API_BASE_URL` |
| 钉钉通讯录 | `MockDingTalkDirectory` | `HttpDingTalkDirectory` | `DependencyRegistry` 注册，页面无感 |
| 登录 | `VITE_ADMIN_MOCK_AUTH=1`（仅 DEV） | 钉钉 OIDC + `/me` | 不设开关即走真实入口 |

Mock 规模：12 成员、8 插件、8 Skills、6 模板、20 条审计、6 条许可申请（含 1 自审、1 条 503 演练）。

## 8. 自证命令与退出码

在 `/tmp/admin-console` 执行（`corepack pnpm@9.12.3`）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm -C apps/admin-console exec tsc --noEmit -p tsconfig.json` | 0 | 无类型错误（继承根 strict 配置） |
| `pnpm -C apps/admin-console lint`（根 ESLint） | 0 | 0 个 `no-restricted-imports`（原 5 个已清零） |
| `pnpm -C apps/admin-console build` | 0 | 构建成功；产物无 Mock 绕过路径 |
| admin 测试（根配置 + 临时 include） | 0 | **6 files / 52 tests 通过** |
| `pnpm g0` | **1** | 仅 `tests-lock` 红；prettier/eslint/tsc/no-skip/secrets 均通过 |
| `pnpm g1` | 0 | 29 files / 307 tests（**不含 admin**，根 include 缺口） |
| `pnpm test:coverage` | 0 | 29 files / 307 tests，All files 94.23%（**分母不含 admin**） |
| `node scripts/gates/secrets.mjs` | 0 | 扫描 223 文件，0 命中 |
| `node scripts/gates/scope.mjs --claim reports/admin-console/claim.json` | 0 | 越界 0，claim 覆盖真实变更 |
| `node scripts/gates/tests-lock.mjs --verify` | 1 | `locked=23 checked=54 drift=34`（6 个 admin 新增 + 28 个 main 既有漂移；未自签） |

补充：用临时覆盖把 admin 纳入 coverage 后，含 admin 的指标为 Statements 80.25% / Branches 79.43% / Functions 70.02% / Lines 80.25%，因根阈值 90% 而 exit 1（**仅阈值，不是用例失败**）。阈值调整属集成方决策。

## 9. 截图与验收项映射（`reports/admin-console/screenshots/`）

| 截图 | 对应验收项 | 说明 |
|---|---|---|
| `01-login.png` | B-05 登录开关 | 登录页；Mock 入口仅在 DEV+开关下渲染，生产为 OIDC |
| `02-unauth-redirect.png` | B-05 路由守卫 | 未认证访问 `#/audit` 被跳登录，并提示「登录后将返回 /audit」 |
| `03-audit-tamper.png` | B-03 哈希链 | 演练篡改后显示「哈希链断裂 @ 事件ID」；同表可见 `auth.guard` 未认证留痕 |
| `04-entitlement-grant.png` | B-04 许可审批 | 允许后显示 `GRT-0002`、范围 `org-huayuan / D-0201`、到期时间，并写入生效许可表 |

截图由 Playwright 在 1440×1100 视口、真实 Mock 登录后拍摄。

## 10. 已知缺口与待集成方事项

1. **根 vitest include/coverage 未覆盖 `apps/admin-console`**：本分支不自改根配置；`g1` 因此看不到 admin 测试，`test:coverage` 分母也不含 admin。最小 diff 见 `contract-requests.md` §1/§2。
2. **`pnpm-lock.yaml` 有 +418/-0 差异**（admin importer 及传递依赖），需集成方在总锁文件 PR 中复核。
3. **`tests.lock.json` 漂移未签署**：本分支新增 6 个测试文件；实测 `locked=23 checked=54 drift=34`，其余 28 条为 main 既有漂移。**未自签**。
4. **`/admin/*` 契约未定稿**：新增 `GET /admin/entitlements/grants`、`POST /admin/audit/events`、decision 返回 `grant`、错误码等需 spec/25 确认。
5. **P1 写能力未做**（按 spec/45 §1.5 有意不做）：成员启用/停用、许可开关、角色分配、矩阵编辑、插件/Skills 上下架、模板审批。
6. **真实后端未联调**：OIDC 回调、401 会话续期、服务端审计留痕接口需接入 `services/identity`。
7. **模板预览为文本行占位**；市场详情仅展示 `latestVersion`，无历史版本/README/依赖树。
8. **分页仅游标透传**，未做「加载更多」交互。
9. **Mock 为内存态**，刷新后写操作重置（符合演示用途，且强化「刷新即重新认证」）。
10. **未引入 axe 自动化扫描**：以键盘走查 + 计算样式验证为主。
