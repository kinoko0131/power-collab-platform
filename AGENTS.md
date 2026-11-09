# AGENTS.md

> 本文档是仓库根级规则，优先级高于任何个人偏好与工具默认行为。
> 适用于所有 AI 编码代理与人类贡献者。与 `spec/` 下文档冲突时，以 `spec/` 为准；`spec/` 未覆盖时，按本文档执行。
> 作者：Sam（@sam） ｜ 版本：v0.4 ｜ 首版：2026-11-02 ｜ 最后同步：2026-11-09

---

## 0. 项目定位

本仓库实现「**电力协作平台 / powercollab**」：面向企业内网的 Electron + TypeScript 桌面 IDE，内置 Chat、Inline、Agent（统一运行时）、终端、预览、MCP、插件/Skill 市场与模板库。按 2026-11-05 完整交付基线（`docs/prd/09`）口径，**取消自动补全**，办公优先并兼顾研发。

产品口径为「**行为对齐 + 能力对标 + 独立实现**」，**不设"1:1 复刻"目标**：信息架构、任务流与状态机做结构对齐；视觉资产、代码、协议与数据模型全部自建。

三条产品级不可妥协项：

1. **代码默认不出内网**：非白名单端点请求数必须为 0。
2. **写操作永不直落盘**：必须经过「提案 → diff → checkpoint → 原子应用」。
3. **第三方代码永不获得桌面全权限**：插件/Skill 只能在独立进程内、经能力代理行动。

本仓库**不包含、不引用、不反编译**任何第三方私有代码、协议、UI 资产、文案或像素值。行为对齐可以，资产复制禁止（见 `spec/17-ADR记录.md` ADR-009 与 `docs/legal/44-整改记录.md`）。

---

## 1. 技术栈与版本（锁定）

| 项 | 版本/约束 | 说明 |
|---|---|---|
| Node.js | 22.15.x（`.nvmrc` 固定） | CI 与本地必须一致 |
| pnpm | 9.12.x（`packageManager` 字段固定） | 禁止 npm/yarn |
| TypeScript | 5.7.x，`strict: true` | 禁止 `// @ts-ignore`，仅允许带 issue 链接的 `@ts-expect-error` |
| Electron | 35.x（具体 patch 由 Spike S1 锁定） | 禁止跨大版本升级 |
| React | 18.3.x | 渲染进程 |
| Monaco Editor | 0.52.x | MIT，保留 attribution |
| SQLite | better-sqlite3 11.x（WAL） | 仅主进程可写 |
| tree-sitter | 0.24.x + 按语言 grammar | 索引进程 |
| 构建 | Turborepo 2.x + electron-builder 25.x | 产物可复现 |
| 测试 | Vitest 2.x + Playwright 1.48.x | 单测/集成/E2E |
| Lint/格式 | ESLint 9 flat config + Prettier 3.3 | 提交前必须通过 |

新增或升级任何依赖前，必须：确认许可证在允许清单内、记录到 SBOM、通过 `pnpm audit --prod` 高危门禁，并在 PR 描述中写明替换方案。

---

## 2. 目录约定与依赖方向

```text
apps/desktop/          Electron 客户端（main / preload / renderer / workers 入口）
apps/market-server/    市场与身份服务端部署壳
apps/admin-console/    管理后台（P1）
packages/contracts/    IPC、AgentEvent、ToolDescriptor、ChatEvent 唯一类型源
packages/agent-runtime/状态机、上下文、工具编排、预算（utility 进程）
packages/model-gateway/Provider 适配、能力探测、重试、计量（运行于 main）
packages/workspace-core/工作区、文件、diff、checkpoint（库，主进程调用）
packages/storage/     SQLite schema、迁移、内容寻址 blob 读写（仅 main 可写）
packages/indexer/     tree-sitter + FTS5 索引（utility 进程）
packages/extension-host/插件/Skill 宿主与能力代理（utility 进程）
packages/package-format/ .trplug/.trskill 打包、manifest、Ed25519 验签
packages/telemetry/   事件白名单、脱敏、本地缓冲
packages/ui-kit/      原创设计系统与设计令牌
packages/test-support/测试夹具、假时钟、假模型、临时工作区、录制回放工具
services/identity/    钉钉 OAuth、令牌、组织同步
services/market-api/  包检索、下载令牌、撤销
services/scan-worker/ 静态扫描与审核流水线
services/template-service/ 模板库、密级、双层审批
test/                  security / checkpoint / contract / e2e
perf/                  启动、首字、索引、内存 harness
spec/                  本套技术规范
```

**依赖方向（违反即阻断合并）**

```text
renderer → contracts（仅类型） + preload API
preload  → contracts
main     → contracts, workspace-core, storage, model-gateway, telemetry
agent-runtime → contracts（不得依赖 storage / workspace-core / Electron API）
indexer  → contracts（只读工作区，不得写业务库）
extension-host → contracts（只能通过 Capability Broker 访问资源）
services/* → contracts（服务端契约，不得引用客户端内部实现）
ui-kit   → 无业务依赖（不得 import 任何 packages 业务包）
```

禁止出现反向依赖、跨层直接 import、`packages/*` 互相引用内部文件（只能走包入口 `index.ts`）。

**实现现状与分叉登记（2026-11-09 同步）**：上表是**目标目录规范**，不等于当前实现落点。实测有源码的包为 `packages/{contracts,agent-runtime,extension-host,workspace-fs,model-provider,editor-host,identity-client,settings}`，服务端为 `apps/{admin-server,identity-gateway}` 与 `services/identity`；模型网关、工作区、存储、索引、设置等能力实际实现在 `apps/desktop/src/main/**`。上表中的 `packages/{model-gateway,workspace-core,storage,indexer,package-format,telemetry,test-support,ui-kit}`、`apps/market-server/`、`services/{market-api,scan-worker,template-service}/`、`test/**` 与 `perf/` 当前为 0 源文件空壳（spec/51 C-10 已登记）。**在分叉关闭前，任何交付说明不得声称「架构与 §2 一致」**；补齐实现或正式修订本节须按 §9.3 走变更流程。根级 `spec/` 亦不存在，规范统一归档在 `docs/spec/`。

---

## 3. 构建与运行命令

```bash
# 安装（干净机器）
corepack enable
pnpm install --frozen-lockfile

# 开发
pnpm dev:desktop                 # 启动 Electron（开发态 bundle，允许仿真回放）

# 质量门禁（提交前必须全绿）
pnpm typecheck
pnpm lint
pnpm format:check
pnpm g0                          # 完整链：格式/lint/tsc/no-skip/ipc-ledger/bridge-shape/
                                 # gov-ticket/tests-lock/test:acceptance/secrets/hook-audit/
                                 # repo-hygiene/gates-regression
pnpm g1                          # 单元 + 契约 + 安全（根 vitest 配置）
pnpm test:contract
pnpm test:security
pnpm test:acceptance             # 验收面：只判「有没有未登记的红」
pnpm g1:gateway                  # 身份网关独立配置（4 文件 / 41 用例，需真库）
pnpm gate:gates-manifest         # 清单/package.json/CI/独立 vitest 配置四处对账，缺一条即红
pnpm gate:simulation-exclusion   # §13.3 发布产物剥离判定内核自测

# 单包调试
pnpm --filter @aster/agent-runtime test
pnpm --filter @aster/agent-runtime test -- --watch

# 数据库
# 迁移由 apps/admin-server/src/db/migrate.ts 在测试夹具与服务端启动时执行；
# 根级 db:migrate / db:migrate:dry / db:verify 脚本尚未落地（spec/51 C-10 登记）。

# E2E
pnpm test:e2e

# 打包（仅发布候选阶段由发布负责人执行一次，§12）
# pack / dist:mac / dist:win 已在 build 与 electron-builder 之间串入
# node scripts/gates/simulation-exclusion-guard.mjs，漏剥离即出不了包。
pnpm pack
pnpm dist:mac
pnpm dist:win

# 离线内网构建
pnpm fetch --frozen-lockfile     # 联网机预取，产物随离线包分发
pnpm install --offline --frozen-lockfile
pnpm build --offline
```

> 尚未落地的规划命令：`dev:market`、`test:integration`、`db:*`、`perf:smoke`、`package:mac` / `package:win`（后者实际名为 `dist:mac` / `dist:win`）。引用旧版手册时以本表为准，不得据此声称能力已具备。

命令失败时**不得**用 `--no-verify`、`--force`、删除测试、放宽 lint 规则等方式绕过。必须修复根因，或在 PR 中记录经批准的例外。

---

## 4. 编码规范（可判定项）

1. **TypeScript 严格模式**：`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride` 全开。禁止 `any`（除第三方类型适配层，且必须 `// any-allowed: <原因>`）。
2. **公共边界必须 schema 校验**：IPC、工具入参、服务端请求体、插件 manifest 一律用 Zod schema；类型从 schema 推导，禁止手写重复类型。
3. **契约唯一来源**：所有跨进程/跨服务类型只在 `packages/contracts` 定义。改动契约必须同步更新消费方并跑 `test:contract`。
4. **文件规模**：单文件 ≤ 400 行，单函数 ≤ 60 行，圈复杂度 ≤ 12。超限需拆分，不得用注释分区糊弄。
5. **命名**：文件 `kebab-case.ts`；类型/类 `PascalCase`；函数/变量 `camelCase`；常量 `SCREAMING_SNAKE_CASE`；IPC 通道 `aster.v1.<namespace>.<method>`；工具名 `<domain>.<verb>_<noun>`。
6. **错误**：必须使用 `AppError`（`code`、`message`、`retryable`、`details`），禁止裸 `throw new Error('...')` 跨越模块边界。错误码集中登记在 `packages/contracts/errors.ts`。
7. **日志**：结构化 JSON；字段 `ts`、`level`、`module`、`event`、`traceId`、`taskId?`、`code?`。禁止打印文件内容、提示词、密钥、令牌、完整路径（保留工作区相对路径）。
8. **注释**：关键逻辑必须中文注释，解释「为什么」与约束，不写「做了什么」。以下位置强制注释：状态机迁移守卫、审批令牌签发/校验、路径规范化、checkpoint 哈希与原子写、重试/熔断、上下文预算裁剪。
9. **i18n**：用户可见文案禁止硬编码，必须走 `t('key')`；禁止字符串拼接。
10. **遥测**：新增事件必须先登记到 `packages/telemetry/events.ts` 白名单；payload 只允许标量与非敏感枚举。

---

## 5. 提交与分支规范

**分支**

- `main` 受保护，只接受 PR，禁止直接 push，禁止 force push。
- 分支名：`feat/<模块>-<任务号>`、`fix/<模块>-<简述>`、`chore/<简述>`、`spike/<编号>-<简述>`（任务号取 05 的 `M<n>-T<nn>`；见 29 §2.2 与 33 §1.5）。
- 一个 PR 只做一件事；超过 400 行有效 diff 必须拆分或说明理由。

**提交信息（Conventional Commits）**

```text
<type>(<scope>): <中文简述>

<为什么改，而不是改了什么>

Refs: F-AGT-06, spec/12#5.3
```

`type` ∈ `feat|fix|refactor|perf|test|docs|build|ci|chore|revert`；`scope` 取包名（如 `agent-runtime`、`contracts`）。

**PR 必填**

1. 关联需求编号（`F-xxx`）或 ADR 编号。
2. 变更类型与影响面（进程/IPC/DB/契约/安全）。
3. 验证证据：命令 + 关键输出（禁止只写「已测试」）。
4. 风险与回滚方式。
5. 若改动契约/DB/权限模型，必须附对应 spec 更新链接。

---

## 6. 测试门槛（硬性）

| 层级 | 范围 | 门槛 | 何时跑 |
|---|---|---|---|
| 单元 | 纯函数、状态机、schema、预算裁剪 | 改动包行覆盖 ≥70%；安全/审批/路径校验 ≥90% | 每次提交 |
| 契约 | IPC、工具 schema、服务端 API、事件字段 | 100% 通过；破坏性变更必须新增版本 | 每次 PR |
| 集成 | 主进程 + utility 进程 + SQLite + 文件系统 | 关键路径 100% 通过 | 每次 PR |
| 安全 | 渲染隔离、IPC 白名单、egress、沙箱越权、密钥扫描 | 0 失败 | 每次 PR + 发布前 |
| E2E | P0 闭环（登录→打开→Chat→Agent→diff→回滚） | 0 失败 | 合入 main 前 |
| 性能 | 启动/首字/索引/内存 | 不劣化基线 10% 以上 | 每日 + 发布前 |

**Agent 行为改动额外要求**：必须新增或更新 `fixtures/agent/<case>/` 的录制回放用例，并提交 `expected_events.jsonl`；不得只靠人工试跑。

没有测试的代码视为未完成。修复 bug 必须先写能复现失败的测试。

---

## 7. 禁止事项（红线）

1. **禁止触碰 Trae 私有资产**：不得复制其代码、协议、安装包资源、图标、文案、像素值、内部字段名；不得反编译或抓包其私有接口。参考仅限公开可验证行为。
2. **禁止把密钥写进日志/配置/遥测/崩溃报告**：密钥只能进系统安全存储，只能由 `model-gateway` 在内存中解密。日志与诊断包中出现明文密钥即视为 Blocker。
3. **禁止绕过审批直接执行高危命令**：R2/R3 工具无有效 `approvalToken` 一律拒绝；禁止在代码中硬编码 `approved: true`、跳过 `RiskGate`、复用令牌。
4. **禁止 Agent 直接写磁盘**：只能 `fs.propose_patch` 产出虚拟变更集；落盘只能 `fs.apply_patch` 且必须先有 checkpoint。
5. **禁止渲染进程获得 Node 能力**：不得设 `nodeIntegration: true`、`contextIsolation: false`、`sandbox: false`，不得向 renderer 暴露 `ipcRenderer`、`fs`、`child_process`。
6. **禁止用 JS `vm`/`vm2` 作为插件安全边界**；禁止把 `fs/net/child_process` 直接交给插件。
7. **禁止 utility 进程写业务数据库**：SQLite 写入只能经主进程；索引库由 indexer 独占。
8. **禁止非幂等工具静默重试**：`term.run`、`fs.apply_patch`、`browser.click` 超时后不得自动重放。
9. **禁止绕过 checkpoint 直接恢复/覆盖用户文件**；禁止改写用户 `.git`（不 commit、不 stash、不 checkout）。
10. **禁止新增遥测字段未经白名单**；禁止上报代码、提示词、文件路径明文、命令全文。
11. **禁止提交构建产物、证书、`.env`、本地数据库、`node_modules`**。
12. **禁止 `--no-verify`、`--force`、删除/跳过失败测试、放宽门禁**。
13. **禁止使用第三方产品名、内部标识符与私有配置键名**：文档、代码、注释、提交信息、测试夹具中不得出现第三方产品名及其形态名、`solo_*` 类内部枚举、`icube` 类模块名、`AI.*` 类私有键前缀、`.trplug/.trskill` 类扩展名；已在历史文档中出现的，按 `docs/legal/44-整改记录.md` 的处置表整改，不得原样复制到新内容。
14. **禁止以像素级一致作为交付或验收标准**：不得以像素差、时长差、取色比对或"视觉不可区分"判定视觉验收通过；视觉验收只认「结构对齐 + 品牌资产独立 + 人工签核」（`docs/spec/21` §9、`docs/spec/33` §7）。
15. **受限材料仅存 `legal-hold/`**：含第三方内部标识符、反编译字符串、私有配置键快照的调研材料，只能存放于 `legal-hold/` 并限制访问；**仅限权保留，不删除**（销毁证据的指控风险高于留存风险，最终处置由法务决定）。

---

## 8. 修改代码前的自检清单

按顺序逐项确认，任一项为「否」则先停下来补信息：

- [ ] 我读过了相关 `spec/` 章节与对应 ADR，知道这个改动的约束来源。
- [ ] 我确认改动属于当前需求编号，没有顺手重构无关代码。
- [ ] 我确认改动落在正确的包/进程，没有引入反向依赖。
- [ ] 若改契约：我更新了 `packages/contracts`，并考虑旧版本兼容与版本号。
- [ ] 若改 IPC：我登记了通道、参数/返回 schema、超时、错误码、权限。
- [ ] 若改工具：我填了 `ToolDescriptor` 的 risk/sideEffects/timeout/idempotent/审批策略。
- [ ] 若改 DB：我新增了编号迁移，未修改历史迁移，且写了回滚/降级说明。
- [ ] 若改权限/审批/密钥/路径处理：我加了对应安全测试，并确认日志无敏感信息。
- [ ] 若改 Agent 行为：我加了录制回放 fixture 与期望事件。
- [ ] 我能给出验证命令与预期输出，而不是「应该没问题」。

---

## 9. 遇到不确定时的处理流程

1. **先查**：`spec/10`–`spec/17` → 相关 ADR → `packages/contracts` 现有类型 → 现有测试。
2. **仍不确定**：在 PR/任务中标记 `NEEDS DECISION`，列出 2–3 个选项、各自代价与不可逆性，交技术负责人；**不得自行猜测后大面积实现**。
3. **涉及以下任一主题，必须走 ADR 新增，不得口头决定**：进程边界、IPC/工具协议、数据格式与迁移、安全边界、插件权限、模型出网策略、checkpoint 格式、发布/更新通道。
4. **无法当场验证的技术点**：标记 `待实测`，写明验证方法、判定阈值、负责人；不得写成「已支持」。
5. **与需求文档冲突**：以 `01-总PRD` 的行为验收为准；与架构冲突时以 `spec/17` 的 ADR 为准；两者都冲突时升级，不得擅自取舍。
6. **发现已有代码违反规范**：不在功能 PR 中顺手大改；单独开 `refactor` PR，并保持行为不变。

---

## 10. AI 编码代理的额外约束

- 只做被要求的改动；不新增「未来可能用到」的抽象、配置项或兼容层。
- 不创建计划外的文档、示例、脚本；不修改与任务无关的格式。
- 每次改动后必须实际运行相关测试，并在回复中给出命令与结果摘要；禁止声称「已通过」而无输出证据。
- 不得在代码中留 `TODO`、`TBD`、占位实现或伪 API；要么实现，要么明确报阻塞。
- 不得自动提交、推送、打 tag、发版，除非用户明确要求。
- 生成代码署名作者为 `Sam（@sam）`，仅在文件头或提交信息中出现，不污染业务逻辑。

---

## 11. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 首版仓库级代理规则 | Sam（@sam） |
| v0.2 | 2026-11-03 | 追加 §13「外部依赖处理纪律」；同步 `spec/16` §1.2 两级门禁与 `spec/28` §6.3 `DEFERRED` 判定 | Sam（@sam） |
| v0.3 | 2026-11-03 | 合规整改：项目定位改为「电力协作平台 / powercollab」与「能力对标 + 独立实现」；§7 追加第 13–15 条红线（禁用第三方产品名/内部标识符、禁止像素级验收、受限材料仅存 `legal-hold`） | Sam（@sam） |
| v0.4 | 2026-11-09 | §2 追加「实现现状与分叉登记」；§3 命令表改为真实可用脚本并登记未落地的规划命令；§12 追加单目录迭代条款；§13 更正仿真实现现状、补充 §13.3 构建期剥离落点与使用约束 | Sam（@sam） |

---

## 12. 本项目的交付与验收纪律

> 本节为本项目硬性制度，优先级等同本文档其他章节；细则见 `docs/spec/28-交付流程与子代理验收.md` 与 `docs/spec/29-版本管理与回滚.md`。

- **项目绝对路径**：`/Users/samqiu/Downloads/LocalAgent`（所有路径、脚本与验收记录均以此为准，不使用相对路径替代）。
- **单目录迭代（2026-11-08 用户要求）**：开发、构建、调试与验收只在 `/Users/samqiu/Downloads/LocalAgent` 进行；新文件复用现有目录，不再新增文件夹、项目副本、Git 工作树或备份目录。子代理保持独立上下文，在同一目录串行验收；禁止运行 `pnpm wt add` 或工作树脚本自测，禁止将历史归档整体解包为另一个工作目录。本文与旧有多工作树流程冲突时，以本条及 `docs/spec/35` 的单目录修订为准；新增目录须用户另行明确授权。
- **模块交付必须走子代理验收**：每个交付单元（一个模块 + 一个任务号 + 一组 `F-xxx` 需求编号）完成后，必须由独立子代理在独立上下文中验收；验收须实跑门禁、逐条判定验收标准、抽查反例、检查测试是否被删改或跳过。
- **实现方不得自我认可**：实现方 Agent 只能提交「待验收」，不得将任务标记为完成或通过，不得自签验收记录，不得自行合并 `main`。
- **验收结论只有三态**：通过 / 有条件通过（列整改项与截止时间）/ 不通过（列阻断项）；禁止用「基本可用」「后续再补」替代判定。
- **证据先于结论**：验收记录归档到 `docs/acceptance/<模块>/<日期>-<版本>.md`，每条判定必须指向可复现的命令输出、哈希或步骤；伪造证据视为不通过。
- **回滚以 `git revert` 优先**：生成反向提交并保留审计链；`reset --hard` + 强推仅允许用于未共享的个人分支，禁止用于 `main`、`release/*`、`hotfix/*` 及他人可见分支。
- **测试与门禁不可绕过**：禁止改测试以通过、跳过门禁、放宽 lint/TS/覆盖率门槛；违反者本次交付判「不通过」并登记流程偏差。
- **打包不是常规门禁，是发布前的最后一步**：功能模块验收一律不做打包验证；`dist:mac`/`pack` 仅在发布候选（RC）阶段由发布负责人执行一次。**PR 的验收标准里不得包含安装包产出**。功能边界未解决前提前打包，只是把半成品装进安装包，既慢又不具证明力。

作者：Sam（@sam） ｜ 日期：2026-11-02

---

## 13. 外部依赖处理纪律

> 本节为本项目硬性制度。标准细则见 `docs/spec/30-外部依赖仿真与真实切换规范.md`；依赖与凭证清单见 `docs/spec/31-外部依赖与凭证清单.md`。
> **现状（2026-11-09 同步）**：仓库已实现契约级仿真（`services/identity/src/mock-service.ts`、`fixtures/mock/dingtalk-oidc/`、桌面端 `simulation-provider.ts`），并已把仿真实现从发布产物剥离；**仍未获得任何真实凭证**。任何代理不得声称「已接入真实服务」，不得把 `G-MOCK`/fixture 取证当能力证明，也不得把 `DEFERRED` 写成 `PASS`。

1. **缺凭证不阻塞开发，但不得降低标准**：外部卡点（API Key、私有端点、钉钉应用凭证、品牌资产、字体授权、签名证书、内网制品仓、实测基线）未解除时，以「假凭证 + 契约级仿真」推进；**禁止**为绕开缺失凭证而放宽 schema、删除负例、吞掉错误码、允许未知字段猜测解析、减少用例数。
2. **仿真必须契约级**：请求/响应结构、错误码、SSE 分帧、流式时序、`usage` 字段、限流与超时行为必须与真实服务对齐（判定项 EQ-01–EQ-08，见 `spec/30` §3.3）。只回固定字符串的松散 mock 视为无效实现，不计入 `G-MOCK` 通过。
3. **禁止在业务代码里写 mock 分支**：不得出现 `if (mode === 'mock')`、`if (process.env.MOCK)`、mock 数据/仿真 profile 进入安装包；仿真只允许替换传输层，仿真代码标记 `dev-only` 并从发布产物排除。
   - **当前落点**：构建期依赖图替换，不是运行期分支。`ASTER_EXCLUDE_SIMULATION=1 node apps/desktop/scripts/build.mjs` 把 `simulation-provider.ts` 整体换成 `simulation-provider.release-stub.ts`（fail-closed）；判定内核 `scripts/gates/simulation-exclusion-guard.mjs` 在 `pack`/`dist:mac`/`dist:win` 与 CI 的 `simulation-exclusion-release-build` 步骤强制执行，规则只存一份。
   - **使用约束**：开发态 `dist` 允许含仿真实现以便本地回放，**不得拿开发态产物做安全结论或发布**；发布态取证见 `reports/exit/artifacts/simulation-exclusion-2026-11-05/`。
4. **禁止用 `sleep` 假装流式**：时序只能来自 `timing.json` + 虚拟时钟；不得以 `setTimeout` 伪造首字延迟或 chunk 间隔。
5. **`DEFERRED` 不是 `SKIP`，也不是 `PASS`**：`G-REAL` 无凭证时输出 `DEFERRED`（退出码 `78`），必须登记 `deferredReason`、`owner`、`dueMilestone`，且 `pass=0`；`DEFERRED` 不得计入通过计数、覆盖率或发布检查单；`dueMilestone` 到期自动升级为 `FAIL`。
6. **真实凭证到位后强制重验**：必须重跑该依赖的 `G-REAL` 全套（连通性、鉴权、能力探测、端到端一次成功任务、计量准确性、故障注入）与受影响门禁（`G-STATIC`/`G-UNIT`/`G-CONTRACT`/`G-INTEGRATION`/`G-SEC`/`G-E2E`/`G-PERF`/`G-PACKAGE`），并更新验收记录；未重验前，相关模块结论只能保持「有条件通过（待真实凭证验收）」，不得对外宣称可用。
7. **切换必须零改动**：`mock → real` 只允许修改配置白名单（`config/external-deps.manifest.json`、`.env.local`、系统安全存储、`settings.externalDeps.*`）。代码或测试 diff 非空、或代码树指纹不一致，即 `ASTER-DEP-ZEROCHANGE-VIOLATION`，判 `FAIL`；确需改代码时必须回到契约修订流程，不得在切换 PR 内夹带。
8. **禁止把仿真结果当能力证明**：不得以 `G-MOCK` 通过声明"支持某模型/某供应商能力/对齐度达标"；能力与对齐度结论只能来自 `G-REAL` 与真实基线证据。
9. **凭证只以引用出现**：仓库、配置、日志、遥测、证据包中禁止明文；只允许 `credentialRef` 与 `credentialFingerprint`。生产环境解析出 `mock` 即 `ASTER-DEP-MODE-ILLEGAL`，直接阻断。

作者：Sam（@sam） ｜ 日期：2026-11-03
