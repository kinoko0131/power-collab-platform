# 25 市场服务端 API

> 文档编号：25
> 版本：v0.1
> 状态：待评审
> 作者：Sam（@sam）
> 日期：2026-11-02
> 上游：`04-技术架构方案.md` §11（Marketplace）、`23`（插件签名）、`24`（Skill 分发）、`26`（模板库）
> 适用：私有化部署的**单一市场服务**，同时承载插件、Skill、模板三类包（`type` 区分）。首期无公网市场。

---

## 0. 通用约定

### 0.1 基础

| 项 | 约定 |
|---|---|
| Base URL | `https://<market-host>/api/v1`（内网 HTTPS，强制 TLS 1.2+） |
| 版本 | 路径版本 `v1`；破坏性变更升 `v2`，旧版保留 ≥ 6 个月 |
| 编码 | UTF-8，JSON；下载/上传用 `application/octet-stream` / `multipart/form-data` |
| 时间 | ISO-8601 UTC，如 `2026-11-02T08:00:00Z` |
| ID | `packageId` 为反向域名；`versionId` 为服务端生成的 ULID |
| 分页 | 游标：`?cursor=<opaque>&limit=20`（limit 1–100，默认 20） |
| 排序 | `sort=relevance|updatedAt|downloads`；默认 `relevance` |
| 幂等 | 写接口支持 `Idempotency-Key`（UUIDv4），24h 内同键返回首次结果 |
| 追踪 | 响应头 `X-Trace-Id`；请求可带 `X-Request-Id` |
| 压缩 | 响应 `gzip/br`，>1KB 启用 |

### 0.2 鉴权

| 场景 | 方式 |
|---|---|
| 客户端读接口 | `Authorization: Bearer <client_access_token>`（由身份服务签发，含 orgId/userId/roles） |
| 开发者写接口 | `Authorization: Bearer <developer_token>` + `X-Publisher-Key-Id`（签名校验由服务端完成） |
| 管理端审核 | 同上 + 角色 `market_reviewer` |
| 服务间 | mTLS + 服务令牌（不复用用户令牌） |

令牌缺省权限最小化：读接口只返回调用者**可见**的包（组织/部门/密级/角色过滤）。

### 0.3 统一错误结构

```
{
  "error": {
    "code": "MK-1403",
    "message": "permission denied",
    "details": { "field": "orgId", "reason": "org mismatch" },
    "traceId": "tr-8f3c...",
    "retryable": false
  }
}
```

### 0.4 与 `15-数据模型与接口清单.md` 的关系（必须遵守）

- `15` 定义的是**客户端 ↔ 身份/网关**的对外最小面（路径无 `/api/v1` 前缀，错误码用符号枚举）。
- 本文定义的是**市场子系统**的完整 REST 面，部署时挂载在网关的 `/market` 命名空间下。
- 对外（客户端）仍以 `15` 的路径与符号错误码为准；本文的 `MK-*` 为子系统内部码，网关负责映射。

| 本文接口 | 对外（15）路径 | 说明 |
|---|---|---|
| `GET /packages` | `GET /market/packages` | 等价 |
| `GET /packages/{id}` | `GET /market/packages/{id}` | 等价 |
| `GET /packages/{id}/versions` | `GET /market/packages/{id}/versions` | 等价 |
| `POST /packages/{id}/versions/{v}/download-token` | 同路径（挂 `/market`） | 请求体增 `orgId`，15 的 `deviceId` 保留 |
| `POST /publish` | `POST /market/packages` | 本文为草稿态，15 为一次性上传；实现取本文 |
| `GET /revocations` | `GET /market/revocations` | 字段 `level` ↔ 15 的 `severity` |
| `GET /policies/effective` | `GET /me` 的 `policies` 子集 | 市场侧策略为扩展字段 |
| 审核/灰度/吊销 | `/admin/...` | 15 未定义，本文新增 |

| 本文错误码 | 对外符号码 |
|---|---|
| `MK-1001 / 1421 / 1422 / 1423` | `VALIDATION_FAILED` |
| `MK-1401` | `AUTH_REQUIRED` / `TOKEN_EXPIRED` |
| `MK-1403 / 1451` | `FORBIDDEN` / `PACKAGE_REVOKED` / `TEMPLATE_CLASSIFICATION_DENIED` |
| `MK-1404` | `NOT_FOUND` |
| `MK-1409 / 1410` | `VERSION_CONFLICT` |
| `MK-1412` | `SIGNATURE_INVALID` |
| `MK-1429 / 1430` | `RATE_LIMITED` |
| `MK-1500 / 1503` | `INTERNAL` / `SERVICE_UNAVAILABLE` |

### 0.5 HTTP 状态映射

| HTTP | 语义 |
|---|---|
| 200 | 成功 |
| 201 | 创建成功（发布/提交） |
| 202 | 已接受（异步扫描） |
| 204 | 成功无内容（删除/撤销确认） |
| 304 | 未修改（ETag 命中） |
| 400 | 参数错误 |
| 401 | 未认证/令牌失效 |
| 403 | 无权限/策略拒绝 |
| 404 | 不存在或不可见（**不可见一律 404，防探测**） |
| 409 | 版本冲突/状态冲突 |
| 412 | 前置条件失败（签名/审核状态） |
| 422 | 校验失败（schema/权限声明） |
| 429 | 限流 |
| 500/503 | 服务端错误/维护 |

---

## 1. 接口清单

| # | 方法 | 路径 | 用途 | 权限 |
|---|---|---|---|---|
| 1 | GET | `/packages` | 列表/搜索 | 读 |
| 2 | GET | `/packages/{packageId}` | 详情 | 读 |
| 3 | GET | `/packages/{packageId}/versions` | 版本列表 | 读 |
| 4 | GET | `/packages/{packageId}/versions/{version}` | 版本详情 | 读 |
| 5 | POST | `/packages/{packageId}/versions/{version}/download-token` | 获取一次性下载令牌 | 读 + 策略 |
| 6 | GET | `/download/{token}` | 下载包体 | 令牌 |
| 7 | GET | `/packages/{packageId}/versions/{version}/attestation` | 取签名与哈希链 | 读 |
| 8 | GET | `/keys/{keyId}` | 取发布者公钥 | 读 |
| 9 | GET | `/revocations` | 增量撤销列表 | 读 |
| 10 | GET | `/policies/effective` | 企业有效策略 | 读 |
| 11 | POST | `/publish` | 创建上架草稿 | 开发者 |
| 12 | POST | `/publish/{submissionId}/submit` | 提交审核 | 开发者 |
| 13 | GET | `/publish/{submissionId}` | 查询提交状态 | 开发者 |
| 14 | GET | `/reviews/queue` | 审核队列 | 审核员 |
| 15 | POST | `/reviews/{submissionId}/decision` | 审核结论 | 审核员 |
| 16 | POST | `/packages/{packageId}/rollout` | 灰度配置 | 管理员 |
| 17 | POST | `/packages/{packageId}/yank` | 下架 | 管理员 |
| 18 | POST | `/packages/{packageId}/revoke` | 吊销 | 安全管理员 |
| 19 | GET | `/audit/events` | 审计检索 | 审计员 |
| 20 | GET | `/health` | 健康检查 | 匿名（限内网） |

---

## 2. 读接口字段

### 2.1 `GET /packages`

请求参数：

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `type` | enum | `plugin` | `plugin/skill/template` |
| `q` | string | — | 名称/描述/标签检索，≤ 100 字符 |
| `category` | string | — | 分类过滤 |
| `scope` | enum | — | `org/dept/user`（服务端按调用者可见范围再过滤） |
| `tags` | string[] | — | 逗号分隔，AND |
| `sort` | enum | `relevance` | 见 §0.1 |
| `cursor` / `limit` | — | — | 分页 |
| `includeDeprecated` | bool | false | 是否含已弃用 |

响应字段（`items[]`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `packageId` | string | 反向域名/模板 ID |
| `type` | enum | 包类型 |
| `displayName` | object | `{zh-CN, en-US?}` |
| `summary` | object | 一句话 |
| `latestVersion` | string | 最新稳定版 |
| `publisher` | object | `{id,name,verified}` |
| `classification` | enum | `public/internal/secret/confidential` |
| `iconUrl` | string | 签名 CDN 地址或内网相对路径 |
| `downloads` | int | 去重安装数（近 90 天） |
| `rating` | number | 0–5，保留 1 位 |
| `updatedAt` | string | 最新版本发布时间 |
| `status` | enum | `published/deprecated/yanked/revoked` |
| `tags` | string[] | ≤ 8 |
| `compatible` | bool | 与调用者客户端版本兼容 |
| `installState` | enum | `not_installed/installed/update_available/blocked` |

响应头：`ETag`、`Cache-Control: private, max-age=60`。
`nextCursor` 为空表示结束。

### 2.2 `GET /packages/{packageId}`

响应（`detail`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| 基本信息 | — | 同列表项 |
| `description` | object | 详情（≤ 4000 字符） |
| `versions` | object[] | `{version, publishedAt, changelog, deprecated}`，最多 50 |
| `permissions` | object[] | `{key, risk, description, required}` |
| `contributes` | object | 命令/视图摘要 |
| `screenshots` | string[] | ≤ 5 |
| `limits` | object | 内存/网络限制 |
| `size` | int | 包体字节数 |
| `sha256` | string | 最新版本哈希 |
| `review` | object | `{reviewedAt, reviewerRole}`（不暴露审核人身份） |
| `policy` | object | `{allowed, blockedReason}` |
| `compatibility` | object | `{engineRange, apiVersion}` |
| `dependencies` | object[] | 插件/Skill 依赖解析结果 |
| `stats` | object | `{installs, activeUsers, failureRate}` |

### 2.3 `GET /packages/{packageId}/versions`

响应 `items[]`：`version`、`publishedAt`、`size`、`sha256`、`status`、`changelog`、`permissionsDiff`（相对上一版）、`yankedReason?`。

### 2.4 `POST /packages/{packageId}/versions/{version}/download-token`

请求：

```
{ "clientVersion": "2.3.1", "platform": "darwin", "orgId": "org-123" }
```

响应：

| 字段 | 类型 | 说明 |
|---|---|---|
| `token` | string | 一次性令牌，≤ 256 字符 |
| `url` | string | `https://<host>/api/v1/download/{token}` |
| `expiresAt` | string | 签发后 5 分钟 |
| `sha256` | string | 期望哈希（客户端必须复核） |
| `size` | int | 字节数 |
| `signatureUrl` | string | `attestation` 端点 |
| `maxDownloads` | int | 默认 1，企业策略可 3 |

拒绝条件：未授权密级、包被吊销、版本不兼容、超出配额（默认 50 次/用户/小时）。

### 2.5 `GET /download/{token}`

- 校验令牌、绑定客户端指纹（IP 段 + TLS 会话不做强绑定，仅记录）。
- 响应必须带 `Content-SHA256` 头；客户端校验失败即丢弃。
- 令牌使用一次即失效；失败重试需重新申请。

### 2.6 `GET /packages/{packageId}/versions/{version}/attestation`

响应：

```
{
  "contentHash": "sha256:<hex>",
  "manifestHash": "sha256:<hex>",
  "publisherSignature": { "keyId": "...", "algorithm": "ed25519", "signedAt": "...", "signature": "base64" },
  "marketSignature": { "keyId": "...", "signedAt": "...", "signature": "base64", "reviewStatus": "approved" },
  "chain": [ { "level": "publisher" }, { "level": "market" }, { "level": "enterprise-root" } ],
  "revoked": false
}
```

### 2.7 `GET /revocations`

请求：`?since=<cursor>&type=plugin|skill|template`
响应：

| 字段 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | `{packageId, version, sha256, level, reason, revokedAt}` |
| `level` | enum | `L1_soft` / `L2_hard` / `L3_kill`（见 §6） |
| `nextCursor` | string | 下次增量起点 |
| `snapshotAt` | string | 本次快照时间 |

客户端默认轮询 15 分钟；离线使用最近快照，超过 7 天按 23 §6.3 处理。

### 2.8 `GET /policies/effective`

响应：

| 字段 | 类型 | 说明 |
|---|---|---|
| `orgId` | string | 组织 |
| `allowedTypes` | string[] | 允许的包类型 |
| `blockedPackages` | string[] | 黑名单 |
| `allowedPublishers` | string[] | 发布者白名单（空=不限制） |
| `permissionPolicy` | object | 权限点允许/禁止（如 `file.read.outside=false`） |
| `maxClassification` | enum | 客户端可安装的最高密级 |
| `forceInstall` | object[] | 强制安装列表 `{packageId, version}` |
| `allowOfflineImport` | bool | 是否允许离线包导入 |
| `updatedAt` | string | — |

客户端必须缓存并在每次启动/每 6 小时刷新；不可达时使用上次策略，超过 72 小时进入“受限模式”（仅已安装可用，禁止新安装）。

### 2.9 `GET /audit/events`

参数：`from`、`to`、`actorId`、`packageId`、`action`、`cursor`。
事件类型：`install`、`uninstall`、`activate`、`denied`、`publish`、`review`、`rollout`、`yank`、`revoke`、`download`。
字段：`eventId`、`at`、`actor{id,role}`、`orgId`、`packageId`、`version`、`action`、`result`、`traceId`。
**不得**包含用户代码、文件路径明文、提示词。

---

## 3. 写接口字段

### 3.1 `POST /publish`（创建草稿）

`Content-Type: multipart/form-data`

| 部分 | 必填 | 说明 |
|---|---|---|
| `meta` | 是 | JSON：`{type, packageId, version, displayName, description, classification, changelog, permissions, engine}` |
| `package` | 是 | 包体（≤ 20MB） |
| `screenshots[]` | 否 | ≤ 5 |
| `sourceArchive` | 否 | 源码包（企业强制，用于复核） |

响应 `201`：`{ submissionId, status: "draft", scanStatus: "pending", uploadUrl? }`

约束：`packageId + version` 已存在 → `409 MK-1409`；发布者未注册 → `403 MK-1403`；包体哈希与 `meta` 不符 → `422 MK-1422`。

### 3.2 `POST /publish/{submissionId}/submit`

请求：`{ "reviewNote": "...", "requestedChannel": "stable|beta" }`
响应 `202`：`{ status: "scanning", estimatedSeconds: 120 }`
前置：草稿完整、签名有效、扫描未失败。

### 3.3 `GET /publish/{submissionId}`

响应：`status`（`draft/scanning/scan_failed/review_pending/approved/rejected/signed/published`）、`scan`（`{passed, findings[]}`，findings 只给摘要与规则 ID）、`review`（`{queuePosition, slaDueAt}`）、`rejectionReason?`。

### 3.4 `GET /reviews/queue`（审核员）

参数：`type`、`classification`、`risk`、`cursor`。
响应项：`submissionId`、`packageId`、`version`、`publisher`、`scanSummary`、`permissionsDiff`、`slaDueAt`、`assignedTo?`。

### 3.5 `POST /reviews/{submissionId}/decision`

请求：

```
{
  "decision": "approve" | "reject" | "changes_requested",
  "reasonCode": "SCAN_RISK" | "PERMISSION_EXCESS" | "POLICY" | "QUALITY" | "OTHER",
  "note": "≤ 500 字",
  "classificationConfirmed": "internal"
}
```

响应：`{ status, nextState, signedAt? }`
权限：`market_reviewer`；**不得**审核自己发布的包（服务端强校验，`403`）。

### 3.6 `POST /packages/{packageId}/rollout`

请求：`{ "version": "1.2.0", "stages": [5, 25, 100], "audience": {"orgIds": [...], "deptIds": [...], "roles": [...]}, "minClientVersion": "2.3.0", "autoPromote": false }`
响应：`{ rolloutId, status: "active", currentStage: 0 }`
规则：每阶段最短观察 24h；失败率 > 2% 自动回滚上一阶段并告警。

### 3.7 `POST /packages/{packageId}/yank`

请求：`{ "version": "1.2.0", "reason": "...", "scope": "version" | "package" }`
效果：停止新安装；已安装保留可用（除 `revoke`）。响应 `204`。

### 3.8 `POST /packages/{packageId}/revoke`

请求：`{ "version": "...", "level": "L1_soft|L2_hard|L3_kill", "reason": "...", "evidence": "..." }`
权限：`security_admin`，需二次确认（请求头 `X-Confirm-Token`，由一次性确认接口签发）。

---

## 4. 错误码

| 码 | HTTP | 含义 | 可重试 | 客户端处理 |
|---|---|---|---|---|
| `MK-1001` | 400 | 参数缺失/格式错误 | 否 | 提示修正 |
| `MK-1002` | 400 | 游标非法 | 否 | 从首页重新拉取 |
| `MK-1401` | 401 | 令牌缺失/过期 | 是（刷新后） | 触发刷新或重新登录 |
| `MK-1403` | 403 | 无权限/策略拒绝 | 否 | 展示策略来源与管理员入口 |
| `MK-1404` | 404 | 不存在或不可见 | 否 | 按“不可见”提示，不暴露存在性 |
| `MK-1409` | 409 | 版本冲突（同版本已存在） | 否 | 提示更换版本号 |
| `MK-1410` | 409 | 状态冲突（重复提交/审核中） | 否 | 刷新状态 |
| `MK-1412` | 412 | 签名前置条件不满足 | 否 | 重新签名 |
| `MK-1413` | 412 | 未被批准即请求发布 | 否 | 等待审核 |
| `MK-1421` | 422 | manifest/元数据校验失败 | 否 | 按字段提示 |
| `MK-1422` | 422 | 哈希不一致 | 否 | 重新打包 |
| `MK-1423` | 422 | 权限声明超出策略 | 否 | 移除权限 |
| `MK-1429` | 429 | 限流 | 是（退避） | 指数退避，最多 3 次 |
| `MK-1430` | 429 | 下载配额耗尽 | 是（次日） | 提示配额 |
| `MK-1451` | 451 | 合规拦截（密级/地域/组织） | 否 | 提示不可用原因（不泄露细节） |
| `MK-1500` | 500 | 内部错误 | 是 | 上报 traceId |
| `MK-1503` | 503 | 维护/过载 | 是 | 退避 + 使用缓存 |
| `MK-1601` | 400 | 撤销列表游标过期 | 是（全量） | 重新全量拉取 |
| `MK-1602` | 409 | 撤销级别降级被拒 | 否 | 提级或走审批 |

---

## 5. 发布流程状态机

```
DRAFT → SUBMITTED → SCANNING → ┬ SCAN_FAILED → (修改后重新提交)
                              └ REVIEW_PENDING → ┬ APPROVED → SIGNED → PUBLISHED
                                                 └ REJECTED / CHANGES_REQUESTED → DRAFT
PUBLISHED → DEPRECATED → YANKED / REVOKED
```

| 状态 | 触发 | 可执行 | 负责角色 | SLA |
|---|---|---|---|---|
| `DRAFT` | 创建/驳回 | 编辑、删除、重新上传 | 开发者 | — |
| `SUBMITTED` | 提交 | 撤回 | 开发者 | — |
| `SCANNING` | 自动 | 查看进度 | 系统 | ≤ 5 分钟（超时转人工） |
| `SCAN_FAILED` | 扫描发现问题 | 修改重提 | 开发者 | — |
| `REVIEW_PENDING` | 扫描通过 | 审核 | 审核员 | 3 个工作日 |
| `APPROVED` | 审核通过 | 自动签名 | 系统 | ≤ 1 分钟 |
| `SIGNED` | 签名完成 | 自动上架（或按灰度） | 系统 | ≤ 1 分钟 |
| `PUBLISHED` | 上架 | 灰度、下架 | 管理员 | — |
| `REJECTED` | 审核驳回 | 查看理由、重提 | 开发者 | — |
| `CHANGES_REQUESTED` | 需修改 | 修改重提 | 开发者 | — |
| `DEPRECATED` | 主动标记 | 停止推荐，仍可安装 | 管理员 | — |
| `YANKED` | 下架 | 停止新安装 | 管理员 | 立即 |
| `REVOKED` | 吊销 | 按级别禁用 | 安全管理员 | 立即（在线 15 分钟内） |

### 5.1 扫描项（自动）

| 类别 | 检查 | 失败级别 |
|---|---|---|
| 结构 | 包结构/大小/路径安全 | 阻断 |
| 代码 | 危险 API（`eval`、动态 import、原生模块） | 阻断 |
| 权限 | 声明与实际调用一致性 | 阻断/警告 |
| 依赖 | 未声明依赖、循环 | 阻断 |
| 恶意 | 已知特征、外联域名 | 阻断 |
| 质量 | manifest 完整性、图标/截图规格 | 警告 |
| 许可 | LICENSE 缺失/不兼容 | 阻断 |
| 密级 | 元数据密级与内容匹配（人工复核） | 警告 |

---

## 6. 灰度、下架与吊销

### 6.1 灰度

| 项 | 规则 |
|---|---|
| 阶段 | 5% → 25% → 100%，每阶段最短 24h |
| 受众 | 组织/部门/角色/客户端版本四维，取交集 |
| 回滚 | 失败率 > 2% 或崩溃率 > 0.5% 自动回滚上一阶段 |
| 一致性 | 同一用户始终落在同一版本（按 userId 哈希分桶） |
| 紧急通道 | 安全修复可跳阶段，需 `security_admin` 二次确认 |

### 6.2 下架（Yank）

| 维度 | 行为 |
|---|---|
| 新安装 | 禁止；详情页标记“已下架”并给出原因分类 |
| 已安装 | 继续可用；不再提示更新 |
| 搜索 | 默认不展示（`includeDeprecated=false`） |
| 恢复 | 管理员可恢复上架，需重新走审核（内容变更时） |

### 6.3 吊销（Revoke）三级

| 级别 | 含义 | 客户端行为 | 生效时限 |
|---|---|---|---|
| `L1_soft` | 停止新安装 | 禁止安装；已装保留 | 在线 15 分钟 |
| `L2_hard` | 禁用已装 | 立即停止激活、撤销权限、禁止工具调用；提示“因安全原因已禁用” | 在线 15 分钟 / 离线下次联网 |
| `L3_kill` | 强制移除 | 停止 → 提示 → 自动卸载（保留数据 7 天） | 在线 15 分钟；离线启动时阻断 |

规则：
- `L2/L3` 必须由安全管理员 + 另一位管理员双签（`403 MK-1403` 若单签）。
- 离线设备启动时先读本地撤销快照；快照 > 7 天且无网络，`L3` 包直接拒绝加载（fail-closed）。
- 所有吊销事件进审计，保留 ≥ 3 年。

---

## 7. 缓存与离线

| 对象 | 缓存 | TTL |
|---|---|---|
| 列表/详情 | 客户端本地 | 60s（在线）/ 24h（离线可读） |
| 包体 | 本地包缓存 | 保留最近 3 个版本 |
| 撤销列表 | 本地快照 | 7 天 |
| 策略 | 本地 | 72h 后进受限模式 |
| 公钥 | 本地 keyring | 随密钥轮换更新 |
| 下载令牌 | 不缓存 | 5 分钟 |

---

## 8. 验收要点

| 编号 | 验收点 |
|---|---|
| AC-25-01 | 不可见包统一 404，不泄露存在性 |
| AC-25-02 | 下载令牌一次性且 5 分钟过期，重放失败 |
| AC-25-03 | 包哈希不一致时客户端丢弃且不落盘 |
| AC-25-04 | 未审核通过/未签名包无法进入 `PUBLISHED`（状态机强校验） |
| AC-25-05 | 审核员不能审核自己的提交 |
| AC-25-06 | 灰度分桶稳定（同一用户 24h 内版本不变） |
| AC-25-07 | 撤销 L2 在线 15 分钟内生效；离线启动 fail-closed |
| AC-25-08 | 列表接口按组织/部门/密级过滤，构造越权请求 0 泄漏 |
| AC-25-09 | 审计事件不含代码/路径/提示词 |
| AC-25-10 | 限流触发返回 429 且带 `Retry-After` |
| AC-25-11 | 策略不可达 72h 后进入受限模式（禁止新安装） |
| AC-25-12 | 错误响应统一结构且含 traceId |

---

## 9. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 20 个接口、错误码、发布状态机、灰度与三级吊销 | Sam（@sam） |
