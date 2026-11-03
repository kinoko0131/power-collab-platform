# K3 身份网关契约（客户端实际消费版）

> 本文描述**桌面客户端已实现并实际消费**的 HTTP 契约，服务端可据此逐字段实现。
> 客户端实现位置：[gateway-client.ts](file:///tmp/auth-identity/apps/desktop/src/main/services/auth/gateway-client.ts)、
> [device-flow.ts](file:///tmp/auth-identity/apps/desktop/src/main/services/auth/device-flow.ts)、
> [session-manager.ts](file:///tmp/auth-identity/apps/desktop/src/main/services/auth/session-manager.ts)。
> 网关基址：`ASTER_IDP_GATEWAY_BASE_URL`（末尾 `/` 会被去掉；不含路径前缀）。
> 本文只覆盖客户端消费的字段；服务端多返回的字段会被忽略，不会导致失败。

## 0. 通用约定

| 项 | 约定 |
| --- | --- |
| 协议 | HTTP/HTTPS，请求与响应均为 `application/json` |
| 请求头 | 恒带 `accept: application/json`；需要身份时带 `Authorization: Bearer <token>` |
| 超时 | 单请求 `requestTimeoutMs ?? 10_000`（生产默认 10 秒）；超时按传输失败处理 |
| 自动重试 | **无**。唯一例外是设备码轮询（见 §2），以及登出待吊销补偿（见 §8） |
| 非 2xx 判定 | 先看响应体 `error`/`status` 的设备码状态字面量；其余交给统一 HTTP 映射（§9） |
| 必填字段缺失 | 抛 `ASTER-DEP-CONTRACT-MISMATCH`（依赖契约不匹配），**不落半成品、不猜默认** |
| 对象解析失败 | 响应体不是 JSON 对象时按空对象 `{}` 处理，随后因缺字段报契约不匹配 |

## 1. `POST /auth/device/code` — 申请设备码事务

### 请求体

| 字段 | 类型 | 可空 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `deviceId` | string（非空） | 否 | 是 | 设备标识（客户端取主机名；仅用于服务端识别设备） |
| `deviceName` | string（非空） | 否 | 是 | 展示用设备名，默认 `Aster Desktop` |
| `appVersion` | string | 否 | 否 | 客户端版本；不传则字段省略 |

### 2xx 响应体

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `deviceCode` | string（非空） | 否 | 轮询凭据，**仅驻留主进程内存**，禁止写日志/下发渲染层 |
| `userCode` | string（非空） | 否 | 用户核对码，可展示、可记录 |
| `verificationUri` | string（非空） | 否 | 用户完成授权的地址（客户端用系统浏览器打开） |
| `expiresIn` | number（秒，>0） | 否 | 事务有效期；缺失/非数字 → 契约不匹配 |
| `interval` | number（秒） | 否 | 轮询间隔；缺失或非正数 → 客户端按 5 秒；**客户端另有 500ms 下限** |

### 错误

非 2xx 且不带设备码状态字面量时，按 §9 统一映射。

## 2. `POST /auth/device/token` — 轮询登录结果

### 请求体

| 字段 | 类型 | 可空 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `deviceCode` | string（非空） | 否 | 是 | §1 返回的凭据；不携带任何 `Authorization` |

### 响应 `status` 五态字面量（**客户端只认这五个**）

| `status` | HTTP 建议 | 客户端行为 | 映射错误码 |
| --- | --- | --- | --- |
| `pending` | 200 | 非错误，按 `interval` 继续轮询 | 无 |
| `authorized` | 200 | 解析身份体并结束轮询 | 无 |
| `denied` | 400 | 终止，用户取消 | `AUTH-2005` |
| `expired` | 400 | 终止，事务过期 | `AUTH-2004` |
| `used` | 400 | 终止，事务已使用（重放） | `AUTH-2008` |

兼容别名（RFC 8628 风格，仅作等价识别，不新增状态）：
`authorization_pending`（等价 `pending`，允许以 4xx + `error` 字段表达）、
`access_denied`（等价 `denied`）、`expired_token`（等价 `expired`）。
另有 `slow_down`（2xx 或 4xx）→ `AUTH-2009`。
**其余任何值（含缺失）** → `AUTH-2003`（不存在/已作废，不区分以免枚举）。

### `authorized` 时的身份体（2xx）

| 字段 | 类型 | 可空 | 必需 | 说明 |
| --- | --- | --- | --- | --- |
| `tokens.accessToken` | string（非空） | 否 | 是 | 访问令牌，仅主进程内存 |
| `tokens.refreshToken` | string（非空） | 否 | 是 | 刷新令牌，仅以密文落盘 |
| `tokens.expiresInSec` | number（秒，>0） | 否 | 是 | 客户端夹紧到 `[1, 900]` |
| `tokens.corpId` | string | 否 | 否 | 缺失则不写入 |
| `user.userId` | string（非空） | 否 | 是 | |
| `user.unionId` | string（非空） | 否 | 是 | |
| `user.displayName` | string（非空） | 否 | 是 | |
| `user.title` | string | 否 | 否 | 缺失/非字符串 → `""` |
| `user.deptIds` | number[] | 否 | 是 | 非数字元素被丢弃 |
| `user.status` | `active` \| `left` \| `disabled` | 否 | 否 | 其他值/缺失 → `active` |
| `orgId` | string（非空） | 否 | 是 | |
| `orgName` | string（非空） | 否 | 是 | |
| `deptId` | number | 否 | 是 | |
| `deptPath` | string（非空） | 否 | 是 | |
| `roles` | string[] | 否 | 是 | 非字符串元素被丢弃 |
| `clearance` | `L1` \| `L2` \| `L3` \| `L4` | 否 | 否 | 其他值/缺失 → `L1` |

## 3. `GET /auth/session` — 启动恢复会话校验

### 请求

- 方法/路径：`GET /auth/session`
- 头：`Authorization: Bearer <refreshToken>`（**携带刷新令牌，不是访问令牌**）
- 体：无
- 用途：进程重启后判断本地 refreshToken 是否仍有效；这是**唯一的恢复路径**，
  客户端不存在"用 accessToken 恢复"的分支。

### 2xx 响应体

与 §2 `authorized` 身份体**完全相同**（`tokens` 为**强依赖**：缺 `tokens`/`accessToken`/`refreshToken` 即契约不匹配）。
因此服务端必须在 2xx 时同时返回 `tokens` 与身份信息。

额外可选的 `status` 字段：`invalid` | `revoked` | `expired` | `not_found` ——
出现任一值即视为**会话无效**（客户端返回 `unauthenticated`，静默回登录页，不弹错误）。

### 状态码语义

| 状态 | 客户端行为 |
| --- | --- |
| 2xx（含 `tokens` 与身份体） | `restored`：重建会话 |
| 2xx 且 `status ∈ {invalid, revoked, expired, not_found}` | `unauthenticated`：清本地密文，静默回登录页 |
| 401 / 403 / 404 | `unauthenticated`（视为会话无效；404 不区分"端点未部署"） |
| 429 / 423 / 503 / 409 / 5xx | 抛对应可重试错误；启动编排记为失败 |
| 网络不可达 / 超时 | `offline`：**保留本地凭证**，提示"离线，稍后重试"，绝不要求重扫 |
| 2xx 但字段缺失 | `ASTER-DEP-CONTRACT-MISMATCH`；启动编排按 `unauthenticated` 处理（不删凭证） |

## 4. `POST /auth/refresh` — 刷新令牌

### 请求体

| 字段 | 类型 | 可空 | 必填 |
| --- | --- | --- | --- |
| `refreshToken` | string（非空） | 否 | 是 |

### 2xx 响应体

`tokens` 可位于**根对象**或**`tokens` 子对象**（客户端两者都接受）：

| 字段 | 类型 | 可空 | 必需 | 说明 |
| --- | --- | --- | --- | --- |
| `accessToken` | string（非空） | 否 | 是 | |
| `refreshToken` | string（非空） | 否 | 是 | 轮换后的新令牌 |
| `expiresInSec` | number（秒，>0） | 否 | 是 | 客户端夹紧到 `[1, 900]` |
| `corpId` | string | 否 | 否 | |

### 错误

`400` + `code = "invalid_grant"`（**精确匹配**，非子串）→ `AUTH-2004`；
`401` → `AUTH-2008`（`code = "AUTH-2008"` 或 `details.reason = "refresh-replay"`）否则 `AUTH-2003`；
其余按 §9。

## 5. `POST /auth/logout` — 吊销刷新令牌

### 请求体

| 字段 | 类型 | 可空 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `refreshToken` | string | 是 | 否 | 有令牌时传；无令牌时客户端发送空对象 `{}` |

### 2xx 响应

响应体被忽略；任意 JSON 均可（建议 `{"ok":true}`）。

### 错误语义

| 状态 | 客户端行为 |
| --- | --- |
| 2xx | 视为已吊销 |
| 401（`AUTH-2003`） | 视为已吊销（令牌本就失效） |
| 400 且 `code="invalid_grant"`（`AUTH-2004`） | 视为已吊销 |
| 400 其他 / 403 / 404 / 409 / 423 / 429 / 5xx | 视为**待补吊销**：本地令牌已清，refreshToken 密文写入 `auth.revoke.pending.<hash>` |
| 网络不可达 / 超时 | 同上（待补吊销） |

待补吊销由三个时机补偿（见 §8），服务端需保证吊销是幂等的。

## 6. `GET /org/sync/full` — 组织全量同步

### 请求

- 方法/路径：`GET /org/sync/full`
- 头：`Authorization: Bearer <accessToken>`
- 体：无

### 2xx 响应体

| 字段 | 类型 | 可空 | 必需 | 说明 |
| --- | --- | --- | --- | --- |
| `orgId` | string（非空） | 否 | 是 | |
| `orgName` | string（非空） | 否 | 是 | |
| `version` | string | 否 | 否 | 与 `orgVersion` 等价；两者都缺 → 客户端以 `orgId-<时间戳>` 兜底 |
| `orgVersion` | string | 否 | 否 | 同上（优先 `version`） |
| `syncedAt` | number（毫秒时间戳） | 否 | 否 | 缺失 → 客户端当前时间 |
| `licenses` | string[] | 否 | 否 | 缺失 → `[]`；非字符串元素被丢弃 |
| `departments` | 对象数组 | 否 | 是 | 缺/非数组 → 契约不匹配 |
| `members` | 对象数组 | 否 | 是 | 缺/非数组 → 契约不匹配 |

`departments[]`：

| 字段 | 类型 | 可空 | 必需 | 说明 |
| --- | --- | --- | --- | --- |
| `deptId` | number | 否 | 是 | |
| `name` | string（非空） | 否 | 是 | |
| `parentId` | number | 否 | 是 | |
| `path` | string（非空） | 否 | 是 | |
| `order` | number | 否 | 否 | 缺失 → `0` |
| `status` | `active` \| `deleted` | 否 | 否 | 其他值/缺失 → `active` |

`members[]`：

| 字段 | 类型 | 可空 | 必需 | 说明 |
| --- | --- | --- | --- | --- |
| `userId` | string（非空） | 否 | 是 | |
| `displayName` | string（非空） | 否 | 是 | |
| `title` | string | 否 | 否 | 缺失 → `""` |
| `deptIds` | number[] | 否 | 是 | 缺/非数组 → 契约不匹配 |
| `status` | `active` \| `left` \| `disabled` | 否 | 否 | **未知/缺失一律按 `disabled`**（最保守），并记一条告警 |
| `modifiedAt` | number（毫秒时间戳） | 否 | 否 | 缺失 → `0` |

### 状态码语义

| 状态 | 客户端行为 |
| --- | --- |
| 2xx | 解析全量快照（任一元素缺字段 → 整体失败，不覆盖缓存） |
| 404 | 视为**端点尚未部署**，返回 `null`，调用方保留最小快照，不报错 |
| 403 | `ORG-3004`（无组织同步权限） |
| 401 | `AUTH-2003` |
| 其他 4xx/5xx | `ORG-3001`（可重试） |
| 网络不可达 / 超时 | `ORG-3001`（可重试） |

## 7. 设备码轮询的时序与重试

- 首次轮询前必须等 `max(interval, 500ms)`；服务端返回 `interval` 为 0/缺失时客户端用 5 秒。
- 轮询在 `expiresIn` 到期时由客户端本地终止并返回 `AUTH-2004`（不等服务端）。
- `pending` 不是错误，不写错误日志、不改变登录态。
- 无其他自动重试：`/auth/code`、`/auth/refresh`、`/auth/session`、`/org/sync/full` 均单次调用。

## 8. 待补吊销的补偿时机

`POST /auth/logout` 未成功（见 §5）时，refreshToken 密文以
`auth.revoke.pending.<sha256(deviceId)[0..16]>` 落盘，并在以下时机补发：

1. 应用启动（`RevokeRetryHook.start()` 立即补一次）；
2. 每 30 秒定时补一次；
3. 系统从睡眠/休眠恢复（`powerMonitor.on('resume')`）。

补发成功即删除待吊销密文；`401/403/404` 之外的失败只保留、**不写日志**（避免离线期间刷日志）；
成功时记一条 `auth.logout.revoke_retry`。

## 9. 统一 HTTP 失败映射

| HTTP | 条件 | 领域码 |
| --- | --- | --- |
| 429 | — | `AUTH-2009` |
| 423 | — | `AUTH-2010` |
| 503 | — | `AUTH-2012` |
| 409 | — | `AUTH-2007` |
| 403 | `phase=auth` | `AUTH-2006` |
| 403 | `phase=org` | `ORG-3004` |
| 401 | 响应体 `code` **精确等于** `AUTH-2008`（大小写不敏感），或 `details.reason = "refresh-replay"` | `AUTH-2008` |
| 401 | 其他 | `AUTH-2003` |
| 400 | 响应体 `code` **精确等于** `invalid_grant` | `AUTH-2004` |
| 400 | 其他 | `AUTH-2001` |
| ≥500 / 未知 | — | `AUTH-2002` |
| 传输失败 | 取消（aborted） | `AUTH-2005` |
| 传输失败 | 其他（超时/连接失败） | `AUTH-2002` |

归属 `phase=org` 的端点在传输失败时改映射为 `ORG-3001`。

## 10. 客户端不做的事（服务端需自行保证）

- 不校验 `tokens.expiresInSec` 的上限语义，只夹紧到 900 秒；服务端可签发更长 TTL，但客户端会提前刷新。
- 不做令牌家族级别的重放检测；`used` / `AUTH-2008` 的判定完全依赖服务端。
- 不在客户端持久化 `accessToken`；重启后仅凭 `refreshToken` 恢复。
