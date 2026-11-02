# apps/desktop 占位说明

> 作者：Sam（@sam） ｜ 状态：骨架占位，无实现代码

Electron 客户端唯一可执行壳。目录与职责以 `docs/spec/10-仓库结构与开发环境.md` 第 2 节为准。

| 目录 | 职责 | 权限边界 |
|---|---|---|
| `src/main/` | 窗口、生命周期、IPC Router、策略、审批、更新 | 唯一可写业务库、唯一模型出网、唯一解密密钥 |
| `src/main/ipc/` | 通道注册与参数校验（按 namespace 分文件） | 只接受白名单通道 |
| `src/main/services/` | workspace / diff / checkpoint / approval / policy / secure-store | 不直接渲染 UI |
| `src/main/lifecycle/` | 启动、单实例、崩溃恢复、utility 进程编排 | 不承载业务逻辑 |
| `src/preload/` | 白名单桥，只暴露 `window.aster.<namespace>.<method>` | 禁止泛化桥 |
| `src/renderer/` | React 工作台、Monaco、Chat、Agent、Diff、Market、Settings | 无 Node 能力 |
| `src/workers/agent/` | Agent 进程入口薄壳 | 实现在 `packages/agent-runtime` |
| `src/workers/ext-host/` | 插件/Skill 宿主入口薄壳 | 实现在 `packages/extension-host` |
| `src/workers/indexer/` | 索引进程入口薄壳 | 实现在 `packages/indexer` |
| `src/workers/pty/` | 终端进程入口薄壳 | 唯一可直接启动子进程的 utility |

待 M0-T02 起填充实现；本目录当前仅含 `.gitkeep`。
