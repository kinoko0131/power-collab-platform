# scripts 目录索引

> 作者：Sam（@sam） ｜ 最后同步：2026-11-09

本目录已实现工程脚本与质量门禁（`.mjs`），**不再是占位说明**。门禁清单的唯一登记处是 `config/gates.manifest.json`；`package.json` 的 `gate:*` 脚本、CI 步骤与该清单由 `gate:gates-manifest` 四处对账。

## 门禁脚本（`scripts/gates/`）

| 脚本 | 用途 | 入口 |
|---|---|---|
| `gates-manifest.mjs` | 清单 / package.json / CI / 独立 vitest 配置对账 | `pnpm gate:gates-manifest` |
| `tests-lock.mjs` | 测试锁 `--verify`（漂移判红；实现方不得自签） | `pnpm gate:tests-lock` |
| `ipc-ledger.mjs` / `bridge-shape.mjs` | IPC 通道台账与 preload 桥形状一致性 | `pnpm gate:ipc-ledger` / `bridge-shape` |
| `no-skip.mjs` / `secrets.mjs` / `hook-audit.mjs` | 禁止 skip、密钥扫描、钩子审计 | `g0` 链内 |
| `repo-hygiene.mjs` | 根目录白名单、临时产物、docs 索引、文档规模与孤立文档 | `pnpm gate:repo-hygiene` |
| `acceptance-debt.mjs` | 验收面：只判「有没有未登记的红」 | `pnpm test:acceptance` |
| `package-hygiene.mjs` | 发布产物 mock 分支/开发凭证体检；`--require-egress-gate` / `--require-simulation-exclusion` | `pnpm gate:package-hygiene` |
| `simulation-exclusion-guard.mjs` | §13.3 发布产物不含仿真实现（正向标记 + 载荷缺席 + 漏斗不变量 + 替身签名） | `pnpm gate:simulation-exclusion` |
| `egress-bundle-guard.mjs` | 源码声明的预览出网过滤器 ↔ 构建产物同源对账 | CI build 之后真跑 |
| `install-residual.mjs` / `renderer-assets.mjs` | E0 卸载残留 diff、渲染层资产完整性 | `pnpm gate:install-residual` / `gate:renderer-assets` |
| `coverage-core.mjs` / `deps-audit.mjs` / `doctor.mjs` | 安全核心单文件覆盖、依赖高危漏洞、环境诊断 | 对应 `pnpm` 脚本 |
| `scope.mjs` / `evidence-verify.mjs` / `gov-ticket.mjs` | 写范围、证据包、受保护路径 | 对应 `pnpm` 脚本 |
| `__tests__/` | 门禁自身回归（真的在跑、能判红、四处接线一致） | `pnpm gate:gates-regression` |

## 工程脚本

| 脚本 | 用途 |
|---|---|
| `sbom.mjs` / `license-check.mjs` | CycloneDX SBOM 与许可证合规（CI 供应链步骤） |
| `verify-m1.mjs` | M1 登录链路取证（与 `apps/identity-gateway/test/helpers.ts` 逐腿对齐） |
| `worktree.mjs` | 历史工作树工具；**单目录迭代后不再执行**（`AGENTS.md` §12） |

## 约束

- 判定规则只在一个脚本里存一份，其他门禁 import 复用，避免规则漂移让两条门禁同时失效。
- 禁止在脚本中硬编码密钥、绕过门禁、放宽阈值或写入仓库外不可控路径；`--self-test` 只证明判定内核能判红，不代替产物级真跑。
- 早期规划但未落地的 `verify-version.ts` / `check-secrets.ts` / `check-log-fields.ts` / `offline-verify.ts` 等 TypeScript 脚本已由上述 `.mjs` 实现替代或尚未落地，不得按旧文档调用。
