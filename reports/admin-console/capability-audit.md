# 管理后台能力审计（P0 治理面 / ADM-01）

> 作者：Sam（@sam）
> 审计对象：`origin/main` @ `46a46d1`（2026-11-03）
> 方法：静态阅读 + 干净树实测（`pnpm install --frozen-lockfile`、`pnpm -C apps/admin-console build` 两次、`vitest`）。**未改任何代码、未开 PR。**
> 范围：`apps/admin-console/**`、`packages/contracts/**`、`services/**`、`apps/desktop/**`、`packages/identity-client/**`。

---

## 0. 一句话结论

**界面与契约已成型、服务端为零。** 今天本机能完整跑 Mock 演示（含审批写操作，但只活在内存里），**不能接真人**；从"演示"到"服务器上真管人"，必须先补服务端骨架、持久化、服务端鉴权与审计链这四层，插件/许可额度类功能不在其依赖链上。

| 维度 | 现状 |
|---|---|
| 前端页面 | 8 页齐备（工作台/成员/许可审批/审计/权限矩阵/插件/Skills/模板），除许可审批与审计导出外基本只读 |
| 契约 | 8 个 `/admin/*` 端点定义完整（`admin-api.ts:263-341`），但前端另有 4 条路径未入契约 |
| 服务端 | **0 行**：仅有一个测试用 Mock 身份服务（`services/identity/src/http.ts:28`） |
| 数据库 | **0 张表**：`packages/storage/` 只有 `.gitkeep`；全仓唯一 `CREATE TABLE` 是桌面端任务事件日志 |
| 缺口 | CI 从未执行 admin 用例（见 `docs/PROGRESS.md` ADM-01 行与原文修正记录） |

---

## Q1 仓库里到底有没有管理后台的服务端实现？

**结论：没有。`apps/admin-console` 之外没有任何 admin backend，也没有任何数据库 schema/migration。**

### 1.1 全仓服务端代码检索结果

| 候选模块 | 实际内容 | 证据 |
|---|---|---|
| `apps/market-server/` | 仅 `.gitkeep` | `apps/market-server/.gitkeep` |
| `services/market-api/` | 仅 `.gitkeep` | `services/market-api/.gitkeep` |
| `services/scan-worker/` | 仅 `.gitkeep` | `services/scan-worker/.gitkeep` |
| `services/template-service/` | 仅 `.gitkeep` | `services/template-service/.gitkeep` |
| `packages/package-format/` | 仅 `.gitkeep`（无签名/解析实现） | `packages/package-format/.gitkeep` |
| `packages/extension-host/` | 仅 `.gitkeep`（无插件宿主） | `packages/extension-host/.gitkeep` |
| `services/identity/` | **有代码，但只是测试用 Mock 身份服务** | 见下 |

全仓 `package.json` 检索 ORM/DB 依赖（`prisma`/`drizzle`/`typeorm`/`knex`/`better-sqlite3`/`pg`/`mysql2`/`mongodb`）结果为 **0 命中**；`prisma/`、`migrations/`、`*.sql` 目录 **0 个**。

### 1.2 唯一的"服务端"是什么

- 入口：`services/identity/src/http.ts:28` `startMockIdentityServer`，绑定 `127.0.0.1`（`http.ts:68`），端口默认 `0`（随机，`http.ts:30`）。
- 路由：`/__mock/health`、`/__mock/control/fault`、`/auth/dingtalk/qrcode|sso|exchange`、`/auth/refresh`、`/auth/logout`、`/org/sync/full`、`/org/sync/incremental`（`mock-service.ts:133-166`）。
- 调用方只有测试：`services/identity/test/http.test.ts:28,64`；`services/identity/package.json:12-15` 只有 `typecheck` 与 `test`，**没有 `start` 脚本**，也没有 `dev:market` 一类根脚本。
- 它的 `/__mock/control/fault` 是故障注入控制面（`mock-service.ts:169-207`），属测试夹具，**不是生产服务**。

### 1.3 零服务端的影响面

1. **8 个契约端点全部无人应答**，HTTP 模式下前端所有数据请求 404/连接失败。
2. **没有权威审计链**：`prevHash/hash` 由前端 mock 计算（`mockApi.ts:413`），服务端无法证明"谁在什么时候改了什么"。
3. **没有服务端权限判定**：角色矩阵只是前端纯函数（见 Q5），任何客户端都能自称 `ADM-SUPER`。
4. **没有持久化**：审批结果、许可、成员状态在刷新后归零。
5. **没有并发与幂等**：两个管理员同时审批同一请求无任何约束。
6. **没有会话存储、CORS、CSRF、限流、日志**（全仓检索 `Access-Control-Allow-Origin|SameSite|csrf|X-CSRF` 仅命中 `packages/identity-client/src/pkce.ts:5,91` 的 OIDC `state` 校验，不涉及 admin API）。

---

## Q2 两套数据源的可用边界

### 2.1 Mock 模式的启用条件（三重限制）

| 条件 | 证据 |
|---|---|
| `import.meta.env.DEV` 为真 | `apps/admin-console/src/api/index.ts:31-32` |
| 且 `VITE_ADMIN_API_MODE=mock` | 同上 |
| 且登录侧 `VITE_ADMIN_MOCK_AUTH=1` | `src/auth/guard.ts:58-59`、`guard.ts:51` |
| 脚本入口 | `apps/admin-console/package.json:10` `dev:mock` |

### 2.2 Mock 能点到什么

| 页面/流程 | 可读 | 可写 | 证据 |
|---|---|---|---|
| 工作台 | 是（聚合会话/待审/成员/审计） | 否 | `src/pages/WorkbenchPage.tsx:274-277` |
| 成员与角色 | 是（部门树 + 分页列表 + 筛选） | **否（明确只读）** | `MembersPage.tsx:2-3,105` |
| 许可申请审批 | 是（3 条待审 + 生效对象） | **是**（allow/deny + 理由≥5 字 + 禁止自审 + 可注入 503） | `EntitlementsPage.tsx:403-444`、`mockApi.ts:146-237` |
| 审计 | 是（列表 + 链校验 + 导出 CSV） | **是（仅 tamper 演示）** | `AuditPage.tsx:394,413,421`、`mockApi.ts:320-401` |
| 权限矩阵 | 是（7×14 互动推演） | 否（纯演示） | `PermissionMatrixPage.tsx:191` |
| 插件/Skills 市场 | **是（只读列表 + 详情）** | **否** | `PackageMarketPage.tsx:2-5` |
| 模板 | 是（只读） | 否 | `TemplatesPage.tsx:277` |

### 2.3 "只是改内存、刷新即失效"的具体位置

- Mock 实例每次装配新建：`src/api/index.ts:68-69`（`new MockAdminApi()`），**所有状态随页面刷新重置**。
- 内存数组即唯一存储：`mockApi.ts:96-102`（`plugins`/`skills`/`templates`/`auditAscending`/`grants`）。
- 审批"通过"写入仅一行内存赋值：`mockApi.ts:203` `this.grants = [grant, ...this.grants]`。
- 审计追加仅内存 push：`mockApi.ts:413` `this.auditAscending.push(...)`。
- 因此：刷新后审批回到 pending、生效对象清空、审计链回到初始三段，"跨会话不可复现"是设计内行为。

### 2.4 Mock 下根本点不通的功能

启用/停用成员、角色分配、部门调整、插件上传/审核/上架/下架/版本回滚/签名校验、模板编辑——**页面没有按钮**（`MembersPage.tsx:2-3,105`、`PackageMarketPage.tsx:2-5`），不是 Mock 缺实现，是 P0 边界内未做。

### 2.5 HTTP 模式的契约边界

契约共定义 **8 个端点**（`packages/contracts/src/admin-api.ts:263` 注释「8 个接口」，定义体 `:278-341`）：

| # | 方法 | 路径 | 服务端实现 |
|---|---|---|---|
| 1 | GET | `/me` | **无** |
| 2 | GET | `/admin/entitlements/requests` | **无** |
| 3 | GET | `/admin/entitlements/grants` | **无** |
| 4 | POST | `/admin/entitlements/{requestId}/decision` | **无** |
| 5 | GET | `/admin/audit` | **无** |
| 6 | GET | `/admin/audit/export` | **无** |
| 7 | POST | `/admin/audit/events` | **无** |
| 8 | GET | `/admin/dingtalk/snapshot` | **无** |

**前端还多调了 4 条契约里没有的路径**（契约缺口，需补定义）：

| 路径 | 调用点 |
|---|---|
| `GET /admin/departments` | `src/api/http/httpApi.ts:89` |
| `GET /admin/members?q=&deptId=&role=&status=&cursor=&limit=` | `httpApi.ts:94-102` |
| `GET /market/packages?type=&q=&status=&category=&cursor=&limit=` | `httpApi.ts:133-140` |
| `GET /templates?q=&category=` | `httpApi.ts:146` |

### 2.6 契约与实现的三处不一致（服务端落地前必须收敛）

| 差异 | 契约 | 实现 |
|---|---|---|
| 审计导出方法 | `GET /admin/audit/export`（`admin-api.ts:324-325`） | 前端用 `POST`（`httpApi.ts:165-166`） |
| 审计导出请求体 | 需 `query`/`purpose`/`actor`/`role`（`admin-api.ts:195-200`） | 只发 `format`/`filter`/`purpose`（`httpApi.ts:167-171`），缺 actor/role |
| 审批请求体 | 需 `actorId`/`actorName`（`admin-api.ts:140-141`） | 只发 `decision`/`reason`（`httpApi.ts:126`） |

另：`listEntitlementRequests()` 硬编码 `status=pending`，忽略入参（`httpApi.ts:106`）。

### 2.7 fail-closed 是否仍有效——实测（不是推断）

```
$ VITE_ADMIN_API_MODE=mock pnpm -C apps/admin-console build
mock-build exit=1
error during build:
Error: 生产构建禁止 VITE_ADMIN_API_MODE=mock：Mock 数据源仅允许开发环境使用（构建期 fail-closed）

$ pnpm -C apps/admin-console build
default-build exit=0        → dist/assets/index-0fIBArnT.js
$ grep -c "tamperAuditForDemo" dist/assets/*.js  → 0   （产物不含 mock 模块）
```

静态对应：构建期拦截 `vite.config.ts:13-17`；默认 `http` + 未配置即 http `api/index.ts:39`；未知取值抛错 `:50`；非 DEV 显式 mock 抛错 `api/index.ts:42-46`；运行期双保险 `:65-67`；mock 分支被 `if (config.mode === 'http')` 前置拦截 `:59-62`。**结论：fail-closed 仍然有效，且产物层可验证（mock 字符串 0 命中）。**

---

## Q3 用户与组织管理

### 3.1 前端支持的成员操作

- 列表 + 分页 + 搜索（姓名/工号/岗位/部门）+ 部门树筛选 + 角色筛选 + 状态筛选：`MembersPage.tsx:145,163,180,406-407`。
- 只展示：`members` 接口定义在 `httpApi.ts:92-103`；写操作按钮 **0 个**，页内明确写出边界「启用/停用、许可开关与角色分配属于 P1，本页只读」：`MembersPage.tsx:105`。

### 3.2 契约声明了但无落点

| 能力 | 契约 | 落点 |
|---|---|---|
| 成员实体（角色/部门/状态/许可） | `MemberSchema`（`admin-api.ts:240-253`） | 无 `GET/POST /admin/members` 端点定义；实现路径仅存在于前端（`httpApi.ts:94`） |
| 角色枚举 7 类 | `ADMIN_ROLES`（`admin-api.ts:10-18`：SUPER/ORG/DEPT/TPL/REV/AUD/USER） | 无角色写入端点 |
| 部门树 | `DepartmentNodeSchema`（`admin-api.ts:218-238`） | 契约无 `/admin/departments` 端点 |
| 组织摘要 | `OrgSummarySchema`（`admin-api.ts:57-64`） | 只随 `/me` 与快照返回 |

### 3.3 钉钉组织同步：三副形状、零个实现

| 一方 | 形状 | 证据 |
|---|---|---|
| 契约 | `{ org, departments[], members[], syncedAt }` | `admin-api.ts:256-261` |
| 前端端口 | 同契约（逐字段一致） | `src/api/registry.ts:9-14`；真实适配器骨架 `registry.ts:21-32` 拉 `/admin/dingtalk/snapshot` |
| K3 Mock 服务端 | `{ orgVersion, counts:{org,dept,user}, org:[{orgId,name,status}], dept:{...} }` | `services/identity/src/mock-service.ts:383-393` |

**差异**：契约要"部门树 + 成员数组 + 组织对象"，Mock 服务只给"计数 + 单个 dept 对象"，二者不是同一模型；`identity-client` 里也**没有 org-sync 实现**——全仓 `find -name "*org-sync*"` 为 0，`packages/identity-client/src/` 只有 OIDC 登录链（`pkce.ts`/`session.ts`/`login-client.ts`），没有通讯录同步消费者。即：**同步链路的消费者（前端端口）已就绪，生产者（真实钉钉 OpenAPI + 增量游标 + 契约模型）不存在。**

另有一处实现瑕疵：`HttpDingTalkDirectory` 拉快照时不带 `credentials`（`registry.ts:25-27`），与 `HttpAdminApi` 的 `credentials: 'include'`（`httpApi.ts:60`）不一致，会话态下大概率 401。

---

## Q4 插件市场与 Skills 市场

### 4.1 逐项：前端 / 契约 / 服务端

| 能力 | 前端 | 契约 | 服务端 |
|---|---|---|---|
| 列表、筛选（类型/分类/状态）、详情、版本列表、签名状态徽标、可见范围 | **有**（`PackageMarketPage.tsx:26-50`；类型 `types.ts:227-256`；路由 `/plugins`、`/skills`） | **无**（`admin-api.ts` 无 Package/Skill schema，8 端点里无市场端点） | **无** |
| 上传 | 无 | 无 | 无 |
| 审核（人工/自动） | 无 | 无 | 无 |
| 上架/下架/弃用/吊销 | 无（`PackageMarketPage.tsx:2-5` 明确"不提供写按钮，避免 P0 越界"） | 无 | 无 |
| 版本发布/回滚 | 无 | 无 | 无 |
| 签名校验（验签/吊销） | 仅展示 `verified/unsigned/invalid` 徽标（`PackageMarketPage.tsx:40-44`） | 无 | **无实现**（`packages/package-format/.gitkeep`；全仓无 ed25519/签名校验代码） |
| 下发/灰度/可见范围生效 | 无 | 无 | 无 |

### 4.2 客户端（桌面端）拉取通道

**不存在。** 证据链：

1. IPC 通道白名单 16 条，无任何 `market.*`/`plugin.*`/`skill.*`：`packages/contracts/src/ipc/registry.ts:34-51`（app×2、agent×1、workspace×4、fs×5、settings×2、model×1）。
2. 插件宿主与包格式目录均为空：`packages/extension-host/.gitkeep`、`packages/package-format/.gitkeep`。
3. 桌面渲染层总共 112 行，无插件/市场界面：`apps/desktop/src/renderer/index.ts`（61 行）、`index.html`（51 行）；全仓 `apps/desktop/src` 检索「插件/Skills」0 命中。

**即：这块目前连"只有 UI"都算不上——后台侧是只读展示（数据全来自前端 fixtures），桌面侧完全没有入口。**

---

## Q5 许可与访问控制

### 5.1 现有模型形状（三件套，均无服务端）

| 层 | 形状 | 证据 |
|---|---|---|
| 许可条目 | `{ resourceType, resourceId, label, effect: 'allow'\|'deny', reason }` —— 布尔开关，不是额度 | `admin-api.ts:66-72`；会话携带 `licenses[]`：`admin-api.ts:85-90` |
| 角色 | 7 类固定角色（SUPER/ORG/DEPT/TPL/REV/AUD/USER） | `admin-api.ts:10-18` |
| 生效对象 | `{ grantId, requestId, userId, resourceType, resourceId, effect:'allow', scope:{orgId, deptIds[]}, grantedAt, expiresAt, grantedBy }` | `admin-api.ts:116-133`（`scope` 是组织/部门白名单，`expiresAt` 是有效期） |
| 判定矩阵 | 7 角色 × 14 资源 × 4 权限级（read/write/approve/export），单元格可带条件 | `src/domain/permissions.ts:18,28,46,188` |

**这正好符合"只做是否允许、不做额度"的诉求**：模型里没有 quota/count/usage 字段，`effect` 是二值，`scope` 是白名单，`expiresAt` 是有效期。

### 5.2 服务端判定点在哪

**不存在。** 判定只有前端纯函数：

- `src/domain/permissions.ts:258` `checkPermission(...)`，实现基于内存矩阵。
- 仅 3 处实际调用，且都是浏览器内门控：`AuditPage.tsx:77`（导出）、`EntitlementsPage.tsx:257`（审批写）、`PermissionMatrixPage.tsx:191`（演示）。
- 服务端 0 行；桌面端也未消费许可（16 条 IPC 无 license/entitlement 通道，见 Q4.2）。

### 5.3 客户端单方面遵守的后果（按可利用性排序）

1. **前端门控可直接绕过**：`checkPermission` 在浏览器执行，改 JS/断点即可绕过；服务端不校验 ⇒ "有没有权限"等价于"有没有点按钮"。
2. **Mock 模式即"全放行"**：`VITE_ADMIN_MODE=mock` 下 `MockAdminApi` 自带 `ADM-SUPER` 会话（`mockApi.ts` 夹具），审批/导出全通；虽被 DEV 门限制（Q2.7），但**开发机 = 全权限**。
3. **无审计可信度**：审计链 hash 前端生成（`mockApi.ts:413`），改内存即可"补链"，无法作为合规证据。
4. **许可不发到桌面端**：客户端根本不查许可 ⇒ "是否允许使用"在产品链路上没有执行点，只能靠人工口头约定。
5. **无会话服务端化**：`/me` 无人应答，登录只靠 OIDC 跳转（`LoginPage.tsx:23` 拼 `${baseUrl}/auth/dingtalk/start`），该 URL 也无人提供。
6. **可本地改配置**：`VITE_ADMIN_API_BASE_URL` 是构建期注入（`api/index.ts:37`），改前端产物即可指向任意后端（含攻击者仿冒的同形 API）。

---

## Q6 本机跑起来 + 后续部署服务器

### 6.1 本机今天能跑到什么程度（Mock）

```bash
# 0) 依赖（仓库根目录）
corepack pnpm install --frozen-lockfile

# 1) Mock 演示（唯一完整可用的模式）
corepack pnpm -C apps/admin-console dev:mock
#   → Vite 默认 http://localhost:5173
#   → 全部 8 个页面可点：工作台/成员/许可审批/审计/权限矩阵/插件/Skills/模板
#   → 可写：审批 allow/deny（理由≥5字、禁止自审、可注入 503）、审计 tamper 演示、CSV 导出（带水印行）
#   → 刷新后全部写操作归零（内存态）

# 2) 自测（不依赖任何后端）
corepack pnpm -C apps/admin-console test        # 9 文件 / 82 例
```

**HTTP 模式今天不可用**（对手方为零）：

```bash
VITE_ADMIN_API_MODE=http \
VITE_ADMIN_API_BASE_URL=http://127.0.0.1:8787/api/v1 \
corepack pnpm -C apps/admin-console dev
#   → 登录页的「钉钉登录」指向 http://127.0.0.1:8787/api/v1/auth/dingtalk/start → 404
#   → 所有页面接口 404；启动身份 Mock 也无效（它对 /admin/* 一律 404，mock-service.ts:166）
```

> 注：默认 `baseUrl` 就是 `http://127.0.0.1:8787/api/v1`（`api/index.ts:28`），不设变量也会指到本机空端口。

### 6.2 从"本机 Mock 演示"到"服务器上真管人"——最短必须补（按依赖顺序）

1. **服务端骨架 + 8 端点实现**（`/me`、两个许可读、一个决策写、两个审计读、一个审计写、一个钉钉快照）。技术选型不重要，重要的是"先有对手方"，否则 6.1 的 HTTP 模式永远是 404。
2. **持久化与迁移**：现在 0 张表。最少 6 张：`org/dept/member/role_binding`、`entitlement_request`、`entitlement_grant`、`audit_event`（含 `prev_hash/hash/seq`）、`session`。
3. **服务端鉴权与授权**：会话中间件（OIDC code→token→session，Cookie `HttpOnly/Secure/SameSite`）+ 把 7×14 矩阵在服务端重算（前端那份只能当 UI 提示）+ 自审拒绝、理由≥5 等服务端校验（错误码见 `admin-api.ts:48-55`）。
4. **契约收敛**：补 Q2.5 的 4 条路径；修正 Q2.6 的三处不一致（导出 GET/POST、导出请求体、决策请求体含 actor）。
5. **部署形态**：CORS（`credentials` + 精确 `Origin`）、CSRF token、TLS、限流、结构化日志、健康检查；前端静态产物与服务端分离部署（当前无 Dockerfile/nginx/compose，`find` 0 命中）。
6. **钉钉通讯录同步**：真实 OpenAPI + `full`/`incremental` 游标 + 统一到 `DingTalkSnapshotSchema`（`admin-api.ts:256-261`），当前 Mock 服务形状对不上（Q3.3）。

### 6.3 现有代码里会妨碍部署的东西

| 类别 | 具体 | 证据 |
|---|---|---|
| 写死本机地址 | 默认 `http://127.0.0.1:8787/api/v1` | `api/index.ts:28` |
| 跨域未处理 | 前端 `credentials: 'include'`，全仓无 CORS 配置 | `httpApi.ts:60`；检索 0 命中 |
| 无 CSRF 防护 | `POST /decision`、`POST /audit/export` 无 token | `httpApi.ts:122-128,165-172` |
| 同源假设 | OIDC 入口由 API `baseUrl` 拼出（`${baseUrl}/auth/dingtalk/start`），要求 API 服务同时承载登录入口 | `LoginPage.tsx:23` |
| Cookie 策略缺失 | 无 `SameSite`/`Secure`/`HttpOnly` 约定，服务端未实现 | 同上，检索 0 命中 |
| 审计链在前端算 | 服务端无权威链，导出 CSV 由前端拼 | `mockApi.ts:327-401,413` |
| 密钥/配置在前端 | 无密钥（这一点是好的），但 `VITE_*` 编译期固化，换环境必须重建 | `api/index.ts:19,37` |
| 目录拉取漏带会话 | `HttpDingTalkDirectory` 无 `credentials` | `registry.ts:25-27` |
| 部署物料缺位 | 无 Dockerfile / nginx.conf / docker-compose / `.env*` | 全仓 `find` 0 命中 |
| 接口无分页上限/超时 | 前端无 `AbortSignal`，`limit` 未校验上限 | `httpApi.ts:57-74`（契约侧有 500 上限 `admin-api.ts:162`，前端未用） |

---

## 7. 三档清单

### A. 必须补（按依赖顺序，前一项不完成则后一项无法验证）

1. **服务端骨架 + 8 个 `/admin/*` 端点**（先让 HTTP 模式不 404）。
2. **数据库 schema + 迁移**（成员/角色绑定/许可申请/生效对象/审计事件/会话）。
3. **服务端鉴权与授权**（OIDC 会话 Cookie、7×14 矩阵服务端重算、自审/理由/幂等校验）。
4. **契约收敛**（补 `/admin/departments`、`/admin/members`、`/market/packages`、`/templates`；修导出 GET/POST、导出体、决策体含 actor）。
5. **部署基线**（CORS+credentials、CSRF、TLS、限流、结构化日志、静态产物与 API 分离）。
6. **钉钉通讯录同步**（真实 OpenAPI、full/增量游标、统一 `DingTalkSnapshotSchema`，并修 `registry.ts:25-27` 缺 credentials）。

### B. 可以后补（不阻塞"真管人"）

- 成员启用/停用、角色分配、部门调整的 UI 与端点（当前 P0 明确只读，`MembersPage.tsx:105`）。
- 插件/Skills 的写侧（上传/审核/上架/下架/版本/验签）：先把只读市场接到真实数据即可。
- 桌面端插件拉取通道（16→N 通道 + `package-format`/`extension-host` 实现）。
- 覆盖率分母缺口：`**/index.ts` 把 `src/api/index.ts`（`resolveApiConfig`/`loadAdminApi`）排除在外，见 `reports/admin-console/report.md` A-01 amendment；挂 tests-lock 重签 PR 同批处理。
- CI 执行 admin 用例（g0 tests-lock 解锁后自动恢复）。

### C. 不要做（本轮明确排除）

- **额度/配额/计费**：许可模型只有 `allow/deny` + `scope`（`admin-api.ts:66-72,116-133`），加额度会破坏"只判断是否允许"的定位。
- **多租户**：契约 `OrgSummary` 是单组织（`admin-api.ts:57-64`），多租户需要重写全部 scope 语义。
- **在前端做权限兜底**：前端矩阵只能当 UI 提示，不能当安全边界（Q5.3）。
- **为演示再造一套 Mock 服务端**：Mock 只是构建期门控的演示体，任何"把 mock 服务部署到公网"的做法都违反 fail-closed 设计意图（`api/index.ts:42-46,65-67`）。
- **改 `tests.lock.json` 或自签锁**：属重签 PR 范围，不在本轮。

---

## 8. 附：审计执行记录

| 动作 | 命令 | 结果 |
|---|---|---|
| 依赖安装 | `corepack pnpm install --frozen-lockfile` | 通过（lock 无改动） |
| 误配构建 | `VITE_ADMIN_API_MODE=mock pnpm -C apps/admin-console build` | **exit 1**（构建期 fail-closed） |
| 正常构建 | `pnpm -C apps/admin-console build` | exit 0，产物 `dist/assets/index-0fIBArnT.js` |
| 产物纯净 | `grep -c tamperAuditForDemo dist/assets/*.js` | **0**（生产包不含 mock） |
| 服务端检索 | 全仓 ORM/DB 依赖、`CREATE TABLE`、`Dockerfile/nginx/compose` | 0 / 1（桌面事件日志）/ 0 |
| 工作树 | `git status --short` | 空（未改代码） |
