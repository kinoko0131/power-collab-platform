# 服务端身份网关（apps/identity-gateway）

## 项目概括

`apps/identity-gateway` 是"服务器权威登录"的服务端一半，与桌面客户端已有的设备码状态机配套。它负责设备码登录事务、钉钉 OAuth 授权码换取身份、会话与 refresh 家族、组织全量同步，以及**按登录身份与许可过滤**的市场内容下发。

- 数据库：使用同一 Postgres 实例中的**独立 schema `idp`**，与 `admin-server` 的 `public` schema 完全隔离，连接串各自通过 env 注入。
- 出网边界：**客户端零出网**；所有外部请求（钉钉授权码换 token、通讯录拉取）都发生在网关服务端。
- 模式切换：`mock` 使用可复现的假钉钉（`dev/fake-dingtalk/`）；`real` 使用钉钉官方域名与真实 AppKey/AppSecret，业务代码零改动。

## 主要功能

| 能力 | 说明 |
| --- | --- |
| 设备码登录 | `device_code` 只存 SHA-256、一次性使用；`user_code` 形如 `ABCD-1234`，5 分钟 TTL、限次、限速、大小写不敏感 |
| 浏览器核对页 | `/auth/device/verify` 展示核对码并确认/拒绝；页面不回显 `device_code`、state 或令牌 |
| 钉钉 OAuth | 授权码在服务端换取 userAccessToken；`appKey/appSecret` 永远不下发客户端 |
| 会话 | access token 为 HMAC-SHA256 签名的紧凑令牌，TTL 固定 15 分钟；`/auth/session` 支持会话恢复 |
| refresh 家族 | 每次刷新轮换 refresh token；检测到旧 token 重放 → 撤销整个家族与会话 |
| 登出 | 网关侧真正吊销 refresh 家族与 session，`/auth/session` 立即失效 |
| 组织同步 | 登录回调时 BFS 拉取部门树与成员，覆盖写快照，并计算 `orgVersion` |
| 市场下发 | `/market/plugins`、`/market/skills` 只返回调用者当前许可可见的条目，无许可条目不出现在响应中 |
| 多实例一致性 | 轮询、消费、刷新、限流全部落 Postgres 并用行锁/原子 upsert，双实例交替轮询结果一致 |

## 技术栈

- Node.js 22（原生 TypeScript 类型剥离运行，无构建步骤）
- 原生 `node:http`，无 Web 框架
- `pg`（PostgreSQL 16）
- `zod`（请求与上游响应校验）
- `vitest`（真实 Postgres + 进程内假钉钉，`fileParallelism: false`）

## 目录结构

```
apps/identity-gateway/
├── migrations/                 # 仅作用于 idp schema
│   ├── 001_init.sql
│   └── 002_market_catalog.sql
├── src/
│   ├── main.ts                 # 进程入口：配置 → 连接探活 → 迁移 → 监听
│   ├── migrate-cli.ts          # 独立迁移命令
│   ├── config.ts               # fail-closed 配置解析 + 固定安全参数
│   ├── db.ts                   # 连接池、探活、迁移 checksum 校验
│   ├── devices.ts              # 设备码事务状态机
│   ├── sessions.ts             # session / refresh family / 吊销
│   ├── tokens.ts               # user_code、SHA-256、access token 签名
│   ├── org.ts                  # 组织同步、身份解析、许可、市场过滤
│   ├── idp/dingtalk.ts         # 钉钉 provider（无 mock 分支，仅 baseUrl 注入）
│   ├── http.ts                 # 安全头、请求体限制、鉴权、错误映射
│   ├── pages.ts                # 核对/确认/拒绝/结果页
│   └── routes/                 # device / session / catalog
├── dev/fake-dingtalk/          # 可复现假钉钉（server.ts + fixtures/org.json）
├── scripts/
│   ├── seed-demo.ts            # 演示许可种子（幂等）
│   └── e2e-demo.ts             # 完整端到端演示
└── test/                       # 配置、设备码、令牌会话、市场组织
```

## 部署方法

### 1. 准备 Postgres

任意可连的 PostgreSQL 16 实例即可；网关只创建和读写 `idp` schema，不需要 `public` 权限。

### 2. 必需环境变量

| 变量 | 说明 |
| --- | --- |
| `IDP_DATABASE_URL` 或 `DATABASE_URL` | Postgres 连接串；也可用 `PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE` |
| `IDP_TOKEN_SIGNING_KEY` | access token 签名密钥，**至少 32 字符** |
| `IDP_PUBLIC_BASE_URL` | 网关对外地址，用于核对页链接与钉钉回调；生产必须 https 且禁止回环 |
| `ASTER_ENV` | `production` / `development` / `test` |
| `ASTER_DEP_IDP_DINGTALK_MODE` | `mock` / `real`；不填时按 `config/external-deps.manifest.json` 或环境缺省 |
| `ASTER_DEP_IDP_DINGTALK_APP_ID` / `..._APP_SECRET` | `real` 模式必需，缺失即启动失败 |
| `IDP_ORG_ALLOWLIST` | 允许登录的 corpId 列表（逗号分隔）；生产必填 |
| `IDP_ORG_NAME` | 组织展示名，默认 `DingTalk 组织` |
| `IDP_HOST` / `IDP_PORT` | 默认 `127.0.0.1:8790` |

`mock` 模式还**必须**显式给出三个假钉钉地址（缺失即启动失败，不做隐式回落）：

```
IDP_DINGTALK_AUTH_BASE_URL=http://127.0.0.1:4319
IDP_DINGTALK_API_BASE_URL=http://127.0.0.1:4319
IDP_DINGTALK_CORP_BASE_URL=http://127.0.0.1:4319
```

### 3. 迁移与启动

```bash
pnpm --filter @powercollab/identity-gateway migrate
pnpm --filter @powercollab/identity-gateway start
```

启动顺序为：解析配置（失败即 `exit 1`）→ `SELECT 1` 探活 → 执行/校验迁移 → 监听。缺失 Postgres、签名密钥、钉钉真凭证时**直接失败**，不回落内存库或 mock。

### 4. 本地演示（假钉钉）

```bash
# 终端 1：假钉钉
pnpm --filter @powercollab/identity-gateway fake-dingtalk

# 终端 2：迁移 + 启动网关（env 见上）
pnpm --filter @powercollab/identity-gateway migrate
pnpm --filter @powercollab/identity-gateway start

# 终端 3：一条命令跑完整链路的端到端演示（自带假钉钉、种子、限流重置）
pnpm --filter @powercollab/identity-gateway demo
```

### 5. 测试

```bash
IDP_TEST_DATABASE_URL=postgresql://... pnpm --filter @powercollab/identity-gateway test
```

测试必须连接真实 Postgres，**不使用 pg-mem 或内存库**；数据库不可达时测试直接失败。

## 端点契约

所有响应均带 `cache-control: no-store`、`nosniff`、`referrer-policy: no-referrer`、`x-frame-options: DENY`。

### `POST /auth/device/code`

请求：

```json
{ "deviceId": "dev-1", "deviceName": "MacBook", "appVersion": "0.1.0" }
```

响应 `200`（camelCase 为客户端权威字段，snake_case 为文档别名，二者同值）：

```json
{
  "deviceCode": "dc_xxx",
  "userCode": "ABCD-1234",
  "verificationUri": "http://gateway/auth/device/verify?user_code=ABCD-1234",
  "expiresIn": 300,
  "interval": 5,
  "device_code": "dc_xxx",
  "user_code": "ABCD-1234",
  "verification_uri": "http://gateway/auth/device/verify?user_code=ABCD-1234",
  "expires_in": 300
}
```

**`deviceCode` 明文只在此响应出现一次**，数据库仅存其 SHA-256；后续轮询、页面、日志均不回显。

错误：`400 AUTH-2001`（参数非法）、`429 AUTH-2009`（单 IP 每分钟 >10 次）。

### `POST /auth/device/token`

请求：`{ "deviceCode": "dc_xxx" }`

未授权时 `200`：

```json
{ "status": "pending", "interval": 5 }
```

`status` ∈ `pending | authorized | denied | expired | used | unknown`。

轮询过快返回 `429`：

```json
{ "status": "slow_down", "error": "slow_down", "interval": 5, "code": "AUTH-2009" }
```

授权成功返回 `200`，且该次轮询**立即把事务消费为 used**：

```json
{
  "status": "authorized",
  "tokens": {
    "accessToken": "idp1.xxx.yyy",
    "refreshToken": "rt_xxx",
    "expiresInSec": 900,
    "corpId": "ding-demo-corp"
  },
  "user": {
    "userId": "u-1001", "unionId": "un-1001", "displayName": "张三",
    "title": "高级工程师", "deptIds": [7], "status": "active"
  },
  "orgId": "ding-demo-corp",
  "orgName": "示例集团",
  "deptId": 7,
  "deptPath": "示例集团/研发部",
  "roles": ["analyst"],
  "clearance": "L3"
}
```

### `GET /auth/device/verify?user_code=ABCD-1234`

浏览器核对页。`user_code` 大小写不敏感；不带参数时渲染手输表单。

- `200`：确认页（含确认/拒绝两个表单，核对码以隐藏字段回传）
- `400 AUTH-2003`：无效/不存在（统一错误，减少枚举信号）
- `410`：核对码已过期
- `409`：核对码已被处理
- `423 AUTH-2010`：尝试次数超限，核对码已被锁定并置为 denied

### `POST /auth/device/verify/confirm`

表单 `user_code=...`，`302` 跳转到钉钉授权页（`state` 一次性绑定到设备事务）。

### `POST /auth/device/verify/deny`

表单 `user_code=...`，`200` 页面；设备下次轮询得到 `denied`，不签发任何令牌。

### `GET /auth/dingtalk/callback?code=&state=`

服务端完成：消费一次性 `state` → 用授权码换 userAccessToken → 校验组织白名单 → 拉取 corpToken 并全量同步组织 → 拉取当前用户 → 解析身份 → 标记设备事务 authorized。页面只显示结果，不输出令牌。

### `POST /auth/refresh`

请求：`{ "refreshToken": "rt_xxx", "deviceId": "可选" }`

响应 `200`：

```json
{
  "tokens": { "accessToken": "idp1.xxx.yyy", "refreshToken": "rt_new", "expiresInSec": 900, "corpId": "..." },
  "sessionId": "..."
}
```

- 每次刷新都轮换 refresh token，旧 token 标记 `retired`。
- 旧 token 再次出现（重放）→ `401 AUTH-2008`，**整个 refresh 家族与 session 一并撤销**。
- `deviceId` 可选；传入时必须与会话绑定值一致，否则按重放处理。

### `POST /auth/logout`

请求：`{ "refreshToken": "可选" }`，可同时携带 `Authorization: Bearer <accessToken>`。

响应恒为 `200 { "ok": true }`。按 refresh token 或 access token 定位会话并真正吊销家族与 session；未知 token 视为幂等成功。

### `GET /auth/session`

`Authorization: Bearer <token>`，与客户端逐字段对齐：

- `idp1.` 前缀 → 按 access token 校验，过期返回 `401 AUTH-2004`，吊销返回 `401 AUTH-2008`；
- `rt_` 前缀（客户端 `restore()` 的实际用法）→ 只读校验 refresh token，**不轮换**，返回新的 access token；
- 无效 refresh token / 已轮换 / 家族已撤销 → `401 AUTH-2008`（客户端按“会话无效”静默回登录页）；
- 网关不可达由传输层表现为网络错误（客户端映射 AUTH-2002 并保留本地凭证），与 401 明确区分。

响应 `200`：

```json
{
  "status": "valid",
  "authenticated": true,
  "tokens": {
    "accessToken": "idp1.xxx.yyy",
    "refreshToken": "rt_xxx",
    "expiresInSec": 900,
    "corpId": "ding-demo-corp"
  },
  "user": {
    "userId": "u-1001", "unionId": "un-1001", "displayName": "张三",
    "title": "高级工程师", "deptIds": [7], "status": "active"
  },
  "orgId": "ding-demo-corp",
  "orgName": "示例集团",
  "deptId": 7,
  "deptPath": "示例集团/研发部",
  "roles": ["analyst"],
  "clearance": "L3",
  "session": { "sessionId": "...", "deviceId": "...", "createdAt": "...", "lastSeenAt": "...", "expiresAt": "..." },
  "org": { "orgId": "ding-demo-corp", "name": "示例集团" },
  "dept": { "deptId": 7, "path": "示例集团/研发部" },
  "entitlements": ["clearance.L3", "license.base", "license.docs", "license.pro", "role.analyst"],
  "serverTime": "..."
}
```

`tokens` 只在 refresh token 恢复路径出现；用 access token 查询时省略该字段（客户端不使用该路径）。

### `GET /org/sync/full`

需要 access token。返回 `orgId / orgName / orgVersion / syncedAt / departments / members / licenses / requester / serverTime`，字段与客户端 `parseOrgSnapshot` 对齐：

- `syncedAt`：毫秒时间戳（number）
- `licenses`：字符串数组，只含「org 级 ∪ 当前请求者」，不会把其他成员的许可下发
- `departments[]`：`{ deptId, name, parentId, path, order, status }`，`path` 是人类可读路径（`示例集团/研发部`）
- `members[]`：`{ userId, displayName, title, deptIds, status, modifiedAt }`，`status` ∈ `active | left | disabled`

`orgVersion` 是部门与成员集合的 SHA-256，可用于客户端判断快照是否变化。

### `GET /market/plugins`、`GET /market/skills`

需要 access token。返回：

```json
{ "kind": "plugin", "total": 3, "items": [ ... ], "entitlements": ["license.base", "license.pro"], "requester": "u-1001" }
```

条目字段：`id / name / version / summary / kind / requiredLicense / updatedAt`。`requiredLicense` 为 `null` 表示公开条目；其余只有调用者（org 级 ∪ user 级许可）持有对应许可时才返回，**无许可条目不会以隐藏标记的形式出现**。

### 错误码

| 码 | HTTP | 含义 |
| --- | --- | --- |
| `AUTH-2001` | 400/413/415 | 请求参数或请求体非法 |
| `AUTH-2002` | 502 | 钉钉上游失败（retryable） |
| `AUTH-2003` | 400 | 核对码/登录事务无效或已失效 |
| `AUTH-2004` | 401 | access token 过期 |
| `AUTH-2006` | 403 | 组织不在白名单 / 账号不在通讯录 / 已停用 |
| `AUTH-2008` | 401 | 令牌无效、会话已吊销、refresh 重放 |
| `AUTH-2009` | 429 | 限流或轮询过快 |
| `AUTH-2010` | 423 | 核对码尝试次数超限 |
| `AUTH-2013` | 启动期 | 回调地址非法（生产回环、非 https、带路径） |
| `ORG-3001` | 409/502 | 组织尚未同步 / 同步失败 |
| `ORG-3003` | 502 | 通讯录脏数据（缺 userid/unionid） |

## 关键逻辑

1. **device_code 一次性**：明文仅创建响应返回；库内 `device_code_hash` 唯一；授权后首次轮询在 `FOR UPDATE` 事务内把状态改为 `used` 并写 `consumed_at`，并发轮询只有一个实例能成功消费。
2. **user_code 防枚举**：8 位字符集去掉 `0/O/1/I`；5 分钟 TTL；单 IP 每分钟 10 次创码、每 10 分钟 20 次核对页访问；单码最多 5 次确认尝试，超限即锁定为 denied；查找统一返回 `AUTH-2003`。
3. **access/refresh**：access token 是 `idp1.<payload>.<hmac-sha256>`，TTL 固定 900 秒；服务端只存 refresh 的 SHA-256；刷新在行锁内轮换，任何旧 token 重放都会撤销 family + session。
4. **凭证隔离**：`appKey/appSecret` 只存在于服务端进程环境；客户端所有请求体/响应体均不含凭证（测试断言响应与日志中不存在）。
5. **fail-closed**：`loadConfig` 在缺 Postgres、缺签名密钥、real 模式缺钉钉凭证、生产使用 mock、生产回调为回环或非 https 时抛 `ConfigError`，`main.ts` 以非 0 退出。
6. **多实例一致性**：轮询时间戳、事务状态、refresh 家族、限流计数全部落库；双实例共享同一 Postgres，交替轮询看到一致状态，且授权只能被消费一次。
7. **市场过滤**：每次请求实时读取 `idp.entitlements`（org ∪ user），许可被撤销后下一次请求立即不可见。

## 假钉钉与真实切换

- `mock`：`dev/fake-dingtalk/server.ts` 实现与钉钉一致的端点形态（`/oauth2/auth`、`/v1.0/oauth2/userAccessToken`、`/v1.0/contact/users/me`、`/v1.0/oauth2/accessToken`、`/topapi/v2/department/listsub`、`/topapi/v2/user/list`），夹具在 `dev/fake-dingtalk/fixtures/org.json`，随仓库提交。
- `real`：把模式设为 `real` 并提供 `ASTER_DEP_IDP_DINGTALK_APP_ID/_APP_SECRET` 即可，provider 自动使用钉钉官方域名；代码中不存在"只有测试能过"的分支，mock 与 real 共用同一套请求/校验逻辑，仅 baseUrl 不同。

## 作者

Sam（@sam）
