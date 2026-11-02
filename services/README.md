# services 占位说明

> 作者：Sam（@sam） ｜ 状态：骨架占位，无实现代码

服务端只允许引用 `packages/contracts` 中的 DTO，不得引用客户端内部实现。

| 服务 | 职责 |
|---|---|
| `identity/` | 钉钉 OAuth 交换、令牌签发/刷新/撤销、组织同步 |
| `market-api/` | 包检索、版本、下载令牌、发布、审核、撤销 |
| `scan-worker/` | 病毒/依赖/许可证/静态规则扫描 |
| `template-service/` | 模板包、密级、部门权限、双层审批、应用授权令牌 |

部署壳位于 `apps/market-server/`；本目录当前仅含 `.gitkeep`。
