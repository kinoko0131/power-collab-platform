# PowerCollab 企业运营后台（admin-console）交付报告

> 作者：Sam（@sam）
> 分支：`feat/admin-console`（从 `origin/main` 创建，未合并）
> 隔离工作树：`/tmp/admin-console`；主工作树未改动
> 日期：2026-11-03

## 0. 结论先行

本期按 **spec/45 §1.5** 的 P0 边界交付：钉钉登录、工作台、成员与角色**只读**、许可审批最小闭环、审计查询与导出。用户列举中的启用/停用、许可开关、角色分配、矩阵编辑、插件/Skills 上下架、模板上架/审批属于 **P1**，本期以只读治理视图呈现，页面不放置任何写按钮（符合 AC-45-32）。

后端未联调，交付 `AdminApi` 双适配器：默认 mock，`VITE_ADMIN_API_MODE=http` 切真实后端，页面代码零改动。

自证结果：`build`、`typecheck`、`lint`、`test` 全部退出码 0，测试 **28 例通过**。

## 1. 页面清单

| 路由 | 页面 | 期次 | 能力 |
|---|---|---|---|
| `/login`（未登录默认） | 钉钉 OIDC 登录 | P0 | 扫码登录视觉稿；Mock 点击以「张启明（ADM-ORG / ADM-AUD）」进入；无本地密码 |
| `#/workbench` | 工作台 | P0 | 当前用户、组织、角色、布尔许可 allow/deny、待审批、最近审计、治理入口 |
| `#/members` | 成员与角色 | P0 | 部门树、关键词搜索、角色/状态筛选、成员详情；**整页只读** |
| `#/entitlements` | 许可审批 | P0 | 待办列表、SLA、自审阻断、允许/拒绝 + 必填理由、二次确认、乐观更新与失败回滚 |
| `#/matrix` | 角色与权限 | P1 只读视图 | 7 角色 × 14 资源 = 98 格矩阵、格子详情、最小权限校验器（多角色/资源/动作/范围/本人/自审） |
| `#/plugins` | 插件市场 | P1 只读视图 | 列表、版本、签名状态、密级、可见范围、状态、详情；不提供上下架 |
| `#/skills` | Skills 市场 | P1 只读视图 | 同上，并展示来源（内部/外部/官方） |
| `#/templates` | 国企办公模板库 | P1 只读视图 | 分类、密级、部门范围、文本预览；不提供上架/审批 |
| `#/audit` | 审计日志 | P0 | 日期/操作人/动作/结果筛选、哈希链状态、详情、CSV 导出（必填用途、二次确认、水印、导出留痕） |

三态覆盖：每页均有加载骨架、错误态（可重试）与空态；写操作统一走 `ConfirmDialog` 二次确认。

## 2. 权限矩阵如何落地

- **单一数据源**：`src/domain/permissions.ts` 逐格转录 spec/45 §2.3，`RESOURCES × ROLES` 生成 98 格；测试断言总格数 98、每角色 14 格、每格唯一。
- **权限级别**：`F` 全权、`W` 写、`R` 只读、`C` 写但需二次/双人确认、`-` 无权。动作到级别映射：`read: R/W/C/F`、`write: W/C/F`、`approve: F`、`delete: F`、`export: R/W/C/F`。
- **拒绝优先级**：自审（`APPROVAL_SELF_DENIED`）→ 部门范围（`SCOPE_DENIED`，ADM-DEPT 仅主部门子树）→ 角色越级（`ROLE_ESCALATION_DENIED`，ADM-ORG 不可授予 ADM-SUPER）→ 矩阵拒绝（`RBAC_DENIED`）→ `C` 级返回 `CONFIRM_REQUIRED`。
- **多角色并集**取最高级别，但任一硬拒绝条件优先。
- **最小权限提示**：`leastPrivilegeRoles()` 按角色等级给出最小必要角色；页面右侧校验器可切换角色、资源、动作、部门范围与本人/自审场景。
- **P0 边界**：矩阵页只读展示与校验，不提供策略写入；写接口属 P1，页面标注「只读 · P1 开放」。

## 3. Mock 与真实的切换点

| 层 | Mock | 真实 | 切换方式 |
|---|---|---|---|
| 数据 API | `src/api/mock/mockApi.ts` | `src/api/http/httpApi.ts` | `VITE_ADMIN_API_MODE=http` + `VITE_ADMIN_API_BASE_URL` |
| 钉钉通讯录 | `MockDingTalkDirectory` | `HttpDingTalkDirectory` | `DependencyRegistry` 注册项，页面不感知 |
| 接口形状 | 同一 `AdminApi` 接口 | 同一 `AdminApi` 接口 | 页面只依赖 `AdminApi`，不直接读 fixture |

Mock 数据规模（测试断言）：

- 12 名成员（含在职/停用/离职）
- 8 个插件、8 个 Skills
- 6 个国企办公模板
- 20 条审计日志（带伪哈希链，仅用于展示，不冒充密码学哈希）
- 6 条待审批许可申请（含 1 条自审冲突、1 条首次 503 故障演练）

切换真实后端时仅需修改环境变量；若接口字段调整，只改 `httpApi.ts` 与 `types.ts`。

## 4. 关键实现细节

- **乐观更新**：`runOptimistic(snapshot, optimistic, apply, commit)` 先落 UI，失败原子回滚；许可审批失败时 Toast 提示并恢复原状态。
- **审计导出**：CSV 首行写入「导出人 ID、角色、时间、用途声明、traceId」；每 100 行插入水印；导出行为本身追加一条 `audit.export` 审计。
- **时间口径**：统一东八区 `+08:00`，修复了直接用 UTC 字符串替换 `Z` 导致的偏移错误。
- **样式**：只引用 ui-kit token（`theme-light.css` / `motion.css`）与按 spec/21 补齐的 foundation token；组件 CSS 无裸色值；动效使用 100/160/240/320ms 档位，`motion.css` 已提供 `prefers-reduced-motion` 全局降级。
- **无障碍**：语义化表格与 `caption`、`visually-hidden`、`aria-current`、`aria-live` Toast、弹窗焦点进入/Tab 循环/Esc 关闭/关闭后焦点恢复。

## 5. 自证退出码

在 `/tmp/admin-console` 下执行（`pnpm` 通过 `corepack pnpm@9.12.3`）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm -C apps/admin-console typecheck` | 0 | `tsc -p tsconfig.json --noEmit` 无错误 |
| `pnpm -C apps/admin-console lint` | 0 | `eslint src --max-warnings=0` 无错误 |
| `pnpm -C apps/admin-console build` | 0 | 65 modules；JS 248.28 kB（gzip 79.43 kB）；CSS 32.20 kB（gzip 5.86 kB） |
| `pnpm -C apps/admin-console test` | 0 | **4 个测试文件、28 例全部通过** |

测试分布：

- `src/domain/permissions.test.ts`：10 例（98 格完整性、关键格子、自审、范围、越级、最小角色）
- `src/api/mock/mockApi.test.ts`：9 例（数据规模、筛选、自审 403、503 重试、导出水印与留痕）
- `src/lib/optimistic.test.ts`：2 例（失败回滚、成功保留）
- `src/pages/pages.test.tsx`：7 例（工作台/成员/矩阵/插件/Skills/模板/审计 SSR 渲染与禁用词扫描）

## 6. 截图

位于 `reports/admin-console/screenshots/`：

1. `01-workbench.png` — 工作台
2. `02-members.png` — 成员与角色
3. `03-permission-matrix.png` — 98 格权限矩阵
4. `04-plugins.png` — 插件市场
5. `05-audit.png` — 审计日志

截图由 Playwright 在 1440×900 视口下真实登录后拍摄；矩阵页已调整为完整展示 14 行，避免关键页被裁切。

## 7. 无障碍自证

- **键盘可达**：侧栏为原生链接，表格操作为原生按钮，筛选为原生表单控件；Tab 顺序符合阅读顺序。
- **焦点可见**：Playwright 实测首个 Tab 焦点为「工作台」链接，计算样式 `box-shadow` 为 2px 画布 + 4px `#2A5C96` 焦点环；全局 `:focus-visible` 统一。
- **对比度**：白底蓝字 `#2A5C96` = **6.84:1**（ui-kit token 注释与 spec/21 一致）；正文 `#1C232A` 对白底 15.87:1。
- **弹窗**：打开后焦点进入、Tab 在弹窗内循环、Esc 关闭、关闭后焦点回到触发元素。
- **降级**：`prefers-reduced-motion: reduce` 下动效时长归零。

## 8. 已知缺口

1. **P1 写能力未实现**（按 spec/45 §1.5 有意不做）：成员启用/停用、许可开关、角色分配、矩阵/策略编辑、插件与 Skills 上下架/灰度/吊销、模板上架/审批。上述接口到位后可在现有只读视图上增量加写入口。
2. **认证未联调**：登录页为 Mock 按钮 + `sessionStorage` 会话标记；真实 OIDC 回调、401 未登录跳转、会话续期需接入 `services/identity`。
3. **HTTP 契约未定稿**：`/admin/*` 部分接口字段与错误码尚待 spec 补充；当前集中在 `httpApi.ts`，不影响页面。
4. **分页仅为游标透传**：成员与审计列表默认加载 100 条，未做「加载更多」交互；接口已返回 `nextCursor`。
5. **模板预览为文本行占位**，不是真实 DOCX/在线文档渲染。
6. **市场详情只展示 `latestVersion`**，未提供历史版本列表、包体 README 与依赖树。
7. **未引入自动化 axe 扫描**：本期以键盘走查 + 计算样式验证为主，建议 CI 增加 axe 用例。
8. **Mock 为内存态**，刷新后写操作重置；无持久化，符合演示用途。
9. **`tests.lock.json` 漂移**：`gate:tests-lock --verify` 实测 `locked=23 checked=35 drift=12`，其中新增 4 个 admin-console 测试文件、既有 8 条 `docs/acceptance/**` 漂移。按要求未自签，详见 `contract-requests.md`。

## 9. 契约请求

见 `reports/admin-console/contract-requests.md`：锁文件、根 vitest 收集范围、`/admin/*` 契约定稿、ESLint 同包相对导入例外、`tests.lock` 签署。
