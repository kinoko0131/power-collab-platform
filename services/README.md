# services 目录索引

> 作者：Sam（@sam） ｜ 最后同步：2026-11-09

服务端只允许引用 `packages/contracts` 中的 DTO，不得引用客户端内部实现。

| 目录 | 状态 | 职责 |
|---|---|---|
| `identity/` | **有实现**（12 个 `.ts`） | 钉钉 OIDC 交换、令牌签发/刷新/撤销、组织同步；`src/mock-service.ts` 为契约级仿真（仅开发/测试态） |
| `market-api/` | 空壳（仅 `.gitkeep`） | 规划：包检索、版本、下载令牌、发布、审核、撤销 |
| `scan-worker/` | 空壳 | 规划：病毒/依赖/许可证/静态规则扫描 |
| `template-service/` | 空壳 | 规划：模板包、密级、部门权限、双层审批、应用授权令牌 |

## 真实服务端落点

当前可运行的服务端在 `apps/` 下，不在本目录：

- `apps/identity-gateway/`：身份网关独立部署（独立 vitest 配置，需真库，`pnpm g1:gateway`）。
- `apps/admin-server/`：管理后台 HTTP 服务，25 条 `ADMIN_ENDPOINTS` 全有路由；`assertContractAlignment` 在启动时强制核对契约；Postgres 迁移见 `src/db/migrate.ts`。
- `apps/market-server/`：部署壳，当前为空壳（0 源文件）。

空壳与 `AGENTS.md` §2 的分叉已登记于 spec/51 C-10；补齐实现或修订目录规范须走 `AGENTS.md` §9.3 流程。
