# 47 企业管理式 Agent 市场架构

> 文档编号：47（46 已被《国企办公模板库内容清单》占用，顺延）
> 版本：v0.4
> 状态：待评审（方案稿，不含实现）
> 作者：Sam（@sam）
> 日期：2026-11-03
> 上游：`15`（对外接口）、`23`（插件 SDK）、`24`（Skills）、`25`（市场服务端 API）、`26`（模板库）、`29`（版本管理）、`30`（依赖仿真）、`45`（运营后台）
> 范围：企业内部 500–1000 人规模、私有化部署、单一企业租户。**不含**公网市场、计费、跨租户。

---

## 0. 文档定位与现状基线

### 0.1 本文解决什么问题

现有仓库已经有三块地基，但**没有把它们连成一条可运行的市场链路**：

- 身份网关能"按许可过滤并展示"市场条目，但条目是迁移写入的静态产品数据，没有版本、包体、签名、审核、下载。
- 运营后台能"只读列出"包与模板，没有任何发布、审核、上下架、许可配置能力。
- 桌面端能判定许可，但没有市场模块，也没有插件安装/加载实现。

本文只回答"应该建成什么样、边界在哪、如何验收"，不定义具体代码实现。

### 0.2 现状事实（已逐条读码核对）

| # | 事实 | 证据（路径:行） |
|---|---|---|
| F-01 | 身份网关提供 `GET /market/plugins`、`GET /market/skills`，按登录会话的 `orgId/userId` 过滤 | `apps/identity-gateway/src/routes/catalog.ts:23-38`、`src/app.ts:39-53` |
| F-02 | 过滤规则为「`required_license` 为空（公开）或命中许可集合」，只取 `status='published'` | `apps/identity-gateway/src/org.ts:290-322` |
| F-03 | 网关许可表只有 `subject_type ∈ ('org','user')`，即 **org ∪ user 两级**；`role.*`、`clearance.*` 是从 `license_key` 前缀解析出来的，不是独立列 | `apps/identity-gateway/migrations/001_init.sql:60-68`、`src/org.ts:191-199` |
| F-04 | 市场目录表 `idp.market_items` 字段仅 `kind/item_id/name/version/summary/required_license/status/updated_at`，主键 `(kind,item_id)`；无多版本、无包体、无签名、无审核 | `apps/identity-gateway/migrations/001_init.sql:70-81` |
| F-05 | 演示数据：`pc.plugin.pro` 需 `license.pro`，`pc.plugin.docs` 需 `license.docs`，`pc.skill.review` 需 `license.pro`；`u-1001` 有 pro/docs，`u-1002` 只有基础许可 | `apps/identity-gateway/migrations/002_market_catalog.sql`、`scripts/seed-demo.ts:13-35`、`test/market-org.test.ts:71-104` |
| F-06 | 运营后台 `ADMIN_ENDPOINTS` 恰为 12 条；其中市场/模板只有 `GET /market/packages`、`GET /templates` 两条只读列表 | `packages/contracts/src/admin-api.ts:259+`、`apps/admin-server/src/http/routes/directory-routes.ts:138-184`、`packages/contracts/test/admin-api.test.ts:35` |
| F-07 | 运营后台另有 3 条非台账路由 `/auth/dingtalk/start`、`/auth/dev/session`、`/auth/logout`，不计入 12 条 | `apps/admin-server/src/http/routes/auth-routes.ts:128-130` |
| F-08 | 后台许可表 `license(subject_type ∈ ('user','role'), resource_type, resource_id, effect ∈ ('allow','deny'))`，**deny 优先**；与网关的 org/user 白名单模型不同 | `apps/admin-server/migrations/0001_init.sql`（`license` 表）、`src/http/guard.ts:52-79` |
| F-09 | 后台角色矩阵已有 `package`/`template`/`entitlement`/`report` 资源位；`package` 目前全员只读，`template` 由 `ADM-TPL` 写 | `apps/admin-server/src/domain/policy.ts:32-107` |
| F-10 | 后台 `package` 与 `template` 是两张独立的只读演示表；`package.type` 只允许 `plugin|skill`，不含 `template` | `apps/admin-server/migrations/0001_init.sql` |
| F-11 | 桌面端 IPC 契约基线当前 **40 条**（`chore/auth-contracts-device-code` 分支已新增 `auth.login.cancel`、`auth.startupState`；该两条在集成分支尚未合并，合并后以 40 为准），无任何市场通道；`market.install`/`template.apply` 在 spec/15 §7 被明确列为"M0 规划项，不并入基线" | `packages/contracts/src/ipc/registry.ts:49-88`、`/private/tmp/auth-contracts/packages/contracts/src/ipc/auth.ts`、`docs/spec/15-数据模型与接口清单.md:924` |
| F-12 | 桌面端错误码按域分组登记，已有 CORE/IPC/AGENT/TASK/WORKSPACE/FS/MODEL/SETTINGS/AUTH/ORG，无 NET/MARKET 域 | `packages/contracts/src/errors.ts:26-36` 及后续分组 |
| F-13 | updater 已实现 Ed25519 验签、`keyId` 查找、规范化 JSON、密钥环增量轮换、`sequence` 防重放 | `apps/desktop/src/main/services/updater/manifest.ts:181-260`、`config-loader.ts:14-32` |
| F-14 | `packages/extension-host` 仅有 `.gitkeep`；桌面端 `apps/desktop/src` 搜索无 `market`/`entitlement`/`ExtensionHost` 实现代码 | `packages/extension-host/.gitkeep` |
| F-15 | 通用依赖注册表不存在；现有 `dependency-registry` 只服务于身份登录（`apps/desktop/src/main/services/auth/dependency-registry.ts`） | 同路径 |
| F-16 | spec/25 已定义 20 条市场 REST 接口（含发布、审核、灰度、下架、吊销、下载令牌、审计），状态"待评审"，**尚无实现** | `docs/spec/25-市场服务端API.md:104-127` |
| F-17 | spec/26 把模板定义为独立包格式 `.trtpl`、独立元数据、双层审批（内容 + 合规） | `docs/spec/26-国企模板库.md:58-166` |
| F-18 | spec/23 定义插件包 `.trplug`、manifest、`integrity`、`signature.json`、20MB 上限、Capability Broker | `docs/spec/23-插件SDK规范.md:29-88`、`:308-344` |
| F-19 | spec/24 定义 Skill 为声明式包（`skill.yaml` + `SKILL.md`），自身无权限，脚本必须跑在插件宿主内 | `docs/spec/24-Skills规范.md:9-28`、`:186-188` |

### 0.3 与任务描述的三处偏差（必须先纠正）

| 任务描述 | 仓库事实 | 处理 |
|---|---|---|
| "已有 `ext-host`（扩展宿主进程）" | F-14：当前只有空目录 `packages/extension-host`，无进程实现；spec/23 有设计 | 本文把 ext-host 作为**目标态**，P0 需先交付最小宿主；在"待核实项"标注 |
| "已有许可判定函数" | F-02/F-03：网关实际是 `loadEntitlements()` + 列表内联过滤，仓库中不存在任务描述所用的函数名（U-02 已自查结案） | 本文统一使用"许可判定"一词，只引用实际符号 `loadEntitlements()` |
| "桌面端没有市场模块，只有许可判定输入" | F-11/F-14：桌面端连许可输入都未接入市场，仅有 AUTH/ORG 许可快照 | P0 需补齐"许可快照 → 市场可见性"链路 |

### 0.4 与既有 spec 的关系

```
spec/15  对外最小面（/market/*、符号错误码）
spec/25  市场子系统完整 REST 面（20 接口、MK-* 内部码、状态机）
spec/26  模板专属元数据、双审状态机、可见性判定
spec/23  插件包格式、Capability Broker、签名
spec/24  Skill 形态、渐进加载、冲突
spec/29  updater 签名与回滚（本文复用其信任机制）
spec/45  组织/角色/许可模型（本文复用其四级主体语义）
spec/47  本文：把以上拼成一条企业内可运行的市场链路，并收敛口径
```

**本文与 spec/25 的差异是刻意的**：25 面向"通用市场"（含配额、评分、百分比灰度）；47 面向"企业内部分发"（无额度、无计费、只做可用/不可用）。

---

## 1. 领域模型

### 1.1 实体关系

```
Organization 1 ── n Entitlement（org/dept/role/user 四类主体）
Package 1 ── n Version 1 ── n ChannelAssignment（stable/canary）
Package 1 ── n Review（每次提交一条审核记录）
Version 1 ── n Install（设备/用户安装记录）
任意写操作 1 ── 1 AuditEvent（哈希链）
```

### 1.2 为什么这样选

1. **Package 与 Version 分表**：版本不可变是企业分发的前提。若把版本塞进 Package 行内，发布新版本就会覆盖旧字段，无法回答"用户装的是哪个包体、哈希是多少"。
2. **Channel 不是 Version 的属性，而是独立指派**：同一个 Version 可以先在 canary 通道对 1 个部门开放，再提升到 stable 全员。若把 channel 写进 Version，提升就是"改版本行"，破坏不可变性。
3. **Entitlement 独立于 Package**：许可是"人对资源"的绑定，不是包字段。包只声明 `requiredLicense`（或 `requiredTags`），判定发生在请求时，便于即时回收。
4. **Install 与 Entitlement 分离**：企业内可能出现"已安装但许可被回收"的中间态，必须能表达"装上但不可用"。
5. **AuditEvent 独立且只追加**：复用后台已有的哈希链模型（`apps/admin-server/src/domain/audit-chain.ts`），市场动作必须进同一条链，不能另开一套日志。

### 1.3 三类包：同一实体还是分表

**结论：同一 `Package` 主实体 + `kind` 判别 + 按 kind 的扩展表；不做完全分表。**

| 方案 | 优点 | 代价 |
|---|---|---|
| A. 三张独立表（plugin/skill/template） | 各类字段强类型、约束清晰 | 列表/搜索/许可/审计/下载要写三套；跨类排序困难；`/market/packages` 需 UNION |
| B. 一张表 + `kind` + JSON 扩展 | 一套检索/许可/审计 | 字段无约束，易漂移 |
| **C. 主表 + `kind` + 扩展表（推荐）** | 一套公共面，三类各自约束 | 多一次 JOIN；需保证 kind 与扩展表一致 |

推荐 C 的理由：三类共享 90% 的生命周期（发布→审核→签名→上下架→许可→下载→安装→审计），差异集中在 payload 与审批环节。spec/25 §1 已把 `type` 作为同一市场的过滤维度；spec/26 的模板又确实需要独立元数据与双审。C 同时满足两者。

具体：
- `package`：公共字段（含 `kind`）。
- `package_version`：公共版本字段（含 `payloadHash`、`manifestHash`、`signatureKeyId`）。
- `plugin_manifest` / `skill_manifest`：类型专属的 manifest 投影（便于审核查询，不替代包内 manifest）。
- `template_meta` / `template_variable`：模板专属元数据与变量 schema（对应 spec/26 §2.3、§6.3）。
- 模板审批走 `review.stage ∈ (content, compliance)`；插件/Skill 只有 `stage=security`。

### 1.4 字段清单

#### Package

| 字段 | 类型 | 必填 | 约束/说明 |
|---|---|---|---|
| `packageId` | text | 是 | 反向域名或 `pc.plugin.*`；全局唯一，发布后不可改 |
| `kind` | enum | 是 | `plugin` / `skill` / `template` |
| `displayName` | jsonb | 是 | `{zh-CN, en-US?}`，≤ 60 字 |
| `summary` | jsonb | 是 | ≤ 200 字 |
| `publisherId` | text | 是 | 企业内发布者（部门或用户） |
| `publisherVerified` | bool | 是 | 是否通过企业发布者认证 |
| `ownerDeptId` | text | 是 | 责任部门，用于离职/撤并追溯 |
| `classification` | enum | 是 | `L1/L2/L3/L4`，**不可缺省**（spec/26 P-01） |
| `requiredLicense` | text | 否 | 空 = 公开；非空 = 命中该 license_key |
| `requiredTags` | text[] | 否 | 与许可取交集（用于"仅某岗位可用"） |
| `status` | enum | 是 | `draft/reviewing/published/deprecated/yanked/revoked` |
| `latestStableVersion` | text | 否 | 冗余字段，发布事务内更新 |
| `latestCanaryVersion` | text | 否 | 同上 |
| `createdAt/updatedAt` | timestamptz | 是 | — |

#### PackageVersion

| 字段 | 类型 | 必填 | 约束/说明 |
|---|---|---|---|
| `packageId` | text | 是 | 联合主键 |
| `version` | text | 是 | 严格 semver；联合主键；**不可变** |
| `channel` | enum | 是 | `stable/canary`（发布时确定，提升靠指派表，不改本列） |
| `manifestHash` | char(64) | 是 | 规范化 manifest 的 sha256 |
| `payloadHash` | char(64) | 是 | 除 `signature.json` 外全部文件的 sha256（spec/23 §2 `integrity`） |
| `sizeBytes` | int | 是 | ≤ 上限（见 §2.4） |
| `signatureKeyId` | text | 是 | 与 updater 同一 keyId 体系 |
| `signatureStatus` | enum | 是 | `verified/unsigned/invalid/revoked`（不落 `unknown`） |
| `scanStatus` | enum | 是 | `pending/passed/failed` |
| `reviewStatus` | enum | 是 | `pending/approved/rejected/changes_requested` |
| `yankedReason` | text | 否 | 下架原因分类 |
| `publishedAt` | timestamptz | 否 | 首次发布成功时间 |

唯一约束：`UNIQUE(packageId, version)`；再校验 `UNIQUE(payloadHash)` 可发现"换名重传同一包体"。

#### ChannelAssignment

| 字段 | 类型 | 说明 |
|---|---|---|
| `packageId` / `version` | text | 指向具体版本 |
| `channel` | enum | `stable/canary` |
| `audienceType` | enum | `org/dept/role/user/all` |
| `audienceId` | text | 为空表示该类型全体 |
| `percent` | int | P1 固定 100；百分比灰度放 P2 或不做 |
| `effectiveFrom/To` | timestamptz | 到期自动失效 |
| `createdBy` | text | 操作人 |

唯一约束：`UNIQUE(packageId, version, channel, audienceType, audienceId)`。

#### Entitlement

| 字段 | 类型 | 说明 |
|---|---|---|
| `entitlementId` | text | ULID |
| `subjectType` | enum | `org/dept/role/user` |
| `subjectId` | text | 对应实体 ID |
| `resourceType` | enum | `package/skill/template`（用于跨类授权） |
| `resourceId` | text | 包 ID 或 `*` |
| `licenseKey` | text | 下发给客户端的许可键，如 `license.pro` |
| `effect` | enum | `allow/deny` |
| `reason` / `grantedBy` | text | 审计追溯 |
| `expiresAt` | timestamptz | 空 = 长期；到期即时失效 |

唯一约束：`UNIQUE(subjectType, subjectId, resourceType, resourceId, licenseKey)`。

#### Install

| 字段 | 类型 | 说明 |
|---|---|---|
| `installId` | text | ULID |
| `orgId` / `userId` / `deviceId` | text | 三元定位 |
| `packageId` / `version` | text | — |
| `payloadHash` / `signatureKeyId` | text | 来源 pinning，加载时复核 |
| `sourceChannel` | enum | `stable/canary/offline` |
| `state` | enum | `installing/installed/disabled/pendingUninstall/removed` |
| `installedAt` / `lastLoadedAt` | timestamptz | — |
| `failureCode` | text | 失败原因码（不含文件路径） |

#### Review

| 字段 | 类型 | 说明 |
|---|---|---|
| `reviewId` | text | ULID |
| `packageId` / `version` | text | — |
| `stage` | enum | `security`（插件/Skill）/ `content` / `compliance`（模板双审） |
| `decision` | enum | `approve/reject/changes_requested` |
| `reasonCode` | enum | `SCAN_RISK/PERMISSION_EXCESS/POLICY/QUALITY/OTHER` |
| `reviewerId` / `reviewerRole` | text | 必须与提交人不同人（强校验） |
| `note` | text | ≤ 500 字 |
| `decidedAt` | timestamptz | — |

#### AuditEvent

沿用后台 `audit_event` 的字段与哈希链（`prev_hash + 规范化字段串`，`apps/admin-server/migrations/0001_init.sql`、`src/domain/audit-chain.ts`）。市场只新增 `action` 取值：`market.publish / market.review / market.promote / market.yank / market.revoke / market.entitle.grant / market.entitle.revoke / market.install / market.uninstall / market.download`。**禁止**新增表或第二套哈希链。

### 1.5 与现有存储的收敛

| 现有 | 目标 | 迁移策略 |
|---|---|---|
| `idp.market_items` | 拆为 `package` + `package_version` + `channel_assignment` | 保留为**视图**给旧接口，避免破坏 `GET /market/plugins` 契约 |
| `admin-server.package` | 与 `package` 合并（同 schema `market`） | 演示数据迁入，字段映射见 §6.6 |
| `admin-server.template` | 并入 `package(kind=template)` + `template_meta` | 保留只读接口 `/templates` 的响应形状 |
| `idp.entitlements`（org/user） | 扩为四级 `entitlement` | 增加 `dept/role` 两列允许值；历史行不变 |
| `admin-server.license`（user/role + allow/deny） | 合并为同一判定函数 | 只做语义归一，不物理删除；双写期禁止 |

**【待拍板 D-5】** 上述收敛是否同库同 schema。推荐同一 Postgres 实例、`market` 独立 schema，理由见 §9 D-1。

---

## 2. 包格式

### 2.1 三类包的容器

| kind | 后缀 | 容器 | 依据 |
|---|---|---|---|
| plugin | `.trplug` | zip | spec/23 §1 |
| skill | `.trskill` | zip（`skill.yaml` + `SKILL.md` + 资源） | spec/24 §1 |
| template | `.trtpl` | zip（`template.json` + `content/` + `variables.json`） | spec/26 §3 |

三者统一要求：根目录含 `manifest.json`（模板可为 `template.json`，但**必须**同时提供只读投影 `manifest.json` 供市场统一解析）、`signature.json`、`CHANGELOG.md`。

### 2.2 manifest 必填字段（三类并集）

| 字段 | plugin | skill | template | 约束 |
|---|---|---|---|---|
| `schemaVersion` | 是 | 是 | 是 | `"1.0"` |
| `kind` | 是 | 是 | 是 | 与 Package 一致 |
| `id` | 是 | 是 | 是 | 全局唯一，发布后不可改 |
| `name` / `summary` | 是 | 是 | 是 | 双语对象 |
| `version` | 是 | 是 | 是 | 严格 semver |
| `publisher` | 是 | 是 | 是 | `{id,name,verified}` |
| `engine.client` | 是 | 是 | 是 | 兼容客户端版本范围 |
| `permissions` | 是 | 否 | 否 | 见 §3 |
| `capabilities` | 是 | 否 | 否 | 命令/视图/工具贡献点 |
| `entry` | 是 | 否 | 否 | `main.js` |
| `integrity` | 是 | 是 | 是 | `{algorithm:"sha256", hash}` |
| `classification` | 是 | 是 | 是 | `L1–L4` |
| `owner` | 是 | 是 | 是 | `{deptId,userId,contact}` |
| `review.required` | 是 | 是 | 是 | 模板强制 `content+compliance` |
| `variables` | 否 | 否 | 是 | 模板变量 schema（spec/26 §6.3） |
| `renderEngine` | 否 | 否 | 是 | `docx-v1/pptx-v1/xlsx-v1/md-v1/scaffold-v1` |

未列出的字段由各 spec 现有定义继续约束，本文不重复。

### 2.3 版本不可变

强规则：

1. `(packageId, version)` 一旦存在，**任何**再次上传都拒绝，即使字节完全相同；错误码 `MK-1409` → 对外 `VERSION_CONFLICT`。
2. 已发布版本禁止原地修改 manifest、包体、签名；只能发新版本。
3. "撤回草稿"只允许 `draft/scan_failed/rejected` 状态；已进入 `published` 的版本只能 `yank/revoke`。
4. 版本号禁止复用：即使旧版本被 `yank`，该版本号也不可重新发布。

验收可判定：对同一 `(packageId,version)` 连续两次 `POST /publish`，第二次必须返回 `409`，且 `package_version` 该键计数恒为 1。

### 2.4 完整性哈希与体积上限

| 项 | 规则 |
|---|---|
| `payloadHash` | 对 zip 内除 `signature.json` 外全部条目按「路径字典序 + 内容」计算 sha256；路径必须规范化（禁 `..`、绝对路径、符号链接） |
| `manifestHash` | 对规范化 manifest JSON（键递归排序、无空白、UTF-8、`\n`）计算 sha256 |
| 校验点 | 上传时、下载后、安装前、每次加载（见 §4.1） |
| 体积上限 | plugin ≤ 20MB（解压 ≤ 60MB，spec/23 §1）；skill ≤ 20MB（建议值，待核实）；template ≤ 50MB（spec/26 §3） |
| 条目数上限 | plugin ≤ 2000；skill ≤ 500；template ≤ 2000 |
| 单文件上限 | 50MB；超过拒绝 |

### 2.5 签名方案（复用 updater，不造第二套）

**复用对象**：`apps/desktop/src/main/services/updater/manifest.ts` 的 Ed25519 验签、`keyId` 查找、规范化 JSON、`verifyKeyring` 增量轮换；`config-loader.ts:14-32` 的信任密钥加载。

**不复用的部分**：updater 的 `sequence` 语义属于"发布清单防重放"，市场包的防重放改为 `(packageId, version, payloadHash)` 三元组 + 服务端版本序。

签名载荷（规范化 JSON）：

```json
{
  "kind": "plugin",
  "packageId": "pc.plugin.pro",
  "version": "3.0.2",
  "manifestHash": "<64 hex>",
  "payloadHash": "<64 hex>",
  "keyId": "market-2026-11",
  "signedAt": "2026-11-03T00:00:00Z"
}
```

`signature.json`：

```json
{
  "schemaVersion": 1,
  "keyId": "market-2026-11",
  "algorithm": "ed25519",
  "manifestHash": "<64 hex>",
  "payloadHash": "<64 hex>",
  "signature": "<base64>",
  "marketSignature": { "keyId": "enterprise-root-2026", "reviewStatus": "approved", "signature": "<base64>" }
}
```

密钥体系：

| 角色 | 用途 | 轮换 |
|---|---|---|
| `publisher` | 发布者签名（可选，企业内默认由发布部门密钥签） | 年度或泄露即换 |
| `market` | 市场服务复核签名 | 年度 |
| `enterprise-root` | 信任根，签 market 公钥 | 只在根轮换事件更换 |

轮换规则：`keyId` 形如 `<purpose>-<yyyy>-<nn>`；客户端 keyring 允许多个 `keyId` 并存；新 `keyId` 通过**已受信任的 root** 签名的 keyring 增量包下发；禁止"删旧换新"式硬切换（否则离线设备全部失效）。

### 2.6 生产拒绝未签名包（硬规则）

| 环境 | 未签名包 | 签名无效 | 未知 keyId |
|---|---|---|---|
| `production` | **拒绝**（`ASTER-MKT-UNSIGNED-REJECTED`） | 拒绝 | 拒绝 |
| `test` | 拒绝 | 拒绝 | 拒绝 |
| `development` | 仅当依赖清单 `modes.development=allow-unsigned` 时允许，且 UI 必须显示"开发态未签名"水印 | 拒绝 | 拒绝 |

- 生产环境**不得**存在 `allowUnsigned` 配置项；缺失/损坏的信任配置按 fail-closed 处理（对齐 spec/30 的 `ASTER-DEP-MODE-ILLEGAL` 思路，但使用市场域错误码）。
- 离线导入包同样适用；不因"离线"放宽签名要求。

---

## 3. 权限与能力声明

### 3.1 Skill 与 Plugin 的能力差异

| 能力 | Plugin | Skill |
|---|---|---|
| 文件读 | `file.read.workspace` / `file.read.outside` | **不声明**；需要时调用已授权插件的工具 |
| 文件写 | `file.write.workspace` / `file.write.outside` | **不声明**；经工具链审批 |
| 网络 | `net.request`（见 §3.2） | **不声明**；脚本必须跑在插件宿主内 |
| 命令执行 | `process.spawn`（默认拒绝） | **不声明** |
| 宿主进程 | `host.process`（创建子进程/长驻） | 无 |
| UI 贡献 | `ui.command` / `ui.view` | 对话内徽标 |
| Agent 调用 | `agent.invoke`（受 R1/R2 审批） | 由代理阅读执行，不越权 |
| 密钥 | `secret.read.<scope>`（仅主进程解密代理） | 无 |

依据：spec/23 §3 权限点清单、spec/24 §0/§4（Skill 无隐式权限）。

### 3.2 第三方插件联网：结论

**结论：禁止直连，只允许经企业网关代理。**

理由（第一性原理）：

1. 权限中心原则是"`main` 是唯一出网审批点"。插件运行在 ext-host 子进程，若允许它直接 `net`，则 ext-host 成为第二个出网点，审批点失效。
2. 市场许可的价值在于"能不能用"；若插件可直连公网，则它可绕过市场自行拉取代码/数据，许可形同虚设。
3. 500–1000 人规模下，逐插件做网络审计不现实；集中到网关代理才能统一做接口级白名单、请求留痕、响应限流。

#### 3.2.1 代理形态（实现方照此写，无自由裁量）

**形态定义：网关提供的是「操作级代理」，不是「通用 HTTP 转发」。** 插件不能提交 URL、method、headers、body；只能提交一个 `operationId` 与结构化参数，由网关按**服务端预注册的操作模板**构造请求。

五条硬规则：

| # | 规则 | 实现约束 |
|---|---|---|
| R1 | **白名单粒度 = 接口级**（`operationId` + `method` + `pathTemplate` + `targetHost`），不是域名级 | 注册表条目形如 `{operationId:"dict.lookup", method:"GET", host:"dict.corp.internal", path:"/v1/terms/{term}"}`；未登记的组合一律拒绝 |
| R2 | **只允许转发到内网服务**，彻底禁止公网 | `targetHost` 必须命中内网地址段注册表（RFC1918/企业网段/内网 DNS 后缀）；公网域名、公网 IP、`0.0.0.0/8`、链路本地、元数据地址（169.254.169.254）一律拒绝；禁止跟随 3xx 到非注册 host；禁止代理环境变量生效 |
| R3 | **禁止请求体透传**，只接受结构化意图 | 请求模型只有 `{operationId, params, traceId}`；`params` 按 operation 的 JSON Schema 校验（类型/长度/枚举/正则）；网关负责 URL 编码、header 注入、鉴权注入；插件无法指定 `Authorization`、`Cookie`、`Host`、`Content-Length` |
| R4 | **每次代理调用必须审计**，审计与市场动作同一条哈希链 | 记录 `actor(orgId/userId/deviceId)`、`packageId/version`、`operationId`、`targetHost`、`method`、`pathTemplate`、`httpStatus`、`bytesOut/bytesIn`、`durationMs`、`result(allow/deny/error)`、`traceId`；**不记录**请求参数值与响应体 |
| R5 | **操作注册表由市场下发，客户端不可自定义、不可本地追加** | 注册表带版本号与签名；变更需 `market.review` 审计；客户端只做缓存，缓存过期即拒绝新调用 |

补充约束：

- 代理只暴露 `POST /market/proxy/{operationId}` 一个端点；**不存在** `/market/proxy?url=...` 这类通用转发入口。
- `operationId` 必须是闭集；未知 `operationId` 返回 `ASTER-MKT-PROXY-OP-UNKNOWN`。
- 响应大小上限 5MB、超时 10s、禁止流式与 WebSocket、禁止 multipart 上传；超限直接截断并报错，不透传部分内容。
- 每个 `operationId` 单独配置允许的 `packageId` 集合（默认空集）；包未获该 operation 授权时返回 `ASTER-MKT-NOT-ENTITLED`。
- 生产环境无"直连开关""自定义代理地址""按域名放行"三个配置项；代码中不存在对应分支。

**为什么必须是接口级而非域名级**：域名级放行等于把该域名下所有路径（含管理接口、上传接口、内网其他服务）对插件开放；一旦该域名是共享网关，风险与直连公网等价。接口级才能做到"只允许查词典的 `GET /v1/terms/{term}`，不允许同域名的 `POST /admin/*`"。

代价与缓解：注册表维护成本高，新增接口需走审核；缓解为按业务域批量注册（如 `dict.*` 一次注册一组只读接口），并给注册表模板与校验脚本。代理不可用时返回 `ASTER-MKT-NET-PROXY-UNAVAILABLE`，插件必须降级而非崩溃。

### 3.3 与权限中心对齐

| 原则 | 市场侧落点 |
|---|---|
| main 唯一写库 | 安装记录、许可缓存只由 main 写；renderer 只读 |
| main 唯一解密 | 包内 `secret.*` 声明只是"申请"，实际值经 main `safeStorage` 解密后按调用注入 |
| main 唯一出网审批 | 市场 API、包下载、插件网络全部经 main；renderer 零 Node、零 fetch |
| 权限最小化 | manifest 声明的权限与实际调用不一致 → 安装拒绝（spec/23 §5 扫描项） |
| 越权即审计 | `BR-403` 事件进同一条审计链，字段不含被访问内容 |
| 连续越权熔断 | 同一插件 5 分钟内 3 次越权 → 自动 `disabled`，需管理员恢复（沿用 spec/39） |

### 3.4 插件作者侧契约 v1（P0-b 必须交付）

> 这一节是**对第三方作者的公开契约**，不是宿主内部实现说明。宿主可以换实现，但这里定义的入口、ctx API、错误与超时语义不得变；变更须升契约版本（`market-contract-v2`）。

#### 3.4.1 包内结构与最小 manifest

```
pc.plugin.hello/
  manifest.json      # 必填，§2.2 字段
  main.js            # 入口，manifest.entry 指向
  signature.json     # 必填，§2.5
  README.md          # 可选
```

最小 manifest（P0 可直接照抄，替换 id/version/integrity/signature）：

```json
{
  "schemaVersion": "1.0",
  "kind": "plugin",
  "id": "pc.plugin.hello",
  "name": { "zh-CN": "Hello 插件", "en-US": "Hello Plugin" },
  "summary": { "zh-CN": "P0 验收用最小插件" },
  "version": "1.0.0",
  "publisher": { "id": "dept.demo", "name": "示例部门", "verified": true },
  "engine": { "client": ">=0.1.0" },
  "entry": "main.js",
  "classification": "L1",
  "owner": { "deptId": "dept.demo", "userId": "u-1001", "contact": "demo@corp.example" },
  "review": { "required": ["security"] },
  "permissions": [],
  "capabilities": { "commands": ["hello.greet"] },
  "integrity": { "algorithm": "sha256", "hash": "<64 hex>" }
}
```

#### 3.4.2 入口导出与生命周期

入口支持 CJS（`main.js` / `main.cjs`）与 ESM（`main.mjs`），由宿主按 `manifest.entry` 后缀与包内 `package.json` 判定。必须导出一个对象：

```js
module.exports = {
  activate(ctx) {},                                  // 可选，≤5s
  deactivate(ctx) {},                                // 可选，≤3s，幂等
  commands: {                                        // 可选，键必须已在 manifest.capabilities.commands 声明
    "hello.greet": async (ctx, input) => ({ message: `hello ${input.name || "world"}` })
  }
};
```

生命周期：

| 阶段 | 调用 | 超时 | 失败语义 |
|---|---|---|---|
| 加载 | 校验包体/签名/manifest | — | 拒绝启动 |
| 初始化 | `activate(ctx)` | 5s | 启动失败 `ASTER-MKT-HOST-START-REJECTED` |
| 运行 | 命令 handler | 10s（可在 manifest `limits.commandTimeoutMs` 调低） | 超时终止，见 §3.4.7 |
| 卸载 | `deactivate(ctx)` | 3s | 不阻塞卸载，记审计后杀进程 |

约束：`activate` 只调用一次；`deactivate` 必须幂等；插件不得在模块顶层做长耗时工作（顶层代码执行也计入 5s 启动预算）。

#### 3.4.3 宿主 API（`ctx`，P0 闭集）

| API | 签名 | 约束 |
|---|---|---|
| `ctx.plugin` | `{ id, version, dataDir }` | `dataDir` 由宿主分配；插件仅可读写此目录 |
| `ctx.log.info/warn/error` | `(message: string, meta?: object)` | `meta` 会脱敏；不得用于写文件 |
| `ctx.fs.read` | `(relPath: string) => Promise<Buffer>` | 仅 `dataDir` 内；路径规范化；拒绝 `..`、绝对路径、符号链接 |
| `ctx.fs.write` | `(relPath: string, data: Buffer\|string) => Promise<void>` | 同上；单文件 ≤ 10MB |
| `ctx.net.request` | `({ operationId: string, params: object }) => Promise<{ status: number, data: unknown }>` | 无 URL/method/headers；只走 §3.2.1 操作级代理 |
| `ctx.commands.register` | `(id: string, handler: Function) => void` | `id` 必须已在 manifest 声明；重复注册同一 `id` → 启动拒绝 |
| `ctx.progress.report` | `({ current: number, total?: number, phase?: string, message?: string }) => void` | 仅当前 invoke 内有效；宿主限流并合并，事件形状见 §3.4.4 |
| `ctx.signal` | `AbortSignal` | 超时、卸载、策略回收时触发 |

能力与权限映射：

- `ctx.fs.*` 仅在 manifest 声明 `file.read.workspace` / `file.write.workspace` 时存在（未声明则属性为 `undefined`，不是运行时抛错）。
- `ctx.net.request` 仅在声明 `net.request` 时存在。
- `process.spawn` / `host.process` / `file.read.outside` / 原生模块：**P0 一律不支持**，声明即 `ASTER-MKT-HOST-START-REJECTED`。
- 插件代码中禁止直接使用 `require('fs')` / `require('net')` / `require('child_process')`；宿主通过受限模块加载器拦截，命中即拒绝启动并审计。

#### 3.4.4 命令返回契约（`CommandResult`）

**结论：所有命令返回都归一为一个信封（envelope），不允许多种自由形态。** 理由不是"规范好看"，而是三点：① renderer 只写一套渲染器，插件再多也不会出现"每家一套 UI"；② main 在回传前统一做类型、大小、注入校验，插件无法把 HTML/脚本塞进界面；③ 作者能明确知道"这个平台上的插件能做到什么水平"，不用猜。

简化写法（保留 hello world 的低门槛）：

- `return "hello sam"`（字符串）→ 自动归一为 `{kind:"text"}`
- `return { message: "hello sam" }`（对象/数组）→ 自动归一为 `{kind:"json"}`
- 其余三种富形态（`table` / `file` / `multi`）必须显式返回带 `kind` 的对象

**允许的返回类型**

| kind | 形状 | 上限 | 典型用途 |
|---|---|---|---|
| `text` | `{ kind:"text", text:string, format?:"plain" }` | 32KB（UTF-8） | 一句话结论、日志摘要、错误说明 |
| `json` | `{ kind:"json", data:JsonValue }` | 序列化后 1MB；嵌套深度 8；单字符串 64KB | 结构化结果、键值、可展开的报表数据 |
| `table` | `{ kind:"table", columns:Column[], rows:Row[] }` | 5000 行；20 列；单元格 4KB | 批量结果（清单、对账、搜索结果） |
| `file` | `{ kind:"file", relPath:string, name:string, mime:string }` | 50MB；仅 `dataDir` 内 | 生成的文件（PDF/Excel/CSV/图片） |
| `multi` | `{ kind:"multi", items:MultiItem[], summary?:{ok:number,failed:number} }` | 20 项；非 `file` 部分合计 5MB | 部分成功（8 条成功 / 2 条失败） |

`table` 的列与行：

```ts
type Column = {
  id: string;                                  // 行内键名，^[a-zA-Z][a-zA-Z0-9_]{0,31}$
  title: string;                               // 表头展示，≤32 字
  type: "string" | "number" | "date" | "currency" | "boolean" | "link" | "badge";
  width?: number;                              // 建议列宽（px），仅建议
  align?: "left" | "center" | "right";
  currency?: string;                           // 仅 type=currency 使用，ISO 4217
};
// rows: Record<columnId, string|number|boolean|null>
// 禁止嵌套对象/数组、禁止 HTML、禁止公式（渲染器不执行任何值）
```

**返回值大小的处理：一律拒绝，不截断。**

| 越界情形 | 行为 |
|---|---|
| `text` 超 32KB / `json` 超 1MB 或深度超 8 / `table` 超行数或列数 / `multi` 超 20 项 | 整次返回丢弃，回 `ASTER-MKT-RESULT-TOO-LARGE`（HTTP 422 / IPC 错误），审计记录 `kind`、实际大小、上限 |
| `file` 超 50MB、`relPath` 逃出 `dataDir`、非常规文件、扩展名不在白名单 | 拒绝该次返回，回 `ASTER-MKT-RESULT-TOO-LARGE`（路径类问题回 `ASTER-MKT-HOST-START-REJECTED` 不适用，按本条处理并记审计） |
| 返回值不可序列化（函数 / Symbol / BigInt / 循环引用） | 归一为 `ASTER-MKT-PLUGIN-ERROR` |

为什么拒绝而不是截断：静默截断会让 JSON 变成非法结构、表格少行却显示"成功"、作者以为功能正常；超限通常是设计问题，正确做法是分页、分多次调用，或落盘为 `file`。作者需要"只取前 N 条"时，应在**插件内**取前 N 条并返回合法结果，而不是让宿主替它裁剪。

**文件返回：不允许句柄，不允许绝对路径。**

- 插件只能返回 `dataDir` 内的**相对路径**；不得返回 `Buffer`/`fd`/`Blob`/`file://`/绝对路径（句柄不能跨进程传递，绝对路径等于把插件变成任意文件读取器）。
- 宿主校验 `realpath` 落在 `dataDir` 内、拒绝符号链接与非常规文件、≤50MB、扩展名白名单（`pdf/docx/xlsx/csv/png/jpg/md/txt/json`）。
- 校验通过后宿主复制到 `<appData>/market/outputs/<invokeId>/`，计算 `sha256`，**renderer 只拿到** `{ outputId, name, mime, size, sha256 }`，永远拿不到真实路径。
- 用户点「另存为」由 main 弹出系统保存框并复制文件；renderer 不得直接读路径（与权限中心"renderer 零 Node"一致）。

**流式进度：支持，但只用于上报进度，不承载结果。**

进度通过 §6.3 已有的 `market.events` 推送（**不新增通道**，通道台账仍为 47），事件形状：

```ts
{
  type: "invoke.progress",
  invokeId: string,          // 与 market.invoke 返回的 invokeId 相同
  packageId: string,
  commandId: string,
  seq: number,               // 从 1 单调递增
  current: number,           // 已处理数量，≥0
  total: number | null,      // 总数未知时为 null
  percent: number | null,    // total 已知时 = current/total，0–100；未知为 null
  phase?: string,            // 阶段名，≤32 字，如 "parse" / "render"
  message?: string,          // ≤200 字，脱敏
  ts: number                 // 宿主时间戳，插件不可指定
}
```

规则：

1. 宿主限流 **5 次/秒**（200ms 窗口）；超频的中间事件被合并丢弃（保留最新一条），**不报错**、不影响最终结果。
2. 进度**不延长超时**：超时仍从实际开始执行时计时（默认 10s）。
3. 进度不进审计正文（避免审计膨胀），只记 `invokeId` 的首末事件时间；结果与错误才进审计。
4. `market.invoke` 返回结果即该 `invokeId` 终态，之后不得再出现该 `invokeId` 的 `invoke.progress`。
5. 长任务必须周期性 `report` 并检查 `ctx.signal.aborted`；宿主不因"有进度"而豁免超时终止（终止语义见 §3.4.7）。

**部分成功（`multi`）**

```ts
type MultiItem =
  | { ok: true,  value: Exclude<CommandResult, {kind:"multi"}> }   // 不允许嵌套 multi
  | { ok: false, code: string, message: string, ref?: string };    // code 走 §3.4.6 前缀规则；ref 为业务标识 ≤64 字
```

- 部分失败时 handler **必须正常返回**（不得 throw，否则整次变成失败，丢失已完成结果）。
- 顶层 `market.invoke` 仍为 `ok:true`，语义是"命令已执行完毕"，不是"全部成功"。
- `summary` 由宿主按 `items` 重算；插件传入的 `summary` 被忽略（防伪造）。
- 界面必须同时显示成功数与失败数（如"8 成功 / 2 失败"），**不得只显示成功**；若全部失败，建议改为抛错（走 §3.4.6 的失败路径），但返回全失败 `multi` 也合法。

**界面呈现约定（renderer 按此实现，无自由裁量）**

| kind | 呈现 | 硬约束 |
|---|---|---|
| `text` | 等宽文本块，保留换行与空格；>200 行折叠，可展开 | 只按纯文本渲染，不解析 Markdown/HTML |
| `json` | 只读树/键值表，节点可展开折叠；长字符串中段省略 | 不可编辑、不可执行；不渲染任何 HTML |
| `table` | 表格组件，首行固定、支持横向滚动；>100 行前端分页 | 单元格按 `type` 格式化；`link` 在 P0 **只渲染为可复制的只读文本**，不触发外链 |
| `file` | 文件卡片（类型图标 + 文件名 + 大小 + sha256 前 8 位）+「另存为」 | 只持有 `outputId`；禁止显示真实路径 |
| `multi` | 顶部汇总条（N 成功 / M 失败）+ 逐项渲染 | 失败项展示 `code` + `message` + `traceId`；普通用户不展示原始码 |
| 失败 | 错误条：用户可读语义 + `traceId`；管理员视图可看原始码 | 不展示 stack、绝对路径、宿主内部错误 |

统一禁止：HTML 字符串、`data:` URL、SVG、iframe、脚本、远程图片地址（图片必须先落盘为 `file` 再展示）。原因是 renderer 按零信任处理插件产出，任何"渲染即可执行"的格式都是 XSS 面。

#### 3.4.5 命令的暴露与触发（用户怎么用到）

**结论（写死）：P0 只有一种入口——插件详情页里的「命令卡片」。不进入全局命令面板，不支持斜杠输入，不允许自动/定时/事件触发。**

理由：

1. 全局命令面板需要跨包命名空间、冲突消解、快捷键分配、按许可动态发现——是独立工程量，P0 做不完；半成品会让用户"看得到、点了没反应"。
2. 斜杠输入会把"对话"和"执行"混在一起，用户会误以为对话里可以跑任意已装插件，权限边界变得模糊。
3. 详情页命令卡片路径最短：用户已在插件上下文里，天然带许可、安装状态、能力说明，点击即可调用，结果就地展示。

**可见性 = 四层交集（全部满足才显示）**

| 层 | 条件 | 判定侧 |
|---|---|---|
| 许可 | 许可判定为 allow（§5.2：先看任一层 deny，再看 allow） | main |
| 安装 | `install.state=installed`，且本次加载重算哈希/验签/撤销快照通过（§4.1） | main |
| 包声明 | `commandId ∈ manifest.capabilities.commands ∩ manifest.contributes.commands` | main |
| 角色 | 插件可选声明 `requiredRoles`，与企业目录中的用户角色求交 | main |

角色规则：插件**只能收窄**可见范围，不能扩大——未声明 `requiredRoles` 表示"对本包所有有许可的用户可见"；声明后取交集；引用了企业目录中不存在的角色 → 该命令隐藏并记审计 `market.command.unknownRole`，但**不阻断整包启动**（UI 元数据不是安全边界，真正拦截在执行时）。

**命令元数据（manifest `contributes.commands`）**

```json
{
  "id": "hello.greet",
  "title": "打招呼",
  "description": "输入一个名字，返回问候语",
  "inputSchema": {
    "type": "object",
    "properties": { "name": { "type": "string", "maxLength": 64 } },
    "additionalProperties": false
  },
  "exposure": "detail",
  "requiredRoles": []
}
```

- `id` 规则 `^[a-z][a-z0-9-]{1,31}\.[a-z][a-z0-9-]{1,31}$`，包内唯一；重复注册 → 启动拒绝；P0 不存在全局命令命名空间，插件不能覆盖他人命令。
- `capabilities.commands` 是**权限声明**（能注册哪些命令），`contributes.commands` 是**界面声明**（怎么展示）；两者必须一致，差集非空 → `ASTER-MKT-HOST-START-REJECTED`。
- `exposure` 在 P0 **只接受 `detail`**；`sidebar` / `hidden` 等值一律 schema 校验失败（fail-closed，避免作者以为"侧栏会出现"）。
- `inputSchema` 只支持平铺的 `object`：`string`（含 `maxLength`）、`number`、`boolean`、`enum`；P0 不支持文件上传、日期范围、嵌套对象/数组。超出范围的 schema → 校验失败。

**用户侧触发形态（P0）**

1. 用户在插件详情页看到命令卡片：`title`、`description`、能力标签（由 manifest 权限推导的人类可读文案，如"读取工作区文件"）、上次调用时间。
2. 点击卡片 → main 按 `inputSchema` 生成表单（文本框 / 数字框 / 开关 / 下拉）→ 用户提交 → `market.invoke({packageId, commandId, params})`。
3. 执行中显示进度条（消费 `invoke.progress`，`total=null` 时为不确定进度）；可点「取消」，走 §3.4.7 的取消语义。
4. 结果在详情页结果面板按 §3.4.4 渲染，保留最近 5 次结果（本地缓存，不含文件本体）。
5. `market.detail` 必须返回命令元数据（`id/title/description/inputSchema/exposure/是否当前可见`），renderer 不自行拼装。

**执行时二次判定（UI 隐藏不是安全边界）**

main 在 `market.invoke` 前重新判定：许可 → 安装状态 → 命令是否在 manifest → 角色；再按 `inputSchema` 校验参数。任一不满足：

| 情形 | 返回 |
|---|---|
| 无许可 | `ASTER-MKT-NOT-ENTITLED`（对外仍按 404 语义，不泄露包存在） |
| 未安装 / 已禁用 / 已吊销 | `ASTER-IPC-DENIED` |
| 命令未声明 / 参数不合 schema | `ASTER-IPC-INVALID-ARGS` |
| 池满 / 资源超限 | `ASTER-MKT-HOST-POOL-FULL` / `ASTER-MKT-HOST-RESOURCE-EXCEEDED` |

**明确禁止（P0）**

- 自动触发、定时触发、事件触发、开机执行；
- 一个插件调用另一个插件的命令，或插件命令被 agent（`agent.invoke`）触发（P1 再评估）；
- 命令出现在全局命令面板、斜杠菜单或系统托盘。

即：**P0 的每一次插件命令执行，都必须由用户在插件详情页显式点击发起。**

**状态联动**：卸载、禁用、吊销、许可回收后，命令卡片立即消失（main 推 `market.events` 通知）；正在执行的调用按 §3.4.7 终止并记审计。

#### 3.4.6 错误回传

| 插件侧写法 | 宿主行为 | 回传 renderer |
|---|---|---|
| 正常返回 | 包装 `{ok:true, data}` | 只回 `data`（命令类返回按 §3.4.4 信封归一，且带 `invokeId`） |
| 抛 `{code:"PLUGIN_<DOMAIN>_<REASON>", message}` | 校验前缀与长度（≤64） | `{ok:false, code, message, traceId}` |
| 抛普通 `Error` | 归一为 `ASTER-MKT-PLUGIN-ERROR` | `{ok:false, code:"ASTER-MKT-PLUGIN-ERROR", message, traceId}` |
| 宿主内部异常 | 不回传细节 | `{ok:false, code:"ASTER-MKT-PLUGIN-ERROR", traceId}` |

硬规则：`stack`、宿主内部错误码、文件绝对路径只进本地日志，不回传插件与 renderer；插件的 `message` 截断至 500 字并脱敏。

#### 3.4.7 超时与取消语义

1. 到超时点先 `AbortController.abort()`，通过 `ctx.signal` 通知插件；
2. 宽限 2s 等待协作退出；
3. 未退出则 `SIGTERM`，再 1s 后 `SIGKILL`；
4. 该次调用统一返回 `ASTER-MKT-HOST-RESOURCE-EXCEEDED`，后续到达的返回值被丢弃；
5. 插件必须监听 `ctx.signal` 清理副作用（半成品文件、外部请求）；未清理的副作用由宿主在下次启动时按 `dataDir` 暂存区清理；
6. 同一插件的命令调用**串行化**（P0 并发上限 1），避免插件内部状态竞争；并发请求在宿主队列排队，超时从实际开始执行时计时。

#### 3.4.8 hello world 可复现验收

第三个 agent 仅凭本节，应能产出上述包并通过：

| 步骤 | 期望 |
|---|---|
| 按 §3.4.1 写 manifest + §3.4.2 写 `main.js` | schema 校验通过 |
| 打包并用发布者密钥签名 | `signature.json` 验签通过 |
| 发布 → 管理员直批 → 桌面可见 → 安装 | `install.state=installed` |
| 调用 `hello.greet({name:"sam"})` | 返回 `{kind:"json", data:{"message":"hello sam"}}`；作者只写 `return {message:"hello sam"}`，由宿主按 §3.4.4 归一 |
| 卸载 | 目录清理，`install.state=removed` |

---

## 4. 安装与信任链

### 4.1 签名校验时机（四点校验，缺一不可）

| 时机 | 校验内容 | 失败行为 |
|---|---|---|
| 下载后（流式） | `payloadHash` 与 `Content-SHA256`；立即写 staging | 丢弃临时文件，不落正式目录 |
| 安装前 | `signature.json` 对 `manifestHash+payloadHash` 验签；`keyId` 在信任环内 | 拒绝安装，`install.state=failed` |
| 每次加载 | 本地包目录重算 `payloadHash`；比对 `install.payloadHash`；核对撤销快照 | 拒绝激活；连续 2 次则标记 `disabled` |
| 每次启动 | 撤销列表增量；策略（许可）刷新 | 不可达时按 §4.7 降级 |

**为什么每次加载还要验哈希**：磁盘损坏、用户手改、其他程序写入都可能改变包体；只在安装时校验无法发现"装完之后被替换"。

### 4.2 来源 pinning

`Install` 记录必须固定：`orgId + packageId + version + payloadHash + signatureKeyId + sourceChannel`。加载时若任一不一致：

- 哈希不一致 → `ASTER-MKT-INTEGRITY-MISMATCH`，拒绝加载并告警；
- `keyId` 不在信任环 → `ASTER-MKT-KEY-UNKNOWN`；
- 来源通道与记录不符 → 拒绝并提示"包来源被篡改"。

禁止"自动修复"式重装（会掩盖攻击）。

### 4.3 降级攻击

三种降级面，分别封堵：

| 面 | 攻击 | 封堵 |
|---|---|---|
| 版本降级 | 用 1.9 覆盖已装 2.0 | 客户端记录 `highestInstalledVersion`（按 packageId）；低于它一律拒绝 `ASTER-MKT-DOWNGRADE-BLOCKED`；服务端下发时同样拒绝 |
| 通道降级 | canary 用户被推回 stable 旧版 | 通道指派表只允许"同版本跨通道提升"，不允许"低版本替换高版本" |
| 签名降级 | 用旧 `keyId` 签新包 | 信任环记录 `keyId` 启用时间；已吊销 `keyId` 拒绝；新包必须用当前有效 `keyId` |

唯一允许降级的路径：服务端签名的显式回滚指令（`rollback.toVersion + reason + 二次审批`），且客户端仍会记录该事件到审计。

### 4.4 卸载与残留

卸载必须删除：

- 包目录（`<appData>/market/packages/<packageId>/<version>/`）
- 解压缓存、下载缓存
- 该包的配置项与本地存储键（按 manifest 声明的 namespace）
- 该包的日志与诊断缓冲

允许保留（7 天，进入 `.trash` 后可恢复）：用户数据目录（若 manifest 声明 `persistentData=true`）。

禁止残留：注册表项、开机自启、计划任务、系统服务、其他目录文件。验收方式：卸载前后对 `~/Library/Application Support/<app>` 与 `~/Library/Logs/<app>` 做文件树 diff，除白名单外差集为空。

### 4.5 离线安装

离线包 = `包体 + manifest + signature.json + 信任环快照 + 撤销快照 + 策略快照`（单一 `.trpack`）。

规则：

- 离线包必须在**导入时**完整验签（不是"导入后再验"）。
- 撤销快照超过 7 天：`L1/L2` 包允许安装但标记"撤销信息过期"；`L3` 包拒绝（fail-closed）。
- 离线安装成功后必须在联网时补报安装事件；补报失败不影响使用，但审计标记 `reported=false`。
- 离线包禁止携带"自定义信任根"；信任根只能来自企业预置。

### 4.6 安装失败的原子性

安装必须满足"全有或全无"：

1. 下载/解压到 `staging/<installId>/`；
2. 校验哈希与签名；
3. 写 `install` 记录（事务，状态 `installing`）；
4. `fsync` 后 `rename` 到正式目录；
5. 事务提交，状态 `installed`；
6. 任一步失败：删除 staging、回滚事务、写审计 `market.install result=deny`。

禁止：

- 先写正式目录再校验；
- 安装记录与文件系统分开提交（会出现"记录说有、磁盘没有"）；
- 失败后保留半成品目录。

### 4.7 不可达与降级

| 场景 | 行为 |
|---|---|
| 市场 API 不可达 | 已安装可用；禁止新安装；列表用 24h 缓存并标注"离线缓存" |
| 策略快照 > 72h | 进入受限模式（仅已安装可用），对齐 spec/25 §2.8 |
| 撤销快照 > 7h 且无网 | `L3` 包拒绝加载；`L1/L2` 已安装保留 |
| 网关代理不可达 | 插件网络能力返回不可用码，插件降级；不阻塞启动 |

---

## 5. 许可模型

### 5.1 企业内不做额度限制

只回答"是否允许使用"，不记录次数、不扣减、不计费。理由：

- 500–1000 人企业内部，额度计量会引入对账、退款、超额审批，收益为零；
- 许可的目的是"可控分发"，不是"变现"；
- 一旦引入额度，就必须保证计数一致性（离线、重装、多设备），复杂度远超收益。

明确不做：下载次数配额、安装台数上限、按席位计费、试用期倒计时、超额购买入口。

### 5.2 四级绑定、允许来源与拒绝规则

**先把两件事拆开：优先级只用于决定"允许"的来源；拒绝没有优先级。**

| 概念 | 规则 |
|---|---|
| 允许来源的优先级（高→低） | `user` > `role` > `dept` > `org` |
| 优先级的作用 | 只用于回答"这条 allow 凭什么生效、由谁审批、以哪条为准"；不用于抵消拒绝 |
| 拒绝 | **无优先级**。任一层级、任一条 `effect=deny` 命中，即拒绝；任何更高优先级的 allow 都不能覆盖 |

四级主体：

| 优先级 | 主体 | 语义 |
|---|---|---|
| 1 | `user` | 个人显式授权 |
| 2 | `role` | 岗位角色（如 `role.analyst`） |
| 3 | `dept` | 部门（含子树，按 `includeSubtree`） |
| 4 | `org` | 全组织 |

判定算法（规范，不是实现代码）：

```
effective(u, p):
  若 存在任一层级 (user/role/dept/org) 的 effect=deny 命中 (u, p)
      → deny                      # 拒绝无优先级，先判拒绝
  若 存在任一层级的 effect=allow，且 p.requiredLicense 命中该 allow.licenseKey
      → allow                     # 多条 allow 同时命中时，按 user > role > dept > org 取"生效来源"用于解释与审计
  否则 → deny（默认拒绝）
```

冲突规则：

1. **拒绝无优先级**：`user=allow` + `dept=deny` → **拒绝**。个人不能被用来绕过部门/组织封禁。
2. **同级冲突取 deny，并在写入时拒绝**：同一 `(subjectType,subjectId,resourceId,licenseKey)` 不允许同时存在 allow/deny；提交时即报错，不留给运行期解释。
3. **多条 allow 不叠加、不取"最宽"**：只要有一条 allow 命中即允许；生效来源按优先级取最高者，仅用于审计与"为什么可用"的解释，不改变结果。
4. **可见性取并集，管理权取主部门**：沿用 spec/45 §2.4。兼职多部门用户的可见性取 `deptIds[]` 并集，但许可的审批权只归主部门。
5. **默认拒绝**：无任何 allow 命中即拒绝；`requiredLicense` 为空的包视为"公开"，但仍受 `blockedPackages`、`clearance` 与 `status` 约束。
6. **回收即时生效**：任何层级新增 deny 后，下一次请求即拒绝；允许 30 秒缓存，但必须支持版本号强制失效（spec/45 §413）。

### 5.3 clearance 如何参与

- `clearance` 是用户密级上限（`L1..L4`），来自组织同步，不是许可键。
- 可见性判定必须同时满足：`clearance(u) >= package.classification`，且许可 allow。
- `clearance` 不足时返回 **404**（不泄露存在性），不是 403。依据 spec/26 §5.3 V-01。
- `clearance` 变更即时生效（下一次请求），不做 30 秒缓存；许可变更允许 30 秒缓存但支持版本号强制失效（spec/45 §413）。
- 管理员预览不受密级限制，但必须写"管理员预览"审计（spec/26 §5.3 V-05）。

### 5.4 下发必须经网关

硬规则：

1. 桌面端只允许访问**一个**市场基址，该基址来自 `config/external-deps.manifest.json` 的 `market` 条目；不得内置任何公开源 URL。
2. 列表、详情、版本、下载令牌、包体、撤销列表、策略，全部走同一基址；**不存在**"直连 CDN"路径。
3. 下载令牌由网关签发，绑定 `orgId/userId/deviceId/packageId/version`，一次性、5 分钟过期。
4. 客户端不得缓存"可复用的下载 URL"；每次安装重新申请令牌。
5. 离线包是唯一例外，但必须由管理员从同一市场导出，且导入时验签。

违反后果：一旦发现第二出网点（硬编码 URL、内置源、插件直连），按 P0 阻断项处理。

### 5.5 与现有两套许可表的收敛

| 现状 | 问题 | 目标 |
|---|---|---|
| 网关 `idp.entitlements`：org/user + license_key 白名单 | 无 dept/role | 扩为四级；保留 `licenseKey` 供客户端消费 |
| 后台 `license`：user/role + resource + allow/deny | 主体类型不全、资源粒度不同 | 合并语义；保留 `effect` 与 `resource`，新增 `org/dept` |
| 后台 `guard.ts` deny 优先 | 与网关"命中即 allow"不同 | 统一为 §5.2 算法 |

**【待核实】** 两套表是否允许双写过渡；本文要求"同一判定函数、单一写入点"，禁止长期双写。

---

## 6. API 契约草案

### 6.1 服务端：市场子系统（挂载在网关 `/market` 下）

以 spec/25 的 20 条为基础收敛为 **P0 必需 14 条**，其余放 P1/P2。

| # | 方法 | 路径 | 用途 | 阶段 |
|---|---|---|---|---|
| 1 | GET | `/market/packages` | 列表（按 kind/许可/密级过滤） | P0 |
| 2 | GET | `/market/packages/{id}` | 详情 | P0 |
| 3 | GET | `/market/packages/{id}/versions` | 版本列表 | P0 |
| 4 | GET | `/market/packages/{id}/versions/{v}` | 版本详情 | P0 |
| 5 | POST | `/market/packages/{id}/versions/{v}/download-token` | 一次性下载令牌 | P0 |
| 6 | GET | `/market/download/{token}` | 包体下载 | P0 |
| 7 | POST | `/market/publish` | 创建发布草稿 | P0 |
| 8 | POST | `/market/publish/{submissionId}/submit` | 提交审核 | P0 |
| 9 | GET | `/market/publish/{submissionId}` | 提交状态 | P0 |
| 10 | GET | `/market/reviews/queue` | 审核队列 | P1 |
| 11 | POST | `/market/reviews/{submissionId}/decision` | 审核结论 | P1 |
| 12 | POST | `/market/packages/{id}/yank` | 下架 | P1 |
| 13 | POST | `/market/packages/{id}/rollout` | 通道/受众指派 | P1 |
| 14 | POST | `/market/packages/{id}/revoke` | 吊销 | P2 |
| 15 | GET | `/market/revocations` | 撤销增量 | P1 |
| 16 | GET | `/market/policies/effective` | 有效策略 | P0 |
| 17 | GET | `/market/entitlements/effective` | 当前用户有效许可 | P0 |
| 18 | POST | `/market/installs` | 安装上报（幂等） | P0 |
| 19 | DELETE | `/market/installs/{installId}` | 卸载上报 | P0 |
| 20 | GET | `/market/audit/events` | 审计检索 | P2 |

**复用既有接口**：

- `GET /market/plugins`、`GET /market/skills` 保留为**兼容别名**，内部转调 `/market/packages?kind=...`；响应字段保持现状（`id/name/version/summary/kind/requiredLicense/updatedAt`），避免破坏 `market-org.test.ts`。
- `GET /me` 的 `entitlements` 字段继续返回许可键列表；新增 `/market/entitlements/effective` 提供"包级判定结果"，两者不互相替代。

### 6.2 管理后台新增端点

现有 12 条不动；新增 8 条（P0 4 条 / P1 4 条）：

| # | 方法 | 路径 | 用途 | 角色（沿用 ADM 角色矩阵） | 阶段 |
|---|---|---|---|---|---|
| A1 | POST | `/admin/market/packages` | 创建发布草稿（代理到市场子系统） | `ADM-ORG`（插件 Skill）；`ADM-TPL`（模板，P1） | P0（插件/Skill） |
| A2 | POST | `/admin/market/packages/{id}/submit` | 提交审核 | 同上 | P0 |
| A3 | GET | `/admin/market/submissions` | 提交列表/状态 | `ADM-REV` / `ADM-TPL` | P0 |
| A4 | GET | `/admin/market/packages/{id}/versions` | 版本与审核状态 | 全员只读 | P0 |
| A5 | GET | `/admin/market/reviews` | 审核队列 | `ADM-REV` | P1 |
| A6 | POST | `/admin/market/reviews/{id}/decision` | 审核结论 | `ADM-REV`（不得审自己） | P1 |
| A7 | POST | `/admin/market/packages/{id}/yank` | 下架 | `ADM-ORG` | P1 |
| A8 | POST | `/admin/market/entitlements` | 许可授予/回收 | `ADM-ORG` / `ADM-DEPT`（本部门） | P0 |

保留 `GET /market/packages`（只读）与 `GET /templates` 不变，内部改读新表。

### 6.3 桌面端 IPC 面

**结论：新增 7 条通道，全部在 `aster.v1.market.*` 命名空间；不修改现有 40 条。**

| 通道 | 方向 | 用途 | 必须新增？ |
|---|---|---|---|
| `market.list` | invoke | 拉列表（含可见性/许可判定） | 是 |
| `market.detail` | invoke | 详情 + 版本 + 许可状态 + 命令元数据（`id/title/description/inputSchema/exposure/是否可见`，§3.4.5） | 是 |
| `market.invoke` | invoke | 调用插件已声明的命令（§3.4.3–§3.4.7），入参 `{packageId, commandId, params, timeoutMs?}`，出参 `{invokeId, durationMs, ...CommandResult}` | 是（P0-b 跑通第三方插件的必需入口） |
| `market.install` | invoke | 申请令牌→下载→验签→原子安装 | 是 |
| `market.uninstall` | invoke | 卸载 + 残留清理 | 是 |
| `market.update` | invoke | 检查/执行更新（含降级拒绝） | 是 |
| `market.events` | push | 安装进度、撤销通知、策略变更、命令执行进度（`invoke.progress`，见 §3.4.4） | 是（推送类，进度不单开通道） |

可复用、无需新增：

| 能力 | 复用 |
|---|---|
| 登录/身份 | `auth.me`（已含 org/user/roles/clearance） |
| 设置 | `settings.get` / `settings.set`（市场基址、自动更新开关） |
| 文件写入 | `fs.save`（仅用于模板产出，不用于安装包落盘；安装落盘由 main 内部完成） |
| 事件订阅 | 不复用 `agent.subscribeEvents`；市场事件单独 `market.events`，避免 seq 域混淆 |

通道台账影响：**40 → 47**（补入 `market.invoke`，否则第三方插件只能"装上看不见调用"）。必须同步更新 `packages/contracts/src/ipc/registry.ts`、preload、main handler、`gate:ipc-ledger` 三面计数，并在 spec/15 §7 对账表登记。**本文只提出契约申请，不实现。**

### 6.4 错误码

**复用既有域**：

| 场景 | 复用码 |
|---|---|
| 未登录/会话过期 | `AUTH-2001…2012` |
| IPC 参数/通道/拒绝 | `ASTER-IPC-INVALID-ARGS` / `ASTER-IPC-UNKNOWN-CHANNEL` / `ASTER-IPC-DENIED` |
| 未装配（P0 前） | `ASTER-IPC-UNIMPLEMENTED` |
| 依赖不可用 | `ASTER-DEP-*` |
| 更新签名 | `ASTER-UPD-SIGNATURE-INVALID` / `ASTER-UPD-KEY-UNKNOWN` / `ASTER-UPD-CHANNEL-MISMATCH` |

**必须新增市场域（建议 14 个，需契约申请）**：

| 码 | 场景 | HTTP/IPC |
|---|---|---|
| `ASTER-MKT-UNSIGNED-REJECTED` | 生产环境未签名包 | 422 |
| `ASTER-MKT-INTEGRITY-MISMATCH` | 哈希不一致 | 422 |
| `ASTER-MKT-DOWNGRADE-BLOCKED` | 版本/通道/密钥降级 | 409 |
| `ASTER-MKT-VERSION-IMMUTABLE` | 同版本重发 | 409 |
| `ASTER-MKT-NOT-ENTITLED` | 无许可（对外仍映射 404） | 403→404 |
| `ASTER-MKT-PACKAGE-REVOKED` | 包已吊销 | 410 |
| `ASTER-MKT-INSTALL-FAILED` | 安装失败（含磁盘/权限） | 500 |
| `ASTER-MKT-NET-PROXY-UNAVAILABLE` | 插件网络代理不可用 | 503 |
| `ASTER-MKT-PROXY-OP-UNKNOWN` | 未登记的 `operationId` / 未允许的包调用该操作 | 403 |
| `ASTER-MKT-HOST-POOL-FULL` | 扩展宿主进程池已满 | 429 |
| `ASTER-MKT-HOST-RESOURCE-EXCEEDED` | 超时/内存/CPU 超限被强制终止 | 500 |
| `ASTER-MKT-HOST-START-REJECTED` | 非法包（权限越界/entry 缺失）拒绝启动 | 422 |
| `ASTER-MKT-PLUGIN-ERROR` | 插件运行期异常归一码（不含 stack） | 500 |
| `ASTER-MKT-RESULT-TOO-LARGE` | 命令返回值越界（类型/大小/深度/行数/列数/文件路径），整次拒绝不截断（§3.4.4） | 422 |

映射规则：服务端 `MK-*` 内部码不得直接透传给渲染层；网关/主进程负责映射为符号码。对外用户提示只展示语义，不展示内部码与堆栈。

### 6.5 安装上报契约

```
POST /market/installs
Idempotency-Key: <installId>
{
  "packageId": "pc.plugin.pro",
  "version": "3.0.2",
  "payloadHash": "<64 hex>",
  "signatureKeyId": "market-2026-11",
  "deviceId": "<hashed>",
  "sourceChannel": "stable",
  "result": "installed",
  "failureCode": null
}
```

隐私约束：只上报 `deviceId` 的哈希前缀（沿用 spec/29 更新检查隐私规则），不上报用户身份、本地路径、文件内容。

### 6.6 旧字段映射（后台演示表 → 新模型）

| 旧字段（`admin-server.package`） | 新字段 |
|---|---|
| `package_id` / `type` | `package.packageId` / `package.kind` |
| `display_name_zh` / `display_name_en` | `displayName.zh-CN` / `.en-US` |
| `latest_version` | `latestStableVersion` |
| `signature_status` / `signature_key_id` | `package_version.signatureStatus` / `.signatureKeyId` |
| `visibility_scope` / `dept_ids` / `roles` | `entitlement` 行（dept/role） |
| `status` | `package.status`（需补 `revoked`） |
| `template` 表 | `package(kind=template)` + `template_meta` |

映射必须保持 `GET /market/packages`、`GET /templates` 的**响应形状不变**，否则后台前端会破。

---

## 7. 分阶段计划与验收标准

> 验收标准必须可被另一个 agent 独立执行：给定仓库、给定命令/请求，得到确定结果。禁止"完成即通过"。

### 7.1 P0 最小可用（拆为可并行的 P0-a / P0-b）

#### 7.1.0 P0-0 契约冻结（P0-a 首先交付，P0-b 开工前置）

**定义**：P0-0 不是代码功能，而是"两拨人共用的形状"先冻结。它是 P0-b 的**硬前置**——未冻结不得开工安装与加载，否则 P0-a 与 P0-b 会各写一套 manifest/签名，合体必然对不上（上一轮"形状对不上"即此因）。

P0-0 交付物（全部归 P0-a 在 P0-b 开工前完成）：

| # | 交付物 | 具体内容 | 冻结标志 |
|---|---|---|---|
| 1 | manifest schema | 本文 §2.2 转成 JSON Schema（三类 kind），含必填/可选/禁止字段、类型、长度、枚举；含 `contributes.commands`（§3.4.5 的 id 规则、`exposure` 枚举、`requiredRoles`、`inputSchema` 子集） | schema 文件入库 + 4 个 fixture |
| 2 | 签名规范 | §2.5 的签名载荷、`signature.json` 结构、`keyId` 命名与轮换、信任环格式 | 固定 fixture（合法/坏签名/未知 keyId/未签名）验签结果入库 |
| 3 | 包内目录规范 | 路径规范化、禁止项（`..`/绝对路径/符号链接）、体积与条目上限（§2.4） | 校验器可对 fixture 给出 pass/fail |
| 4 | 插件作者契约 v1 | §3.4 的入口、ctx API、返回信封、命令暴露、错误、超时取消语义 | `market-contract-v1` 版本号写入 contracts 与文档；含 `CommandResult` 五类 kind 的 schema |
| 5 | 错误码与语义 | §6.4 的市场域码 + 超时/取消/启动拒绝语义 | 码表与 §3.4 一一对应，无未登记码 |
| 6 | hello world fixture | §3.4.1/§3.4.2 的示例包（已签名） | 可被 P0-b 直接安装并调用 |
| 7 | 返回与进度 schema | §3.4.4 的 `text/json/table/file/multi` 信封、`invoke.progress` 事件、`market.invoke` 输入出参 | 5 类信封 fixture（每类 1 合法 + 1 越界）+ 进度事件 fixture，校验结果入库 |

**P0-0 验收标准**

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0-0-AC-01 | 用 schema 校验 4 个 fixture（合法 / 缺必填 / 多余字段 / 类型错） | 结果依次 pass / fail×3；错误信息含字段路径 |
| P0-0-AC-02 | 对签名 fixture 验签（合法、改 1 字节、未知 keyId、无签名） | 仅合法通过；其余分别返回 UNSIGNED / INTEGRITY / KEY-UNKNOWN，与 §6.4 码一致 |
| P0-0-AC-03 | 第三个 agent 仅读 §3.4（不读宿主源码）实现 hello world | 一次装上、激活、调用返回 `hello sam`、卸载干净 |
| P0-0-AC-04 | 契约版本与码表比对 | `market-contract-v1` 在 contracts 与本文一致；P0-b 引用的每个码都在表内，无缺失 |
| P0-0-AC-05 | 用返回信封 schema 校验 10 个 fixture（5 类各 1 合法 + 1 越界） | 合法全 pass；越界全 fail 且错误含 `kind` 与超限维度；`file` 越界用例必须覆盖"相对路径逃出 `dataDir`" |

**前置关系（写死）**：

```
P0-0（契约冻结） ──► P0-a（后端/许可/下发）
                   └► P0-b（宿主/安装/加载）   # 必须等 P0-0 的 AC-01/02/04/05 通过
```

P0-b 开工条件：P0-0-AC-01、AC-02、AC-04、AC-05 通过（AC-03 可与 P0-b 并行，用于交叉验证）。P0-a 与 P0-b 各自内部可并行，但**跨阶段的接口变更只能由 P0-0 发起**。

P0 是**两条独立风险线**，必须分列估工、分列验收，最后用一个联调脚本收口。不得再把 P0 表述为"只做服务端"。

| 子阶段 | 交付物 | 可并行原因 |
|---|---|---|
| **P0-a** 市场后端 + 许可 + 下发 | 领域模型、14 条服务端接口、4 条后台端点、3 条桌面通道（只读）、许可单表、包存储与令牌 | 只依赖 Postgres 与现有网关；可用契约桩 |
| **P0-b** 最小扩展宿主 + 安装与加载 | ext-host 进程池、安装/加载/卸载、Capability Broker、资源限制、3 条桌面通道（写侧） | 只依赖 P0-a 的下载与令牌契约；可用 mock 服务端跑 |

两阶段共享一份契约（本文 §2/§4/§6）；P0-b 不允许自行改动契约字段，缺字段走契约申请。

#### 7.1.1 P0-a 范围

1. 领域模型落库（`package/package_version/channel_assignment/entitlement/install/review` + 审计复用）。
2. 服务端 14 条必需接口（列表/详情/版本/令牌/下载/发布/提交/状态/策略/有效许可/安装上报）。
3. 后台 4 条管理端点（创建草稿、提交、提交列表、版本查询、许可授予/回收）。
4. 桌面端 3 条通道：`market.list` / `market.detail` / `market.events`。
5. 许可单表收敛：`entitlement` 四级主体 + 统一判定函数（扩展现有 `loadEntitlements()`，不新增第二套判定）。
6. 包存储、一次性下载令牌、发布/提交状态机、审计入同一条哈希链。
7. "可见"链路：main 拉取并缓存许可/策略快照，renderer 只读，零 Node。

**P0-a 验收标准**

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0a-AC-01 | `pnpm --filter @powercollab/identity-gateway test` | exit 0；`market-org.test.ts` 全绿；新增用例覆盖 u-1001 可见 pro、u-1002 不可见 pro |
| P0a-AC-02 | 连续两次 `POST /market/publish` 相同 `packageId+version` | 第二次 HTTP 409；`select count(*) from package_version where package_id=? and version=?` = 1 |
| P0a-AC-03 | 上传无 `signature.json` 的包（生产配置） | HTTP 422，`ASTER-MKT-UNSIGNED-REJECTED`；包存储目录无该 `payloadHash` 文件 |
| P0a-AC-04 | u-1002 请求 `pc.plugin.pro` 下载令牌 | HTTP 404；响应不含包名/版本/哈希；服务端访问日志无该包标识 |
| P0a-AC-05 | 四级许可冲突：user=allow、dept=deny | 判定结果为 deny；审计记录 `deniedBy=dept` |
| P0a-AC-06 | 同表写入同键 allow 与 deny | 写入阶段报 409，运行期不存在歧义行 |
| P0a-AC-07 | `clearance` 低于包密级 | 列表与详情均 404；管理员预览返回 200 且审计 `adminPreview` |
| P0a-AC-08 | 发布→提交→（管理员直批）→列表可见 | 全流程 HTTP 状态码逐条符合状态机；每次写操作有审计行 |
| P0a-AC-09 | 服务端返回字段与 spec/25 逐字段比对 | 必需字段齐全；`GET /market/plugins`、`/market/skills` 响应形状不变 |
| P0a-AC-10 | `pnpm test`（网关与后台） | exit 0；不依赖仓库外临时依赖 |

P0-a 不包含：审核队列 UI、灰度、吊销、模板双审、评分、任何插件进程能力。

#### 7.1.2 P0-b 范围

1. `packages/extension-host`：**每插件独立子进程**的进程池管理器（启动、健康检查、空闲回收、崩溃重启）。
2. 安装链路：下载 → 流式哈希 → 验签 → staging → 事务 → rename → `installed` → 上报。
3. 加载链路：每次加载重算 `payloadHash`、比对 pinning、核对撤销快照。
4. 卸载链路：目录/缓存/配置/日志清理 + 残留 diff。
5. Capability Broker：`fs.read` / `fs.write` / `net.request`（`net` 只允许 `POST /market/proxy/{operationId}`，见 §3.2.1）；返回信封校验与归一（§3.4.4）、进度事件转发（`market.events`）。
6. 资源与安全上限：池上限、单次调用超时、启动超时、内存上限（分档见 §7.1.2.1）、CPU 上限、非法包拒绝。
7. 桌面端 4 条通道：`market.invoke` / `market.install` / `market.uninstall` / `market.update`。

**P0-b 验收标准（独立判定，不依赖 P0-a 的 UI）**

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0b-AC-01 | 连续激活 5 个插件（池上限配置 4） | 第 5 个返回 `ASTER-MKT-HOST-POOL-FULL`；前 4 个仍可正常调用；宿主主进程不退出 |
| P0b-AC-02 | 激活 `crash` fixture（调用即 `process.exit(1)`） | 崩溃插件被标记 `disabled`；其余插件调用成功率仍为 100%；宿主主进程存活；审计含 `host.crash` |
| P0b-AC-03 | 激活 `hang` fixture（死循环） | 达到单次调用超时（默认 10s）后进程被 `SIGKILL`；返回 `ASTER-MKT-HOST-RESOURCE-EXCEEDED`；无僵尸进程 |
| P0b-AC-04 | 激活 `mem-hog` fixture（持续分配） | RSS 超过**硬上限 512MB** 后终止并标记 `disabled`；384–512MB 连续 3 次采样（1s 间隔）只告警不终止；记录峰值与空载基线；其他插件不受影响 |
| P0b-AC-05 | 激活 `cpu-hog` fixture | 单核占用持续超过阈值（默认 50%/30s）后被终止；审计记录资源类型与峰值 |
| P0b-AC-06 | 四类非法包：无签名、哈希不符、manifest 权限越界、`entry` 不存在 | 四类分别在加载前拒绝，错误码分别为 UNSIGNED/INTEGRITY/PERMISSION/START-REJECTED；均不进入 `installed` |
| P0b-AC-07 | 安装过程注入磁盘写入失败 | `staging/<installId>` 被删除；`install` 表无 `installed` 行；审计 `market.install result=deny` |
| P0b-AC-08 | 安装 2.0 后再装 1.9 | 客户端拒绝，`ASTER-MKT-DOWNGRADE-BLOCKED`；文件系统不出现 1.9 目录 |
| P0b-AC-09 | 插件尝试直连 `https://example.com` | 连接被拒；仅 `operationId` 代理可用；每次代理调用产生一条审计（字段见 §3.2.1 R4） |
| P0b-AC-10 | 卸载后对应用数据/日志目录做 diff | 除 `persistentData=true` 白名单外差集为空；无自启/服务/注册表残留 |
| P0b-AC-11 | 第 5 次未登记 `operationId` 调用 | 返回 `ASTER-MKT-PROXY-OP-UNKNOWN`；无任何对外网络请求发出（抓包/桩断言） |
| P0b-AC-12 | **第三方 agent 仅凭 §3.4** 写 hello world（不读宿主源码） | schema 通过、签名通过、安装成功、`market.invoke` 返回 `hello sam`、卸载干净（§3.4.8） |
| P0b-AC-13 | 构造 4 个越界 fixture：`text` 40KB、`table` 6000 行、`file` 指向 `dataDir` 外、`multi` 25 项 | 4 次均回 `ASTER-MKT-RESULT-TOO-LARGE`；renderer 无任何部分数据渲染；审计记录 `kind` 与超限维度；宿主不崩溃 |
| P0b-AC-14 | 构造 `progress` fixture（报告 300 次进度）+ 长任务 fixture；另测命令可见性：无许可用户、未安装用户、`requiredRoles` 不符用户各 1 例 | 进度事件按 5 次/秒限流合并、`seq` 单调、终态后无残留事件；三类用户均看不到命令卡片，且直接调 `market.invoke` 分别回 `ASTER-MKT-NOT-ENTITLED` / `ASTER-IPC-DENIED` / `ASTER-IPC-DENIED` |

#### 7.1.2.1 资源阈值分档与实测基线

本机实测（2026-11-03，Node **v22.23.2**，macOS）：

| 场景 | RSS | heapUsed |
|---|---|---|
| Node 空进程（`node -e` 打印 memoryUsage） | **37.7MB** | 3.5MB |
| 加载 `zod` + `jsdom`（中型依赖代表） | **103.7MB** | 26.5MB |

**结论：256MB 不适合作为统一硬阈值。**

- 对空插件余量 6.8×，看似宽松；但对含中重型依赖（PDF/Excel/AI SDK）的插件仅约 2.5×，会出现"插件逻辑没问题、被内存阈值误杀"，用户感知为"市场不可靠"。
- 但也不能无限上调：阈值同时承担"泄漏插件兜底"职责。

分档规则：

| 运行时 | 软告警 | 硬上限 | 说明 |
|---|---|---|---|
| **Node 插件（P0 唯一支持）** | 384MB | **512MB** | 硬限 ≈ 空载 13.6×、中型依赖 4.9×，够常规插件、能兜住泄漏 |
| 原生插件 | — | — | P0 **不支持**（spec/23 禁原生模块）；P1 若开放，单独定 1GB 并单独进程池 |
| 脚本 Skill | 随宿主 | 不单列 | 无独立进程，不单独计量 |

补充规则：

1. **校准公式**：硬上限 = `max(512MB, 目标机型实测峰值 × 1.5)`；上线前按真实插件集实测后定稿。
2. **防抖动**：软限需连续 3 次采样（1s 间隔）超限才告警，且**只告警不终止**；硬限立即终止。
3. **基线口径**：上表是纯 Node 子进程。若 P0-b 使用 Electron `utilityProcess`，其运行时基线会高于纯 Node（需另测），硬上限仍从 512MB 起，按实测校准。
4. **待实测校准**：本机数据只用于否决"256MB 拍脑袋"，不是最终生产阈值；见 U-11。

#### 7.1.3 P0 联调与门禁

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0-AC-01 | 真机脚本：u-1001 发布测试插件 → 管理员直批 → 桌面列表可见 → 安装 → `market.invoke` 调用 `hello.greet` → 输出 `hello sam` | 全链路一次通过；u-1002 在"列表可见"步骤即为不可见；日志可作证据 |
| P0-AC-02 | `gate:ipc-ledger` | 契约/preload/main 三面计数均为 **47**；双向差集为 0；spec/15 §7 对账表同步 |
| P0-AC-03 | `pnpm test`（全量） | exit 0；`tests.lock.json` 不改不签 |
| P0-AC-04 | `g0`/`g1`/`test:coverage`/`no-skip`/`secrets`/`gate:scope` | 全部通过，无 skip 用例 |

P0 明确不包含（按子阶段分列）：

- P0-a：审核队列 UI、灰度、吊销三级、模板双审、评分、额度。
- P0-b：多窗口 UI、插件自定义视图/内嵌页面（详情页内的命令卡片与 §3.4.4 结果渲染属于 P0）、模板渲染、离线 `.trpack` 导入（放 P1）。

### 7.2 P1 审核与灰度

范围：

1. 审核队列、审核结论、审核人不得审自己。
2. 通道：stable/canary；受众：org/dept/role/user；同版本跨通道提升。
3. 下架（yank）与恢复；撤销列表增量（`L1/L2/L3` 的 P1 只做 `L1`，`L2/L3` 放 P2）。
4. 安装上报的聚合报表（只读）。
5. 模板库（**P1 首项**，不属 P0）：模板双审 + 密级确认 + 变量渲染 + `template.*` 工具接入。

P1 验收标准：

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P1-AC-01 | 审核员 A 提交包后自己审批 | HTTP 403 + `APPROVAL_SELF_DENIED`；审计 `result=deny` |
| P1-AC-02 | 未审核通过的版本尝试 `rollout` | HTTP 412 / `MK-1413`；`channel_assignment` 无新行 |
| P1-AC-03 | canary 指派给部门 D1，D1 用户可见 canary 版本，D2 用户仍见 stable | 两端列表 `latestVersion` 不同且符合指派 |
| P1-AC-04 | 同一用户 24h 内重复请求列表 | 命中的版本不变（分桶稳定） |
| P1-AC-05 | `yank` 后新安装 | 下载令牌 410/404；已安装用户仍可用且不再提示更新 |
| P1-AC-06 | 撤销 `L1` 增量同步 | 客户端 15 分钟内禁止新安装；离线用 ≤7 天快照 |
| P1-AC-07 | 模板内容审批人与合规审批人同一人 | 提交即拒绝；审计记录 |
| P1-AC-08 | 后台新增 8 端点鉴权 | 每个端点用低权限角色请求均 403；审计 `result=deny` |
| P1-AC-09 | 模板无 `classification` 提交 | 接口拒绝；`TPL-*` 或 `VALIDATION_FAILED`；不进入审核队列 |
| P1-AC-10 | spec/26 §5.2 的 11 条可见性用例 | 全部通过，逐条有 assertion |

### 7.3 P2 评分与增强

> 模板基础库已在 P1 交付；P2 只做增强与评分，避免把"模板能不能用"拖到 P2。

范围：

1. 模板增强：版本升级（1.1 覆盖 1.0）、变量类型/必填校验增强、模板使用统计（只读）。
2. 评分：仅"有用/无用"二值 + 可选 1–5 星；评分不影响排序权重上限（防刷）。
3. 吊销 `L2/L3`、双签、离线 fail-closed。
4. 百分比灰度（若确有必要）。

P2 验收标准：

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P2-AC-01 | 已安装模板 1.0，市场发布 1.1 并升级 | 升级成功；用户已填变量与产物不丢失；`install` 记录版本变更且哈希更新 |
| P2-AC-02 | 模板变量类型不符（如数字填文本） | 渲染前拒绝，返回字段级错误；不产生半成品文件 |
| P2-AC-03 | 同一用户对同一包重复评分 10 次 | 仅 1 条记录；排序权重不因刷分上升 |
| P2-AC-04 | `L2` 吊销 | 在线 15 分钟内已安装包停止激活并撤销权限；审计双签 |
| P2-AC-05 | 离线设备启动，撤销快照 > 7 天且包为 `L3` | 拒绝加载；错误可见 |
| P2-AC-06 | 评分接口被匿名/越权调用 | 401/403；不得写入 |

### 7.4 阶段门禁（每阶段都必须满足）

- `g0`、`g1`、`test:coverage`、`gate:ipc-ledger`、`no-skip`、`secrets`、`gate:scope` 全绿。
- 不修改 `tests.lock.json`；如需重签，由独立验收方执行。
- 不运行 `electron-builder` / `dist:mac`（除非阶段明确要求打包）。
- 新增依赖必须在 `package.json` 与 lockfile 中声明，干净检出可复现。

---

## 8. 明确不做的

| 超范围项 | 原因 |
|---|---|
| 计费、订阅、席位、发票、退款 | 企业内部不做额度（§5.1） |
| 下载次数配额/安装台数上限 | 同上 |
| 公网公开市场、外部发布者入驻 | 私有化单租户 |
| 跨租户/多企业共享目录 | 无多租户需求，且会破坏许可边界 |
| 插件内广告、推荐位竞价 | 非企业分发目标 |
| 自动代码修复/自动重打包 | 会掩盖签名与审核证据 |
| 插件直连公网、自定义代理 | §3.2 硬禁止 |
| 第二套签名体系（如自建 PKI、JWT 签包） | 复用 updater Ed25519 |
| 插件市场内购/支付 | 同上 |
| 评分影响主排序（P2 前） | 防刷与公平性未验证 |
| 灰度按百分比自动扩量（P2 前） | 500–1000 人规模下部门/角色灰度已足够 |
| 模板作为"Skill 展示形态" | 模板有二进制 payload、变量 schema、双审（§9 D-2） |
| 第三方插件自带运行时/原生模块 | spec/23 已禁止 |
| 市场数据仓库/离线分析平台 | 报表只读即可 |

---

## 9. 需要拍板的决策

### D-1 市场服务：并入 `identity-gateway` 还是独立服务

| 方案 | 内容 |
|---|---|
| A（推荐） | 并入 `apps/identity-gateway`，同进程、同 Postgres 实例，独立 `market` schema，模块内分包 |
| B | 独立 `apps/market-server`（当前只有 `.gitkeep`），独立部署、独立库 |

推荐 A。理由：

1. **唯一许可判定点**：网关已经是 `loadEntitlements` 与市场过滤的执行者（F-02/F-03）。市场独立后，许可判定会出现两处实现，必然漂移；合并后一个函数、一份缓存。
2. **部署复杂度**：500–1000 人、单租户，独立服务意味着第二套 TLS 证书、第二个内网域名、第二套备份/监控/审计链、第二个出网点。收益不匹配成本。
3. **与 Postgres 的关系**：网关已有 `idp` schema；市场表放 `market` schema 可逻辑隔离，仍可跨 schema 事务（发布 + 审计 + 许可一次提交）。独立库则无法保证"发布成功但审计写入失败"的原子性。
4. **规模**：市场读多写少，QPS 远低于登录；合并不构成容量风险。

选错的代价：

- 选 B 且未做共享判定库 → 两套许可逻辑，出现"网关可见、市场不可下载"或反之；排查成本高。
- 选 B 且做共享库 → 多一次网络调用，且审计链跨服务，仍需分布式事务或补偿。
- 选 A 的代价：网关职责膨胀，发布大包上传会占用身份服务内存/带宽；缓解为上传走独立对象存储、网关只签发令牌与校验元数据。

### D-2 办公模板库：一类 Package 还是 Skill 的一种展示形态

| 方案 | 内容 |
|---|---|
| A（推荐） | 一类 Package（`kind=template`）+ 专属扩展表 + 独立包格式 `.trtpl` + 双审 |
| B | 作为 Skill 的一种展示形态，复用 `skill.yaml` 与 Skill 审批 |

推荐 A。理由：

1. 模板有二进制 payload（docx/pptx/xlsx）与变量 schema，Skill 是声明式文本；两者安装、渲染、产出、审计对象不同。
2. spec/26 已定义独立 `.trtpl` 与双层审批；把模板压成 Skill 会丢失"内容审 + 合规审"分离，违反 P-03。
3. 市场公共面（列表/许可/下载/审计）仍可由 `Package` 统一承载，用户感知是"同一市场里的第三类"，不增加使用复杂度。

选错的代价：

- 选 B：模板密级只能靠 Skill 的 `classification` 字段，无法强制双审；二进制文件塞进 Skill 包会破坏 Skill 的渐进加载与 token 预算；后续再拆分需要数据迁移与契约变更。
- 选 A 的代价：多一套扩展表与一条审批分支；已由 spec/26 定义，增量可控。

### D-3 第三方插件是否允许联网

| 方案 | 内容 |
|---|---|
| A（推荐） | 禁止直连；仅允许经企业网关代理，域名白名单服务端下发 |
| B | 允许直连，仅做声明与审计 |

推荐 A。理由见 §3.2：破坏"main 唯一出网点"、许可可被绕过、审计不可集中。

选错的代价：

- 选 B：任何一个插件可把企业数据外发；许可与密级形同虚设；事后无法证明"没发生过"。这是安全不可逆错误。
- 选 A 的代价：代理成为瓶颈与单点；需实现限流、超时、白名单、审计；部分需要访问公网的插件（如在线文档）在 P0 不可用。缓解：P0 只支持 GET/POST JSON，按部门逐步放量。

### D-4 插件运行隔离：现有 `ext-host` 内跑，还是每插件独立进程

| 方案 | 内容 |
|---|---|
| A（推荐） | 每插件一个子进程，由 ext-host 统一管理（进程池 + 生命周期 + 崩溃重启） |
| B | 所有插件在同一 ext-host 进程内运行（同进程多模块） |

推荐 A。理由：

1. 第三方代码崩溃/内存泄漏/死循环不能拖垮整个宿主，更不能拖垮主进程。
2. 权限边界可按进程配置（不同插件不同 Broker 能力集），同进程难以做到强隔离。
3. 卸载/禁用只需杀进程，残留更少。
4. 现有 ext-host **尚未实现**（F-14），正是确定边界的最佳时机，改造成本最低。

选错的代价：

- 选 B：一个插件 `while(true)` 即拖垮全部插件与宿主；权限串味；审计无法归属；后期改独立进程需重写宿主与 IPC，成本高。
- 选 A 的代价：每插件约 30–80MB 内存与 100–300ms 启动开销；500–1000 人规模下，单机同时激活插件通常 ≤ 5，可接受。需实现进程池上限（默认 4）与空闲回收。

### D-5 许可表收敛方式（补充决策）

| 方案 | 内容 |
|---|---|
| A（推荐） | 合并为单一 `entitlement` 表（四级主体 + allow/deny），网关与后台共用判定函数 |
| B | 保留两表，市场侧做适配层 |

推荐 A。理由：两表语义不同（org/user 白名单 vs user/role + resource + deny），长期双写必然出现"后台已回收、网关仍可见"。代价是一次数据迁移与后台 SQL 改造；用视图兼容旧接口可降低风险。

---

## 10. 待核实项

| # | 状态 | 结论 / 待核实 | 影响 |
|---|---|---|---|
| U-01 | **已结案** | `packages/extension-host` 在集成分支、`/private/tmp/idp-gateway` 均只有 `.gitkeep`；`apps/desktop/src` 无宿主代码。按"从零交付最小宿主"排入 P0-b（§7.1.2） | 已转为 P0-b 的独立范围与验收 |
| U-02 | **已结案** | 仓库不存在任务描述所用的许可函数名；网关实际符号是 `loadEntitlements()` + `listMarketItems()` 内联过滤（F-02/F-03）。本文只引用实际符号 | 不影响实现；命名以源码为准 |
| U-03 | 待核实 | Skill 包体积上限在 spec/24 未定义 | 本文暂定 20MB，需 spec owner 确认 |
| U-04 | **已结案（不进 P0）** | 模板不进 P0，作为 **P1 首项**。理由：模板是纯内容包、无宿主依赖、无进程风险；放进 P0 会稀释 P0-b 的宿主风险验收。P1-AC-07 已覆盖双审 | 已从 P0 范围移除；P0 只做插件与 Skill |
| U-05 | 待核实 | `config/external-deps.manifest.json` 是否已有 `market` 条目 | 决定 D-1 的基址注入方式 |
| U-06 | 待核实 | 后台 `package`/`template` 演示数据是否允许删除重建 | 决定迁移脚本策略 |
| U-07 | **已结案：40 → 47 一次到位** | 7 条通道同批加入（含 P0-b 必需的 `market.invoke`）。理由：`gate:ipc-ledger` 要求契约/preload/main 三面同时对齐，拆批会产生两次对账与两次验收；P0-b 未完成时，写侧通道可先注册为 `ASTER-IPC-UNIMPLEMENTED` 占位（已有先例），但台账计数仍为 47。若评审要求拆批，备选为"只读 3 条 → 43，写侧 4 条 → 47" | P0 联调门禁按 47 判定（P0-AC-02） |
| U-08 | 待核实 | 生产环境是否已有企业根密钥与 keyring 分发通道 | 决定签名方案能否直接复用 updater |
| U-09 | 待核实 | `services/market-api`（当前 services 目录下）与 `apps/market-server` 的定位 | 避免新建第四个市场实现 |
| U-10 | 待核实 | spec/15 §7 的 **40 条**对账表是否需本文同步修改（纪律禁止改现有 spec，本文只给映射建议） | 决定是否单独提契约申请 |
| U-11 | 待实测校准 | 扩展宿主内存阈值（软 384MB / 硬 512MB）需在目标交付机型与真实插件集上实测后定稿；本机 Node v22.23.2 基线为空载 37.7MB、zod+jsdom 103.7MB；若使用 Electron `utilityProcess` 需另测基线 | 决定最终阈值；不阻塞 P0-b 开工 |

---

## 11. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-03 | 现状基线、领域模型、包格式、权限与出网结论、信任链、许可模型、契约草案、三阶段验收、5 项决策 | Sam（@sam） |
| v0.2 | 2026-11-03 | 评审后修订：A 代理形态定为操作级接口白名单；B 许可改为"允许有优先级、拒绝无优先级"；C IPC 基数 40→46；D P0 拆为 P0-a/P0-b 并补宿主验收；E 结案 U-01/U-02/U-04/U-07 | Sam（@sam） |
| v0.3 | 2026-11-03 | 开工前补齐：① 新增 §3.4 插件作者契约 v1（入口/生命周期/ctx API/错误/超时取消/hello world）；② 新增 §7.1.0 P0-0 契约冻结作为 P0-b 硬前置；③ 新增 §7.1.2.1 内存阈值分档与实测基线，256MB→384/512MB；④ 补 `market.invoke`，通道 40→47 | Sam（@sam） |
| v0.4 | 2026-11-03 | 最后一轮：① 新增 §3.4.4 命令返回契约（五类信封、大小上限与拒绝策略、文件只回相对路径、进度事件、部分成功、界面呈现约定），新增 `ASTER-MKT-RESULT-TOO-LARGE`（码表 13→14）；② 新增 §3.4.5 命令暴露与触发（P0 仅详情页命令卡片、四层可见性、`contributes.commands` 元数据、执行时二次判定）；③ ctx 补 `ctx.progress.report`；④ 进度复用 `market.events`，通道仍为 47；⑤ P0-0 增交付物 7 与 AC-05，P0-b 增 AC-13/AC-14 | Sam（@sam） |
