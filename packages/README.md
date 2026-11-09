# packages 目录索引

> 作者：Sam（@sam） ｜ 最后同步：2026-11-09 ｜ 规范：`docs/spec/10-仓库结构与开发环境.md` §2.1、`docs/规范/仓库结构与文件生命周期.md`

包边界 = 进程边界或明确职责边界，不按技术分层切包。**本页描述当前真实落点**；`AGENTS.md` §2 的目录表是目标规范，两者差异属 spec/51 C-10 已登记的架构分叉。

## 有源码的包

| 包 | 定位 | 源文件数（`.ts`） |
|---|---|---|
| `contracts` | 唯一契约源：IPC、事件、工具、DTO、错误码、schema（含 25 条 `ADMIN_ENDPOINTS`） | 47 |
| `agent-runtime` | 任务状态机、计划、上下文、预算、工具编排（utility） | 67 |
| `extension-host` | 插件/Skill 加载、能力代理、沙箱（utility） | 12 |
| `workspace-fs` | 工作区、路径安全、diff、checkpoint（库，主进程调用） | 19 |
| `model-provider` | Provider 适配、能力探测、计量与端点拒绝 | 24 |
| `editor-host` | 编辑器宿主与视图适配 | 9 |
| `identity-client` | 身份客户端与设备码链路 | 12 |
| `settings` | 设置、策略目录/引擎/守卫（`policy-gate.ts`）与安全存储 | 25 |
| `ui-kit` | 原创设计令牌（css/md 资产） | 0（仅资产） |

> `AGENTS.md` §2 声明的 `model-gateway`、`workspace-core`、`storage`、`indexer` 能力目前实现在 `apps/desktop/src/main/**` 与上表 `workspace-fs` / `model-provider` / `settings` 中，不在这四个目录内。

## 空壳目录（0 源文件，仅 `.gitkeep`）

`model-gateway/`、`workspace-core/`、`storage/`、`indexer/`、`package-format/`、`telemetry/`、`test-support/`。`apps/market-server/`、`services/{market-api,scan-worker,template-service}/`、`test/**` 与 `perf/` 同属空壳。补齐实现或正式修订目录规范须走 `AGENTS.md` §9.3 变更流程。

## 硬性规则

- 内部依赖一律 `workspace:*`；包之间只能从入口 `index.ts` 导入；禁止循环依赖；`contracts` 不得依赖其他 `@aster/*` 包。
- 插件/Skill 包格式与扩展名以命名定稿为准（`.pcplug` 等），**禁止在文档、代码、注释、测试夹具中使用第三方私有扩展名或内部标识符**（`AGENTS.md` §7.13）。
- 新增或升级依赖前须确认许可证、登记 SBOM、通过 `pnpm audit --prod` 高危门禁（`AGENTS.md` §1）。
