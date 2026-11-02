# packages 占位说明

> 作者：Sam（@sam） ｜ 状态：骨架占位，无实现代码

包边界 = 进程边界或明确职责边界，不按技术分层切包。定义与「不做什么」以 `docs/spec/10-仓库结构与开发环境.md` §2.1 为准。

| 包 | 定位 |
|---|---|
| `contracts` | 唯一契约源：IPC、事件、工具、DTO、错误码、schema |
| `agent-runtime` | 任务状态机、计划、上下文、预算、工具编排（utility） |
| `model-gateway` | Provider 适配、能力探测、重试/熔断、计量（main 内模块） |
| `workspace-core` | 工作区、路径安全、diff、checkpoint（库） |
| `storage` | SQLite schema、迁移、内容寻址 blob、GC（仅 main 调用） |
| `indexer` | 文件扫描、tree-sitter 符号、FTS5（utility） |
| `extension-host` | 插件/Skill 加载、能力代理、MCP stdio 客户端（utility） |
| `package-format` | `.trplug`/`.trskill` 打包、manifest、Ed25519 验签 |
| `telemetry` | 事件白名单、脱敏、本地缓冲、批量上报 |
| `ui-kit` | 原创设计令牌与基础组件（无业务依赖） |
| `test-support` | 测试夹具、假时钟、假模型、录制回放工具 |

硬性规则：内部依赖一律 `workspace:*`；包之间只能从入口 `index.ts` 导入；禁止循环依赖；`contracts` 不得依赖其他 `@aster/*` 包。

本目录当前仅含各包 `.gitkeep`，无 `package.json` 与源码；包清单与版本策略由 M0-T01 落地。
