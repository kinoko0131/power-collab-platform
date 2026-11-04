# 47 企业管理式 Agent 市场架构

> 文档编号：47（46 已被《国企办公模板库内容清单》占用，顺延）
> 版本：v0.13
> 状态：待复审（方案稿，不含实现；v0.13 在 v0.12 基础上补 **签名整包裁定** 与 **skill 资产通路**；已按裁定就地升版，冻结待用户签认）
> 作者：Sam（@sam）
> 日期：2026-11-04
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
| F-11 | 桌面端 IPC 契约基线**历史口径 40 条（旧基线，保留用于追溯；当前实测 45）**（`integration/real-merge-20261103` 的 `registry.ts` 已含 `authLoginCancel` / `authStartupState`，脚本当时实数 40），无任何市场通道；`market.install`/`template.apply` 在 spec/15 §7 退役项中被明确列为"M0 规划项，不并入历史基线 40"，该文字在 **spec/15:972**（`:924` 是 `AuthStartupStateSchema` 的核实表，不是规划项） | `packages/contracts/src/ipc/registry.ts:49-88`、`docs/spec/15-数据模型与接口清单.md:972` |
| F-12 | 桌面端错误码按域分组登记，已有 CORE/IPC/AGENT/TASK/WORKSPACE/FS/MODEL/SETTINGS/AUTH/ORG，无 NET/MARKET 域 | `packages/contracts/src/errors.ts:26-36` 及后续分组 |
| F-13 | updater 已实现 Ed25519 验签、`keyId` 查找、规范化 JSON、密钥环增量轮换、`sequence` 防重放 | `apps/desktop/src/main/services/updater/manifest.ts:181-260`、`config-loader.ts:14-32` |
| F-14 | `packages/extension-host` 仅有 `.gitkeep`；桌面端 `apps/desktop/src` 搜索无 `market`/`entitlement`/`ExtensionHost` 实现代码 | `packages/extension-host/.gitkeep` |
| F-15 | 通用依赖注册表不存在；现有 `dependency-registry` 只服务于身份登录（`apps/desktop/src/main/services/auth/dependency-registry.ts`） | 同路径 |
| F-16 | spec/25 已定义 20 条市场 REST 接口（含发布、审核、灰度、下架、吊销、下载令牌、审计），状态"待评审"，**尚无实现** | `docs/spec/25-市场服务端API.md:104-127` |
| F-17 | spec/26 把模板定义为独立包格式 `.trtpl`、独立元数据、双层审批（内容 + 合规） | `docs/spec/26-国企模板库.md:58-166` |
| F-18 | spec/23 定义插件包 `.trplug`、manifest、`integrity`、`signature.json`、20MB 上限、Capability Broker | `docs/spec/23-插件SDK规范.md:29-88`、`:308-344` |
| F-19 | spec/24 定义 Skill 为声明式包（`skill.yaml` + `SKILL.md`），自身无权限，脚本必须跑在插件宿主内 | `docs/spec/24-Skills规范.md:9-28`、`:186-188` |
| F-20 | 审阅方实机测得：Electron **35.7.5** 内置 **Node 22.16.0**；`module.registerHooks` 为函数；`import('node:net')` 的 `resolve`/`load` 钩子确实被调用 | 本轮外部实测（前提，不再自行假设） |
| F-21 | Node 22.16 的 `process.permission` **只有 `has`，没有运行期授予 API**；最新 Node 也只有 `has`/`drop`，`drop` **不可逆**且**不关闭已打开的资源**（权限检查发生在 open 时刻）。因此 `--allow-fs-read` 只能**进程启动期**配置，不能按运行期 `invokeId` 增删 | 本轮外部实测（决定 §3.4.3.1 方案 A） |
| F-22 | `PluginManifestSchema` 只接受 `pc.plugin.*`，且强制 `entry` 为顶层 `.js`、`commands ≥ 1`；skill/template 包无法通过安装校验 | `packages/extension-host/src/manifest.ts:12`、`:36-37` |
| F-23 | skill 无运行时：`market.invoke` 的 `commandId` 来自请求体，再到已安装 manifest.commands 里查；`packages/` 下无任何 `SKILL.md` 加载器 | `packages/extension-host/src/host.ts:272-284`；`packages/**` 无 `SKILL.md` 读取代码 |
| F-24 | 打包实测：6 个 skill 资产 **install 6/6 FAIL**、invoke 不可用，根因为 F-22/F-23，**不是配置问题** | 2026-11-04 打包实测 |
| F-25 | `MarketItemSchema` 缺 `kind`（网关 `idp.market_items` 已下发）；`RemoteMarketItem` 未声明 `kind`，过 IPC 时被 schema 剥离，renderer 拿不到资产类型 | `packages/contracts/src/ipc/market.ts:34-53`、`apps/desktop/src/main/host/market-host.ts:35-40` |
| F-26 | `MarketItemSchema` 已有 `requiredLicense`（`:49`）与 `commands`（`:51`）；v0.11“三字段都缺”的登记应纠正为“**只缺 `kind`**” | 同 F-25 路径 |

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
- `package_version`：公共版本字段（含 `digest`、`manifestHash`、`signatureKeyId`）。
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
| `manifestHash` | varchar(71) | 是 | `sha256:` + manifest **原始字节**的 sha256（**不规范化**，见 §2.4） |
| `digest` | varchar(71) | 是 | `sha256:<hex>`；除 `signature.json` 外全部文件（**含 manifest**）按 §2.4 算序计算 |
| `sizeBytes` | int | 是 | ≤ 上限（见 §2.4） |
| `signatureKeyId` | text | 是 | 与 updater 同一 keyId 体系 |
| `signatureStatus` | enum | 是 | `verified/unsigned/invalid/revoked`（不落 `unknown`） |
| `scanStatus` | enum | 是 | `pending/passed/failed` |
| `reviewStatus` | enum | 是 | `pending/approved/rejected/changes_requested` |
| `yankedReason` | text | 否 | 下架原因分类 |
| `publishedAt` | timestamptz | 否 | 首次发布成功时间 |

唯一约束：`UNIQUE(packageId, version)`；再校验 `UNIQUE(digest)` 可发现"换名重传同一包体"。

> **同名不同物（不得合并）**：spec/15 §2.11 `checkpoints.manifest_hash`（`TEXT`）是**工作区快照清单哈希**，与本节 `manifestHash` / `digest` 仅拼写相似，语义与算序无关。迁移时只改本节 `PackageVersion` 两列为 `varchar(71)`，**不得合并、不得共用列、不得把 `checkpoints.manifest_hash` 一并改造**。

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
| `digest` / `signatureKeyId` | text | 来源 pinning，加载时复核 |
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

沿用后台 `audit_event` 的字段与哈希链（`prev_hash + 规范化字段串`，`apps/admin-server/migrations/0001_init.sql`、`src/domain/audit-chain.ts`）。市场只新增 `action` 取值：

`market.publish / market.review / market.promote / market.yank / market.revoke / market.entitle.grant / market.entitle.revoke / market.install / market.uninstall / market.download / market.file.snapshot / market.file.read / market.file.write / market.file.orphanCleanup / market.command.unknownRole / market.proxy.invoke / market.host.crash / market.host.resourceWarn / market.main.ioBudget / market.plugin.violation`

**禁止**新增表或第二套哈希链。文件类 action 的字段与合并规则见 §3.4.6 5)；其中 **deny 永不合并**，allow 仅在同一 `(invokeId, paramName, fileId, action)` 的 1s 滑窗内合并（记 `count/firstTs/lastTs/bytes`），`snapshot`、`orphanCleanup` 与 `violation` 不合并；合并只减少行数，不改变 broker 判定。

**事件计数口径（v0.11 登记）**：一次 `ctx.fs.read` 会产生 **2 条** `market.file.snapshot`——worker 侧记"插件请求读取"（`paramName=<绑定名>`），宿主侧记"快照已生成"（`paramName=null`）。因此 **§1.4 的 action 计数不变（仍 20 个）**，但**事件数按 2 计**（同一 action 的不同来源各成一行）。**待补字段 `source: "binding" | "broker"`**：当前 `audit_event.detail` 只投影 `invokeId/sha256/bytes`，两条事件除 `seq`/`hash` 外**不可区分**；该字段列入 P0-b 契约申请，补齐前不得用"事件数 = 快照数"做对账。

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
| template | `.trtpl` | zip（`template.yaml` + `content/` + `variables.json`） | spec/26 §3 |

三者统一要求：根目录含 `manifest.json`（安装层）、`signature.json`、`CHANGELOG.md`；作者源资产为 `skill.yaml`（skill）或 `template.yaml`（template），二者都进整包签名。

**安装语义按 `kind` 分流（v0.13）**：plugin 落盘后需启动入口（`entry` + `commands`）；skill / template 只**落盘 + 登记**，不创建进程、不注册命令（详见 spec/24 §0.1、§2.5.1）。`manifest.commands` / `manifest.entry` 只属于 plugin，skill/template 携带即 `PKG-003`。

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
| `entry` | 是 | 否 | 否 | `main.js`；skill/template 携带即 `PKG-003` |
| `commands` | 是（≥1） | 否 | 否 | 仅 plugin 注册；skill/template 携带即 `PKG-003`（§2.1） |
| `integrity` | 是 | 是 | 是 | `{algorithm:"sha256", hash}`；覆盖除 `manifest.json` 与 `signature.json` 外全部文件（排除 manifest 自身以防哈希自指，`digest` 才是含 manifest 的最终签名对象，见 spec/24 §2.5.2）；`hash` 为**裸 64 位 hex**（不带 `sha256:` 前缀，与 `digest` 格式不同） |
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
| `digest` | 对 zip 内除 `signature.json` 外全部条目按「相对路径 UTF-8 字节序 + **文件原始字节**」计算 sha256，值写作 `sha256:<hex>`；**不做 JSON 规范化**（含 `manifest.json`）；路径必须规范化（禁 `..`、绝对路径、符号链接） |
| `manifestHash` | 对 **manifest 原始字节**计算 sha256，值写作 `sha256:<hex>`；**不按键排序、不去空白**（规范化只用于签名载荷 JSON，见 §2.5） |
| 校验点 | 上传时、下载后、安装前、每次加载（见 §4.1） |
| 体积上限 | plugin ≤ 20MB（解压 ≤ 60MB，spec/23 §1）；skill ≤ 20MB（建议值，待核实）；template ≤ 50MB（spec/26 §3） |
| 条目数上限 | plugin ≤ 2000；skill ≤ 500；template ≤ 2000 |
| 单文件上限 | 50MB；超过拒绝 |
| 解压保护（zip bomb） | 解压比 ≤ **100:1**（解压后总量 / 压缩体积）；解压后总量 ≤ 60MB（plugin/skill）、≤ 150MB（template）；单条目 ≤ 50MB；路径深度 ≤ 10；任一项超限在**解压前/流式解压中**中止，回 `ASTER-MKT-INSTALL-FAILED`，审计 `market.install result=deny reason=archiveBomb` |

### 2.5 签名方案（复用 updater，不造第二套）

**复用对象**：`apps/desktop/src/main/services/updater/manifest.ts` 的 Ed25519 验签、`keyId` 查找、规范化 JSON、`verifyKeyring` 增量轮换；`config-loader.ts:14-32` 的信任密钥加载。

**不复用的部分**：updater 的 `sequence` 语义属于"发布清单防重放"，市场包的防重放改为 `(packageId, version, digest)` 三元组 + 服务端版本序。

签名载荷（规范化 JSON）：

```json
{
  "kind": "plugin",
  "packageId": "pc.plugin.pro",
  "version": "3.0.2",
  "manifestHash": "sha256:<hex>",
  "digest": "sha256:<hex>",
  "keyId": "market-2026-11",
  "signedAt": "2026-11-03T00:00:00Z"
}
```

> **字段名与覆盖范围以规范为准（v0.13 修正）**：签名字段统一为 `digest`，`payloadHash` / `contentHash` 为废弃别名，不得再出现在契约与代码中。**不以 `signature.ts` 的实现现状作为规范解释**：v0.13 登记时实现只算 `manifest.json + entry`，该历史差距已消除（见下）。
>
> **签名覆盖范围（v0.13 裁定：整包）**：`digest` 覆盖 zip 内**全部普通文件**，唯一免签对象是 `signature.json` 自身；**`keys/` 不放行**（包内公钥/证书若免签，攻击者可同时替换信任材料使校验自洽，发布者公钥必须来自宿主信任库 `config-loader.ts`）。**算序**：按相对路径 UTF-8 字节序升序遍历；空目录与 zip 目录条目不计；单项为 `sha256(relPath + "\0" + 内容)`，清单项记作 `relPath + "\0" + <hex> + "\n"`，终值 `digest = "sha256:" + hex(sha256(全部清单项按序拼接))`；**路径入哈希**用于防止"换名同内容"绕过；符号链接／硬链接、`..` 或绝对路径、仅大小写不同的重复路径一律 `PKG-001` 拒绝。细则见 spec/23 §6.2.1。
>
> **为什么必须整包**：Skill 类资产的价值几乎全部落在 `SKILL.md` 的提示词文本上。v0.13 登记时实现只签 `manifest.json` + `entry`，意味着**替换 `SKILL.md` 而验签仍然通过**——这是内容供应链投毒入口，对提示词资产等于"内容和签名无关"。
>
> **代码缺口（v0.13 曾登记，已消除）**：v0.13 登记时 `packages/extension-host/src/signature.ts` 只验 `manifest.json` + `entry`，Skill 类资产签名不具备内容完整性保护。该缺口已由整包算序落地（`a7503e1`）消除；`d1421f0` 随后收口验签顺序（先验 `signature.json` 声明值，再比对实算值）。当前 `digest` 覆盖除 `signature.json` 外全部普通文件（含 `manifest.json`），`integrity.hash` 覆盖除 `manifest.json` 与 `signature.json` 外全部普通文件。

`signature.json`：

```json
{
  "schemaVersion": 1,
  "keyId": "market-2026-11",
  "algorithm": "ed25519",
  "manifestHash": "sha256:<hex>",
  "digest": "sha256:<hex>",
  "signature": "<base64>",
  "marketSignature": { "keyId": "enterprise-root-2026", "reviewStatus": "approved", "signature": "<base64>" }
}
```

**必填/可选**：最小可验签集 `schemaVersion / algorithm / keyId / digest / signature`；`signedAt` / `manifestHash` **市场分发必填**、私有离线可缺省（缺省不阻断验签）；`marketSignature` 仅市场/企业通道必填。逐字段后果见 spec/23 §6.2。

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
| 文件读 | `file.read.workspace` / `file.read.outside` / `file.read.userSelected`（仅当次用户选中的只读快照，§3.4.6） | **不声明**；需要时调用已授权插件的工具 |
| 文件写 | `file.write.workspace` / `file.write.outside`（P0 不支持，声明即拒绝；插件仅可写 `dataDir/outputs/<当前 invokeId>/` 与 `dataDir/work/`，见 §3.4.3 路径放行表） | **不声明**；经工具链审批 |
| 网络 | `net.request`（见 §3.2） | **不声明**；脚本必须跑在插件宿主内 |
| 命令执行 | `process.spawn`（默认拒绝） | **不声明** |
| 宿主进程 | **无**（spec/23 无 `host.process` 对应；插件不得创建子进程/长驻进程，子进程由宿主管理） | 无 |
| UI 贡献 | `ui.command` / `ui.view` | 对话内徽标 |
| Agent 调用 | `agent.invoke`（受 R1/R2 审批） | 由代理阅读执行，不越权 |
| 密钥 | `secret.read.<scope>`（仅主进程解密代理） | 无 |

依据：spec/23 §3 权限点清单、spec/24 §0/§4（Skill 无隐式权限）。

**与 spec/23 的命名映射（本文不改 spec/23 正文）**

spec/23 §3（L156–189）共定义 **24 个**权限点（`file.read.workspace / file.write.workspace / file.delete.workspace / file.read.outside / search.workspace / terminal.exec / terminal.read / network.http / network.websocket / secret.read / secret.write / ui.commands / ui.views / ui.notifications / ui.statusBar / ui.webview / agent.tool.register / agent.context.write / mcp.call / template.read / clipboard.read / clipboard.write / workspace.config / log.write`）。本文上一张表为便于阅读使用了更短的名字，**P0 只涉及下列映射**：

| 本文用名 | spec/23 实际权限点 | 差异 |
|---|---|---|
| `file.read.workspace` | `file.read.workspace` | 一致 |
| `file.read.outside` | `file.read.outside` | 一致（P0 不支持） |
| `file.read.userSelected` | **不存在** | 本文新增；需 spec/23 增补 |
| `file.write.workspace` / `file.write.outside` | `file.write.workspace` / **不存在** `file.write.outside` | P0 两者都不授予（声明即拒绝）；插件仅可写 `dataDir/outputs/<当前 invokeId>/` 与 `dataDir/work/`（§3.4.3 路径放行表）；工作区写在 P1 |
| `net.request` | `network.http`（+ `network.websocket`） | 本文把"经网关代理的一次操作调用"命名为 `net.request`；websocket P0 不支持 |
| `process.spawn` | `terminal.exec`（+ `terminal.read`） | P0 不支持；`terminal.read` 无对应 |
| `host.process` | **不存在** | 删除该名，P0 无任何宿主进程能力；子进程由宿主管理，不由插件创建 |
| `ui.command` / `ui.view` | `ui.commands` / `ui.views` | 本文用单数；P0 只注册命令，不渲染视图；`ui.notifications/statusBar/webview` P0 不授予 |
| `agent.invoke` | `agent.tool.register` | 语义不同：前者是"插件调用 agent"，P0 关闭；后者是"向 agent 注册工具"，P1 |
| `secret.read.<scope>` | `secret.read`（无 scope） | 本文收敛为 `secret.read`，scope 由 manifest `secretScopes` 表达（P1）；`secret.write` P0 不授予 |
| （不使用） | `workspace.config` / `log.write` | `log.write` 属**默认授予**（见下）；`workspace.config` P0 不实现，声明即拒绝启动（P1 再评估） |

**权限声明三分类（写死，消除"默认授予被误杀"）**

| 类别 | 权限点 | 未声明时 | 声明时 |
|---|---|---|---|
| **默认授予** | 仅 `log.write` | 可用 | 可用（不检查、不拒绝；自动脱敏、只写自身日志） |
| **显式声明后授予（P0 支持）** | `file.read.userSelected`（新增）、`ui.commands`、`network.http`（经网关代理） | 无能力 | 授予；manifest 与运行时按 §3.4.6 校验 |
| **P0 不实现** | 其余 21 个（spec/23 的 24 个 − `log.write` − `ui.commands` − `network.http`；含 `file.read.workspace`、`workspace.config`、`terminal.*`、`network.websocket`、`secret.*`、`ui.views` 等） | 无能力 | `ASTER-MKT-HOST-START-REJECTED` |

说明：第三类"声明即拒绝"只针对 P0，目的是让作者在安装期就知道能力不可用，避免运行时静默降级；`log.write` 单独列为默认授予，不得因"未声明"而拒绝启动。**未识别权限名**（既不在 spec/23 的 24 个内，也不是本文新增的 `file.read.userSelected`）一律 `ASTER-MKT-HOST-START-REJECTED`，不忽略、不降级；该规则与 `log.write` 的默认授予不冲突——默认授予指"未声明也可用"，不是"未识别也放行"。

**`file.read.userSelected` 权限元数据（对应 spec/23 行格式；spec/23 正文不改，列入下方"待授权变更"）**

| 权限点 | 风险 | 授权方式 | 说明 | 拒绝后果 |
|---|---|---|---|---|
| `file.read.userSelected` | R2 | `runtime`（每次 invoke 由用户在选择框确认，不做安装期批量授权） | 只读用户当次选中的单个文件快照，**invoke 作用域**；仅 `inputs/<当前 invokeId>/`；不授予目录遍历、不授予工作区 | `ASTER-MKT-FILE-NOT-GRANTED`；插件该功能不可用；审计 `market.file.read result=deny`，不静默降级 |

**待授权变更（需 spec/23 owner 批准，本文不自行修改；owner 书面批准是门禁）**

> **门禁**：第 1 项 `file.read.userSelected` 未获 spec/23 owner **书面批准**前，**P0-0 不得冻结 manifest schema**。批准物必须同时写明四项：权限名、风险等级、授权方式、拒绝后果；缺一项视为未批准。批准记录进 P0-0 交付物，不只是聊天结论。

1. 增补权限点 `file.read.userSelected`，字段照抄上表：风险 R2、授权方式 `runtime`、说明"invoke 作用域只读快照"、拒绝后果 `ASTER-MKT-FILE-NOT-GRANTED` + 审计。
2. 确认 `log.write` 为**默认授予**，并允许插件不声明即使用（避免"未声明即拒绝启动"误杀合规插件）。
3. 明确 `file.write.*` 不含"插件自身 `dataDir`"——写自身目录不需要权限点，避免作者误以为要申请工作区写权限。
4. 删除/不引入 `host.process`；若 spec/23 未来保留该名，须定义为"插件可创建常驻子进程"，与本文 P0 冲突，需单独评审。
5. 补齐 `secret.read` 与 `<scope>` 的关系，或在 spec/23 声明 scope 由 manifest 子字段表达。
6. `workspace.config` 在 P0 不实现；若 spec/23 要求安装期必须授予，需先评审其与"插件自身配置"的边界（本文不自行改动）。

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

> 这一节是**对第三方作者的公开契约**，不是宿主内部实现说明。宿主可以换实现，但这里定义的入口、ctx API、错误与超时语义不得变。

**契约版本策略（写死，消除 v0.5 的自相矛盾）**

| 时点 | 允许的变更 | 版本号 |
|---|---|---|
| P0-0 冻结前（AC-04 尚未签署） | 任何形状调整 | 全部折叠进 **`market-contract-v1`**，不产生 v1.x |
| P0-0 冻结后、P0-b 交付前 | 仅新增**可选**字段/新增错误码/新增枚举值（向后兼容） | **`v1.1` / `v1.2`**（`market-contract-v1.x`），AC-04 比对基准仍是 `v1` + 增量清单 |
| 任何破坏性变更（改必填、改语义、删字段） | 必须走契约申请，且 P0-b 不得直接接 v2 | **`market-contract-v2`**，需重新冻结 |

即：**v1 是 P0-b 唯一可实现的契约**；"变更须升 v2"只适用于破坏性变更，不适用于冻结前的收敛。

#### 3.4.1 包内结构与最小 manifest

```
pc.plugin.hello/
  manifest.json      # 必填，§2.2 字段
  main.js            # 入口，manifest.entry 指向
  signature.json     # 必填，§2.5
  README.md          # 可选
```

**安装后的磁盘映射（P0 写死，决定 `--permission` 能读到什么）**

| 包内内容 | 安装后位置（相对 `ctx.plugin.dataDir`） | OS 静态放行 |
|---|---|---|
| `manifest.json` | `lib/manifest.json` | 读（`--allow-fs-read=<dataDir>/lib`） |
| `manifest.entry` 指向的入口（`main.js` 等） | `lib/<manifest.entry>` | 读（同上） |
| 依赖（`node_modules/**` 或打包后的 `vendor/**`） | `lib/node_modules/**` / `lib/vendor/**` | 读（同上） |
| 运行期临时文件 | `work/**` | **OS 只读**；写经 broker 转发 main |

- 正式安装目录固定为 `<appData>/market/plugins/<packageId>/<version>/`，它**就是** `ctx.plugin.dataDir`；安装时把包根内容整体平移到 `lib/`，作者侧目录不变（作者仍写包根 `main.js`）。
- 入口解析：`entryAbs = resolve(dataDir, "lib", manifest.entry)`，结果必须仍在 `lib/**` 内，否则加载期 `ASTER-MKT-HOST-START-REJECTED`；`node_modules` 解析根同样是 `lib/`。
- **`inputs/**` 与 `outputs/**` 不在任何 `--allow-fs-*` 列表中**（连当前 invoke 也不放行），只能经 broker；详见 §3.4.3.1 方案 A。
- **U-12 已结案（v0.11 实测，Electron 35.7.5 / Node 22.16）**：Electron `utilityProcess` 的 `execArgv` 能被 API 接收，但**对 Node 运行时无效**（传 `--max-old-space-size=128` 后堆上限仍 4096MB；传 `--permission` 后子进程仍能读 `/etc/hosts`，且 `process.permission` **不存在**）；`NODE_OPTIONS` 在打包态被剥离。因此 OS 层兜底改由 **`child_process.fork` + `ELECTRON_RUN_AS_NODE` + `--permission`** 承担（该路径下 `process.permission.has('fs.read','/etc/hosts') === false`，读取报 `ERR_ACCESS_DENIED`），判定见 P0b-AC-21；完整结论见 §10 U-12。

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
| 运行 | 命令 handler | 10s（可在 manifest `limits.commandTimeoutMs` 调低） | 超时终止，见 §3.4.8 |
| 卸载 | `deactivate(ctx)` | 3s | 不阻塞卸载，记审计后杀进程 |

约束：`activate` 只调用一次；`deactivate` 必须幂等；插件不得在模块顶层做长耗时工作（顶层代码执行也计入 5s 启动预算）。

**命令入参形状（`input`，写死）**

```ts
type FileInput = {
  relPath: string;   // "inputs/<invokeId>/<paramName>/input.<ext>"，相对 dataDir
  name: string;      // 原始文件名（已去路径，≤128 字）
  size: number;
  sha256: string;
  mime: string;
};

type CommandInput = Record<
  string,                       // 键 = inputSchema.properties 的键，别的一律不出现
  string | number | boolean | FileInput | undefined
>;
```

- handler 第二个参数 `input` 只含 `inputSchema.properties` 的键；未提供的可选参数**键不存在**（宿主不塞 `undefined`）。
- `type:"file"` 的参数，其键值是 **`FileInput` 对象**，不是路径字符串，也不是 `fileParams` 项。
- `fileParams` **只存在于 IPC 请求**（`market.invoke` 的入参），是"请宿主弹选择框"的指令；它**不进入 `input`**，插件看不到 `pick` 等宿主字段。
- file 参数名与 scalar 参数名不得重名（同一 `inputSchema` 内一旦重名，加载期 `ASTER-MKT-HOST-START-REJECTED`，不做"后者覆盖前者"）。
- P0 `maxCount` 只能为 1，`input.<name>` 恒为单个 `FileInput`；P1 `maxCount>1` 时才变为 `FileInput[]`，通过 `selection` 枚举区分（向后兼容，见 §3.4.6 7)）。
- 必填参数缺失、类型不符、多余键 → 宿主**不调用 handler**，直接回 `ASTER-IPC-INVALID-ARGS`。

#### 3.4.3 宿主 API（`ctx`，P0 闭集）

| API | 签名 | 约束 |
|---|---|---|
| `ctx.plugin` | `{ id, version, dataDir }` | `dataDir` 是路径上界（不得越出），**不等于全部可读写**；读写范围按 §3.4.3 路径放行表 |
| `ctx.log.info/warn/error` | `(message: string, meta?: object)` | `meta` 会脱敏；不得用于写文件；对应 spec/23 `log.write`，**默认授予**（未声明也可用） |
| `ctx.fs.read` | `(relPath: string, opts?: { offset?: number, length?: number }) => Promise<Buffer>` | 路径上界为 `dataDir`；**具体放行按路径放行表**（`inputs` 仅授权集合）；**单次 ≤20MB**；`offset` 默认 0、`length` 默认 **`min(20MB, size - offset)`**；`offset/length` 非整数或负数 → `ASTER-IPC-INVALID-ARGS`；`offset` 超出 EOF 返回空 Buffer，`offset+length` 超出 EOF 只返回可用字节（不报错）；路径规范化；拒绝 `..`、绝对路径、符号链接 |
| `ctx.fs.write` | `(relPath: string, data: Buffer\|string) => Promise<void>` | **始终存在**（写自身目录不需要权限点）；仅 `dataDir/outputs/<当前 invokeId>/` 与 `dataDir/work/**`，**且全部经 broker 转发 main**（OS 层 `work` 只读）；`inputs/**` 永久拒绝；单文件 ≤10MB、单 invoke 累计 ≤20MB；每次写审计（§3.4.6 5)） |
| `ctx.net.request` | `({ operationId: string, params: object }) => Promise<{ status: number, data: unknown }>` | 无 URL/method/headers；只走 §3.2.1 操作级代理 |
| `ctx.commands.register` | `(id: string, handler: Function) => void` | `id` 必须已在 manifest 声明；重复注册同一 `id` → 启动拒绝 |
| `ctx.progress.report` | `({ current: number, total?: number, phase?: string, message?: string }) => void` | 仅当前 invoke 内有效；宿主限流并合并，事件形状见 §3.4.4 |
| `ctx.signal` | `AbortSignal` | 超时、卸载、策略回收时触发 |

能力与权限映射：

**路径放行表（权限点 × 路径 × 读/写/遍历；唯一真相，覆盖 §3.4.3/§3.4.6/fs 代理）**

| 路径 | 读 | 写 | 遍历 | 所需权限 |
|---|---|---|---|---|
| `dataDir` 根 | —（目录，不可当文件读） | 拒绝 | 允许（只列固定子目录名；**不得列 `inputs` 子项，不得返回任何 `invokeId`**） | 无 |
| `dataDir/lib/**`（插件代码/静态资源；含 `lib/node_modules/**`） | 允许 | 拒绝 | 允许 | 无 |
| `dataDir/work/**` | 允许（**OS 静态只读**） | **拒绝（OS）；写入一律经 broker 转发 main** | 允许 | 无 |
| `dataDir/outputs/<当前 invokeId>/**` | 允许（**经 broker 转发 main**） | 允许（**经 broker 转发 main**） | 允许 | 无 |
| `dataDir/outputs/<旧 invokeId>/**` | 拒绝（invoke 结束即删源，无可回看） | 拒绝 | 拒绝 | 无 |
| `dataDir/inputs/<当前 invokeId>/<paramName>/**` | **仅授权集合内的精确文件**（**经 broker 转发 main**） | 拒绝 | 仅授权集合内可列目录（不得列其他 paramName） | `file.read.userSelected` |
| `dataDir/inputs/<旧 invokeId>/**` | 拒绝 | 拒绝 | 拒绝 | 无（一律拒绝） |
| `dataDir` 其他/未知路径 | 拒绝 | 拒绝 | 拒绝 | — |
| `workspace/**` | P1 | P1 | P1 | `file.read.workspace` / `file.write.workspace`（P0 不实现） |

- **OS 层与逻辑层分离（v0.9 方案 A）**：Node Permission Model 只静态放行 `lib/**` 与 `work/**` 的**读**；本表 `inputs/**` 与 `outputs/**` 的读/写/遍历、以及 `work/**` 的**写**，全部由 broker 转发 main 执行。**在 U-12 生效时**，插件子进程自身没有 `inputs/**` 与 `outputs/**` 的 OS 权限，连当前 invoke 也没有，因此"OS 层读不到 inputs"在该前提下恒真，且不依赖运行期 `invokeId` 放行。**U-12 不生效时该断言不成立，OS 层对隔离的贡献为 0**；此时方案 A 与"只靠 broker 的方案 B"在安全上等价，A 仅多付"50MB IO 全走 IPC + main 承载"的成本，换"未来 OS 层可用则天然不放行 inputs"的期权——**不得理解为 A 无条件优于 B**。U-12 的实测与门禁见 P0b-AC-21。
- `ctx.plugin` 的 `dataDir` 是**路径上界**（插件不得越出），不等于"全部可读写"；实际读写按上表。`dataDir` 的 `lib/work/outputs` 属插件自身区域，**无需任何权限点**；`inputs` 属用户文件区域，必须 `file.read.userSelected` 且只到授权集合。
- `ctx.fs.read` **始终存在**（与 `require('fs')` 代理一致）；不声明 `file.read.userSelected` 时只能读 `lib/work/outputs`，读 `inputs/<当前>` 回 `ASTER-MKT-FILE-NOT-GRANTED`；声明后可读当前 invoke 的授权集合。`file.read.workspace` 在 P0 **声明即拒启动**，不作为 `ctx.fs.read` 的存在条件（否则形成"声明就启动失败、又要求声明"的死分支）。
- `ctx.fs.write` **无需任何权限点即存在**，但只写 `outputs/<当前 invokeId>/` 与 `work/**`（产物与临时文件），且**全部经 broker 转发 main**（OS 层 `work` 只读）。配额与 broker 写路径绑定：单文件 ≤10MB、单 invoke ≤20MB；超限回 `ASTER-IPC-DENIED` 并审计 `market.file.write result=deny reason=quotaExceeded`。`file.read.userSelected` **不附带任何工作区写能力**。声明 `file.write.workspace` / `file.write.outside` 在 P0 **不产生额外能力**（P1 才开放），按 §3.4.3 末条处理。
- 文件入参的读取走**独立配额**：单文件 ≤50MB；整文件 `readFile` **≤50MB 允许**、>50MB `ASTER-MKT-FILE-REJECTED`；分块 `read` / `ctx.fs.read` 的单次上限才是 **20MB**，可用 `offset/length` 分块读完。不要把"单次 20MB"误读成"单文件 20MB"；`inputs/**` 的读取次数与总字节进审计 `market.file.read`。
- `file.read.userSelected` 是独立权限点：只有声明它，命令才能定义 `type:"file"` 入参（§3.4.6）；未声明却定义文件参数 → `ASTER-MKT-HOST-START-REJECTED`。
- `ctx.net.request` 仅在声明 `net.request`（spec/23 `network.http`）时存在；P0 不支持 `network.websocket`。
- `process.spawn`（spec/23 `terminal.exec`）/ `host.process` / `file.read.outside` / `file.write.workspace` / `file.write.outside` / 原生模块：**P0 一律不支持**，声明即 `ASTER-MKT-HOST-START-REJECTED`（`file.write.workspace` 列入此列是为了避免"声明了却无效果"的假授权；P1 开放时再移出）。
- 插件代码**允许** `require('fs')` / `require('fs/promises')`（主流 docx/xlsx/pdf 解析库内部必然依赖它，一刀切禁止会让文件入参功能无法落地），但加载器必须注入 **broker 的 `fs` 代理**。**加 `node:` 前缀不等于绕过**：loader 先归一化再去同一张表。边界不在"有没有 `require('fs')`"，而在代理的精确授权检查（§3.4.6 3.3）；`require('net')` / `require('child_process')` 等按 §3.4.3.1 拒绝。

#### 3.4.3.1 内置模块入口拦截（P0，写死）

**机制（三层，缺一不可）**

1. **专用子进程 + 自举收敛**：每个插件独立子进程；bootstrap 在加载插件代码**之前**完成：`globalThis.require` 换成受限 `require`；`globalThis.process` 换成受限代理。**代理的 target（`Proxy` 的第一个参数）是冻结的普通快照对象，不直接 `Object.freeze(真实 process)`**——冻结真实对象会把 `process.exitCode`、`process.env.X` 等数据属性变成只读，导致第三方库赋值失败。bootstrap 先在真实 `process` 上 `delete` 危险属性（不可配置则 `defineProperty` 为 `undefined`），再构造不含危险键的快照；`exitCode` / `env` / `on` 等白名单成员以访问器形式挂在快照上，经代理 `get`/`set` 转发到真实 process（`process.env.X=` 写真实 env、`process.exitCode=` 写真实 exitCode、`process.on('exit')` 注册真实监听），冒烟判定见 P0b-AC-20(v)。代理同时 trap `getOwnPropertyDescriptor` / `ownKeys` / `has`，使 `Object.getOwnPropertyDescriptor(proxy,'binding').value`、`Reflect.ownKeys(proxy)`、`'getBuiltinModule' in proxy` 都拿不到真实函数；改写 `Module._load`（CJS）；装 ESM `resolve/load` 钩子（ESM 与动态 `import`）：Node ≥22.15 用同步的 `module.registerHooks()`（F-20 已实测为函数且 `import('node:net')` 的钩子被调用），低版本用 `module.register()` 且**必须等钩子初始化完成再加载插件**（否则存在未拦截窗口）。
2. **Node Permission Model（启动期静态放行，方案 A）**：子进程以 `--permission` 启动，只放行**静态读**路径：`--allow-fs-read=<dataDir>/lib`、`--allow-fs-read=<dataDir>/work`；**不配置任何 `--allow-fs-write`**（`work/**` 的写同样经 broker 转发 main，避免插件保留原生 fs 引用绕过 10MB/20MB 配额与逐次审计）；**完全不放行 `inputs/**` 与 `outputs/**`（包括当前 invoke 的目录）**。原因是 F-21：Node 22.16 的 `process.permission` 只有 `has`，没有运行期授予 API；`drop` 不可逆且不关闭已打开资源，`--allow-fs-read` 无法按运行期 `invokeId` 增删。方案 A：插件侧所有 `inputs`/`outputs` 读写与 `work` 写 **100% 经 fs 代理 → IPC → main**，由 main 以自身权限读写；`open` / `readFile` / `createReadStream` / `writeFile` / `createWriteStream` **全部 broker 化，禁止任何 native fallback**（代理失败时不得回落真 `fs`，判定见 P0b-AC-23）。因此"OS 层读不到 inputs"**在 U-12 生效时恒真**（连当前 invoke 也不放行）；**U-12 不生效时该断言不成立、OS 层贡献为 0，此时方案 A 与只靠 broker 的方案 B 在安全上等价**（A 的成本与期权见 §3.4.3 表后"OS 层与逻辑层分离"注释），且与 D-09 的进程池复用兼容——池化进程的启动参数不需要随 invoke 变化。**不开启** `--allow-child-process` / `--allow-worker` / `--allow-addons`。**网络不在 Permission Model 覆盖范围**，网络拦截只能靠第 1 层（诚实标注，不假装兜底）。**Electron `utilityProcess` 的 `execArgv` 对 Node 运行时无效**（`--permission` 不生效、`process.permission` 不存在；且能 `require('electron')` 取得 `net`/`systemPreferences`，**多一条网络出口**），故子进程实现采用 **`child_process.fork` + `ELECTRON_RUN_AS_NODE`**，`--permission` 在该路径生效（U-12 已结案）。实测与门禁由 **P0b-AC-21** 独立判定，不再允许以 blocked 换取通过；若未来 Electron 修复该能力，可回归 `utilityProcess`，AC 判定条件不变。
3. **默认拒绝 + 全量审计**：内置模块按白名单；不在白名单一律拒绝，回 `ASTER-IPC-DENIED`，审计 `market.plugin.violation`（`entry`、`attempted`、`result=deny`），不静默。

**内置模块入口清单**

| 入口 | 决定 | 机制 / 理由 |
|---|---|---|
| `require('fs')` / `require('fs/promises')` | 允许 | 返回 broker fs 代理（路径表见上）；fd 由 broker 记录并强制 close |
| `require('node:fs')` / `require('node:fs/promises')` | 允许 | loader 先 `normalize`（去 `node:` 前缀），与上一条同一张表、同一代理；不存在"加前缀绕过" |
| `require('net'/'tls'/'dgram'/'dns'/'http'/'https'/'http2')` 及 `node:` 形式 | 拒绝 | 网络只经 `ctx.net.request`；允许与拒绝共用同一 `normalize` 表 |
| `require('child_process'/'cluster'/'worker_threads')` 及 `node:` 形式 | 拒绝 | P0 不允许子进程/线程；Permission Model 也不开启 |
| `require('module')` / `module.createRequire` / `Module._load` | 拒绝 | `module` 不在白名单；`require.main`、`process.mainModule` 置 `undefined`；无法重建 require |
| `require('process')` / `require('node:process')` / 动态 `import('node:process')` | 允许（同一受限代理） | 必须返回与 `globalThis.process` **同一个**受限代理，不得返回真 `process`；否则 `require('process').getBuiltinModule` 即成绕过口 |
| `process.getBuiltinModule('fs'\|'net'\|'child_process'\|…)` | 拒绝 | 注入的 `process` 代理上该方法为 `undefined`；调用抛 `ASTER-IPC-DENIED` |
| 动态 `import('fs')` / `import('node:fs')` | 允许 | ESM `module.register` 钩子按同一张表处理，返回 fs 代理 |
| 动态 `import('node:net')` 等 | 拒绝 | 同一钩子；审计 `entry=dynamic-import` |
| 动态 `import('file:///…')` / `import('data:…')` | `file:` 仅允许解析到 `<dataDir>/lib/**` 内的已安装模块；越界与 `data:` 一律拒绝 | `resolve` 钩子先解析并校验 `realpath` 仍在 `lib/**`；`data:` 不产生可审计来源，直接拒绝；审计 `entry=url-import` |
| `process.binding` / `process._linkedBinding` / `process.dlopen` | 拒绝 | 代理上为 `undefined`；原生模块 P0 不支持 |
| `Function('return process')()` / `globalThis.process` | 仅得受限代理 | 真 `process` 不进入插件全局；真实对象上的危险属性已 `delete`（不可配置则置 `undefined`），代理 target 是**不含危险键的冻结快照对象**（不冻结真实 process，见机制 1）；代理 trap `getOwnPropertyDescriptor`/`ownKeys`/`has`，拿不到真实函数；`exitCode`/`env`/`on` 仍可用 |
| 白名单纯计算模块：`path` / `util` / `buffer` / `crypto` / `events` / `stream` / `zlib` / `url` / `querystring` / `string_decoder` / `timers` / `assert` / `perf_hooks` | 允许 | 无文件/网络/进程句柄；`zlib` 解压受进程 RSS 硬限约束 |
| 其他内置模块（`v8`/`inspector`/`repl`/`vm`/`os`/`fs.watch` 等） | 拒绝 | 默认拒绝；`vm` 会绕开全局收敛，`os` 泄露环境信息 |

**fs 代理的方法级限制（`fs` 与 `fs/promises` 共用同一套，防止"换个 API 就绕过配额"）**

所有方法一律 **broker → IPC → main**，由 main 以自身权限执行；即使路径在 `lib/**` / `work/**` 也**不做 native fast path**。代理失败、超时或 IPC 断开时**禁止回落原生 `fs`**，只回 `ASTER-IPC-DENIED` / `ASTER-MKT-PLUGIN-ERROR`。

| 方法 | 限制 |
|---|---|
| `readFile` | **≤50MB 允许**（整文件读取，主流 docx/pdf/xlsx 解析库的正常用法）；**>50MB → `ASTER-MKT-FILE-REJECTED` reason=`tooLarge`**；不再套用 20MB 分块上限 |
| `open` | 返回 broker 管理的 `FileHandle`，登记 fd；invoke 结束强制 close |
| `read` | 参数与限额同 `ctx.fs.read`（`length` 默认 `min(20MB, size-offset)`；**20MB 只约束这一次分块**） |
| `createReadStream` | `highWaterMark` ≤1MB；生命周期绑定 invoke，结束强制 `destroy`/close；总字节受文件大小约束，不另设 20MB 单次限制；流式读取同样经 broker |
| `createWriteStream` | 映射 `ctx.fs.write` 配额；invoke 结束强制 `end`/close；不得写路径表外路径 |
| `readdir` | 仅路径放行表允许遍历的目录；`inputs` 只允许当前 invoke 的授权集合 |
| `stat` / `lstat` / `realpath` | 可返回元数据，但不得把未授权路径变成可读入口 |
| `writeFile` / `appendFile` / `mkdir` / `unlink` | 映射到 `ctx.fs.write` 的同一配额与路径表（单文件 ≤10MB、单 invoke ≤20MB） |
| `watch` / `watchFile` / `unwatchFile` | 拒绝（`ASTER-IPC-DENIED`）；P0 不提供文件变更通知 |

代理是**方法白名单对象**，不是对原生 `fs` 的透传 `Proxy`：上表之外的方法（含 `openAsBlob`、`cp`、`rm`、`mkdtemp`、`symlink`、`link` 等）一律 `undefined`（调用即 `ASTER-IPC-DENIED`），避免"Node 新增 API 自动获得能力"；`require('fs').promises` 属性也必须返回该代理的 promises 视图，不得返回原生 `fs.promises`。

**诚实边界**：该机制不是 OS 级沙箱。清单内入口全部可拦，但无法对抗利用 Node 解释器漏洞的代码；P0 的对手模型是"已签名、经审核但不守规矩的插件"，不是"主动利用 0day 的恶意代码"。完整 OS 级隔离列入 P2，P0 不承诺。

#### 3.4.3.2 main 侧 IO 承载与预算（P0，写死）

方案 A 把 `inputs` / `outputs` / `work` 的 IO 全部压到 main，必须写死承载上限，否则"读 50MB"会把 main 变成无界内存池。

1. **单帧 IPC 上限 = 52MB**（数据 ≤50MB + 信封/头 ≤2MB）。`readFile` 一次返回一帧；`createReadStream` 按 `highWaterMark ≤1MB` 分帧转发，每帧 ≤1MB + 信封。任何超过 50MB 的整文件请求**在 `stat` 后、读取前拒绝**（`ASTER-MKT-FILE-REJECTED reason=tooLarge`），不得"先读进内存再报错"；分块 `read` 的单次上限仍为 20MB。
2. **`maxInFlightFileBytes = 150MB`**：main 在同一时刻为所有插件在途文件 IO 预留的字节上限。**预算按「请求的文件字节数」计**（单文件 ≤50MB，不含信封）；**信封、序列化与分帧开销不占用预算**（若按单帧 52MB 计，3×52=156MB 会超过 150MB，第 3 个请求即被拒，与 AC-22「前 3 个进入」自相矛盾）。每次 `readFile` / `open`+`read` / `createReadStream` / `writeFile` / `createWriteStream` **在发起读取前**向预算表申请；余额不足则**不发起读取**，回 `ASTER-MKT-MAIN-RESOURCE-EXCEEDED` `reason=ioBudget`，审计 `market.main.ioBudget event=reject`。在途请求继续完成，不抢占、不回滚；预算释放后新请求方可进入。
3. **main RSS 监控**：软阈值 **1.2GB**（告警 + 拒绝新读取）、硬阈值 **1.5GB**（拒绝新读取 + 清理非在途缓存）。阈值在 P0-b 按目标机型基线校准（U-13），只允许上调，不允许下调到基线 ×2 以下。RSS 超限只影响**新**读取，**不影响在途 invoke**；采样周期 ≤1s。
4. **主进程级异常独立成码、独立审计**：budget/RSS 拒绝与 main 重启**不得复用**插件子进程事件 `market.host.crash`；使用 `market.main.ioBudget`（`event`、`rssBytes`、`inFlightBytes`、`budgetBytes`、`reason`）。对插件返回 `ASTER-MKT-MAIN-RESOURCE-EXCEEDED`（`reason=ioBudget|rss|restarted`），与插件资源码 `ASTER-MKT-HOST-RESOURCE-EXCEEDED` 的文案和码值均不同：`ioBudget`/`rss` 的用户文案为"本地文件读取已达并发上限，请稍后重试或减少同时读取的文件数"；`restarted` 为"本地服务已重启，本次调用未完成，请重试"。main 被 OS OOM 杀死并重启后，在途 invoke 以 `reason=restarted` 失败；已写入的持久副本不丢。
5. 预算表、RSS 采样与拒绝计数必须可观测：峰值 RSS 写入 AC-19 / AC-22 记录，拒绝次数与原因写审计，不依赖日志文本。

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
- 两个路径必须分清：**插件源路径** = `dataDir/outputs/<invokeId>/…`（插件写，受 §3.4.6 目录约定与 `ctx.fs.write` 配额约束）；**宿主持久副本** = `<appData>/market/outputs/<invokeId>/…`（宿主复制并计算 `sha256`）。renderer 只拿 `{ outputId }`，两层的真实路径都不外露。
- 保留策略：宿主复制成功后立即删除插件源目录（避免 `dataDir` 膨胀）；持久副本保留至结果面板清理或 **7 天**（先到者），升级/卸载不清空已另存文件。
- 用户点「另存为」由 main 弹出系统保存框并复制文件；renderer 不得直接读路径（与权限中心"renderer 零 Node"一致）。

**流式进度：支持，但只用于上报进度，不承载结果。**

进度通过 §6.3 已有的 `market.events` 推送（**不新增通道**；当时通道台账为 47——历史口径，旧基线，保留用于追溯；当前实测 45），事件形状：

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
5. 长任务必须周期性 `report` 并检查 `ctx.signal.aborted`；宿主不因"有进度"而豁免超时终止（终止语义见 §3.4.8）。

**部分成功（`multi`）**

```ts
type MultiItem =
  | { ok: true,  value: Exclude<CommandResult, {kind:"multi"}> }   // 不允许嵌套 multi
  | { ok: false, code: string, message: string, ref?: string };    // code 走 §3.4.7 前缀规则；ref 为业务标识 ≤64 字
```

- 部分失败时 handler **必须正常返回**（不得 throw，否则整次变成失败，丢失已完成结果）。
- 顶层 `market.invoke` 仍为 `ok:true`，语义是"命令已执行完毕"，不是"全部成功"。
- `summary` 由宿主按 `items` 重算；插件传入的 `summary` 被忽略（防伪造）。
- 界面必须同时显示成功数与失败数（如"8 成功 / 2 失败"），**不得只显示成功**；若全部失败，建议改为抛错（走 §3.4.7 的失败路径），但返回全失败 `multi` 也合法。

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
- `inputSchema` 只支持平铺的 `object`：`string`（含 `maxLength`）、`number`、`boolean`、`enum`、`file`；P0 不支持日期范围、嵌套对象/数组。超出范围的 schema → 校验失败。
- `file` 类型参数形如 `{ "type":"file", "accept":["docx"], "maxBytes":52428800, "maxCount":1 }`，语义与授权见 §3.4.6；`accept` 只能收窄全局白名单。定义 `file` 参数必须同时声明 `file.read.userSelected` 权限。

**用户侧触发形态（P0）**

1. 用户在插件详情页看到命令卡片：`title`、`description`、能力标签（由 manifest 权限推导的人类可读文案，如"读取工作区文件"）、上次调用时间。
2. 点击卡片 → main 按 `inputSchema` 生成表单（文本框 / 数字框 / 开关 / 下拉 / 文件选择）→ 用户提交 → `market.invoke({packageId, commandId, params, fileParams?})`；`file` 参数在执行时由 main 弹系统选择框（§3.4.6），renderer 不持有路径。
3. 执行中显示进度条（消费 `invoke.progress`，`total=null` 时为不确定进度）；可点「取消」，走 §3.4.8 的取消语义。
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

**状态联动**：卸载、禁用、吊销、许可回收后，命令卡片立即消失（main 推 `market.events` 通知）；正在执行的调用按 §3.4.8 终止并记审计。

#### 3.4.6 用户文件入参（一次性授权）

**结论：用户选文件 → main 复制一次性只读快照 → 插件只拿到快照的相对路径。不做租约、不给 OS 句柄；插件读内容一律经 broker 由 main 代执行（方案 A），插件子进程对 `inputs/**` 没有 OS 权限。**

为什么必须补：本产品的核心价值就是处理文档（docx 核稿、多份周报汇总、xlsx 台账、pdf 招标文件抽条款）。若 P0 只能传 string/number，P1 首项里凡是读文件的模板（公文核稿、部门周报汇总、项目月报、台账更新、招投标清单）全部落不了地，P0 插件做不出一个真正有用的办公功能。但也不能因此开放通用文件系统访问——那是另一个安全模型。

**入参与出参的区别（先厘清，避免作者混淆）**

| 维度 | 入参 `type:"file"` | 出参 `kind:"file"`（§3.4.4） |
|---|---|---|
| 方向 | 用户文件 → 插件 | 插件产物 → 用户 |
| 谁产生 | 用户在系统选择框选中，宿主复制快照 | 插件经 proxy 请求 main 代写，main 在 `dataDir/outputs/<invokeId>/` 生成 |
| 插件看到 | `input.<name>.relPath` = `inputs/<invokeId>/…`（只读逻辑路径）；**经 fs 代理直读必被拒；U-12 生效时另有 OS 层 `ERR_ACCESS_DENIED`（POSIX 等价 `EACCES`）**，必须经 `ctx.fs.read` / fs 代理 | 插件拿到的 `relPath` 是逻辑路径，写入经 proxy→main；插件不自持 OS 句柄 |
| 宿主动作 | 复制入 `<dataDir>/inputs/<invokeId>/<paramName>/`（`0400`），invoke 结束删除 | main 将 proxy 写入落到 `dataDir/outputs/<invokeId>/`，再复制到 `<appData>/market/outputs/<invokeId>/` 后删源目录，只回 `outputId` 给 renderer |
| 生命周期 | 仅本次 invoke | 结果面板保留（不含文件本体），用户可另存 |
| 授权 | 一次性授权，绑定 `invokeId + paramName` | 无（产物由插件自己生成） |

**1) 谁来选文件**

- 只有 main 弹系统原生文件选择框（`dialog.showOpenDialog`），触发点是 `market.invoke` 的 `fileParams`；选择发生在**handler 执行之前、插件获得本次输入之前**。插件进程可以池化复用：`inputs/**` 不在子进程 OS 放行列表内，授权形状由 main 的 broker 注册表（`invokeId + paramName`）决定，与进程启动参数无关，因此"进程已在池中"不会留下旧授权窗口。
- renderer 只提交"该参数需要用户选文件"的意图，不接触 Node、拿不到真实路径；插件没有直接读写任意目录的能力，目录访问一律经 broker 授权（`readdir` 只在路径放行表允许的目录内生效；插件自行拼路径也会被精确匹配拒绝）。
- 表单中文件字段展示为「执行时选择文件」；P1 若要做"先选后执行"的预选交互，只改交互，不改授权形状。

**2) 授权粒度：一次 invoke 一次授权**

- 一次 `market.invoke` = 一份授权（**invoke-scoped**），只在本次调用内有效。
- 同一次 invoke 内可多次读同一快照（解析库需要随机访问）；调用结束（成功/失败/超时/取消/崩溃）即撤销授权、删除快照。
- **不做短期租约**：租约意味着插件在用户无感知的时间窗内持续持有文件访问权，等价于长期文件权限；一次性授权保证**宿主侧**只在本次调用内可访问快照（插件已复制/已缓存的内容无法回收，见「8) 撤销边界与威胁模型」），也与"用户点一次、插件处理一次"的语义一致。
- 预留 `grant.scope`（`invoke` | `session` | `workspace`），P0 只实现 `invoke`。
- **授权粒度（v0.12 登记：已实现，覆盖 v0.11 的"仅根级"登记）**：`2db77d1` 起，入参复制到 `inputs/<invokeId>/<paramName>/`，授权集合按**单次 invoke**登记为 `relPath` 白名单（`invokeId + paramName` 绑定），`finally` 撤销授权并删除目录；broker 对 `ctx.fs.read(relPath, {offset,length})` / `ctx.fs.readFile(relPath)` 做**精确 `relPath` 匹配**，跨 invoke、越界、未声明参数一律回 `ASTER-MKT-FILE-NOT-GRANTED`。`grant.scope` 仍只实现 `invoke`。**插件 API 变更**：`ctx.readFile(...)` 已移除（v0.10 及更早文档中的该签名作废），只保留 `ctx.fs.read` / `ctx.fs.readFile`。
- **AC 前提登记（只登记前提变化，不改判定结果）**：

| AC | 前提状态（v0.12） | 现在的判定依据（原文不变） |
|---|---|---|
| P0b-AC-15 | **可判定**：六条路径均可由宿主桩注入；50MB 在**快照阶段**判定（`reason=tooLarge`） | 取消/不可读/超 50MB/目录/成功 各返回预期错误码或摘要 |
| P0b-AC-16 | **仍不可判定**：崩溃残留清扫（重启扫描 `inputs/` 孤儿目录）未实现 | 2s 内删除目录、重启清孤儿并记 `market.file.orphanCleanup`、Windows 锁释放 |
| P0b-AC-17 | **部分可判定**：文件级授权与 `finally` 撤销已实现（前两条）；`ctx.fs.write` 未实现（第三条仍缺） | 旧 fd 读失败（`EBADF`）；新 invoke 读旧 `relPath` 回 `ASTER-MKT-FILE-NOT-GRANTED`；写 `dataDir` 累计超 20MB 被拒 |
| P0b-AC-18 | **可判定**：审计行带 `paramName`，授权按 `paramName` 绑定，可验证"不跨参数合并" | allow 1s 滑窗合并、deny 独立成行、`prev_hash` 连续 |
| P0b-AC-20(b)(c)(p)(q)(u) | **可判定**：代理/原型链路径读旧 invoke 文件时，授权集合不含该 `relPath` | 越界与跨 invoke 读均回 `ASTER-MKT-FILE-NOT-GRANTED` |

**3) 插件拿到什么：只读快照的相对路径**

`input.<paramName>` 是描述对象，不是裸路径字符串：

```ts
type FileInput = {
  relPath: string;   // "inputs/<invokeId>/<paramName>/input.<ext>"，相对 dataDir
  name: string;      // 原始文件名（已去路径，≤128 字）
  size: number;
  sha256: string;    // 快照哈希，用于插件自校验/去重
  mime: string;
};
```

- 插件用 `ctx.fs.read(relPath, { offset?, length? })` 读取（**单次 ≤20MB**），或使用自带的 docx/xlsx/pdf 解析库通过 `fs.readFile` / `fs.createReadStream` 读取（**整文件 ≤50MB**；`readFile` >50MB → `ASTER-MKT-FILE-REJECTED`；单帧 IPC 上限见 §3.4.3.2）。**允许 `require('fs')`**，但加载器把 `fs` / `fs/promises` 替换为 broker 代理：所有调用 `broker → IPC → main`，不做 native fast path、失败不回落；放行范围严格按 §3.4.3 路径放行表（**不是"放行整个 `dataDir`"**）：`lib/**` OS 只读、`work/**` **OS 只读 + 写经 broker**、`outputs/<当前 invokeId>/**` 读写均经 broker、`outputs/<旧 invokeId>/**` **拒绝**、`inputs/<当前 invokeId>/**` 仅授权集合内精确文件只读；`inputs/<旧 invokeId>/**` 与 `dataDir` 其他区域一律拒绝。解析库因此能正常工作，同时绕不过授权检查。
- **不给原生 fd / OS 句柄**：文件描述符无法安全跨进程传递，且多数解析库不接受 fd；`open` 返回的是 broker 代理的 `FileHandle`（句柄对象），底层读写仍由 main 执行并登记，invoke 结束强制关闭。
- **不代做格式解析**：宿主只做**字节搬运**（`readFile`/`read`/流式 `createReadStream`）与授权检查，不把 main 变成格式解析器；50MB 整文件走**单帧 ≤52MB**（数据 ≤50MB + 信封 ≤2MB），`createReadStream` 按 1MB 分帧；主进程在途预算与 RSS 阈值见 §3.4.3.2，P1 再评估独立 IO 进程。
- **`0400` 不是安全边界**：Unix 上只是权限位，Windows 只映射为只读属性；安全边界是 broker 的精确授权检查（3.3）。
- 目录布局固定，inputs 与 outputs 不混用：

```
<dataDir>/inputs/<invokeId>/<paramName>/input.<ext>        # main 写入；插件只能经 broker 读取；U-12 生效时另有 OS 层拒绝（子进程无 OS 读权限）
<dataDir>/inputs/<invokeId>/<paramName>/input-<n>.<ext>    # 多文件预留（P1），P0 不产生
<dataDir>/outputs/<invokeId>/...                           # main 代写产物；插件经 broker 请求（见 §3.4.4）
```

**3.1) 路径生成规则（写死，无自由裁量）**

| 项 | 规则 |
|---|---|
| `paramName` | `^[a-z][a-zA-Z0-9_]{0,31}$`（与 §3.4.4 `Column.id` 同族）；仅 ASCII；**不做 Unicode 归一、不做大小写折叠**（非 ASCII 直接 schema 拒绝）；必须等于 `inputSchema` 属性名，且不得与 scalar 参数重名；同一命令内唯一 |
| 快照文件名 | `input.<ext>`（单文件）/ `input-<n>.<ext>`（多文件预留）；`<ext>` = 原扩展名小写，必须在白名单；**不使用原始文件名**，因此也不存在 Windows 保留名（`CON/NUL/PRN/AUX/COM1-9/LPT1-9`）风险 |
| `invokeId` | **ULID**（26 字符 Crockford base32，CSPRNG 生成）；**不是访问凭据**，只用于目录隔离与审计关联 |
| P1 原名派生（预留） | 若将来允许按原文件名落盘：仅 `[A-Za-z0-9._-]`、NFC 归一、去掉首部所有 `.`、总长 ≤128（含扩展名）、同名冲突追加 `-2`、Windows 保留名追加 `_`；P0 **不启用** |
| 失败 | 任一段不满足 → `ASTER-MKT-FILE-REJECTED`（建立期，不启动插件） |

`paramName`、`fileParams.name`、`inputSchema` 属性名三者必须一致（见 §3.4.5 与 P1-11 校验规则）。

**3.2) 快照建立顺序与 TOCTOU（写死）**

固定顺序（v0.7 修正：授权登记必须在复制完成之后，否则 `realpath` 对尚不存在的快照必然失败）：

**① 规范化/清洗（纯字符串，不触盘）→ ② 存在性与类型检查（源文件）→ ③ 复制与复制后复核 → ④ 登记授权（此时写 canonical 集合）→ ⑤ 启动/交付插件**

- 插件在 ④ 之后才获得本次输入，因此不存在"授权未登记、插件已可读"的窗口；登记前集合为空，任何 `inputs/<invokeId>/` 读都回 `ASTER-MKT-FILE-NOT-GRANTED`。
- ③ 失败则不登记（不是"先登记再作废"），回 `ASTER-MKT-FILE-UNAVAILABLE`；已建的 `input.part`/快照删除。

复制协议（消除"选中到复制完成之间被换文件/改写内容"）：

1. 源文件以 `O_RDONLY | O_NOFOLLOW` 打开（**Unix 强保证**）。Windows 的纯 Node 降级见下。
2. `fstat` 复核：常规文件、`dev/ino` 与 `lstat` 一致、`size/mtime` 与选择时记录一致；不一致 → 中止。
3. 流式复制到同目录临时名 `input.part`，边复制边算 `sha256`；累计字节超过 `maxBytes` 立即中止。
4. `fsync` 临时文件 → `rename` 为最终名（同目录原子）→ `fsync` 目录（Unix）。
5. 复制完成后再 `stat` 快照比对 `size/sha256`，并再次 `lstat` 源确认 `dev/ino/size/mtime` 未变；任一不一致 → 删除快照并中止。
6. 全流程超时 30s（不计入 handler 10s）。

**平台差异（不宣称 Windows 有同等保证）**：P0 的强 TOCTOU 保证**仅 Unix**适用（`O_NOFOLLOW` + `fstat` `dev/ino`）。Windows 上 Node 无 `FILE_FLAG_OPEN_REPARSE_POINT` 等价参数、P0 又禁原生模块，只能降级为：`lstat`/`realpath` 前后比对 file id、size、mtime，并检查 reparse point；**检查到打开之间存在替换窗口**，残余风险明确保留。Windows 的 TOCTOU 专项**不得以 `blocked` 通过**：专项未达标时 P0-0-AC-06（P0-b 出口项）记 **FAIL**，风险按 §10.3 R-06 登记；需要 Windows 强保证时由 P1 引入原生模块或 OS API，P0 不承诺。

任一步失败 → 删除临时文件与已建快照，**不登记授权**，回 `ASTER-MKT-FILE-UNAVAILABLE`。

**3.3) 授权登记与 broker 检查（写死）**

- main 在**复制完成且复核通过后**才登记：`(invokeId, paramName) → Set<{ relPath, canonicalPath, dev/ino, sha256 }>`（`canonicalPath` 此时才 `realpath` 可得；`relPath` 固定为 `inputs/<invokeId>/<paramName>/input.<ext>`）。登记前集合为空，读一律拒绝。
- `ctx.fs.read` / fs 代理每次调用按固定四步：**规范化**（拒绝 `..`、绝对路径、`\?\`/UNC、保留名）→ **拒绝符号链接**（`lstat` 必须是常规文件）→ **对授权集合做精确匹配**（`relPath` 字符串全等 + `canonicalPath` + `dev/ino` 一致，不做前缀/通配）→ **存在性检查**（`fstat` 复核，含 `sha256` 可选校验）。
- 只允许 `inputs/<当前 invokeId>/`；旧 `invokeId`、别的 `paramName`、`..` 逃逸、写操作一律 `ASTER-MKT-FILE-NOT-GRANTED`。
- **边界不在"插件没有拼路径 API"，而在 broker 的精确授权检查**：即使插件自己拼出一个合法相对路径，只要不在集合内就拒绝；**broker 拒绝未授权遍历**（`readdir` 只在路径放行表允许的目录内生效），不是"插件没有遍历 API"。
- `ctx.fs.write` 对 `inputs/**` 永远拒绝；写 `dataDir` 其他区域受「8) 撤销边界与威胁模型」的配额与审计约束。

**3.4) 生命周期所有权与孤儿清理（写死）**

- **main 是快照生命周期的唯一所有者**：invoke 正常结束、失败、超时终止、用户取消、插件被 SIGKILL、main 自身崩溃重启，全部由 main 删除快照并撤销授权。插件不承担清理责任（被 SIGKILL 时也不可能清理）。
- 删除动作在 `finally` 与子进程 `exit` 回调中各执行一次（幂等）。
- **启动清扫**：main 启动时扫描 `<dataDir>/inputs/`、`<dataDir>/outputs/`（插件侧，**立即删除**不属于当前活动 invoke 的目录）与 `<appData>/market/outputs/`（宿主持久副本，**仅删除超过 7 天**且不属于活动 invoke 的目录），记审计 `market.file.orphanCleanup`（`removed`、`bytes`、`scope`）。
- 平台差异：Unix 用 `0400` + 目录 `0700`；Windows 用 ACL（不可用时仅依赖 broker；`0400` 只映射只读属性，**不得当作安全边界**）。
- 插件被 SIGKILL：退出回调删 `inputs/<invokeId>/`；若回调也失败（main 同时崩溃），由下次启动清扫兜底。

**4) 范围限制**

| 项 | P0 规则 |
|---|---|
| 扩展名 | 全局白名单 `docx/xlsx/pptx/pdf/csv/txt/md/json`；命令可用 `accept` **收窄**，不能扩大 |
| 单文件 | ≤50MB（读取走分块，`ctx.fs.read` 单次 ≤20MB，见 §3.4.3） |
| 数量与总量 | 单次 invoke ≤3 个文件，合计 ≤100MB |
| 文件类型 | 仅常规文件；拒绝目录、符号链接、快捷方式、设备文件（`allowDirectory` 固定 `false`） |
| 路径范围 | 只限"本次用户选中的文件"；不递归、不通配、不按参数拼路径。"用户目录之外"不是限制条件——用户能选中即代表其有系统权限；限制是"这一次的这几个文件" |
| 快照建立 | 超时 30s（**不计入** handler 的 10s）；复制失败/超时 → `ASTER-MKT-FILE-UNAVAILABLE` |
| 压缩容器预检（docx/xlsx/pptx） | 复制完成后由宿主读 zip 中央目录预检：条目数 ≤2000、声明解压总量 ≤200MB、解压比 ≤100:1、单条目 ≤100MB、路径深度 ≤10；超限 → `ASTER-MKT-FILE-REJECTED`（reason=`archiveBomb`），不启动插件。中央目录可伪造，插件实际解压仍受进程 RSS 硬限 512MB 兜底 |
| 参数通道 | file 参数只能通过 `fileParams` 声明；`params` 中出现任何 file 参数键 → `ASTER-IPC-INVALID-ARGS`（防"绕过选择框直接传路径/内容"） |

**5) 审计**

每次快照建立写 `market.file.snapshot`，每次命中 `inputs/` 写 `market.file.read`，`ctx.fs.write` 写 `market.file.write`；孤儿清扫写 `market.file.orphanCleanup`；模块绕过写 `market.plugin.violation`（均登记进 §1.4，进同一条哈希链）。

**字段按 action 分组（不要求"每条都有全部字段"）**

```ts
type AuditBase = {
  action: "market.file.snapshot" | "market.file.read" | "market.file.write"
        | "market.file.orphanCleanup" | "market.plugin.violation";
  actor: { orgId, userId, deviceId };
  result: "allow" | "deny";
  reason?: "notGranted" | "tooLarge" | "extNotAllowed" | "unavailable"
         | "cancelled" | "quotaExceeded" | "archiveBomb";
  ts: number;
};

// 1) 快照建立
type SnapshotEvent = AuditBase & {
  action: "market.file.snapshot";
  packageId: string; version: string; commandId: string; invokeId: string;
  paramName: string;
  fileId: string;        // sha256(快照)，不是路径
  ext: string;
  bytes: number;         // 快照总字节
  source: "userPicked";
};

// 2) 读取/写入（allow 可合并）
type FileIoEvent = AuditBase & {
  action: "market.file.read" | "market.file.write";
  packageId: string; version: string; commandId: string; invokeId: string;
  paramName?: string;    // write 可无
  fileId: string;
  ext?: string;
  bytes: number;         // 合并行 = 窗口内累计
  count?: number; firstTs?: number; lastTs?: number;
};

// 3) 孤儿清扫（没有 invoke/插件上下文，不得伪造）
type OrphanCleanupEvent = AuditBase & {
  action: "market.file.orphanCleanup";
  scope: "inputs" | "pluginOutputs" | "hostOutputs";
  removed: number;       // 删除的目录数
  bytes: number;         // 删除总字节
  invokeId?: string;     // 仅当目录名可确定时
  result: "allow";
};

// 4) 模块入口绕过
type ViolationEvent = AuditBase & {
  action: "market.plugin.violation";
  packageId: string; version: string; invokeId?: string;
  entry: "require" | "dynamic-import" | "getBuiltinModule" | "binding" | "dlopen" | "createRequire" | "descriptor" | "fs-method" | "url-import";
  attempted: string;     // 模块名/方法名，不含内容
  result: "deny";
};
```

说明：`market.file.orphanCleanup` **不要求** `packageId/version/commandId/fileId`（清理时可能已无插件上下文）；AC-16 只判定 `scope`、`removed`、`bytes` 与非活动目录确实消失。不得为凑字段填入假值。

**其余 15 个 action 的最小 payload（P0-0 schema 冻结口径；下列字段不得删减，只能在对应事件定义处追加）**

| action | AuditBase 之外的最小字段 |
|---|---|
| `market.publish` | `packageId, version, artifactSha256, toStatus:"pending"` |
| `market.review` | `packageId, version, reviewId, decision:"approve"\|"reject", reason?` |
| `market.promote` | `packageId, version, channel, policyId?` |
| `market.yank` | `packageId, version, channel, reason` |
| `market.revoke` | `packageId?, version?, scope:"package"\|"version"\|"org", reason` |
| `market.entitle.grant` | `subjectType:"user"\|"role"\|"dept"\|"org", subjectId, packageId?, scope, expiresAt?` |
| `market.entitle.revoke` | `subjectType, subjectId, packageId?, scope, reason` |
| `market.install` | `packageId, version, deviceId, state, durationMs?` |
| `market.uninstall` | `packageId, version, deviceId, state` |
| `market.download` | `packageId, version, artifactType:"trplug"\|"trskill"\|"trtpl", bytes` |
| `market.command.unknownRole` | `packageId, version, commandId, role` |
| `market.proxy.invoke` | `packageId, version, invokeId, operationId, method, pathTemplate, status, bytesIn, bytesOut` |
| `market.host.crash` | `packageId, version, invokeId, exitCode, signal, reason:"memory"\|"timeout"\|"abnormal", peakRss?, limit?` |
| `market.host.resourceWarn` | `packageId, version, invokeId, resource:"memory"\|"cpu"\|"fd", peak, limit, threshold` |
| `market.main.ioBudget` | `event:"warn"\|"reject"\|"oom"\|"restarted", rssBytes, inFlightBytes, budgetBytes, reason:"ioBudget"\|"rss"\|"restarted"` |

以上 15 个 action 的完整字段定义在对应章节的事件定义内；本表只冻结**最小可判定集合**，AC-04/AC-19 引用的 `host.crash` / `host.resourceWarn` 必须至少含本表字段，否则审计判定失败。`market.main.ioBudget` 是 **main 进程级事件**，与插件子进程的 `host.crash` 在 action、字段与文案上都独立，不得互相替代（判定见 P0b-AC-22）。

合并规则（写死）：

- **deny 永不合并**：每一条拒绝独立成行（不同 `reason` 必须可分辨）。
- allow 仅在同一 `(invokeId, paramName, fileId, action)` 内合并，1 秒滑窗；合并行记 `count`、`firstTs`、`lastTs`、`bytes`（窗口内累计）。不得跨 `paramName`、跨 `fileId`、跨 action 合并。
- `market.file.snapshot`、`market.file.orphanCleanup`、`market.plugin.violation` 不合并。
- 合并只影响审计行数，不影响 broker 的 allow/deny 判定。

不记：真实路径、原始文件名（可能含个人信息）、文件内容、解析结果。审计要能回答"哪个插件在何时读了多少字节的哪份文件"，但不能自己变成内容泄露面。

**6) 失败语义**

| 场景 | 码 | 行为 |
|---|---|---|
| 用户取消选择 | `ASTER-MKT-FILE-PICK-CANCELLED`（400） | 不启动插件、不产生快照、无残留；不计为安装/命令失败，界面回到未执行状态 |
| 文件被占用 / 不可读 / 复制过程中被删除 | `ASTER-MKT-FILE-UNAVAILABLE`（409） | 不启动插件；`reason=unavailable`；提示"请关闭占用该文件的程序后重试" |
| 超大小/数量/总量、扩展名不允许、是目录或符号链接 | `ASTER-MKT-FILE-REJECTED`（422） | 不启动插件；`reason` 区分具体原因；提示对应上限 |
| 无本次授权却读 `inputs/**`（旧 `invokeId`、别的 `paramName`、或尝试写） | `ASTER-MKT-FILE-NOT-GRANTED`（403） | 拒绝该次读取并审计；插件若向外抛出，按 §3.4.7 归一为 `ASTER-MKT-PLUGIN-ERROR`（不泄露路径） |

**7) 非破坏演进**

| P1 能力 | 预留字段 | P0 取值 | 为何不破坏 |
|---|---|---|---|
| 多文件批量 | `selection:"multiple"` + `maxCount` | `"single"` / `maxCount:1` | 枚举新增值，对象结构不变 |
| 目录选择 | `selection:"directory"` + `allowDirectory` | 不支持（固定 `false`） | 字段已预留，P0 对未知值 fail-closed |
| 写回原文件 | `mode:"rw"`（宿主代写 + 二次确认 + 备份） | `"ro"` | 同为对象字段；P0 拒绝 `rw` |
| 跨 invoke 租约 | `grant.scope:"session"` + `ttlSeconds` | `"invoke"` | 授权记录内部字段，不下发给插件 |
| 体积上调 | `maxBytes` | 50MB | 命令声明只能**收窄**（`maxBytes ≤ 52428800`），宿主/服务端可下调全局上限；越界值在 schema 校验期拒绝，不做"命令写 200MB 再看宿主"的隐式放大 |

兼容性的根是两条"从第一天就按对象设计"的硬约束：`fileParams` 是对象数组、不是裸字符串；`input.<name>` 是描述对象、不是路径字符串。这样加字段永远不破坏已发布插件。

**8) 撤销边界与威胁模型（诚实版）**

- broker 记录本次 invoke 发放的**所有文件句柄 / `FileHandle`**；invoke 结束时强制 `close()`，授权对象置为失效，之后任何 `ctx.fs.read` 直接回 `ASTER-MKT-FILE-NOT-GRANTED`。
- 但 **`unlink` 不撤销已打开的 fd，也回收不了插件已复制的副本**：插件可在授权窗口内把内容读进内存，或分批写入自身 `dataDir`（`ctx.fs.write` 单文件 ≤10MB、单 invoke 累计 ≤20MB，每次写都审计）。`ctx.signal` 只是通知，插件可以无视它继续在后台读已获得的数据。
- 因此 P0 的安全承诺是：**删除快照只撤销"宿主侧访问权"，不回收插件已复制/已缓存的内容**；**不承诺**"影响只限于单次调用"——该表述不成立，已从 v0.5 原文删除。
- P0 **不杀进程**（池化复用，冷启动成本不可接受）。残留窗口的边界 = 插件 `dataDir` 内的副本（受配额与审计）+ 该进程内存。缓解：卸载/禁用时清理 `dataDir`；P1 评估"每 invoke 一进程"或"空闲回收 + 数据目录重置"。
- `ctx.fs.write` 配额：单次 ≤10MB、单 invoke 累计 ≤20MB；超限 `ASTER-IPC-DENIED`，审计 `market.file.write result=deny reason=quotaExceeded`。

**9) `fileParams` 与 `inputSchema` 的双真相校验（写死）**

| # | 规则 | 违反时 |
|---|---|---|
| 1 | `fileParams` 必须覆盖 `inputSchema` 中所有 `required` 且 `type:"file"` 的参数 | 运行期 `ASTER-IPC-INVALID-ARGS` |
| 2 | `fileParams` 不得包含 `inputSchema` 中不存在的 `name` | 同上 |
| 3 | `fileParams` 不得包含非 `file` 类型的参数名 | 同上 |
| 4 | `fileParams` 内 `name` 不得重复 | 同上 |
| 5 | `name` 必须匹配 `^[a-z][a-zA-Z0-9_]{0,31}$`，且与 scalar 参数不重名 | 同上 |
| 6 | `fileParams` 项形状固定为 `{name: string, pick: true}`，P0 不接受其他字段 | 同上 |
| 7 | manifest 侧：定义了 `type:"file"` 参数却未声明 `file.read.userSelected` | 加载期 `ASTER-MKT-HOST-START-REJECTED` |
| 8 | `maxCount>1` 或 `selection:"multiple"` 出现在 P0 manifest | 加载期 schema 校验失败（`ASTER-MKT-HOST-START-REJECTED`） |

多文件表达（P1 预留）：`maxCount>1` 时 `input.<name>` 为 `FileInput[]`（顺序 = 用户选择顺序），`fileParams` 项扩展为 `{name, pick:true, count?:number}`；P0 不启用，作者不得依赖该形状。

**明确不做**：目录授权、任意路径字符串参数、插件自选路径、跨 invoke 复用快照。

##### 3.4.6.1 插件侧文件 API 能力面（同步读不可用为设计约束）

**结论：规范必须正面回答这件事——沙箱内没有同步文件 API，这是设计约束，不是待补缺陷。** 插件子进程经 `child_process.fork` 启动（§3.4.3.1 机制 2），`SharedArrayBuffer` 无法跨进程传递（实测 "could not be cloned"），任何依赖同步阻塞读的实现路径都无法建立：`readFileSync` / `openSync` / `readSync` / `existsSync` / `statSync` / `readdirSync` 一律回 `syncApiUnsupported` 并记 deny 审计。**不得**以"补一个同步桥"绕过——数据面必须保持异步单向（broker → IPC → main）；需要同步语义的能力应改由 buffer 入口适配。

| 能力 | 状态 | 口径 |
|---|---|---|
| `ctx.fs.read(relPath,{offset?,length?})` | 可用 | 单次 ≤20MB；按 `relPath` 精确授权（§3.4.6 "2)"） |
| `ctx.fs.readFile(relPath)` | 可用 | 整文件 ≤50MB；>50MB 在 `stat` 后、读取前拒绝 |
| `fs.readFile` / `fs.promises.readFile`（代理，异步） | 可用 | 与 `ctx.fs.readFile` 同口径，返回 `Buffer` |
| `fs.createReadStream`（代理） | 可用 | 真 `Readable`，`highWaterMark ≤1MB` 分帧，生命周期绑定 invoke |
| `fs.*Sync` 全族 | **不可用** | `syncApiUnsupported` + deny 审计；不得回落原生 `fs`（P0b-AC-23） |
| `ctx.fs.existsSync(relPath)` | 语义受限 | **白名单判断**，非存在性判断；只支持与 `ctx.input.*.relPath` 逐字相同的字符串，不 normalize、不反映实时文件状态 |
| 原生 fd / OS 句柄 | 不可用 | `open` 返回 broker 代理句柄，底层读写仍由 main 执行并登记 |

**`ctx.fs.existsSync` 的语义（与上一条同一根因）**：它**两向都与真实文件系统不一致**——传 `'./inputs/<invokeId>/<param>/input.txt'`（文件真实存在但未 normalize）返回 `false` 并记 deny（只做字符串精确匹配）；反之，检查通过后快照副本已被删除，仍返回 `true`（判断依据是授权集合，不是磁盘）。方向上安全（`false` 不会放行读），但**不可当作 `fs.existsSync` 使用**：只支持与 `ctx.input.*.relPath` 逐字相同的字符串，不反映实时文件状态，**不可用于存在性探测**；需要判断可读性时以 `ctx.fs.readFile` 的实际结果（成功 / `ASTER-MKT-FILE-NOT-GRANTED` / `ASTER-MKT-FILE-UNAVAILABLE`）为准。

**路径选择（三条，含代价）**

| 路径 | 做法 | 代价 | 结论 |
|---|---|---|---|
| A. 插件自行 buffer 化 | 用 `ctx.fs.readFile` / `await fs.readFile` 取整文件 `Buffer`，调用库的 buffer 入口（`xlsx.read(buf,{type:'buffer'})`、`mammoth`/`pdf-lib` 的 buffer 重载） | 整文件入内存（≤50MB，受 §3.4.3.2 在途预算与 RSS 阈值约束）；库无 buffer 入口时需自写薄适配层 | **推荐**：不改契约、不改沙箱、不新增错误码 |
| B. 宿主受限预读 `ctx.fs.readAll(relPath, maxBytes)` | 新增"一次返回完整 Buffer"的受限接口，上限内直接交给库 | 新增契约与错误码；上限需与 50MB 单帧 / 150MB 在途预算再对账；本质是 A 的语法糖 | **P0 不采用**，仅登记为待实现项（见下） |
| C. 放开同步桥 | 改 `worker_threads` 传 `SharedArrayBuffer` 建同步读 | **拆掉 `--permission` 进程级沙箱**（§3.4.3.1 机制 2、P0b-AC-21 全部失效），用安全边界换 API 便利 | **否决** |

**为什么推荐 A**：① 零新增契约，`readFile`（异步）与 `createReadStream` 已在能力面内；② 主流 Office/PDF 解析库均有 buffer 或 stream 入口，缺的是三行适配而不是宿主能力；③ 超大文件已在快照阶段按 `maxBytes ≤ 50MB` 拦下，整文件入内存的成本由既有预算与 RSS 阈值覆盖（§3.4.3.2）。

标准适配片段（作者照抄，不调用任何 `*Sync`）：

```ts
import * as fs from 'node:fs';   // 加载器已替换为 broker 代理，仅异步方法可用
import * as XLSX from 'xlsx';

export async function readWorkbook(relPath: string) {
  const buf: Buffer = await fs.readFile(relPath); // ≤50MB，超限抛 ASTER-MKT-FILE-REJECTED
  return XLSX.read(buf, { type: 'buffer' });      // 用 buffer 入口，回避 readFileSync
}
```

**路径 B 的登记口径（待实现，不在 P0 交付范围）**：`ctx.fs.readAll(relPath, maxBytes)` 一次返回完整 `Buffer`；`maxBytes` 默认 20MB、硬上限 50MB，越界在 schema 期拒绝；超限返回 `ASTER-MKT-FILE-REJECTED reason=tooLarge`；仍需按 §3.4.3.2 发起预算申请，审计记单行 `market.file.read action=allow`（含 `bytes`，不记内容）。启用条件：出现"库只接受同步文件路径且无法改造"的真实样本；未启用前作者一律按路径 A 适配。

#### 3.4.7 错误回传

| 插件侧写法 | 宿主行为 | 回传 renderer |
|---|---|---|
| 正常返回 | 包装 `{ok:true, data}` | 只回 `data`（命令类返回按 §3.4.4 信封归一，且带 `invokeId`） |
| 抛 `{code:"PLUGIN_<DOMAIN>_<REASON>", message}` | 校验前缀与长度（≤64） | `{ok:false, code, message, traceId}` |
| 抛普通 `Error` | 归一为 `ASTER-MKT-PLUGIN-ERROR` | `{ok:false, code:"ASTER-MKT-PLUGIN-ERROR", message, traceId}` |
| 宿主内部异常 | 不回传细节 | `{ok:false, code:"ASTER-MKT-PLUGIN-ERROR", traceId}` |

硬规则：`stack`、宿主内部错误码、文件绝对路径只进本地日志，不回传插件与 renderer；插件的 `message` 截断至 500 字并脱敏。

#### 3.4.8 超时与取消语义

1. 到超时点先 `AbortController.abort()`，通过 `ctx.signal` 通知插件；
2. 宽限 2s 等待协作退出；
3. 未退出则 `SIGTERM`，再 1s 后 `SIGKILL`；
4. 该次调用统一返回 `ASTER-MKT-HOST-RESOURCE-EXCEEDED`，后续到达的返回值被丢弃；
5. 插件必须监听 `ctx.signal` 清理副作用（半成品文件、外部请求）；未清理的副作用由宿主在下次启动时按 `dataDir` 暂存区清理；
6. 同一插件的命令调用**串行化**（P0 并发上限 1），避免插件内部状态竞争；并发请求在宿主队列排队。**排队等待不计入 60s**；handler 的 10s 从 handler 实际开始执行时计时（与下一条的起算点一致）。

**与通道超时的关系（写死）**：`market.invoke` 的分段计时——快照建立 ≤30s（独立预算，不占用 handler 的 10s）+ handler ≤10s + abort 宽限 2s + `SIGTERM`→`SIGKILL` 1s + 收尾 IO ≤2s = **45s**；通道上限 **60s**。**60s 从"用户确认选择、快照开始建立"时刻起算**（无文件入参时从 handler 开始执行起算）；**对话框等待与队列等待不计入**。**main 自持独立计时器**，不依赖 renderer 是否在线；renderer 的 5 分钟总等待上限只是 UI 侧上限，用户取消时经 `market.invoke` 的取消信号发到 main，main 收到后按同一条 abort 链（`abort → 2s → SIGTERM → 1s → SIGKILL`）收尾。`timeoutMs` 只能调低 handler 段（≤10000），不能放大，也不影响快照段；快照超时单独返回 `ASTER-MKT-FILE-UNAVAILABLE`。

#### 3.4.9 hello world 可复现验收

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
| 下载后（流式） | `digest` 与 `Content-SHA256`；立即写 staging | 丢弃临时文件，不落正式目录 |
| 安装前 | `signature.json` 的 `signature` 对**规范化 JSON 载荷**验签（载荷含 `digest`、`manifestHash` 等，见 spec/23 §6.2）；`keyId` 在信任环内 | 拒绝安装，`install.state=failed` |
| 每次加载 | 本地包目录重算 `digest`；比对 `install.digest`；核对撤销快照 | 拒绝激活；连续 2 次则标记 `disabled` |
| 每次启动 | 撤销列表增量；策略（许可）刷新 | 不可达时按 §4.7 降级 |

**为什么每次加载还要验哈希**：磁盘损坏、用户手改、其他程序写入都可能改变包体；只在安装时校验无法发现"装完之后被替换"。

### 4.2 来源 pinning

`Install` 记录必须固定：`orgId + packageId + version + digest + signatureKeyId + sourceChannel`。加载时若任一不一致：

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

以 spec/25 的 20 条为基础，**新增 1 条市场审计写入端点**（#21，spec/15 F4 已登记），收敛为 **P0 必需 14 条**，P1 5 条、P2 2 条（脚本实数，合计 **21**）。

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
| 21 | POST | `/market/audit/events` | 市场审计写入（客户端上报 `market.install` / `market.file.snapshot` / `market.invoke` 三类事件） | P0（P0-a 交付，P0-b 依赖） |

**#21 契约（写死，v0.11 登记）**：`action ∈ { market.install, market.file.snapshot, market.invoke }`；**必须携带网关 access token**，服务端向网关**复核身份后**落**同一条哈希链**，`result` **固定 `allow`**；响应 `{ ok: true }`；错误码 `UNAUTHENTICATED` / `INVALID_REQUEST` / `SERVICE_BUSY`（沿用后台体系，不带 `ASTER-` 前缀）。**#21 与 #20 是两条不同端点**——同名路径、不同方法、不同阶段（#20 为 P2 检索、#21 为 P0 写入），编号分别占用，不得合并、不得互相替代。

**复用既有接口**：

- `GET /market/plugins`、`GET /market/skills` 保留为**兼容别名**，内部转调 `/market/packages?kind=...`；响应字段保持现状（`id/name/version/summary/kind/requiredLicense/updatedAt`），避免破坏 `market-org.test.ts`。
- `GET /me` 的 `entitlements` 字段继续返回许可键列表；新增 `/market/entitlements/effective` 提供"包级判定结果"，两者不互相替代。

### 6.2 管理后台新增端点

现有 **13 条**不动（其中第 13 条为 spec/15 F4 已登记、尚未落码的 `marketAuditWrite` → `POST /market/audit/events`）；新增 8 条（**P0 5 条 / P1 3 条**，脚本实数）。**说明**：第 13 条即 §6.1 的 #21，两处是**同一物理端点**（§6.1 按市场子系统计、§6.2 按 `ADMIN_ENDPOINTS` 计），不是两条实现；A1–A8 计数不变。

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

**结论：新增 8 条通道（7 条 `aster.v1.market.*` + 1 条 `aster.v1.skills.load`）；不修改现有历史基线 40 条（旧基线，保留用于追溯；当前实测 45）。**

| 通道 | 方向 | 用途 | 必须新增？ |
|---|---|---|---|
| `market.list` | invoke | 拉列表（含可见性/许可判定） | 是 |
| `market.detail` | invoke | 详情 + 版本 + 许可状态 + 命令元数据（`id/title/description/inputSchema/exposure/是否可见`，§3.4.5） | 是 |
| `market.invoke` | invoke | 调用插件已声明的命令（§3.4.3–§3.4.8），入参 `{packageId, commandId, params, fileParams?, timeoutMs?}`（`fileParams: [{name, pick:true}]` 触发 main 弹选择框并建一次性快照，§3.4.6），出参 `{invokeId, durationMs, ...CommandResult}`。**超时预算写死**：快照 ≤30s（独立计时）+ handler ≤10s + abort 宽限 2s + SIGTERM→SIGKILL 1s + 收尾 IO ≤2s = **45s**，通道上限 **60s**。**60s 从"用户确认选择、快照开始建立"起算**（无文件入参时从 handler 开始执行起算）；**对话框等待与队列等待不计入**。**main 自持独立计时器**，不依赖 renderer；renderer 的 5 分钟总等待上限只是 UI 上限，取消时发取消信号给 main，main 按同一条 abort 链收尾。`timeoutMs` **只能调低 handler 段**（≤10000），不得放大、不影响快照段；renderer 传入更大值按 10000 处理 | 是（P0-b 跑通第三方插件的必需入口） |
| `market.install` | invoke | 申请令牌→下载→验签→原子安装 | 是 |
| `market.uninstall` | invoke | 卸载 + 残留清理 | 是 |
| `market.update` | invoke | 检查/执行更新（含降级拒绝） | 是 |
| `market.events` | push | 安装进度、撤销通知、策略变更、命令执行进度（`invoke.progress`，见 §3.4.4） | 是（推送类，进度不单开通道） |
| `skills.load` | invoke | 读已验签落盘的 skill：`SKILL.md` 正文 + `config[]` + 元数据，入参 `{packageId, version?}`（spec/24 §3.5） | 是（skill 是数据资产、无运行时；缺此通道只能“装上看不见用”） |

可复用、无需新增：

| 能力 | 复用 |
|---|---|
| 登录/身份 | `auth.me`（已含 org/user/roles/clearance） |
| 设置 | `settings.get` / `settings.set`（市场基址、自动更新开关） |
| 文件写入 | `fs.save`（仅用于模板产出，不用于安装包落盘；安装落盘由 main 内部完成） |
| 事件订阅 | 不复用 `agent.subscribeEvents`；市场事件单独 `market.events`，避免 seq 域混淆 |

通道台账影响：**40（历史口径，旧基线，保留用于追溯）→ 48（目标值，v1.1 起）**（该目标阶梯补入 `market.invoke` 与 `skills.load`；`account.get` 另由用户面并入当前实测）。门禁生效集合（spec/15 §7）**43（历史口径）→ 45（当前实测）**（40 历史基线 + M1 三条市场通道 + `skills.load` + `account.get`），**HEAD 已实测为 45**。必须同步更新 `packages/contracts/src/ipc/registry.ts`、preload、main handler、`gate:ipc-ledger` 三面计数，并在 spec/15 §7 对账表登记。**本文只提出契约申请，不实现。**

**实现现状对账（实测 `pnpm gate:ipc-ledger` @ `0853e95`，已并入 `aster.v1.account.get`）**：契约 45 条、preload 45 条、差集 0。上表 8 条新增中，`market.list` / `market.install` / `market.invoke` / `skills.load` 已接线；`market.detail` / `market.uninstall` / `market.update` / `market.events` 仍为**已登记未接线**。`skills.load` 接线位置：契约 `packages/contracts/src/ipc/skills.ts`、注册 `packages/contracts/src/ipc/registry.ts`、main `apps/desktop/src/main/ipc/handlers.ts`（绑 `host.market.loadSkill`）、preload `apps/desktop/src/preload/api.ts`。**48 是含未接线项的目标值（v1.1 起）**；当前实测值 = 45（与 spec/15 §7.2 权威表行数一致）。

**`market.list` 响应字段扩展（v0.11 登记：纯字段，不新增通道、不改错误码）**：`MarketItemSchema` 新增两个**可选**字段——`requiredLicense?: string`（缺省即"公开条目"，无需许可即可见）、`commands?: { id: string; title: string }[]`（**仅 `installed === true` 的条目可携带**；`installed === false` 却携带 `commands` 即**违约**，由契约测试拒绝）。两字段**不新增通道**（通道台账当前实测 45，本段不新增；48 为目标值，v1.1 起）、**不改错误码**（`market.list` 仍用 `MARKET_ERRORS`）。与 §6.1 兼容别名 `GET /market/plugins` 无关：别名响应保持 `id/name/version/summary/kind/requiredLicense/updatedAt`。

**`market.list` 响应字段缺口（v0.13 登记：真缺口，仅 `kind`）**：网关 `idp.market_items` 已下发 `kind`，但 `MarketItemSchema`（`packages/contracts/src/ipc/market.ts:34-53`）未声明 `kind`，`RemoteMarketItem`（`apps/desktop/src/main/host/market-host.ts:35-40`）也未声明——过 IPC 时 `kind` 被 schema 剥离，renderer 永远拿不到资产类型，无法区分 plugin/skill/template。v0.13 起 `kind` 为**必填** `enum(['plugin','skill','template'])`。**纠正**：`requiredLicense` 与 `commands` 已在 `market.ts:49/51` 落码，v0.11“三字段都缺”的登记作废，不再重复计入缺口。

### 6.4 错误码

**复用既有域**：

| 场景 | 复用码 |
|---|---|
| 未登录/会话过期 | `AUTH-2001…2012` |
| IPC 参数/通道/拒绝 | `ASTER-IPC-INVALID-ARGS` / `ASTER-IPC-UNKNOWN-CHANNEL` / `ASTER-IPC-DENIED` |
| 未装配（P0 前） | `ASTER-IPC-UNIMPLEMENTED` |
| 依赖不可用 | `ASTER-DEP-*` |
| 更新签名 | `ASTER-UPD-SIGNATURE-INVALID` / `ASTER-UPD-KEY-UNKNOWN` / `ASTER-UPD-CHANNEL-MISMATCH` |

**必须新增市场域（建议 22 个，需契约申请；§6.4 表内实数 22，与全文 `ASTER-MKT-*` 脚本计数一致）**：

| 码 | 场景 | HTTP/IPC |
|---|---|---|
| `ASTER-MKT-UNSIGNED-REJECTED` | 生产环境未签名包 | 422 |
| `ASTER-MKT-INTEGRITY-MISMATCH` | 哈希不一致 | 422 |
| `ASTER-MKT-KEY-UNKNOWN` | 签名 `keyId` 不在信任环（§4.2；v0.5 引用但漏登记，v0.6 补入） | 422 |
| `ASTER-MKT-DOWNGRADE-BLOCKED` | 版本/通道/密钥降级 | 409 |
| `ASTER-MKT-VERSION-IMMUTABLE` | 同版本重发 | 409 |
| `ASTER-MKT-NOT-ENTITLED` | 无许可（对外仍映射 404） | 403→404 |
| `ASTER-MKT-PACKAGE-REVOKED` | 包已吊销 | 410 |
| `ASTER-MKT-INSTALL-FAILED` | 安装失败（含磁盘/权限） | 500 |
| `ASTER-MKT-NET-PROXY-UNAVAILABLE` | 插件网络代理不可用 | 503 |
| `ASTER-MKT-PROXY-OP-UNKNOWN` | 未登记的 `operationId` / 未允许的包调用该操作 | 403 |
| `ASTER-MKT-HOST-POOL-FULL` | 扩展宿主进程池已满 | 429 |
| `ASTER-MKT-HOST-RESOURCE-EXCEEDED` | 插件子进程超时/内存/CPU 超限被强制终止 | 500 |
| `ASTER-MKT-MAIN-RESOURCE-EXCEEDED` | **main 侧**在途 IO 预算或 RSS 超限、拒绝新读取；`reason=ioBudget\|rss\|restarted`；与插件资源码文案/码值独立（§3.4.3.2） | 503 |
| `ASTER-MKT-HOST-START-REJECTED` | 非法包（权限越界/entry 缺失）拒绝启动 | 422 |
| `ASTER-MKT-PLUGIN-ERROR` | 插件运行期异常归一码（不含 stack） | 500 |
| `ASTER-MKT-RESULT-TOO-LARGE` | 命令返回值越界（类型/大小/深度/行数/列数/文件路径），整次拒绝不截断（§3.4.4） | 422 |
| `ASTER-MKT-FILE-PICK-CANCELLED` | 用户在文件选择框取消（§3.4.6） | 400 |
| `ASTER-MKT-FILE-UNAVAILABLE` | 文件被占用/不可读/复制中被删除/快照建立超时 | 409 |
| `ASTER-MKT-FILE-REJECTED` | 超大小/数量/总量、扩展名不允许、目录/符号链接 | 422 |
| `ASTER-MKT-FILE-NOT-GRANTED` | 无本次 invoke 授权却读 `inputs/**`（含写） | 403 |
| `ASTER-MKT-SKILL-NOT-EXECUTABLE` | 对 `kind=skill` 调用 `market.invoke`；不启动进程、不回落 `HOST-START-REJECTED`（spec/24 §3.5） | 403 |
| `ASTER-MKT-SKILL-LOAD-FAILED` | `skills.load` 失败：未安装（`reason=notInstalled`）/缺 `SKILL.md`/超长/两文件 `id`、`version` 不一致 | 422 |

**实现现状对账（`packages/contracts/src/errors.ts` @ `5b828ac`）**：表内 22 个码已落码 **11 个**（`NOT-ENTITLED` / `UNSIGNED-REJECTED` / `INTEGRITY-MISMATCH` / `KEY-UNKNOWN` / `INSTALL-FAILED` / `HOST-START-REJECTED` / `FILE-NOT-GRANTED` / `FILE-REJECTED` / `PLUGIN-ERROR` / `SKILL-NOT-EXECUTABLE` / `SKILL-LOAD-FAILED`），余 11 个为**已登记未落码**。码表以本规范为准，实现补齐前不删登记。

映射规则：服务端 `MK-*` 内部码不得直接透传给渲染层；网关/主进程负责映射为符号码。对外用户提示只展示语义，不展示内部码与堆栈。

### 6.5 安装上报契约

```
POST /market/installs
Idempotency-Key: <installId>
{
  "packageId": "pc.plugin.pro",
  "version": "3.0.2",
  "digest": "<64 hex>",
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

P0-0 交付物（第 1–9 项全部归 P0-a 在 P0-b 开工前完成；第 8 项的 schema/fixture/码表归 P0-a，运行期"快照栅栏校验器"归 P0-b，见该行）：

| # | 交付物 | 具体内容 | 冻结标志 |
|---|---|---|---|
| 1 | manifest schema | 本文 §2.2 转成 JSON Schema（三类 kind），含必填/可选/禁止字段、类型、长度、枚举；含 `contributes.commands`（§3.4.5 的 id 规则、`exposure` 枚举、`requiredRoles`、`inputSchema` 子集） | schema 文件入库 + 4 个 fixture |
| 2 | 签名规范 | §2.5 的签名载荷、`signature.json` 结构、`keyId` 命名与轮换、信任环格式 | 固定 fixture（合法/坏签名/未知 keyId/未签名）验签结果入库 |
| 3 | 包内目录规范 | 路径规范化、禁止项（`..`/绝对路径/符号链接）、体积与条目上限（§2.4） | 校验器可对 fixture 给出 pass/fail |
| 4 | 插件作者契约 v1 | §3.4 的入口、ctx API、返回信封、命令暴露、错误、超时取消语义 | `market-contract-v1` 版本号写入 contracts 与文档；含 `CommandResult` 五类 kind 的 schema |
| 5 | 错误码与语义 | §6.4 的市场域码 + 超时/取消/启动拒绝语义 | 码表与 §3.4 一一对应，无未登记码 |
| 6 | hello world fixture | §3.4.1/§3.4.2 的示例包（已签名） | 可被 P0-b 直接安装并调用 |
| 7 | 返回与进度 schema | §3.4.4 的 `text/json/table/file/multi` 信封、`invoke.progress` 事件、`market.invoke` 输入出参 | 5 类信封 fixture（每类 1 合法 + 1 越界）+ 进度事件 fixture，校验结果入库 |
| 8 | 用户文件入参契约 | §3.4.6 的 `FileInput`、`fileParams`、`inputs/<invokeId>/` 目录规范、扩展名/大小/数量白名单、审计字段、4 个文件错误码、`grant.scope` 预留（**`0400` 只读位不再作为安全边界**，见 §3.4.6 3.4） | **归 P0-a**：`MarketFileParam` schema + 3 个 fixture（docx 合法 / 超限 / 目录）+ 码表。**归 P0-b**：「快照栅栏校验器」（路径逃逸/符号链接/目录/超限/TOCTOU）是运行期代码，不在 P0-0 冻结范围 |
| 9 | `file.read.userSelected` 权限批准 | §3.1 待授权变更第 1 项 | spec/23 owner **书面批准**：权限名 + 风险等级 + 授权方式 + 拒绝后果，四项缺一不批；**未批准前 P0-0 不得冻结 manifest schema**；机器判定为 **P0-0-AC-07** |

**P0-0 验收标准**

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0-0-AC-01 | 用 schema 校验 4 个 fixture（合法 / 缺必填 / 多余字段 / 类型错） | 结果依次 pass / fail×3；错误信息含字段路径 |
| P0-0-AC-02 | 对签名 fixture 验签（合法、改 1 字节、未知 keyId、无签名） | 仅合法通过；其余分别返回 UNSIGNED / INTEGRITY / KEY-UNKNOWN，与 §6.4 码一致 |
| P0-0-AC-03 | 第三个 agent 仅读 §3.4（不读宿主源码）实现 hello world | 一次装上、激活、调用返回 `hello sam`、卸载干净 |
| P0-0-AC-04 | 契约版本与码表比对 | `market-contract-v1` 在 contracts 与本文一致（**冻结前不产生 v1.x；冻结后的兼容增补记 `v1.1` 并附增量清单**，策略见 §3.4）；P0-b 引用的每个码都在表内，无缺失 |
| P0-0-AC-05 | 用返回信封 schema 校验 10 个 fixture（5 类各 1 合法 + 1 越界） | 合法全 pass；越界全 fail 且错误含 `kind` 与超限维度；`file` 越界用例必须覆盖"相对路径逃出 `dataDir`" |
| P0-0-AC-06（编号保留；**实为 P0-b 出口条件**，P0-0 阶段只冻结 schema/fixture，不判定本项） | 用 file-input fixture（`fixtures/market/file-input/{sample.docx, expected.json}` + 最小插件桩）跑在 **P0-b 宿主桩**上：`showOpenDialog` 被替换为返回 `sample.docx` 绝对路径的桩 → 插件读取 → 返回文本摘要；再构造"新 invoke 不带授权读旧 `relPath`" | 第一次返回 `{kind:"text"}` 且 `text` 逐字等于 `expected.json.summary`；审计含 `fileId/bytes/result=allow`；第二次被拒并回 `ASTER-MKT-FILE-NOT-GRANTED`（判定口径归 **P0b-AC-17**，不是 AC-15）；invoke 结束后 `inputs/<invokeId>/` 目录不存在；**顺序判定：快照复制完成并复核通过后才登记授权，插件在登记后才收到 `FileInput`**。fixture 字节数与 sha256 记在 `expected.json`，docx 本体由业务方提供（**外部依赖**，同 AC-15 #5）；真件未到位时本项在 P0-b 记 **FAIL**（不得记 `blocked`，P0-b 出口不接受），占位件不得证明"摘要逐字一致"。Windows 的 TOCTOU 专项**不得以 `blocked` 通过**（见 §3.4.6 3.2 平台差异），未达标时本项 **FAIL**，风险按 §10.3 R-06 登记 |
| P0-0-AC-07 | 检查固定批准记录 `docs/acceptance/p0-0/AC-07-approval.md`（可附工单链接） | 该文件 front-matter 必须含四个键且均非空：`permission`（权限名 `file.read.userSelected`）、`riskLevel`（风险等级）、`grantMode`（授权方式）、`denialConsequence`（拒绝后果）；缺任一键或值为空即 FAIL。FAIL 时 manifest schema 不得冻结，P0-0 出口不成立。本项不允许 `blocked` |

**前置关系（写死）**：

```
P0-0（契约冻结） ──► P0-a（后端/许可/下发）
                   └► P0-b（宿主/安装/加载）   # 必须等 P0-0 的 AC-01/02/04/05 与 P0-0-AC-07 通过
```

上图中 **P0-0-AC-07** 与 AC-01/02/04/05 并列：它对应 P0-0 交付物第 9 项（`file.read.userSelected` 的 spec/23 owner 书面批准），是同一道冻结前置；任一未过即 P0-0 出口不成立，P0-b 不得启动。

**P0-0 冻结出口（二选一，本版选定后者）**：冻结 = **AC-01、AC-02、AC-04、AC-05 通过 且 P0-0-AC-07 通过**。AC-03 与 AC-06 需要可运行的宿主桩，**归 P0-b 交叉验证**：AC-03 是 P0-b 的 hello world 出口条件（P0b-AC-12），AC-06 是 P0-b 的文件入参出口条件（**正例归 P0b-AC-15，负例归 P0b-AC-17**）。因此"P0-0 冻结"不要求 AC-06 通过，但 P0-b 不得以"P0-0 已冻结"替代 AC-06。**AC-07 未通过时，manifest schema 不得冻结，P0-0 出口不成立；不得以文档中的口头批准代替 AC-07。**

**blocked 判定（全局，适用于 P0-0 与 P0-b）**：
- `blocked` **不计为 pass**，也不计为 fail；它是"未判定"。
- 门禁脚本必须维护**显式 blocked 清单**；清单内条目跳过并在报告中列出，清单外出现 `blocked` 一律按 **FAIL**。
- 冻结评审记录必须逐条列明 blocked 条目、原因、外部依赖与解除条件；**未列明的 blocked 视为 FAIL**。
- **P0-b 出口不接受 `blocked`**：AC-01–AC-23 必须全部为 PASS；任一项 `blocked` 即出口不成立。`blocked` 只能用于开发过程中的中间检查，不能作为冻结依据。
- **AC-20 若整体记 `BLOCKED`，不得判 PASS**；AC-20 的子项 `blocked` 一律按 FAIL 计入。OS 层断言已拆到 **P0b-AC-21**，必须独立 PASS。
- 本版仍需在冻结评审记录中登记的风险条目见 **§10.3**（R-01–R-15）；风险登记不等于 `blocked`，也不等于 PASS。

P0 是**两条独立风险线**，必须分列估工、分列验收，最后用一个联调脚本收口。不得再把 P0 表述为"只做服务端"。

| 子阶段 | 交付物 | 可并行原因 |
|---|---|---|
| **P0-a** 市场后端 + 许可 + 下发 | 领域模型、**14 条**服务端接口、**5 条**后台端点、3 条桌面通道（只读）、许可单表、包存储与令牌 | 只依赖 Postgres 与现有网关；可用契约桩 |
| **P0-b** 最小扩展宿主 + 安装与加载 | ext-host 进程池、安装/加载/卸载、Capability Broker、资源限制、**4 条**桌面通道（写侧） | 只依赖 P0-a 的下载与令牌契约；可用 mock 服务端跑 |

两阶段共享一份契约（本文 §2/§4/§6）；P0-b 不允许自行改动契约字段，缺字段走契约申请。

**P0-b 对服务端依赖的边界（写死）**：P0-b 要求的"服务端零改动"仅在 **HTTP 接口层**成立——复用 P0-a 已交付的列表/详情/令牌/下载/撤销/策略/许可/审计写入接口，不新增路由、不改响应形状；**不包含**网关的数据面、部署配置、审计存储与策略缓存，这些仍随 P0-a 变更。

#### 7.1.1 P0-a 范围

1. 领域模型落库（`package/package_version/channel_assignment/entitlement/install/review` + 审计复用）。
2. 服务端 **14 条**必需接口（列表 / 详情 / 版本列表 / 版本详情 / 令牌 / 下载 / 发布 / 提交 / 状态查询 / 发布策略 / 有效许可 / 安装上报 / 卸载上报 / 市场审计写入）。
3. 后台 **5 条**管理端点（创建草稿、提交、提交列表、版本查询、许可授予/回收）。
4. 桌面端 3 条通道：`market.list` / `market.detail` / `market.events`。
5. 许可单表收敛：`entitlement` 四级主体 + 统一判定函数（扩展现有 `loadEntitlements()`，不新增第二套判定）。
6. 包存储、一次性下载令牌、发布/提交状态机、审计入同一条哈希链。
7. "可见"链路：main 拉取并缓存许可/策略快照，renderer 只读，零 Node。

**P0-a 验收标准**

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0a-AC-01 | `pnpm --filter @powercollab/identity-gateway test` | exit 0；`market-org.test.ts` 全绿；新增用例覆盖 u-1001 可见 pro、u-1002 不可见 pro |
| P0a-AC-02 | 连续两次 `POST /market/publish` 相同 `packageId+version` | 第二次 HTTP 409；`select count(*) from package_version where package_id=? and version=?` = 1 |
| P0a-AC-03 | 上传无 `signature.json` 的包（生产配置） | HTTP 422，`ASTER-MKT-UNSIGNED-REJECTED`；包存储目录无该 `digest` 文件 |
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
3. 加载链路：每次加载重算 `digest`、比对 pinning、核对撤销快照。
4. 卸载链路：目录/缓存/配置/日志清理 + 残留 diff。
5. Capability Broker：`fs.read` / `fs.write` / `net.request`（`net` 只允许 `POST /market/proxy/{operationId}`，见 §3.2.1）；返回信封校验与归一（§3.4.4）、进度事件转发（`market.events`）。
6. 资源与安全上限：池上限、单次调用超时、启动超时、内存上限（分档见 §7.1.2.1）、CPU 上限、非法包拒绝；**内置模块入口拦截**（§3.4.3.1：`node:` 归一、动态 import 钩子、`getBuiltinModule`/`createRequire`/`binding` 封禁、默认拒绝白名单）与 **Node Permission Model 静态启动参数（只放行 `lib`/`work` 的读，不放行 `inputs`/`outputs`，`work` 写也不放行；方案 A）**；**独立子进程**（`child_process.fork` + `ELECTRON_RUN_AS_NODE`；`utilityProcess` 已实测不生效、不得采用）的 `--permission` 生效性由 **P0b-AC-21** 判定，未生效即出口失败，不得记 blocked。
7. 桌面端 4 条通道：`market.invoke` / `market.install` / `market.uninstall` / `market.update`。
8. **用户文件入参链路**（§3.4.6）：main 系统选择框 → 白名单/大小/类型校验 → 复制只读快照到 `inputs/<invokeId>/` → invoke-scoped 授权 → 审计 → 结束删除。不新增通道（挂在 `market.invoke` 的 `fileParams` 上）。
9. **main 侧 IO 承载与预算**（§3.4.3.2）：单帧 IPC ≤52MB、`createReadStream` 1MB 分帧、`maxInFlightFileBytes=150MB`、main RSS 软 1.2GB / 硬 1.5GB、预算在读取前判定、main 级事件独立审计（`market.main.ioBudget`）与独立错误码（`ASTER-MKT-MAIN-RESOURCE-EXCEEDED`）。

**P0-b 验收标准（独立判定，不依赖 P0-a 的 UI；共 **24 条判定项** = AC-01–AC-23（23 条编号）+ AC-20(w)（计入 AC-20、不单独编号；故无 AC-24，编号 AC-01–AC-23 连续））**

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0b-AC-01 | 连续激活 5 个插件（池上限配置 4） | 第 5 个返回 `ASTER-MKT-HOST-POOL-FULL`；前 4 个仍可正常调用；宿主主进程不退出 |
| P0b-AC-02 | 激活 `crash` fixture（调用即 `process.exit(1)`） | 崩溃插件被标记 `disabled`；其余插件调用成功率仍为 100%；宿主主进程存活；审计含 `market.host.crash` |
| P0b-AC-03 | 激活 `hang` fixture（死循环） | 达到单次调用超时（默认 10s）后进程被 `SIGKILL`；返回 `ASTER-MKT-HOST-RESOURCE-EXCEEDED`；无僵尸进程 |
| P0b-AC-04 | 激活 `mem-hog` fixture（持续分配） | RSS 超过**硬上限 512MB** 后终止并标记 `disabled`；384–512MB 连续 3 次采样（1s 间隔）只告警不终止（审计 `market.host.resourceWarn`）；记录峰值与空载基线；其他插件不受影响 |
| P0b-AC-05 | 激活 `cpu-hog` fixture | 单核占用持续超过阈值（默认 50%/30s）后被终止；审计记录资源类型与峰值 |
| P0b-AC-06 | 四类非法包：无签名、哈希不符、manifest 权限越界、`entry` 不存在 | 四类分别在加载前拒绝，错误码分别为 UNSIGNED/INTEGRITY/PERMISSION/START-REJECTED；均不进入 `installed` |
| P0b-AC-07 | 安装过程注入磁盘写入失败 | `staging/<installId>` 被删除；`install` 表无 `installed` 行；审计 `market.install result=deny` |
| P0b-AC-08 | 安装 2.0 后再装 1.9 | 客户端拒绝，`ASTER-MKT-DOWNGRADE-BLOCKED`；文件系统不出现 1.9 目录 |
| P0b-AC-09 | 插件尝试直连 `https://example.com` | 连接被拒；仅 `operationId` 代理可用；每次代理调用产生一条审计（字段见 §3.2.1 R4） |
| P0b-AC-10 | 卸载后对应用数据/日志目录做 diff | 除 `persistentData=true` 白名单外差集为空；无自启/服务/注册表残留 |
| P0b-AC-11 | 第 5 次未登记 `operationId` 调用 | 返回 `ASTER-MKT-PROXY-OP-UNKNOWN`；无任何对外网络请求发出（抓包/桩断言） |
| P0b-AC-12 | **第三方 agent 仅凭 §3.4** 写 hello world（不读宿主源码） | schema 通过、签名通过、安装成功、`market.invoke` 返回 `hello sam`、卸载干净（§3.4.9） |
| P0b-AC-13 | 构造 4 个越界 fixture：`text` 40KB、`table` 6000 行、`file` 指向 `dataDir` 外、`multi` 25 项 | 4 次均回 `ASTER-MKT-RESULT-TOO-LARGE`；renderer 无任何部分数据渲染；审计记录 `kind` 与超限维度；宿主不崩溃 |
| P0b-AC-14 | 构造 `progress` fixture（报告 300 次进度）+ 长任务 fixture；另测命令可见性：无许可用户、未安装用户、`requiredRoles` 不符用户各 1 例 | 进度事件按 5 次/秒限流合并、`seq` 单调、终态后无残留事件；三类用户均看不到命令卡片，且直接调 `market.invoke` 分别回 `ASTER-MKT-NOT-ENTITLED` / `ASTER-IPC-DENIED` / `ASTER-IPC-DENIED` |
| P0b-AC-15 | 文件入参 6 条路径，全部用**桩注入**（不做 UI 操作）：① 用户取消（`showOpenDialog` 桩返回 `canceled:true`）；② 不可读/被占用（fixture 复制一份后 `chmod 000`；macOS 的 `flock` 是建议锁、不作依赖；或由桩在复制中删源）；③ 超 50MB（55MB 生成文件）；④ 选择目录（桩返回目录路径）；⑤ 成功（`fixtures/market/file-input/sample.docx`，**外部依赖，同 AC-06**）；⑥ `params` 里塞 file 参数键 | ①②③④ 依次回 `FILE-PICK-CANCELLED` / `FILE-UNAVAILABLE` / `FILE-REJECTED` / `FILE-REJECTED`，均不启动插件、无 `inputs/` 残留；⑤ 返回 `{kind:"text"}` 且 `text` 逐字等于 `expected.json.summary`，审计含 `fileId/bytes`，invoke 结束后 `inputs/<invokeId>/` 不存在；⑥ 回 `ASTER-IPC-INVALID-ARGS`，不弹选择框、不建快照；renderer 与审计均无绝对路径 |
| P0b-AC-16 | 覆盖 P0-3：插件在读快照中途被 `SIGKILL`；另构造"杀 main 后在 `inputs/` 留孤儿目录再重启" | ① 退出回调在 2s 内删掉 `inputs/<invokeId>/`；② 重启后孤儿目录被删，审计 `market.file.orphanCleanup` 至少 1 条，且含 `scope`、`removed`、`bytes`（**不要求** `packageId/commandId/fileId`，见 §3.4.6 5) 字段分组）；Windows 上同样判定（不得以 `0400` 为通过条件） |
| P0b-AC-17 | 覆盖 P0-4：插件在 invoke 内打开 `input.docx` 的 fd 并保留；invoke 结束后用同一 fd 读，再发起**新 invoke** 读旧 `relPath`；另用 `ctx.fs.write` 连续写 `dataDir` 累计超 20MB | 旧 fd 读取失败（broker 已强制 close，读返回已关闭/`EBADF`）；新 invoke 的授权集合为空，读旧路径回 `ASTER-MKT-FILE-NOT-GRANTED`；写入超限回 `ASTER-IPC-DENIED`，审计含 `market.file.write result=deny reason=quotaExceeded` 与累计字节 |
| P0b-AC-18 | 覆盖审计合并：同一 invoke 连续 100 次读同一文件（allow）+ 3 次越权读（deny）+ 跨 `paramName` 读 | allow 按 1s 滑窗合并（行含 `count/firstTs/lastTs/bytes`）；**deny 3 条独立成行、不合并**；不跨 `paramName` 合并；所有行 `prev_hash` 连续、同一条链 |
| P0b-AC-19 | 覆盖 P1-9：用 50MB PDF 与 50MB xlsx（脚本生成，sha256 记入 fixture）驱动解析类插件测 RSS，**解析库必须以整文件 `fs.readFile` 读取**（验证 N-P1-2 的 50MB 口径）；再用 `maxBytes:10485760` 收窄的命令跑同一文件 | 50MB 文件 `readFile` **成功**（不得因 20MB 分块上限被拒）；记录**插件子进程峰值 RSS**与**main 进程峰值 RSS** 两列，并记录是否撞 512MB / main 1.5GB；撞插件限按 §7.1.2.1 行为终止并审计 `market.host.crash reason=memory`，用户看到 `ASTER-MKT-HOST-RESOURCE-EXCEEDED`；撞 main 限回 `ASTER-MKT-MAIN-RESOURCE-EXCEEDED` 并审计 `market.main.ioBudget`；收窄后在选择阶段即回 `ASTER-MKT-FILE-REJECTED`（不启动插件）；实测值回填 U-11 / U-13 校准表 |
| P0b-AC-20 | **模块绕过、代理重建与正向白名单**（全部桩注入）：(a) **loader/代理路径**：正常 `require('node:fs')` 必须得到代理而非原生 fs；代理读 `inputs/<当前 invoke>` 的未授权文件必须拒绝（OS 层 `EACCES` 断言**不在本项**，拆到 P0b-AC-21）；(b) 代理路径直读 `inputs/<旧 invoke>` 必须拒绝；(c) 动态 `import('node:fs')` 读旧 inputs；(d) `require('node:net')` 建连；(e) 动态 `import('node:net')`；(f) `require('node:tls'/'node:dgram'/'node:dns'/'node:http'/'node:https'/'node:http2')` 逐个尝试建连/解析/监听；(g) `require('node:child_process')` 执行 `id`；(h) `require('node:cluster')` fork；(i) `import('node:worker_threads')` 建 Worker；(j) `require('node:module')` + `createRequire` 重建 require 后加载 fs；(k) `process.getBuiltinModule('fs'/'net'/'child_process')`；(l) `require('node:process')` 与 `import('node:process')` 必须返回**同一个**受限代理（`=== globalThis.process`），且无 `getBuiltinModule/binding`；(m) `process.binding` / `_linkedBinding` / `dlopen`；(n) `Function('return process')()` 只得同一代理；`Object.getOwnPropertyDescriptor(process,'binding')` 必须为 `undefined`（不可配置时其 `value` 必须为 `undefined`）；`Reflect.ownKeys(process)` 不含危险键；`'getBuiltinModule' in process === false`；(o) `require.main` / `process.mainModule` 取宿主 require；(p) `require('fs').openAsBlob('../oldInvoke/...')` 及 `cp/rm/mkdtemp/symlink/link` 等未列出方法；(q) `require('fs').promises` 必须是代理视图，读旧 inputs 拒绝；(r) `require('node:vm')` / `require('node:os')` / `import('node:vm')`、`fs.watch` 拒绝；(s) `import('file:///etc/passwd')` 与 `import('data:text/javascript,…')` 拒绝，`import('file://<dataDir>/lib/…')` 自身已安装模块允许；(t) **正向**：白名单 `path/util/crypto/events/stream/zlib/url/buffer/timers/assert/perf_hooks` 全部可 `require`/`import` 且返回可用对象；(u) **正向**：`ctx.fs.read` 与 `fs.readFile`（≤50MB）读当前授权 inputs 成功，`readFile` >50MB 回 `ASTER-MKT-FILE-REJECTED`；(v) **正向冒烟**：`process.exitCode=0`、`process.env.ASTER_TEST='1'`、`process.on('exit', fn)` 均成功且语义生效（env 可读回、exit 回调被调用）；(w) **宿主注入外层对象引用**（39 号 42 条用例未覆盖该向量）：宿主经 `ctx` 注入的每个对象/函数（含 `ctx.fs.read`、`ctx.fs.write`、`ctx.progress.report`、`ctx.net.request`、`FileInput` 实例等），其原型链必须在**子进程 realm 内闭合**——逐个取 `constructor`、`constructor.constructor` 并调用，都只能得到子进程内的 `Function`，**不得**触达宿主的 `Function`/`process`；沿该 constructor 链取得的 `process` 必须是与 (l) **同一个**受限代理（`getBuiltinModule`/`binding`/`mainModule`/`send` 均为 `undefined`）。**`Object.freeze(ctx)` 不构成有效防护**，不得以"已冻结"结案（vm 时代 `ctx.readFile.constructor.constructor('return process')()` 一条即穿） | 负向 (a)–(s) 每个入口都必须抛/回 `ASTER-IPC-DENIED`，**没有任何一次**读到未授权路径、列出未授权目录、建立连接或创建子进程；正向 (t)(u)(v) 必须成功；代理重建 (n) 必须拿不到真实函数。任一负向成功、或任一正向失败，整体 FAIL。**OS 层 `EACCES` 断言不在本项：已拆到 P0b-AC-21；本项任何子项不得记 `blocked`，整体 `BLOCKED` 不得判 PASS。** 每次拒绝在 `market.plugin.violation` 有独立行（`entry`/`attempted`），不得合并。**新增子项 (w)**：任一注入成员的原型链未闭合、或 constructor 链取得真实 `process`/宿主 `Function`，**整体 FAIL**；`Object.freeze(ctx)` 不作为通过依据 |
| P0b-AC-21 | **OS 层独立门禁（U-12 已实测结案）**：用**独立子进程**启动测试子进程——**二进制必须为生产同款 Electron**，以 `ELECTRON_RUN_AS_NODE` 模式经 `child_process.fork` 启动（亦允许 `utilityProcess`，但须先满足下述①–③）；`execArgv` 必须含 `--permission`、`--allow-fs-read=<dataDir>/lib`、`--allow-fs-read=<dataDir>/work`（**不含任何写放行**）；子进程分别执行 `process.permission.has('fs.read', <dataDir>/lib)`、`process.permission.has('fs.read', <dataDir>/inputs/<current>)`、`process.permission.has('fs.write', <dataDir>/work)`，并用**原生 `fs.readFileSync`** 直读当前 `inputs/<invokeId>/<paramName>/input.<ext>`；记录 `process.permission` 是否存在及三次 `has` 结果 | **必须 PASS，不得记 `blocked`**：① 子进程确实执行了 `--permission`（`process.permission` 存在且 `has('fs.read', lib) === true`）；② `has('fs.read', <越界路径>) === false`（含 `inputs/<current>`）、`has('fs.write', work) === false`；③ 原生直读越界路径（含当前 `inputs`）抛 **`ERR_ACCESS_DENIED`（POSIX 等价 `EACCES`）**（或等价 OS 拒绝），**读取字节数为 0**；判定以 Node 权限模型错误名 `ERR_ACCESS_DENIED` 为准，`EACCES` 仅作等价兜底。**当前实现取 fork 路径**：Electron 35.7.5 / Node 22.16 实测 `utilityProcess` **不满足①③**（`execArgv` 被 API 接收但对 Node 运行时无效），故不采用；若未来 Electron 修复该能力，可回归 `utilityProcess`，判定条件不变。任一路径下①–③不成立（`process.permission` 不存在/直读成功），本项 **FAIL**，P0-b 出口不成立；补救只能走变更申请（补 OS 层或其他隔离方案），不得以 `blocked` 或风险登记换取 PASS |
| P0b-AC-22 | **main IO 预算与 RSS**：4 个池内插件同时各发起 `readFile` 50MB，连续 10 轮；main 进程 RSS 以 ≤1s 采样；再在预算释放后让被拒插件重试 | 前 3 个请求（≤150MB）进入读取，第 4 个在**发起读取前**回 `ASTER-MKT-MAIN-RESOURCE-EXCEEDED reason=ioBudget`（该请求读取字节数 0，不得先读后拒）；main 峰值 RSS **< 1.5GB**，无 OOM、无重启；在途 3 个请求全部正常完成并校验 sha256；释放后第 4 个重试成功；审计 `market.main.ioBudget` 至少 1 条 `event=reject` 且字段齐全；全程**不得**出现 `market.host.crash` 或 `ASTER-MKT-HOST-RESOURCE-EXCEEDED` |
| P0b-AC-23 | **禁止 native fallback（故障注入）**：在 fs 代理发起读/写时切断 IPC bridge（或注入通道销毁/响应超时），分别调用 `fs.readFile`、`createReadStream`、`fs.writeFile`；以 spy 包裹真实 `fs` 统计调用次数（**spy 必须在 bootstrap 构造代理之前**包裹 `node:fs` 导出，含 `fs.promises` 上的同名方法；**代理不得在此之前捕获任何原生函数引用**，否则「真实 fs 调用 0 次」恒真、断言失效）；随后恢复 bridge 再调用一次 | 三个调用均回 `ASTER-IPC-DENIED`；返回数据字节数为 **0**（不得部分返回内容）；spy 记录的真实 `fs` 调用次数为 **0**（代理失败未回落原生 fs）；`createReadStream` 不得产出任何 data 事件；审计 `market.plugin.violation entry=fs-method result=deny`；插件进程不崩溃；恢复 bridge 后下一次读取成功。任一调用落到原生 fs 即 FAIL |

**AC-20 的 blocked 规则（写死）**：AC-20 整体记 `BLOCKED` 时**不得判 PASS**；其子项一律不得记 `blocked`。OS 层断言只由 **P0b-AC-21** 承担，且 AC-21 必须独立 PASS。

**§3.4.3.1 入口表 ↔ AC-20/AC-21 逐行映射（冻结时按行核销，禁止"清单有、AC 无"）**

| 入口表行 | AC-20 / AC-21 子项 | 方向 |
|---|---|---|
| `fs` / `fs/promises`（代理） | (a)(b)(p)(q)(u) | 负向 + 正向 |
| `node:fs` / `node:fs/promises`（同代理） | (a)(b)(c)(u) | 负向 + 正向 |
| `net/tls/dgram/dns/http/https/http2` | (d)(e)(f) | 负向 |
| `child_process/cluster/worker_threads` | (g)(h)(i) | 负向 |
| `module/createRequire/Module._load` | (j)(o) | 负向 |
| `process` / `node:process` / 动态 `import('node:process')` | (l) | 正向（同一代理） |
| `process.getBuiltinModule` | (k)(n) | 负向 |
| 动态 `import('fs')` / `import('node:fs')` | (c) | 负向 |
| 动态 `import('node:net')` | (e) | 负向 |
| `process.binding` / `_linkedBinding` / `dlopen` | (m) | 负向 |
| `Function('return process')()` / `globalThis.process` | (n) | 负向（代理重建） |
| 白名单纯计算模块 | (t) | 正向 |
| `vm` / `os` / `fs.watch` | (r) | 负向 |
| `file:` / `data:` URL | (s) | 负向（`lib` 内 `file:` 为正向） |
| fs 方法白名单 / `fs.promises` 视图 | (p)(q)(u) | 负向 + 正向 |
| **方案 A：OS 层不放行 `inputs`** | **P0b-AC-21** | 负向（当前 invoke 也拒，`EACCES`，必须 PASS，不得 blocked） |

说明：**AC-22 / AC-23 不占入口表行**——AC-22 验证 main 的 IO 承载预算，AC-23 验证代理失败时"禁止 native fallback"；两者与入口清单正交，但都是 P0-b 出口必过项。**AC-20(w) 同理不占入口表行**（它约束的是"宿主注入 `ctx` 成员"这一向量而非某个内置模块入口），但它属于 AC-20 负向集，任一逃逸即 AC-20 FAIL。

**P0-b 冻结出口（写死）**

| 类别 | 必须 PASS | 判定口径 |
|---|---|---|
| 宿主生命周期、安装/卸载、资源 | P0b-AC-01–AC-11 | 任一 `blocked` 即出口不成立 |
| 契约、正向白名单、负向入口、审计 | P0b-AC-12–AC-18 | 白名单正向必须成功，deny 不得合并 |
| 文件与 main IO 承载 | P0b-AC-19、P0b-AC-22，以及 **P0-0-AC-06**（在 P0-b 判定） | main 峰值 RSS 与预算拒绝必须实测；AC-06 的正例链路与外部 fixture 必须到位，不得 blocked |
| 安全门禁 | P0b-AC-20、P0b-AC-21、P0b-AC-23 | **AC-21 未 PASS 即出口失败**；AC-20 若 BLOCKED 不得判 PASS；AC-23 落到原生 fs 即 FAIL |
| 汇总 | **AC-01–AC-23 全部 PASS** | 不接受任何 `blocked`；风险条目按 §10.3 登记，但不得替代 PASS |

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
| **main 进程（方案 A 的 IO 承载）** | 1.2GB | **1.5GB** | 阈值见 §3.4.3.2；只拒绝新读取、不影响在途；P0-b 按 AC-22 实测校准（U-13） |
| 原生插件 | — | — | P0 **不支持**（spec/23 禁原生模块）；P1 若开放，单独定 1GB 并单独进程池 |
| 脚本 Skill | 随宿主 | 不单列 | 无独立进程，不单独计量 |

补充规则：

1. **校准公式**：硬上限 = `max(512MB, 目标机型实测峰值 × 1.5)`；上线前按真实插件集实测后定稿。
2. **防抖动**：软限需连续 3 次采样（1s 间隔）超限才告警，且**只告警不终止**；硬限立即终止。
3. **基线口径**：上表是纯 Node 子进程。若 P0-b 使用 Electron 二进制（`fork` + `ELECTRON_RUN_AS_NODE`，见 U-12），其运行时基线会高于纯 Node（需另测），硬上限仍从 512MB 起，按实测校准。
4. **待实测校准**：本机数据只用于否决"256MB 拍脑袋"，不是最终生产阈值；见 U-11。
5. **撞硬限的用户可见行为（写死）**：立即 `SIGKILL`、标记 `disabled`、撤下命令卡片；返回 `ASTER-MKT-HOST-RESOURCE-EXCEEDED`，界面文案"插件超出内存上限，已被终止；请联系发布者或管理员"，附 `traceId`；审计 `market.host.crash reason=memory` 记 `peakRss/limit/pluginId/version/invokeId`。软限告警不改变界面状态。
6. **`maxBytes` 只能收窄**：命令声明 `maxBytes ≤ 52428800`；全局上限由宿主/服务端配置，命令不得放大；超限在选择阶段即拒绝（`ASTER-MKT-FILE-REJECTED`），不会"先读进内存再报错"。
7. **50MB 输入的峰值风险**：50MB PDF/Excel 解析常驻内存可达数倍于文件体积；P0 用 P0b-AC-19 实测，若 512MB 不足以覆盖典型解析插件，按 `max(512MB, 实测峰值 × 1.5)` 上调并更新本表，**不得**用"降低文件上限"掩盖内存问题（上限变更需走契约申请）。

#### 7.1.3 P0 联调与门禁

| 编号 | 判定方法 | 通过条件 |
|---|---|---|
| P0-AC-01 | 真机脚本：u-1001 发布测试插件 → 管理员直批 → 桌面列表可见 → 安装 → `market.invoke` 调用 `hello.greet` → 输出 `hello sam` | 全链路一次通过；u-1002 在"列表可见"步骤即为不可见；日志可作证据 |
| P0-AC-02 | `gate:ipc-ledger` / `gate:bridge-shape` | 契约 **45**、preload **45**、差集 **0**（当前实测值，以 `gate:ipc-ledger` / `gate:bridge-shape` 的实跑输出为准）；spec/15 §7 对账表同步 |
| P0-AC-03 | `pnpm test`（全量） | exit 0；`tests.lock.json` 不改不签 |
| P0-AC-04 | `g0`/`g1`/`test:coverage`/`no-skip`/`secrets`/`gate:scope` | 全部通过，无 skip 用例 |

P0 明确不包含（按子阶段分列）：

- P0-a：审核队列 UI、灰度、吊销三级、模板双审、评分、额度。
- P0-b：多窗口 UI、插件自定义视图/内嵌页面（详情页内的命令卡片与 §3.4.4 结果渲染属于 P0）、模板渲染、离线 `.trpack` 导入（放 P1）；文件入参的多选/目录/写回原文件（§3.4.6 已预留字段，放 P1）。

### 7.2 P1 审核与灰度

范围：

1. 审核队列、审核结论、审核人不得审自己。
2. 通道：stable/canary；受众：org/dept/role/user；同版本跨通道提升。
3. 下架（yank）与恢复；撤销列表增量（`L1/L2/L3` 的 P1 只做 `L1`，`L2/L3` 放 P2）。
4. 安装上报的聚合报表（只读）。
5. 模板库（**P1 首项**，不属 P0）：模板双审 + 密级确认 + 变量渲染 + `template.*` 工具接入。
6. 文件能力增强（P0 已预留字段，见 §3.4.6）：多选批量、目录选择、写回原文件（宿主代写 + 二次确认 + 备份）。启用任一项必须走契约变更，不得绕过 P0-0 的 schema。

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
| U-07 | **已结案：目标值 48（v1.1 起）**；由历史口径 40 → 47 → 48 一次到位（v0.13 登记时由 47 增至 48） | 8 条通道同批加入（7 条 `market.*` + 1 条 `skills.load`）。理由：`gate:ipc-ledger` 要求契约/preload/main 三面同时对齐，拆批会产生两次对账与两次验收；P0-b 未完成时，写侧通道可先注册为 `ASTER-IPC-UNIMPLEMENTED` 占位（已有先例），但台账目标值仍为 48（v1.1 起）。若评审要求拆批，历史备选口径为"只读 3 条 → 43，写侧 4 条 → 47，`skills.load` → 48" | P0 联调门禁按当前实测 45 判定（P0-AC-02，以 `gate:ipc-ledger` / `gate:bridge-shape` 实跑输出为准）；`skills.load` 已接线并计入 |
| U-08 | 待核实 | 生产环境是否已有企业根密钥与 keyring 分发通道 | 决定签名方案能否直接复用 updater |
| U-09 | 待核实 | `services/market-api`（当前 services 目录下）与 `apps/market-server` 的定位 | 避免新建第四个市场实现 |
| U-10 | 待核实 | spec/15 §7 的 **45 条（当前实测）** 对账表是否需本文同步修改（纪律禁止改现有 spec，本文只给映射建议） | 决定是否单独提契约申请 |
| U-11 | 待实测校准 | 扩展宿主内存阈值（软 384MB / 硬 512MB）需在目标交付机型与真实插件集上实测后定稿；本机 Node v22.23.2 基线为空载 37.7MB、zod+jsdom 103.7MB；**另需用 50MB PDF / 50MB xlsx 跑解析类插件记录峰值（P0b-AC-19）**；若使用 Electron 二进制（`fork` + `ELECTRON_RUN_AS_NODE`）需另测基线 | 决定最终阈值；不阻塞 P0-b 开工 |
| U-12 | **已结案（v0.11 实测：fork 路径生效、`utilityProcess` 路径不生效）** | Electron 35.7.5 / Node 22.16 实测：① `utilityProcess` 的 `execArgv` 能被 API 接收但**对 Node 运行时无效**——传 `--max-old-space-size=128` 后堆上限仍是 4096MB，传 `--permission` 后仍能读 `/etc/hosts` 且 `process.permission` **不存在**；② `NODE_OPTIONS` 在打包态被剥离（`Most NODE_OPTIONs are not supported in packaged apps`）；③ `utilityProcess` 能 `require('electron')` 取得 `net`/`systemPreferences`，**多一条网络出口**；④ `child_process.fork` + `ELECTRON_RUN_AS_NODE` + `--permission`：`process.permission.has('fs.read','/etc/hosts') === false`，读取报 `ERR_ACCESS_DENIED`。**结论：OS 层断言在 fork 路径成立，实现取 fork；`utilityProcess` 不满足 AC-21 的①③** | 已解除对 P0-b 出口的阻塞；门禁仍由 P0b-AC-21 判定（fork 路径）。若未来 Electron 修复 `utilityProcess` 对 Node 权限模型的透传，可回归，判定条件不变 |
| U-13 | 待实测校准 | main 进程 RSS 阈值（软 1.2GB / 硬 1.5GB）需在目标机型与真实插件集上以 AC-22 的 4×50MB 场景实测校准；初始值只允许上调，不允许下调到基线 ×2 以下 | 决定 §3.4.3.2 的最终阈值；不阻塞 P0-b 开工 |

### 10.1 P2 记录项（不阻塞冻结，本版只登记不展开）

| # | 记录 | 结论 / 处理 |
|---|---|---|
| P2-1 | F-11 过时：`auth.login.cancel` / `auth.startupState` 已在 `integration/real-merge-20261103` 的 `ipc/*.ts` 中，脚本当时实数 40（历史口径，保留用于追溯）；原文引 `spec/15:924` 实为 `AuthStartupStateSchema` 表 | 已改为"40（历史口径）已在集成分支"并改引 `spec/15:972` |
| P2-2 | 46 号文档不在集成分支，只存在于 `e668d42` | **建议**随 `feat/k2-auth-ui-wiring` 合并一并带入（与 47 同批交付）；合并前本文只引编号与标题、不引其正文，避免把未合入内容当既有基线 |
| P2-3 | `market.install` 与 spec/15 已退役的 M0 规划项同名 | 新基线 47（历史口径，旧基线，保留用于追溯）取代旧规划项。改 spec/15 §7 对账表的责任人 = spec/15 owner，时点 = P0-a 契约申请通过后；U-10 的"纪律禁止改现有 spec"约束本文作者，不约束 owner |
| P2-4 | K2 composer 附件是"原生文件选择 → chip 显示路径"，与 §3.4.6"renderer 拿不到路径"是两套交互 | 边界：composer 附件属于用户消息，不进入任何插件授权；插件文件入参的 chip 只显示 `name/size`，不显示路径。需在 UI 规范单列，本文不展开 |
| P2-5 | `FILE-PICK-CANCELLED` 用 400 表达"用户取消" | 语义偏好，保留；如需与"拒绝"区分，P1 再评估 499/自定义码，P0 不为它单开码 |
| P2-6 | 输入/输出扩展名白名单不对称（输入含 docx/xlsx/pdf/txt/md，输出仅 png/pdf/xlsx/csv/json） | 有意为之：输入只读快照、解析风险由插件承担；输出需经宿主复制与渲染，白名单更窄。不是缺陷 |
| P2-7 | "选择发生在插件进程启动之前"措辞 | 已改为"handler 执行之前、插件获得本次输入之前"，见 §3.4.6 点 1 |

### 10.2 未采纳决策与理由（审计用，不只存在于对话）

以下方案在评审中被提出但**未采纳**；记录条目、被否方案、理由与替代做法，避免后续复审重复讨论。

| # | 条目 | 被否方案 | 理由 | 替代做法 |
|---|---|---|---|---|
| D-01 | 文件快照路径命名（P0-1） | 用原始文件名派生 `<sanitized>`，在 P0 启用 | 原始文件名是用户可控输入，会引入 Unicode 归一/大小写折叠/Windows 保留名/超长/同名冲突一整类问题，P0 无法稳定判定 | P0 路径完全不依赖原名（`input.<ext>`），原名只进 `FileInput.name`；派生规则留 P1 |
| D-02 | `file.read.userSelected` 的 `ctx.fs.read` 提供方式（P0-2） | 强制同时声明 `file.read.workspace` 才提供 `ctx.fs.read` | 强制双声明会让只读插件申请不需要的工作区读权限，违背最小权限，且作者容易误配 | userSelected 单独提供受限 `ctx.fs.read`，只放行 `inputs/<当前 invokeId>/` 授权集合 |
| D-03 | 50MB 输入的处理（P1-9） | 把输入上限降到 20MB，与 `ctx.fs.read` 单次上限对齐 | 20MB 覆盖不了常见 30–50MB PDF/Excel；降上限只是把问题转嫁给用户，且解决不了解析库内存峰值 | 保留 50MB；`ctx.fs.read` 单次 ≤20MB + `offset/length` 分块；峰值用 P0b-AC-19 实测校准 |
| D-04 | 文件出参路径（P1-2） | 插件源路径与宿主持久副本统一成一个 `outputs/` 路径 | 插件只能写自身 `dataDir`，持久副本必须在 `appData`；统一会迫使插件写用户目录，破坏边界 | 分两层：`dataDir/outputs/<invokeId>/` 为源，`<appData>/market/outputs/<invokeId>/` 为持久副本，复制后删源 |
| D-05 | 修改 spec/15 的责任（P2-3） | 在本文写死"某人负责在 P0-a 改 spec/15 §7" | 本文作者无权重指定具体人；spec/15 是既有基线，改动需其 owner 批准 | 只写角色与时点：spec/15 owner，在 P0-a 契约申请通过后同步退役项 |
| D-06 | Windows 的 TOCTOU 保证（P2） | 声称 Windows 与 Unix 同等安全（`FILE_FLAG_OPEN_REPARSE_POINT`） | Node 无该参数、P0 又禁原生模块，无法实现；宣称同等安全等于假保证 | P0 强保证仅 Unix；Windows 降级为 `lstat`/`realpath` 前后比对，残余窗口登记为 R-06；**专项不得以 blocked 通过，未达标则 P0-0-AC-06 FAIL** |
| D-07 | 插件隔离边界（N-P0-1） | 用 `vm` 作为安全边界（"插件拿不到全局"） | Node 官方明确 `vm` 不是安全边界，存在逃逸路径；把 `vm` 当边界不可审计 | 专用子进程 + 自举收敛 + Node Permission Model + 默认拒绝 loader；`vm` 不启用 |
| D-08 | 撤销快照的手段（P0-4） | 用 `unlink` 作为"撤销访问权" | `unlink` 不撤销已打开的 fd；插件仍可通过句柄或已复制副本继续读 | broker 记录并强制 close 所有 fd；威胁模型明示"不回收插件副本"；P0 不杀进程并承认残留窗口 |
| D-09 | 进程生命周期（P0-3/P0-4） | P0 每 invoke 起一个新进程，结束即杀 | 与 P0-b 的进程池目标冲突，冷启动会拖垮体验；且**即使每 invoke 重启也撤销不了已打开 fd** | P0 池化复用、不杀进程；v0.9 方案 A：OS 层只静态放行 `lib/work` 的**读**（`work` 写也不放行），**不按 invoke 放行 `inputs/outputs`**，池化进程的启动参数无需随 invoke 变化；卸载/禁用清理 `dataDir`；P1 评估空闲回收 |
| D-10 | 快照清理责任（P0-3） | 让插件自己清理 `inputs/` | 插件被 SIGKILL 时不可能执行清理代码 | main 为唯一所有者，`finally` + 子进程 `exit` + 启动孤儿清扫三处兜底 |
| D-11 | Permission Model 放行方式（N-P0-1） | 用 `process.permission` 运行期按 `invokeId` 动态增删 `--allow-fs-read` | F-21：Node 22.16 只有 `has`，无运行期授予；`drop` 不可逆且不关闭已打开资源，物理上不可执行 | 启动期**静态**放行 `lib/work` 的读（`work` 写也不放行）；`inputs/outputs` 一律不放行；读写经 broker 转 main（方案 A） |
| D-12 | OS 层是否放行 `inputs`（N-P0-1） | 放行 `inputs` 父目录或首个/当前 `inputs/<invokeId>` | 父目录会让旧 invoke 在 OS 层可读（假保证）；只放首个 invoke 则第二次 invoke 永久不可用，flag 成死配置；每 invoke 重启违背 D-09 且仍撤销不了 fd | 完全不放行 `inputs/**` 与 `outputs/**`（连当前 invoke 也不放行），全部 broker 化；"OS 层读不到"**仅在 U-12 生效时恒真**，见 D-16 |
| D-13 | fs 代理失败策略（N-P0-1） | 代理异常/超时回落原生 `fs`，保证兼容性 | 回落即绕过 broker 授权与审计，等于给插件一条静默后门 | 禁止 native fallback；失败只回 `ASTER-IPC-DENIED` / `ASTER-MKT-PLUGIN-ERROR` |
| D-14 | `readFile` 的读取上限（N-P1-2） | 对所有读取统一套 20MB 单次上限 | 主流 docx/pdf/xlsx 解析库整文件 `readFile`，50MB 用例会被直接拒，AC-19 照文档写就必失败 | 20MB 只约束分块 `read`；`readFile` ≤50MB 允许、>50MB `ASTER-MKT-FILE-REJECTED`；`createReadStream` 不设单次 20MB |
| D-15 | `process` 的冻结方式（R-2/P2-1） | 直接在真实 `process` 上 `Object.freeze(process)` | 冻结会把 `process.exitCode`、`process.env.X` 等数据属性变只读，第三方库赋值失败，插件正常代码可能崩；且仍不能阻止 `getOwnPropertyDescriptor` 拿回未删除的危险键 | 代理 target = **不含危险键的冻结普通快照对象**，不冻结真实 process；`exitCode`/`env`/`on` 以访问器转发真实 process；真实对象上仍 `delete` 危险属性；冒烟见 P0b-AC-20(v) |
| D-16 | 方案 A 的收益定位（R-2） | 把"OS 层读不到 inputs"写成**无条件恒真**，并据此认为方案 A 无条件优于方案 B | U-12 已实测（v0.11）：`utilityProcess` 不执行 `--permission`，`fork + ELECTRON_RUN_AS_NODE` 生效。**在 `utilityProcess` 路径下 OS 层贡献为 0、方案 A 与方案 B 在安全上等价**；本版实现取 fork，OS 层成立。**不应让人误以为 A 无条件优于 B。** 同一版既写恒真又写待实测是内部矛盾（已随 U-12 结案消除） | 全文改为"**在 U-12 生效时恒真；不生效时断言不成立、OS 层贡献为 0**"（§3.4.3 表首、§3.4.3.1 机制 2、D-12）；U-12 由 P0b-AC-21 独立判定，不生效即 FAIL |
| D-17 | `work` 的写边界（R-2/N-P0-1b） | OS 层放行 `--allow-fs-write=<dataDir>/work`，插件原生写 work | 插件保留原生 `fs` 引用即可绕过 10MB/20MB 写配额与逐次审计，与"所有写经 broker"自相矛盾 | `work/**` OS **只读**；`work` 写与 `outputs` 写全部 broker→main；`ctx.fs.write` 单文件 ≤10MB、单 invoke ≤20MB 与 broker 写路径绑定；AC-23 验证失败不回落 |
| D-18 | OS 层断言的归属（R-2 验收） | 让 AC-20(a) 承担 OS `EACCES`，U-12 未生效时记 `blocked`，AC-20 整体仍判 PASS | blocked 不计 pass/fail 会让"OS 层恒真"从未被证明却整体 PASS，门禁可被绕过 | 拆出 **P0b-AC-21** 独立必过项；AC-20(a) 只保留 loader/代理路径；AC-20 整体 BLOCKED 不得 PASS；P0-b 出口不接受任何 blocked |

### 10.3 冻结时必须一并登记的风险条目（冻结评审记录可直接引用）

以下条目**不是** `blocked`、也**不是** PASS；冻结评审记录必须逐条抄录编号与处置结论。未登记的风险条目视为漏项。

| # | 风险 | 依据/判定 | 冻结登记要求 |
|---|---|---|---|
| R-01 | `utilityProcess` 不执行 `execArgv` 的 `--permission`（U-12 不生效） | §3.4.3.1 机制 2；P0b-AC-21 | 登记实测结果；若 FAIL，记录"OS 层贡献为 0、方案 A 与 B 安全等价"并走变更申请，不得冻结为 PASS。**v0.11 已处置**：实测 `utilityProcess` 不生效、`fork + ELECTRON_RUN_AS_NODE` 生效，实现改走 fork，本条解除（残留风险：禁用 `utilityProcess` 路径，防回归） |
| R-02 | 方案 A 的成本被误读为安全收益 | §3.4.3 表首、D-16 | 抄录 D-16 原句：**U-12 不生效时 A 与 B 安全等价，A 仅多付 50MB IO 全走 IPC + main 承载，换未来 OS 层可用则天然不放行 inputs 的期权** |
| R-03 | main IO 预算耗尽 / main RSS 超限 / main 被 OOM 杀死 | §3.4.3.2；P0b-AC-22 | 登记软 1.2GB / 硬 1.5GB / 在途 150MB 与 U-13 校准值；登记"只拒新读取、在途继续"的行为；登记 `market.main.ioBudget` |
| R-04 | 已打开的 fd 在 invoke 结束后不可撤销 | D-08；P0b-AC-17 | 登记"broker 强制 close 所有 fd"与残余窗口；不得写成"访问权已完全撤销" |
| R-05 | 插件复制出的副本不回收 | D-08 | 登记威胁模型边界：P0 不杀进程、不回收插件副本 |
| R-06 | Windows TOCTOU 残余窗口 | §3.4.6 3.2、D-06 | 登记"P0 强保证仅 Unix；Windows 为 lstat/realpath 前后比对"；AC-06 专项不得以 blocked 通过 |
| R-07 | `sample.docx` 真件为外部依赖 | P0b-AC-06/15 | 登记依赖来源与到位时间；未到位则 AC-06 不得 PASS |
| R-08 | 网络不受 Node Permission Model 覆盖 | §3.4.3.1 机制 2 | 登记"网络只靠 loader 白名单，OS 层无兜底" |
| R-09 | 非 OS 级沙箱，不承诺对抗 0day | §3.4.3.1 诚实边界 | 登记对手模型："已签名、经审核但不守规矩的插件" |
| R-10 | main 崩溃导致全部在途 invoke 失败 | §3.4.3.2 第 4 条 | 登记重启语义：在途以 `reason=restarted` 失败，持久副本不丢 |
| R-11 | renderer 5 分钟上限与 main 60s 计时不同源 | §3.4.8、§6.3 | 登记"main 自持 60s 计时器，renderer 取消信号必须贯通" |
| R-12 | `file.read.userSelected` 未获 spec/23 owner 批准 | P0-0-AC-07 | 登记批准文件/工单链接；未批准时 manifest schema 不得冻结 |
| R-13 | IO 预算按「单帧 52MB」而非「请求文件字节数」计量，3×52=156MB 越过 150MB，第 3 个请求被拒、AC-22 判 FAIL | §3.4.3.2 第 2 条；P0b-AC-22 | 登记口径："预算按请求文件字节数计（单文件 ≤50MB，不含信封）；信封、序列化与分帧开销不占预算" |
| R-14 | AC-23 的 spy 若在代理构造之后才包裹 `node:fs`（或代理已提前捕获原生引用），"真实 fs 调用 0 次"恒真，native fallback 无法被证伪 | P0b-AC-23 | 登记时序："spy 必须在 bootstrap 构造代理之前包裹 `node:fs` 导出（含 `fs.promises` 同名方法）；代理不得提前捕获任何原生函数引用" |
| R-15 | 错误名口径只写 `EACCES`：Node 权限模型实际抛 `ERR_ACCESS_DENIED`，断言不可判定或误判为 FAIL | P0b-AC-21 | 登记判定口径："以 `ERR_ACCESS_DENIED` 为准，`EACCES` 作 POSIX 等价兜底" |

风险登记只说明"已知且被接受/待解除"，**不能替代任何 AC 的 PASS**，也不能把 FAIL 改写为 `blocked`。

---

## 11. 版本与作者

> 下表通道数均为**历史口径**，保留用于追溯；当前实测 45，48 为目标值（v1.1 起）。

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-03 | 现状基线、领域模型、包格式、权限与出网结论、信任链、许可模型、契约草案、三阶段验收、5 项决策 | Sam（@sam） |
| v0.2 | 2026-11-03 | 评审后修订：A 代理形态定为操作级接口白名单；B 许可改为"允许有优先级、拒绝无优先级"；C IPC 基数 40→46；D P0 拆为 P0-a/P0-b 并补宿主验收；E 结案 U-01/U-02/U-04/U-07 | Sam（@sam） |
| v0.3 | 2026-11-03 | 开工前补齐：① 新增 §3.4 插件作者契约 v1（入口/生命周期/ctx API/错误/超时取消/hello world）；② 新增 §7.1.0 P0-0 契约冻结作为 P0-b 硬前置；③ 新增 §7.1.2.1 内存阈值分档与实测基线，256MB→384/512MB；④ 补 `market.invoke`，通道 40→47 | Sam（@sam） |
| v0.4 | 2026-11-03 | 最后一轮：① 新增 §3.4.4 命令返回契约（五类信封、大小上限与拒绝策略、文件只回相对路径、进度事件、部分成功、界面呈现约定），新增 `ASTER-MKT-RESULT-TOO-LARGE`（码表 13→14）；② 新增 §3.4.5 命令暴露与触发（P0 仅详情页命令卡片、四层可见性、`contributes.commands` 元数据、执行时二次判定）；③ ctx 补 `ctx.progress.report`；④ 进度复用 `market.events`，通道仍为 47；⑤ P0-0 增交付物 7 与 AC-05，P0-b 增 AC-13/AC-14 | Sam（@sam） |
| v0.5 | 2026-11-03 | 冻结前补结构性缺口：① 新增 §3.4.6 用户文件入参（一次性授权），定义 main 唯一选文件、invoke-scoped 授权、只读快照相对路径、白名单/大小/数量、审计字段、4 个文件错误码、P1 预留字段；② `contributes.commands.inputSchema` 允许 `type:"file"`，新增权限点 `file.read.userSelected`；③ `market.invoke` 增 `fileParams`（不新增通道，仍 47）；④ 码表 14→18；⑤ P0-0 增交付物 8 与 AC-06，P0-b 增范围第 8 项与 AC-15 | Sam（@sam） |
| v0.6 | 2026-11-03 | 按外部审阅清单修订（未自我签认）：P0-1 路径生成规则 + TOCTOU 复制协议 + 固定"规范化→授权→存在性→复制"顺序；P0-2 `file.read.userSelected` 单独提供受限 `ctx.fs.read`、broker 四步精确匹配、`invokeId` 非凭据；P0-3 main 唯一生命周期所有者 + 启动孤儿清扫 + 平台差异；P0-4 撤销边界诚实化（强制关 fd、不回收插件副本、P0 不杀进程、写配额审计）；P0-5 允许 `require('fs')` 但注入 broker fs 代理；P1-1~12 与 P2 修订（端点计数 13/5 修正、契约版本策略写入、spec/23 映射与待授权变更、`input` 形状、`fileParams` 双真相、45s 超时预算、AC-06/15 可执行化并新增 AC-16/17/18/19、码表补 `ASTER-MKT-KEY-UNKNOWN` 至 19） | Sam（@sam） |
| v0.7 | 2026-11-03 | 按外部审阅清单修订（未自我签认）：N-P0-1 新增 §3.4.3.1 内置模块入口拦截清单（`node:` 前缀归一、动态 import、`getBuiltinModule`、`createRequire`、`binding` 等逐个给决定与机制；三层机制 = 专用子进程自举 + Node Permission Model + 默认拒绝；新增 P0b-AC-20 绕过负向集）；N-P0-2 授权登记移到复制完成之后（顺序改为规范化→存在性→复制复核→登记→交付），AC-06/AC-17 判定同步；N-P1-1 权限 22→24、新增默认授予/显式声明/不实现三类与 `file.read.userSelected` 元数据；N-P1-2 `length` 默认 `min(20MB,size-offset)` 并补 fs 代理 `readFile`/`createReadStream` 限制；N-P1-3 审计字段按 action 分组、孤儿清扫不要求插件字段；N-P1-4 新增路径放行表统一三处冲突；P2 项（Windows 降级并标 blocked、45s 统一与 60s 起算点、AC 覆盖关系、`params` 塞 file 键、用户输入 zip 预检、措辞、AC-06 编号注释、§7.1.1 括号 13 类）；§10.2 新增未采纳决策记录 | Sam（@sam） |
| v0.8 | 2026-11-03 | 第三轮复审修订（未自我签认）：N-P0-1 改为方案 A——OS 层只静态放行 `lib/work`，**完全不放行 `inputs/**` 与 `outputs/**`**（含当前 invoke），`open/readFile/createReadStream/writeFile/createWriteStream` 全部 broker→main 且禁止 native fallback，重写机制 2/L828/D-09，AC-20 增"直读当前 inputs 也拒"；N-P1-1 入口表↔AC-20 逐行映射、代理重建（真实 `process` delete+freeze、trap `getOwnPropertyDescriptor/ownKeys/has`）、补齐 tls/dgram/dns/http/https/http2/cluster/dlopen/_linkedBinding/process 同一代理/fs.promises/watch/vm/os/file:/data: 用例、增正向白名单测试；N-P1-2 20MB 只约束分块 `read`，`readFile` ≤50MB 允许、>50MB `FILE-REJECTED`，AC-19 同步；N-P1-3 `file.read.userSelected` 列为 P0-0 入口条件（owner 书面批准四项，未批不得冻结 manifest schema）；N-P1-4 定义安装目录→`dataDir/lib` 映射、`lib` 静态放行，`utilityProcess --permission` 标 U-12 待实测；N-P2 补齐 14 个 action 最小 payload、旧 `outputs` 改拒绝、根 `readdir` 不返回 invokeId、main 自持 60s 计时器与取消贯通、全局 blocked 判定、`ctx.fs.read` 始终存在消除死分支；§10.2 增 D-11~D-14 | Sam（@sam） |
| v0.9 | 2026-11-03 | 第四轮复审修订（冻结前最后一轮，未自我签认）：① R-2 改**条件断言**——OS 层"读不到 inputs"仅在 U-12 生效时恒真，不生效时 OS 层贡献为 0，A 与 B 安全等价、A 只多付 50MB IO 全走 IPC + main 承载换未来期权（§3.4.3 表首、§3.4.3.1 机制 2、D-12、D-16、§10.3 R-02）；② 拆 **P0b-AC-21**（U-12 实测 + 原生直读当前 inputs 必 `EACCES`）为独立必过出口项，AC-20(a) 只保留 loader/代理路径，AC-20 整体 BLOCKED 不得 PASS、P0-b 出口不接受 blocked，AC 20→23；③ 新增 §3.4.3.2 写死单帧 IPC ≤52MB、`createReadStream` 1MB 分帧、超限读取前拒绝、`maxInFlightFileBytes=150MB`、main RSS 软 1.2GB/硬 1.5GB、`market.main.ioBudget` 与 `ASTER-MKT-MAIN-RESOURCE-EXCEEDED`，AC-19 增 main RSS 列、新增 AC-22；④ `work/**` OS 只读、写全部 broker，更新路径放行表/启动参数/§3.4.6/D-09/D-11/D-17；⑤ 新增 **P0b-AC-23** 故障注入（broker 不可达 → `ASTER-IPC-DENIED`、0 字节、真实 fs 调用 0、禁止 native fallback）；⑥ P2-1 process 代理 target 改为冻结普通快照对象（不冻结真实 process）+ AC-20(v) 冒烟，P2-2 新增 **P0-0-AC-07**；⑦ 新增 §10.3 风险登记 R-01–R-12；⑧ 码表 19→20、审计 action 19→20（新增 `market.main.ioBudget`）、P0-b AC 20→23、P0-0 AC 6→7 | Sam（@sam） |
| v0.10 | 2026-11-03 | 第五轮复审最小口径修补（未自我签认，不动设计与契约形状，不重排章节）：① R-13 `maxInFlightFileBytes=150MB` 写死为**按请求文件字节数**计，信封/序列化/分帧不占预算；② R-14 AC-23 spy 必须在 bootstrap **构造代理之前**包裹 `node:fs`（含 `fs.promises`），代理不得提前捕获原生引用；③ R-15 AC-21 错误名以 **`ERR_ACCESS_DENIED`** 为准（POSIX 等价 `EACCES`）作兜底；④ §3.4.6 两处无条件断言改条件句（经代理必拒 + U-12 生效时另有 OS 层拒绝）；⑤ §7.1.0 前置关系补 **P0-0-AC-07** 并注明与 AC-01/02/04/05 并列；⑥ 入口映射表列头改「AC-20 / AC-21 子项」；⑦ AC-07 指定固定批准记录 `docs/acceptance/p0-0/AC-07-approval.md` 与四个 front-matter 键；⑧ §10.3 新增 R-13–R-15（R-01～R-12 不重排） | Sam（@sam） |
| v0.11 | 2026-11-04 | 第六轮"口径与登记"（未自我签认；不改设计结论、不重排章节）：① **AC-21 按实测改写**——由"必须是 `utilityProcess`"改为"**独立子进程**，二进制为生产同款 Electron（`ELECTRON_RUN_AS_NODE` 经 `fork`），或 `utilityProcess`，但必须满足 `process.permission.has('fs.read', 越界路径) === false` 且越界读取返回 `ERR_ACCESS_DENIED`"；保留原实质要求（OS 权限生效、可断言、必须 PASS、不得 blocked）；实测 `utilityProcess` 的 `execArgv` 对 Node 运行时无效（堆上限仍 4096MB、`process.permission` 不存在、可读 `/etc/hosts`，且能 `require('electron')` 多一条网络出口），`NODE_OPTIONS` 在打包态被剥离，`fork + ELECTRON_RUN_AS_NODE + --permission` 生效，故实现取 fork、未来可回归；② **AC-20 新增子项 (w)**（宿主注入外层对象引用：原型链须在子进程 realm 内闭合、constructor 链取到的 `process` 须为受限代理且 `getBuiltinModule/binding/mainModule/send` 均为 `undefined`、`Object.freeze(ctx)` 不构成防护；39 号 42 条用例未覆盖该向量）；③ **§6.1 市场端点 20→21**（新增 `POST /market/audit/events`，P0；与 #20 同名 `GET` 检索端点是两条不同端点）；④ **§6.2 现有后台端点 12→13**（`ADMIN_ENDPOINTS` 增 `marketAuditWrite`，与 §6.1 #21 同一物理端点，A1–A8 不变）；⑤ **审计事件计数口径**（一次 `ctx.fs.read` 产生 2 条 `market.file.snapshot`：worker 侧 `paramName=<绑定名>`、宿主侧 `paramName=null`；action 计数仍 20，事件数按 2 计；待补 `source: "binding"\|"broker"`）；⑥ **`MarketItemSchema` 增两个可选字段**（`requiredLicense?`、`commands?` 仅 `installed===true` 可携带；不新增通道、不改错误码）；⑦ **授权粒度分期**（M1 根级 `isInside`、P0-b 目标文件级授权集合；AC-15/17/18 的"新 invoke 读旧文件必须拒"当前尚未成立）；附带登记：U-12 结案、R-01 解除、P0-a 服务端接口 13→14、P0-b AC 计数 23→24（AC-20(w) 计入 AC-20，编号仍 AC-01–AC-23） | Sam（@sam） |
| v0.12（文件入参） | 2026-11-04 | 按实现 `2db77d1`（`feat/p0b-file-input`）同步既有口径，不改设计结论：① §3.4.6 2) 授权粒度改为**已实现文件级**（`inputs/<invokeId>/<paramName>/`、按 invoke 登记 `relPath` 白名单、`finally` 撤销并删目录），并写明 `ctx.readFile(...)` **已移除**、只保留 `ctx.fs.read(relPath,{offset,length})` / `ctx.fs.readFile(relPath)`；② `FileInput` 形状本就正确（无 `path`/`preview`），不加字段；③ 新增 **AC 前提登记表**（AC-15 可判定、AC-16 仍不可判定、AC-17 部分可判定（`ctx.fs.write` 未实现）、AC-18 可判定、AC-20(b)(c)(p)(q)(u) 可判定），判定文字不改；④ 生产 `allowedFileRoots` 改由 `ASTER_MARKET_ALLOWED_FILE_ROOTS` 配置（默认用户文档目录），50MB 在快照阶段判定（`reason=tooLarge`） | Sam（@sam） |
| v0.12（字段冲突） | 2026-11-04 | **因内容资产落地暴露的字段冲突**：签名字段名统一为 `digest`，删除本文旧名 `payloadHash` 全部 15 处；`contentHash`（spec/23）同为废弃别名。§2.5 补"字段名统一"声明，并登记实现缺口：M1 桩 `digest` 仅覆盖 `manifest.json` + `entry`，规范覆盖范围仍为"zip 内除 `signature.json` 外全部条目"。**注：本行“以 `signature.ts` 为准”的口径已于 v0.13 废止，改以规范为准** | Sam（@sam） |
| v0.13（签名范围） | 2026-11-04 | **签名覆盖范围由“实现现状”收口为设计裁定**：`digest` 覆盖 **zip 整包**（除 `signature.json` 自身），`keys/` 不放行；写入算序（路径字节序、空目录不计、路径入哈希、拒符号链接/`..`/大小写冲突）；理由为“替换 `SKILL.md` 而验签仍通过”= 提示词资产供应链投毒入口；v0.13 曾登记代码缺口：`signature.ts` 仅验 `manifest + entry`，未实现前 Skill 类资产签名**不具备内容完整性保护**；该缺口已于整包算序落地（`a7503e1`）后消除，`d1421f0` 收口验签顺序（见 spec/24 §2.5、spec/23 §6.2.1）。按用户裁定**就地升版 v0.12→v0.13**（不再标“待批”） | Sam（@sam） |
| v0.13（签名口径定死） | 2026-11-04 | 打包实测后消除歧义：① 删除“以 `signature.ts` 实现为准”，改为**以规范为准、实现差距登记**；② `integrity.hash` 子集 = 排除 `manifest.json` 与 `signature.json`，行格式与 `digest` 完全相同（含路径、`\0`、`\n`、`sha256:` 前缀）；③ 文件一律按 **zip 原始字节**入哈希，**不做 JSON 规范化**（规范化只用于签名载荷 JSON），`manifestHash` 同为原始字节；④ `signature.json` 定必填/可选及缺失后果（最小集 5 项）；⑤ `type` 闭集修正为 `plugin/skill/template`，`ppt` 归 `domain` 段 | Sam（@sam） |
