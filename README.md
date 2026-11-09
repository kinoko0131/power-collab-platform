# 电力协作平台 PowerCollab（企业内网 AI IDE）

> 作者：Sam（@sam） ｜ 版本：v0.1（未发布） ｜ 最后同步：2026-11-09
> 当前状态：**v1 范围裁定基线**（[docs/spec/51](docs/spec/51-v1范围裁定与里程碑重排.md)）。代码已覆盖登录、办公任务、市场闭环、审计导出、更新提示与后台三页；出口条件 E0–E8 尚未整体成立，最近三次独立验收均为 **RED**（原因见 §7）。
> 进度真源：[docs/PROGRESS.md](docs/PROGRESS.md)；本文件与 CHANGELOG 只描述**已核实的实现与约束**，不代替验收记录。

**唯一开发目录（2026-11-08 起）**：`/Users/samqiu/Downloads/LocalAgent`。开发、调试、构建与独立验收统一在此串行进行；新文件使用已有目录，不再新增文件夹、项目副本或工作树（`AGENTS.md` §12）。历史目录归集见 [目录归集记录](reports/hygiene/2026-11-08-目录归集.md)。

## 1. 项目概括

本仓库实现面向企业内网的 Electron + TypeScript 桌面 IDE：内置 Chat、Inline、Agent（统一运行时）、终端、预览、MCP、插件/Skill 市场与模板库。产品口径为「**行为对齐 + 能力对标 + 独立实现**」，不设任何形式的 1:1 复刻目标；视觉资产、代码、协议与数据模型全部自建，不包含、不引用、不反编译任何第三方私有代码、协议、UI 资产、文案或像素值（`docs/spec/17` ADR-009、`docs/legal/44`）。

三条产品级不可妥协项：

1. **代码默认不出内网**：非白名单端点请求数为 0。
2. **写操作永不直落盘**：必须经过「提案 → diff → 回退点（checkpoint） → 原子应用」。
3. **第三方代码永不获得桌面全权限**：插件/Skill 只能在独立进程内、经能力代理行动。

完整需求以 [docs/prd/01-总PRD.md](docs/prd/01-总PRD.md) 与 [docs/prd/09-完整产品交付基线.md](docs/prd/09-完整产品交付基线.md) 为准；v1 交付范围以 [docs/spec/51](docs/spec/51-v1范围裁定与里程碑重排.md) 的裁定为准（**只保一条可演示闭环：能安装、能扫码登录、能在一个真实办公任务上跑通**）。

## 2. 主要功能说明（实现现状）

| 能力 | 落点 | 说明 |
|---|---|---|
| 登录与组织 | `apps/desktop/src/main/services/auth/`、`apps/identity-gateway/`、`services/identity/` | 钉钉 OIDC / 设备码链路、PKCE、回环回调、会话与密钥安全存储；无真实凭证时由 `fixtures/mock/dingtalk-oidc` 契约级仿真回放 |
| 模型网关与出网拒绝 | `apps/desktop/src/main/services/model-gateway/`、`packages/model-provider/` | 端点白名单、fail-closed 拒绝、重试/熔断、计量；非白名单请求数必须为 0 |
| Agent 与工具循环 | `apps/desktop/src/main/host/`、`packages/agent-runtime/` | 计划 → per-tool 人工令牌 → 工具调用 → diff → checkpoint → 原子应用；ADR-029 已移除自称批准的计划级空洞闸门 |
| 市场三通道与文件入参 | `apps/desktop/src/main/ipc/handlers.ts`、`apps/desktop/src/main/market/` | `market.list` / `install` / `invoke`；`inputs/<invokeId>/<paramName>/` 复制 + 按 invoke 授权 + 全文读取上限 |
| 本地审计与导出 | `apps/desktop/src/main/audit/`、`apps/admin-server/src/http/routes/audit-routes.ts` | 哈希链 + JSONL/CSV 导出；`audit:export` CLI |
| 设置策略锁 | `packages/settings/src/policy-gate.ts`、`apps/desktop/src/main/services/enterprise-policy-assembly.ts` | 已注入 `settings.set` 与 `model.save/remove` 两条真实写路径；未配置下发文档时运行在 `policy-not-configured`（详见 §7） |
| 预览出网闸门 | `apps/desktop/src/main/preview-policy.ts`、`preview-service.ts` | `ws`/`wss` 通配过滤、解析后地址复核、审计事件；另有产物级漂移对账门禁 |
| 更新提示 | `apps/desktop/src/renderer/features/updates/` | 仅提示、可关闭、不静默安装 |
| 扩展宿主沙箱 | `packages/extension-host/` | 独立进程 + 能力代理，不以 JS `vm` 作为安全边界 |
| 管理后台 | `apps/admin-console/`、`apps/admin-server/`、`apps/identity-gateway/` | 25 条 `ADMIN_ENDPOINTS` 契约端点，服务端路由全覆盖；P0 三页 + 许可审批 |

## 3. 技术栈说明

| 层 | 选型 | 约束 |
|---|---|---|
| 语言 | TypeScript 5.7.x，`strict` 全开 | 禁止 `any`、`@ts-ignore` |
| 运行时 | Node.js 22.15.x（`.nvmrc`） | 本地与 CI 一致；部分脚本依赖 Node 类型剥离 |
| 桌面壳 | Electron 35.x | 禁止跨大版本升级 |
| UI | React 18.3.x + Monaco Editor 0.52.x（MIT） | 渲染进程无 Node 能力 |
| 存储 | SQLite（better-sqlite3 11.x，WAL）；后台服务端 Postgres | 仅主进程可写业务库 |
| 进程模型 | Main / Renderer / Agent / Ext-Host + Indexer / PTY | 进程边界 = 权限边界（ADR-001） |
| 构建 | pnpm 9.12.x + Turborepo 2.x + electron-builder 25.x；桌面 bundle 由 esbuild 产出 | 单仓多包，`pnpm-lock.yaml` 必须提交 |
| 测试 | Vitest 2.x + Playwright 1.48.x | 单元 / 契约 / 安全 / 验收面 / E2E |
| 规范 | ESLint 9 flat config + Prettier 3.3 | 提交前必须通过 |

### 3.1 目录结构与已登记分叉

真实实现集中在 `apps/desktop/src/main/`（约 210 个 TS 文件）与下列有源码的包：`packages/{contracts,agent-runtime,extension-host,workspace-fs,model-provider,editor-host,identity-client,settings}`；服务端为 `apps/{admin-server,identity-gateway}` + `services/identity`。

`AGENTS.md` §2 声明但**当前为 0 源文件空壳**的目录：`packages/{model-gateway,workspace-core,storage,indexer,package-format,telemetry,test-support,ui-kit}`、`apps/market-server/`、`services/{market-api,scan-worker,template-service}/`、`test/**`、`perf/`。这些是 spec/51 C-10 已登记的架构分叉，**不得对外称「架构与 §2 一致」**；对应能力实际落在上一段列出的包与 `apps/desktop/src/main/**`。各子目录 README 已按真实落点同步。

## 4. 构建、运行与质量门禁

```bash
# 1. 安装（干净机器，内网可用离线物料）
corepack enable
pnpm install --frozen-lockfile

# 2. 本地开发
pnpm dev:desktop

# 3. 质量门禁（提交前必须全绿；g0 为完整链）
pnpm typecheck && pnpm lint && pnpm format:check
pnpm g0            # 格式/lint/tsc/no-skip/ipc-ledger/bridge-shape/gov-ticket/tests-lock/
                   # test:acceptance/secrets/hook-audit/repo-hygiene/gates-regression
pnpm g1            # 单元 + 契约 + 安全（根 vitest 配置）
pnpm g1:gateway    # 身份网关独立配置（需真库）
pnpm gate:gates-manifest   # 清单 / package.json / CI / 独立 vitest 配置四处对账

# 4. 验收面与产物判定
pnpm test:acceptance
pnpm gate:simulation-exclusion
node scripts/gates/egress-bundle-guard.mjs

# 5. 打包（仅发布候选阶段由发布负责人执行，三者按需选一）
pnpm pack
pnpm dist:mac
pnpm dist:win
```

`test:integration`、`db:migrate` / `db:migrate:dry` / `db:verify`、`dev:market`、`perf:smoke`、`package:mac` / `package:win` **当前不存在对应脚本**：数据库迁移由服务端 `apps/admin-server/src/db/migrate.ts` 在测试夹具与启动时执行，性能基线与其他命令尚未落地（spec/51 C-10 登记）。请勿按旧版手册调用。

### 4.1 发布态仿真剥离（硬性使用约束）

按 `AGENTS.md` §13.3，仿真代码**不得进入发布产物**。实现落在构建依赖图，不是运行期分支：

- `ASTER_EXCLUDE_SIMULATION=1 node apps/desktop/scripts/build.mjs` 会把 `simulation-provider.ts` 换成 `simulation-provider.release-stub.ts`（fail-closed）。
- `pack` / `dist:mac` / `dist:win` 已在 build 与 `electron-builder` 之间串入 `node ../../scripts/gates/simulation-exclusion-guard.mjs`，**漏剥离即出不了包**。
- CI 的 `simulation-exclusion-release-build` 步骤按同款环境变量重建发布态 bundle → 真跑判定 → 恢复开发态 bundle；`gate:simulation-exclusion` 跑判定内核自测。
- 判定口径：正向标记 `simulation-excluded-from-release` 在场 + 5 类仿真载荷 0 命中 + 接缝漏斗不变量 + 替身导出签名对账；规则只在 `scripts/gates/simulation-exclusion-guard.mjs` 存一份。
- 安装包级复核（发布负责人，V1-β 出口）：`node scripts/gates/package-hygiene.mjs --require-simulation-exclusion --bundle <.app>`。

**开发态 `dist` 允许含仿真实现**，因此不要拿开发态产物做安全结论；发布态取证见 `reports/exit/artifacts/simulation-exclusion-2026-11-05/`。

### 4.2 打包与 Gatekeeper

- 打包配置：`apps/desktop/electron-builder.config.cjs`；`appId=com.powercollab.desktop`、`productName=电力协作平台`；macOS `dmg/zip` 与 Windows `nsis/x64` 均已配置。
- 本机无 Developer ID / Authenticode 证书时走未签名（`identity: null` / `forceCodeSigning: false`），产物仍可本地安装；正式发布须签名 + 公证 + staple。
- Gatekeeper 首次打开：右键应用 →「打开」→ 再次「打开」；或在「系统设置 → 隐私与安全性」选择「仍要打开」。未签名版本 `spctl` 拒绝属预期行为。
- 用户数据目录：`~/Library/Application Support/电力协作平台/`；卸载步骤与 Key 配置见 [docs/install.md](docs/install.md)。

## 5. 关键逻辑说明

1. **进程即权限边界**：`main` 独占窗口、审批、密钥使用、业务库写入与模型出网；`renderer` 只做 UI；`agent` 不持有密钥、不写磁盘、不写库；`ext-host` 只能经能力代理访问资源。
2. **契约唯一来源**：IPC、AgentEvent、ToolDescriptor、ChatEvent、错误码、服务端 DTO（含 25 条 `ADMIN_ENDPOINTS`）全部定义在 `packages/contracts`，其他包只允许从包入口导入。
3. **写操作四段式**：`fs.propose_patch` → 展示 diff → 内容寻址 checkpoint → `fs.apply_patch` 原子应用；任何一步缺失即拒绝落盘。
4. **审批令牌单次有效**：R2/R3 工具无有效 `approvalToken` 一律拒绝，令牌绑定任务、参数哈希与 TTL。
5. **审批回执契约（ADR-033）**：`approved` 必须携带 `effect='allow'` + 嵌套 `scope` 的生效对象，`denied` 必须为 `null`；服务端在发出前 `parse` 校验，前端 HTTP 适配对违约成功体进明确失败状态。
6. **版本治理**：`main` 受保护只接受 PR；版本号唯一真源为根 `package.json` 的 `version`；回滚以 `git revert` 优先。
7. **交付验收隔离**：实现方只能提交「待验收」，不得自签验收记录、不得重签 `tests.lock.json`、不得自行合并 `main`（`AGENTS.md` §12）。

## 6. 文档索引

- 产品需求：`docs/prd/00` ～ `docs/prd/09`
- 技术规范：`docs/spec/10` ～ `docs/spec/59`（完整清单见 [docs/spec/README.md](docs/spec/README.md)）
- v1 范围裁定：[docs/spec/51](docs/spec/51-v1范围裁定与里程碑重排.md)；完整交付决策：[docs/spec/59](docs/spec/59-完整交付权限与数据边界决策.md)
- 进度账本：[docs/PROGRESS.md](docs/PROGRESS.md)；变更记录：[CHANGELOG.md](CHANGELOG.md)
- 验收档案：[docs/acceptance/](docs/acceptance/README.md)；出口取证：`reports/exit/`
- 仓库级规则：[AGENTS.md](AGENTS.md)

## 7. 当前状态与已知约束（如实登记）

| 项 | 状态 |
|---|---|
| M0 工程基座 | `GREEN`（`green/M0-T04/2026-11-03-415087b`） |
| E1 登录、E2 办公任务、E3 市场闭环、E4 审计导出、E5 更新提示、E6 后台三页 | fixture / 仿真分支取证 PASS；**真实凭证路径 `DEFERRED`** |
| E0 能安装 | `DEFERRED`：无 Windows 实机、干净机安装→启动→卸载残留 diff 未做 |
| E7 门禁可信、E8 安全底座 | 未整体判定 |
| 11-08 / 11-09 三次独立验收 | **全部 RED** |

RED 的根因不是功能缺失，而是治理与安全红线：`tests.lock` 漂移 100（需独立 verifier 重签）、scope 越界、ADR-032 验收信任根未恢复、完整 `G0` 未跑。实现方按 §12 不得自签或刷锁，故本轮未改动 `tests.lock.json`。

其它已登记的未闭合项：企业策略下发通道不存在（当前运行在 `policy-not-configured`，受管部署仍锁不住本地改动）；`policy-catalog` 五类规则无消费方；命令/键位注册表尚未接到 renderer 装载点；依赖漏洞 GHSA-mrhx-c7xc-m3w5 按 §13.5 记 `DEFERRED`；`packages/*` 空壳与 `test/**` 空目录属 C-10 架构分叉。详见 spec/51 C-9/C-10/C-11。

## 8. 作者

Sam（@sam）
