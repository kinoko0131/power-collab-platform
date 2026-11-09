# apps/desktop 目录索引

> 作者：Sam（@sam） ｜ 最后同步：2026-11-09 ｜ 目录与职责以 `docs/spec/10-仓库结构与开发环境.md` §2 为准

Electron 客户端唯一可执行壳，也是本仓库业务实现的主要落点（约 316 个 `.ts` 文件，其中 `src/main` 约 210 个）。

| 目录 | 职责 | 权限边界 |
|---|---|---|
| `src/main/` | 窗口、生命周期、IPC Router、策略、审批、更新 | 唯一可写业务库、唯一模型出网、唯一解密密钥 |
| `src/main/ipc/` | 通道注册与参数校验（按 namespace 分文件） | 只接受白名单通道 |
| `src/main/services/` | auth / model-gateway / settings / workspace / diff / checkpoint / approval / policy / secure-store | 不直接渲染 UI |
| `src/main/host/` | Agent 工具循环、模型设置、市场装配、企业策略装配 | 组合根，调用库层能力 |
| `src/main/audit/` | 本地审计哈希链与导出 CLI | 只写本地审计，不写业务库 |
| `src/main/lifecycle/` | 启动、单实例、崩溃恢复、utility 进程编排 | 不承载业务逻辑 |
| `src/preload/` | 白名单桥，只暴露 `window.aster.<namespace>.<method>` | 禁止泛化桥 |
| `src/renderer/` | React 工作台、Monaco、Chat、Agent、Diff、Market、Settings、登录页、更新提示 | 无 Node 能力 |
| `src/workers/` | Agent / Ext-Host / Indexer / PTY 进程入口薄壳 | 实现在 `packages/*` |
| `scripts/` | `build.mjs`（esbuild bundle）、`esbuild-simulation-exclusion.mjs`、E2E 脚本 | 构建期工具，不进安装包 |
| `electron-builder.config.cjs` | macOS `dmg/zip` + Windows `nsis/x64` 打包配置 | 仅发布候选阶段执行 |

## 构建形态（重要约束）

- **开发态**：`node scripts/build.mjs`，bundle 含 `simulation-provider.ts`，可在无真实凭证时回放登录全链路。
- **发布态**：`ASTER_EXCLUDE_SIMULATION=1 node scripts/build.mjs`，仿真接缝整体替换为 fail-closed 替身。
- `pack` / `dist:mac` / `dist:win` 在 build 与 `electron-builder` 之间串入 `simulation-exclusion-guard.mjs`，漏剥离即出不了包；CI 另有 `simulation-exclusion-release-build` 产物级真跑。规则见 `AGENTS.md` §13.3、`scripts/gates/simulation-exclusion-guard.mjs`。

## 安全约束

- 渲染进程不得设 `nodeIntegration: true` / `contextIsolation: false` / `sandbox: false`，不得暴露 `ipcRenderer`、`fs`、`child_process`。
- 写操作必须走「提案 → diff → checkpoint → 原子应用」；R2/R3 工具无有效 `approvalToken` 一律拒绝。
- 非白名单端点出网请求数必须为 0；预览 `ws`/`wss` 过滤器须与源码同源（产物漂移由 `egress-bundle-guard.mjs` 拦截）。
