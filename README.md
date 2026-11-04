# 电力协作平台 PowerCollab（企业内网 AI IDE）

> 作者：Sam（@sam） ｜ 版本：v0.1（仓库初始化基线，尚未发布） ｜ 日期：2026-11-02
> 当前状态：**M0 工程基座阶段**。仓库仅含规范文档、交付制度与目录骨架，**尚无业务实现**。

## 1. 项目概括

本仓库实现一个面向企业内网的类 Trae Agent 产品：Electron + TypeScript 桌面 IDE，内置 Chat、Inline、补全、Agent（Builder/SOLO 共用运行时）、终端、预览、MCP、插件/Skill 市场与模板库。

产品设计的三条不可妥协项：

1. **代码默认不出内网**：非白名单端点请求数为 0。
2. **写操作永不直落盘**：必须经过「提案 → diff → 回退点（checkpoint） → 原子应用」。
3. **第三方代码永不获得桌面全权限**：插件/Skill 只在独立进程内、经能力代理行动。

本仓库不包含、不引用、不反编译任何 Trae 私有代码、协议、UI 资产、文案或像素值；行为对齐可以，资产复制禁止（依据 `docs/spec/17-ADR记录.md` ADR-009、ADR-020）。

## 2. 主要功能说明

| 能力 | 说明 | 需求模块 |
|---|---|---|
| 登录与组织 | 钉钉 OAuth（PKCE + 回环回调），令牌只在主进程安全存储 | ACC |
| 工作台与项目 | 打开工作区、信任确认、文件树、编辑器、搜索与索引 | WKS |
| Chat | 多会话流式问答、代码引用、停止与重新生成 | CHAT |
| Agent / SOLO | 目标 → 计划 → 审批 → 工具调用 → diff → 应用 → 回滚 | AGT |
| Inline 与补全 | 选区改写、行内补全，应用前必须展示 diff | INL / CMP |
| 终端与预览 | PTY 终端（危险命令审批）、本地预览与代码联动 | TRM / PRV |
| MCP 与插件宿主 | stdio MCP 客户端、插件/Skill 独立进程 + 能力代理 + 签名校验 | MCP / PLG / SKL |
| 市场与模板库 | 私有化部署的包检索、下载、撤销；模板密级与双层审批 | PLG / SKL / TPL |
| 模型网关 | 私有 OpenAI 兼容端点优先、能力探测、流式归一化、重试/熔断、计量 | MDL |
| 设置与可观测性 | 规则、主题、快捷键、诊断包、默认关闭的本地遥测与审计哈希链 | SET / THM / NTF / HKY / HLP / TLM |

完整需求以 `docs/prd/02-功能需求清单.md` 与 `docs/prd/01-总PRD.md` 为准。

## 3. 技术栈说明

| 层 | 选型 | 约束 |
|---|---|---|
| 语言 | TypeScript 5.7.x，`strict` 全开 | 禁止 `any`、`@ts-ignore` |
| 运行时 | Node.js 22.15.x（`.nvmrc` 固定） | 本地与 CI 一致 |
| 桌面壳 | Electron 35.x | 禁止跨大版本升级；具体 patch 由 Spike S1 锁定 |
| UI | React 18.3.x + Monaco Editor 0.52.x（MIT） | 渲染进程无 Node 能力 |
| 存储 | SQLite（better-sqlite3 11.x，WAL） | 仅主进程可写业务库 |
| 索引 | tree-sitter 0.24.x + SQLite FTS5 | 索引进程独占索引库，可重建 |
| 进程模型 | Main / Renderer / Agent / Ext-Host + Indexer / PTY | 进程边界 = 权限边界（ADR-001） |
| 构建 | pnpm 9.12.x + Turborepo 2.x + electron-builder 25.x | 单仓多包，`pnpm-lock.yaml` 必须提交 |
| 测试 | Vitest 2.x + Playwright 1.48.x | 单元 / 契约 / 集成 / 安全 / E2E / 性能 / 韧性 |
| 规范 | ESLint 9 flat config + Prettier 3.3 | 提交前必须通过 |

版本与依赖策略见 [10-仓库结构与开发环境.md](docs/spec/10-仓库结构与开发环境.md) 第 3 节。

## 4. 部署方法说明

仓库已接入 electron-builder（K5），可在本机产出 macOS 安装包。完整安装与首次运行说明见 [docs/install.md](docs/install.md)。

```bash
# 1. 安装（干净机器，内网可用离线物料）
corepack enable
pnpm install --frozen-lockfile

# 2. 数据库迁移
pnpm db:migrate

# 3. 本地开发
pnpm dev:desktop

# 4. 质量门禁（提交前必须全绿）
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test:unit && pnpm test:contract && pnpm test:security && pnpm test:integration

# 5. 打包（未签名可本地安装；CI 使用临时 keychain）
pnpm run pack       # dir 模式快速验证
pnpm dist:mac       # 产出 dmg + zip，落在 apps/desktop/release/
pnpm package:win    # 需 Authenticode 证书

# 6. 离线内网构建（联网机预取，内网断网执行）
pnpm fetch --frozen-lockfile
pnpm install --offline --frozen-lockfile
pnpm build --offline
```

发布与回滚制度见 [29-版本管理与回滚.md](docs/spec/29-版本管理与回滚.md)；发布门禁与灰度见 [16-测试与发布.md](docs/spec/16-测试与发布.md)。

### 4.1 目录骨架与 `docs/spec/10` 的对齐关系

目录骨架**以 `docs/spec/10-仓库结构与开发环境.md` 第 2 节为准**。与初始任务口头清单的差异按下表登记（后续新增顶层目录需补 ADR）：

| 任务口头清单 | 本仓库实际路径 | 依据 |
|---|---|---|
| `src/main` | `apps/desktop/src/main/` | spec/10 §2 |
| `src/renderer` | `apps/desktop/src/renderer/` | spec/10 §2 |
| `src/agent` | `apps/desktop/src/workers/agent/`（进程入口薄壳），实现在 `packages/agent-runtime/` | spec/10 §2、ADR-002 |
| `src/ext-host` | `apps/desktop/src/workers/ext-host/`，实现在 `packages/extension-host/` | spec/10 §2、ADR-007 |
| `src/indexer` | `apps/desktop/src/workers/indexer/`，实现在 `packages/indexer/` | spec/10 §2、ADR-005 |
| `src/pty` | `apps/desktop/src/workers/pty/` | spec/10 §2 |
| `tests/unit`、`tests/integration` | `test/unit/`、`test/integration/` | spec/10 §2 使用 `test/`；`16-测试与发布.md` 定义 L1/L3 分层，本仓库为其保留落点 |
| `tests/e2e` | `test/e2e/` | spec/10 §2 |
| 根级 `spec/` | `docs/spec/` | 本仓库规范统一归档在 `docs/`，以 `docs/spec/` 为实际路径 |

### 4.2 打包与 Gatekeeper（K5）

```bash
pnpm run pack   # dir 模式，输出 apps/desktop/release/mac-<arch>/电力协作平台.app
pnpm dist:mac   # 输出 apps/desktop/release/PowerCollab-<version>-<arch>.dmg / .zip
```

- 打包配置：`apps/desktop/electron-builder.config.cjs`；`appId=com.powercollab.desktop`，`productName=电力协作平台`。
- 本机无 Developer ID 证书时走未签名（`identity: null`），产物仍可本地安装运行；提供 `CSC_LINK` 与 `CSC_KEY_PASSWORD` 后自动启用签名。
- **Gatekeeper 首次打开**：右键应用 →「打开」→ 再次「打开」；或在「系统设置 → 隐私与安全性」选择「仍要打开」。命令行可执行 `xattr -dr com.apple.quarantine "/Applications/电力协作平台.app"`（仅限可信内网来源）。未签名版本的 `spctl` 拒绝属预期行为，正式发布须签名 + 公证 + staple。
- 用户数据目录：`~/Library/Application Support/电力协作平台/`；卸载步骤、模型 Key 配置与校验方式见 [docs/install.md](docs/install.md)。

## 5. 关键逻辑说明

1. **进程即权限边界**：`main` 独占窗口、审批、密钥使用、业务库写入与模型出网；`renderer` 只做 UI；`agent` 不持有密钥、不写磁盘、不写库；`ext-host` 只能经能力代理访问资源；`indexer` 只读工作区、独占索引库；`pty` 只承载终端。违反依赖方向的改动阻断合并。
2. **契约唯一来源**：IPC、AgentEvent、ToolDescriptor、ChatEvent、错误码、服务端 DTO 全部定义在 `packages/contracts`，其他包只允许从包入口导入。
3. **写操作四段式**：`fs.propose_patch` 产出虚拟变更集 → 展示 diff → 创建内容寻址回退点 → `fs.apply_patch` 原子应用；任何一步缺失即拒绝落盘。
4. **审批令牌单次有效**：R2/R3 工具无有效 `approvalToken` 一律拒绝，令牌绑定任务、参数哈希与 TTL，不可跨任务/跨参数复用。
5. **版本治理**：`main` 受保护，只接受 PR；提交遵循 Conventional Commits；版本号唯一真源为根 `package.json` 的 `version`；回滚以 `git revert` 优先，禁止对共享分支 `reset --hard` 后强推。
6. **交付验收隔离**：模块实现方 Agent 只能提交「待验收」，必须由独立上下文的验收子代理按验收标准逐条判定并归档证据，见 [28-交付流程与子代理验收.md](docs/spec/28-交付流程与子代理验收.md)。

## 6. 文档索引

- 产品需求：`docs/prd/00-项目概述与范围.md` ～ `docs/prd/08-变更摘要.md`
- 技术规范：`docs/spec/10-仓库结构与开发环境.md` ～ `docs/spec/29-版本管理与回滚.md`
- 调研材料：`docs/research/`
- 验收档案：`docs/acceptance/`
- 事故记录：`docs/incidents/`
- 仓库级规则：[AGENTS.md](AGENTS.md)

## 7. 开发纪律

- 分支、提交、发版与回滚：`docs/spec/29-版本管理与回滚.md`
- 交付、子代理验收与证据归档：`docs/spec/28-交付流程与子代理验收.md`
- 编码与评审红线：`docs/spec/11-编码与工程规范.md`

## 8. 作者

Sam（@sam）
