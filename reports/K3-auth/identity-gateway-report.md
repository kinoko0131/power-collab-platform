# K3-auth：服务端身份网关结项报告

## 结论

`apps/identity-gateway` 已完成并在本机真实运行：设备码登录事务、钉钉 OAuth（服务端换 token）、会话、refresh 轮换与家族复用检测、登出吊销、组织全量同步、按身份与许可过滤的市场下发全部可用。

- **真实 Postgres 验证通过**：PostgreSQL 16.4（本机 Docker，`127.0.0.1:55440`），使用独立 schema `idp`；迁移真实执行，测试与演示均打真实数据库，未使用 pg-mem / 内存库。
- **测试 41 项全绿**：`vitest` 连接真实 Postgres，进程内假钉钉，覆盖用户列出的 7 条安全要求及多实例一致性。
- **端到端演示 25 项全 PASS**：假钉钉 → device code → verify 确认 → authorized → session → 市场按身份过滤 → refresh 轮换 → 重放撤销家族 → logout 失效。
- **与客户端逐字段对齐**：以 `feat/auth-identity` @ `f393d5c` 的 `gateway-client.ts` 为权威契约；发现并修正了 4 处会直接接不上的形状（`deptPath` 类型、`/auth/session` 的 refresh-token 恢复、组织快照 `licenses`/`syncedAt` 形状）。
- **未签 `tests.lock.json`、未跑打包、未开 PR**；`packages/contracts` 未改动，契约登记见 [contract-requests.md](contract-requests.md)。

工作分支：`feat/identity-gateway`（worktree `/tmp/idp-gateway`，基线 `origin/main` @ `46a46d1`）。

## 与客户端契约的逐条比对结果

权威来源：`apps/desktop/src/main/services/auth/gateway-client.ts`、`device-flow.ts`、`auth-service.ts` 的 `restore()`/登出逻辑、`types.ts`、`auth-errors.ts`（客户端分支 commit `f393d5c`）。仓库内**不存在** `reports/K3-auth/gateway-contract.md`，因此以代码为准。

### 字段级清单（类型 / 可空性）

客户端 `GatewayIdentity`：

| 字段 | 客户端类型 | 可空 | 服务端 |
| --- | --- | --- | --- |
| `tokens.accessToken` | string（非空） | 否 | 有 |
| `tokens.refreshToken` | string（非空） | 否 | 有 |
| `tokens.expiresInSec` | number > 0 | 否 | 900 |
| `tokens.corpId` | string | 是 | orgId |
| `user.userId` / `unionId` / `displayName` | string（非空） | 否 | 有 |
| `user.title` | string（缺省 `''`） | 是 | 有 |
| `user.deptIds` | number[] | 否 | 有 |
| `user.status` | `active \| left \| disabled`（缺省 active） | 是 | `active`（停用账号在登录时即拒绝） |
| `orgId` / `orgName` | string（非空） | 否 | 有 |
| `deptId` | number | 否 | 有 |
| `deptPath` | string（非空，人类可读） | 否 | 有（如 `示例集团/研发部`） |
| `roles` | string[] | 否 | 有（缺省 `R-01`） |
| `clearance` | `L1\|L2\|L3\|L4` | 否 | 有（缺省 `L1`） |

设备码状态字面量：`pending`、`authorized`、`denied`、`expired`、`used`、`unknown`（客户端另把 `slow_down` 单独当限流信号）。`pending` 为 HTTP 200；`slow_down` 为 HTTP 429；`denied/expired/used/unknown` 均为 HTTP 200 的业务状态，其中 `used`/`expired` 不合并，`unknown` 不区分“不存在/已失效”。

`GET /org/sync/full` 的 `OrgSnapshot`：

| 字段 | 客户端类型 | 可空 | 服务端 |
| --- | --- | --- | --- |
| `orgId` / `orgName` / `orgVersion`（客户端也接受 `version`） | string（非空） | 否 | 有 |
| `syncedAt` | number（毫秒） | 否 | 有 |
| `departments[].deptId` / `parentId` / `order` | number | 否 | 有 |
| `departments[].name` / `path` | string（非空） | 否 | 有 |
| `departments[].status` | `active \| disabled`（缺省 active） | 是 | `active` |
| `members[].userId` / `displayName` | string（非空） | 否 | 有 |
| `members[].deptIds` | number[] | 否 | 有 |
| `members[].status` | `active \| left \| disabled` | 是 | `active` / `disabled` |
| `members[].modifiedAt` | number | 是 | `0` |
| `licenses` | string[] | 否 | 有（org ∪ 当前请求者） |

客户端特殊语义：

- `POST /auth/device/token` 的 `pending` 必须是 2xx，服务端不得用 4xx 表达“继续轮询”。
- `refresh` 返回的 `tokens` 用于替换本地凭证；家族撤销以 `AUTH-2008` + `details.reason="refresh-replay"` 标识。
- `GET /auth/session` 401/403/404 → 清本地凭证；网络错误/5xx → AUTH-2002，保留本地凭证；404 → 保留最小快照。本服务已实现该端点，只返回 2xx 或 401，不会用 5xx 表达“会话无效”。
- `GET /org/sync/full` 404 → 客户端返回 `null` 并保留最小快照；401 → AUTH-2003。本服务已实现，无 404 路径。

### 1. `POST /auth/device/code`

| 客户端消费字段 | 期望 | 服务端 |
| --- | --- | --- |
| `deviceCode` | 非空 string | 返回，且明文只出现这一次 |
| `userCode` | 非空 string | `ABCD-1234` 形制 |
| `verificationUri` | 非空 string | `publicBaseUrl + /auth/device/verify?user_code=...` |
| `expiresIn` | number > 0 | 300 |
| `interval` | number > 0 | 5 |

同时返回 snake_case 别名（`device_code/user_code/...`）满足文档契约，两套同值。

### 2. `POST /auth/device/token`

| 客户端语义 | 服务端行为 | 状态 |
| --- | --- | --- |
| `pending` 必须是非错误 | **HTTP 200** `{status:'pending'}`，不用 4xx | 对齐 |
| `slow_down` | HTTP 429 `{status:'slow_down', error:'slow_down', interval}` | 对齐 |
| `authorized` | 200，含完整 identity 与 `tokens` | 对齐 |
| `denied` | 200 `{status:'denied'}`（客户端映射 AUTH-2005） | 对齐 |
| `expired` | 200 `{status:'expired'}`（客户端映射 AUTH-2004），**不合并 used** | 对齐 |
| `used` | 200 `{status:'used'}`（客户端映射 AUTH-2008） | 对齐 |
| `unknown` | 200 `{status:'unknown'}`（客户端映射 AUTH-2003），不区分“不存在/无效” | 对齐 |
| authorized identity | `tokens{accessToken,refreshToken,expiresInSec,corpId?}`、`user{userId,unionId,displayName,title,deptIds:number[],status}`、`orgId/orgName`、`deptId:number`、`deptPath:string`、`roles:string[]`、`clearance` | 对齐（`deptPath` 由 ID 数组修正为人类可读字符串） |
| 不回显 device_code | 成功响应不含 `deviceCode` | 对齐（测试断言） |

### 3. `GET /auth/session`（客户端 `restore()`）

- 客户端用 **refreshToken 作 Bearer**，并要求 2xx 响应能被 `parseIdentity` 解析（即必须含 `tokens`）。
- 服务端已实现两条路径：
  - `rt_` 前缀 → 只读校验 refresh token，返回**新的 access token + 原 refresh token**，不轮换；无效 → `401 AUTH-2008`；
  - `idp1.` 前缀 → 常规 access 校验，过期 `401 AUTH-2004`、吊销 `401 AUTH-2008`。
- 客户端把 401 视为“会话无效”并清本地凭证；把网络失败视为 AUTH-2002 并保留本地凭证。服务端已实现该端点，因此**不会出现 404**；若未来临时下线，必须返回 404（客户端会保留最小快照），不可返回 5xx。此约束已写入 README。
- 响应包含 `status:'valid'`、`authenticated:true`、`tokens`（恢复路径）、`user`、`orgId/orgName`、`deptId`、`deptPath:string`、`roles`、`clearance`、`session`、`entitlements`。

### 4. `POST /auth/refresh`

客户端只发送 `{refreshToken}`，读取 `tokens.accessToken / refreshToken / expiresInSec / corpId`。服务端返回顶层 `tokens` 且每次轮换；重放旧 token 返回 `401 AUTH-2008`，`details.reason = "refresh-replay"`（可识别），并撤销整族与会话。

### 5. `POST /auth/logout`

客户端发送 `{}` 或 `{refreshToken}`，只要求 2xx。服务端恒返回 `200 {ok:true}` 并真正吊销家族 + session；未知 token 幂等成功。

### 6. `GET /org/sync/full`

| 客户端 `parseOrgSnapshot` 要求 | 服务端 |
| --- | --- |
| `syncedAt: number`（毫秒） | 已由 ISO 字符串改为毫秒数 |
| `licenses: string[]` | 已由对象数组改为字符串数组；只含「org 级 ∪ 当前请求者」，不泄露其他成员许可 |
| `departments[].path: string` | 已由 `1/7/8` 改为 `示例集团/研发部/运维组` |
| `departments[].order?: number` | 返回 `order` |
| `members[].status` | `inactive` 改为 `disabled`，与客户端 `active/left/disabled` 对齐 |
| `members[].modifiedAt?: number` | 返回 `0`（通讯录未提供） |
| 401 / 404 语义 | 401 → 客户端 AUTH-2003；端点已实现，无 404 |

### 建议客户端改动的字段（不两边各写一套，待确认）

1. **`auth-errors.ts` 的 401 映射**：`classifyHttpFailure` 以 `code.includes('revoked')` 判定 AUTH-2008，而服务端按 spec 返回 `code: 'AUTH-2008'`，字符串不含 `revoked` → 家族撤销会被误映射为 AUTH-2003。
   - 建议：按完整错误码集合匹配（`AUTH-2008` → AUTH-2008），或读取服务端新增的 `details.reason`。
   - 影响面：仅错误语义与提示文案；两条路径最终都要求重新登录，无安全弱化。
   - 服务端不改成 `code:'revoked'`，因为会违反 spec/27 的错误码表。
2. **`parseIdentity` 对 `/auth/session` 的 `tokens` 强依赖**：若将来客户端改用 access token 调 `/auth/session`，服务端无法提供 refresh 明文，解析会抛 `ASTER-DEP-CONTRACT-MISMATCH`。
   - 建议：会话恢复固定走 refreshToken；或在客户端为 session 响应放宽 `tokens` 必填。
3. **`parseMember` 的 status 兜底**：任何未知值都会落成 `active`。当前服务端已改为 `disabled`，无问题；建议后续改为严格枚举，避免未来适配器把停用成员显示为在职。
4. `deptPath` 必须是人类可读字符串（客户端用于最小快照的部门展示）。服务端已对齐；若客户端未来想用 ID 路径，需要同时改 `sessions` 与组织快照，不建议现在动。

## 安全要求逐条对照

| # | 要求 | 实现 | 对应测试 |
| --- | --- | --- | --- |
| 1 | device_code 只存哈希、授权后立即作废、一次性、不回显 | DB 仅 `device_code_hash`；`pollDevice` 在 `FOR UPDATE` 内把首次 authorized 轮询改为 `used` 并写 `consumed_at` | `device-flow.test.ts`：哈希入库、全表不含明文、二次轮询 used、成功响应不含 deviceCode |
| 2 | user_code `ABCD-1234`、短 TTL、限尝试、限速、大小写不敏感 | 5 分钟 TTL；单 IP 10 次/分创码、20 次/10 分核对；单码 5 次尝试后锁定为 denied；查找统一 AUTH-2003 | `device-flow.test.ts`：形制、lowercase、429、423、unknown 不区分 |
| 3 | access 15 分钟；refresh 轮换 + 家族复用检测 | access TTL 固定 900；refresh 仅存 SHA-256；重放旧 token → 撤销 family + session + 全部 token | `tokens-session.test.ts`：`exp-iat=900`、过期 2004、轮换 generation、重放后新旧 refresh 与旧 access 全部 401 |
| 4 | 客户端拿不到 appKey/appSecret | 凭证只在服务端 env；授权码换 token 全在服务端；响应与日志脱敏 | `market-org.test.ts`：响应 + 日志不含 appKey/appSecret/令牌 |
| 5 | 生产禁回环回调；缺配置 fail-closed | `resolvePublicBaseUrl` 生产强制 https + 非回环；缺 DB/签名密钥/real 凭证直接 `ConfigError`；production+mock → `ASTER-DEP-MODE-ILLEGAL` | `config.test.ts`（13 项） |
| 6 | 登出网关侧真正吊销；session 支持恢复 | logout 吊销 family/session；`/auth/session` 支持 refresh 恢复并签发新 access | `tokens-session.test.ts`：登出后 401、幂等登出、仅 access 登出、refresh 恢复 |
| 7 | 多实例一致性 | 轮询时间戳/状态、refresh 家族、限流计数全部落 PG；行锁 + 原子 upsert | `tokens-session.test.ts`：同库两实例交替轮询（B 的 last_polled 让 A 立即 slow_down；authorized 只能消费一次）、A 轮换/B 重放同样撤销家族 |

## Postgres 探测结果

- 容器 `powercollab-pg`（`postgres:16-alpine`），端口 `55440`，DSN `postgresql://power:power_dev_pw@127.0.0.1:55440/powercollab`。
- `SELECT version()`：`PostgreSQL 16.4 on x86_64-pc-linux-gnu`。
- 迁移真实执行：`001_init.sql`、`002_market_catalog.sql` 均 applied，checksum 校验通过；未触碰 `public` schema，未触碰 `apps/admin-server/**`。
- 未使用 `pg-mem` 或任何内存库。

## 跑过什么 / 没跑什么

跑过：

- `pnpm typecheck`（identity-gateway，含 src/scripts/dev/test）通过。
- `pnpm test`：41 项，真实 Postgres + 进程内假钉钉，全绿。
- `pnpm demo`：25 项 PASS（含数据库证据）。
- `pnpm gate:ipc-ledger`：契约 16 / preload 16 / 差集 0。
- `pnpm gate:no-skip`：通过（无 `.skip`）。
- `npx eslint apps/identity-gateway`：无报错。
- `git check-ignore`：`dev/fake-dingtalk/fixtures/org.json` 未被忽略；仓库内无 `*.pem`。

没跑（及原因）：

- **未跑真实钉钉**：用户尚未提供 AppKey/AppSecret；`real` 模式代码路径已实现并共用同一套请求/校验逻辑，但未对官方域名发起真实调用（无法验证，不伪造）。
- **未做压力/并发基准**：仅做了双实例交替轮询与并发消费的功能级验证，未做 k6/压测。
- **未跑打包、未开 PR、未签 `tests.lock.json`**：按要求。
- `tests.lock.json` 现状：`locked=23 checked=132 drift=113`（origin/main 既有基线漂移；`apps/identity-gateway` 测试未被该门禁扫描）。本任务不签署。

## 出网边界

- **客户端零出网**：桌面端只与本机/内网网关通信，不接触钉钉。
- **服务端出网**（仅 `real` 模式）：`https://login.dingtalk.com/oauth2/auth`、`https://api.dingtalk.com/v1.0/oauth2/userAccessToken`、`https://api.dingtalk.com/v1.0/contact/users/me`、`https://api.dingtalk.com/v1.0/oauth2/accessToken`、`https://oapi.dingtalk.com/topapi/v2/department/listsub`、`https://oapi.dingtalk.com/topapi/v2/user/list`。
- `mock` 模式全部指向显式注入的假钉钉地址，生产环境禁止 mock（启动失败）。
- 附件/组织数据均来自服务端拉取后落库，客户端通过网关读取，不存在客户端直连外部 API 的路径。

## 未做项

1. 真实钉钉凭证联调（待用户提供 AppKey/AppSecret；切换只需改 env，无需改代码）。
2. `packages/contracts` 的 `aster.v1.auth.*` 三面登记（文件所有权限制，已登记请求，需 K1/K2 签署）。
3. 生产级限流存储调优（当前固定窗口落 PG，满足功能与多实例一致性，未做热点分片）。
4. 组织同步增量模式（当前按需求实现全量覆盖写）。
5. `tests.lock.json` 签署（按要求留给非实现方）。

## 交付物

- 服务：`apps/identity-gateway`（`pnpm start` / `migrate` / `demo` / `fake-dingtalk` / `test`）。
- 迁移：`apps/identity-gateway/migrations/001_init.sql`、`002_market_catalog.sql`（仅 `idp` schema）。
- 端点契约与部署说明：[apps/identity-gateway/README.md](../../apps/identity-gateway/README.md)。
- 假钉钉与夹具（已提交、未被忽略）：`apps/identity-gateway/dev/fake-dingtalk/server.ts`、`fixtures/org.json`。
- 端到端演示：`apps/identity-gateway/scripts/e2e-demo.ts`；许可种子 `scripts/seed-demo.ts`。
- 测试：`test/config.test.ts`、`test/device-flow.test.ts`、`test/tokens-session.test.ts`、`test/market-org.test.ts`、`test/helpers.ts`。

## 演示证据摘要

```
PASS  device_code 仅以 SHA-256 入库（长度 64 且非明文）
PASS  u-1001 可见需 license.pro 的插件  (pc.plugin.basic, pc.plugin.docs, pc.plugin.pro)
PASS  u-1002 看不到需 license.pro 的插件  (pc.plugin.basic)
PASS  旧 refresh 重放被拒绝（401）  (AUTH-2008)
PASS  重放后整个家族被撤销（新 refresh 同样 401）
PASS  家族撤销后会话立即失效
PASS  登出后会话失效（访问 /auth/session 返回 401）
结果：全部通过
```

作者：Sam（@sam）
