# K3 钉钉登录与 API Key 加密存储 — 自验证报告

- runId：`20261103T013500Z-27267be`
- 分支：`feat/auth-identity`；HEAD `27267be`；base `11dd004`
- 状态：**PENDING-ACCEPTANCE**（实现方不自签，`signoff.acceptance=null`）

## 结论

1. 无真实凭证时默认走 mock 五件套，登录/组织同步/失败路径全部可在本机跑通。
2. 真实模式仅通过配置切换：同一适配器 + `createFetchTransport()`；本地 HTTP 回放证明与 mock 逐字段一致。
3. 脱敏规则已收敛到 `services/shared/redaction.ts`，auth 与 M3 model-gateway 共用同一实现。
4. 重启恢复仅依赖加密库中的 refreshToken，内存无旧 accessToken；轮换后旧密文因指纹不匹配立即失效。

## 门禁

| 门禁 | 命令 | exit | 说明 |
|---|---|---|---|
| G0-FORMAT | prettier --check . | 0 | 全仓格式通过 |
| G0-LINT | pnpm lint | 0 | 无告警/错误 |
| G0-TYPECHECK | pnpm typecheck | 0 | node + renderer |
| G0-NO-SKIP | no-skip | 0 | 无跳过 |
| G0-SECRETS | secrets | 0 | 0 命中 |
| G0-HOOK-AUDIT | hook-audit | 0 | 通过 |
| G0-TESTS-LOCK | tests-lock --verify | **1** | 基线漂移（locked=23 / checked=64，均为 main 既有测试资产；本分支未改未签 lock） |
| G0-SCOPE | scope（K3 声明） | 0 | 越界 0 |
| G0-DOCTOR / G0-IPC-LEDGER | doctor / ipc-ledger | 0 / 0 | 通过 |
| G1 | pnpm test:unit | 0 | 80 文件 / 718 用例 |
| G2 | pnpm test:coverage | 0 | lines 12007/12800=93.8%，branches 3085/3669=84.08% |
| G3 | pnpm test:e2e | 0 | 1/1 冒烟 |

## 覆盖与安全证据

- auth/settings/共享模块新增 122 个用例；全仓 718 用例通过（80 文件）。
- `encrypted-secrets.json` 仅含密文；测试直接断言新旧 accessToken/refreshToken 均不出现在磁盘。
- Keychain 锁定/不可用时读取返回 `ASTER-SECRET-UNAVAILABLE`，删除与列举仍可用。
- 诊断包/异常/日志三出口 `containsAnySecret() === false`。
- 共享脱敏：无 `sk-` 前缀长随机串命中；uuid、路径、域名不误伤（M3 原用例保持绿）。

## 已知缺口（非本任务引入）

- `tests.lock.json` 与仓库测试资产自 `origin/main` 起即不一致，需发布工程单独修复并签名。
- `evidence-verify` 的 `reqs` 为空限制不适用本包（已填 F-ACC 编号）。
