# test 占位说明

> 作者：Sam（@sam） ｜ 状态：骨架占位，无测试代码

测试分层与门槛以 `docs/spec/16-测试与发布.md` 为准；目录落点以 `docs/spec/10-仓库结构与开发环境.md` §2 为基础，并按下表保留 L1/L3 的独立落点。

| 目录 | 层级 | 内容 | 门槛 |
|---|---|---|---|
| `unit/` | L1 | 纯函数、状态机、schema、预算裁剪 | 改动包行覆盖 ≥70%；安全/审批/路径 ≥90% |
| `integration/` | L3 | main + utility + SQLite + 文件系统 | 关键路径 100% |
| `contract/` | L2 | IPC、工具 schema、服务端 DTO、事件字段 | 100% 通过 |
| `security/` | L4 | 渲染隔离、IPC 白名单、出网、插件越权、密钥扫描 | 0 失败 |
| `checkpoint/` | L7 | 完整性、去重、保留、故障注入 | 见 spec/16 §4 |
| `e2e/` | L5 | P0 闭环（登录→打开→Chat→Agent→diff→回滚） | 0 失败 |

与 spec/10 §2 的差异：spec/10 仅列出 `security`/`checkpoint`/`contract`/`e2e` 四个子目录，本仓库额外保留 `unit` 与 `integration`，用于承载 spec/16 定义的 L1/L3；该差异已登记在根 `README.md` §4.1。

测试与实现同包；跨包集成测试放 `test/integration`。
