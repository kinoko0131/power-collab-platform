# K3 钉钉登录与 API Key 加密存储 — 自验证报告

- runId：`20261103T013500Z-27267be`
- 分支：`feat/auth-identity`；HEAD `27267be`；base `a1b7ca2`（真实合并基点）
- 状态：**PENDING-ACCEPTANCE**（实现方不自签，`signoff.acceptance=null`）

> base 说明：本包 `report.json` 的 `git.baseSha` 原值 `11dd004` 不是本分支的祖先；
> 真实合并基点为 `a1b7ca2`。按 §5.2「只允许追加」，原字段保持不变，
> 修正与复核结论记录在 `amendments[K3-AMD-02]`。按 `a1b7ca2...27267be`
> 复核变更集为 51 个文件，与本包 `changedFiles` 逐条一致（路径与 sha256 全等）。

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

## 本包修订（amendments）

- `K3-AMD-02`：`git.baseSha` 原值 `11dd004187734533a48190b18653db980e024cec` 修正为 `a1b7ca2d3858b8d4deb404087fd4f1e4cdb3a7ec`；原字段不改，仅追加说明与复核证据（按记录值 two-dot 复核会得 125 个文件并混入 69 个 admin-console 删除项）。
- `K3-AMD-03`：`contract-requests.md` 的 `idp.dingtalk` mode 语义由写死 `mock` 改为 `modes` 分环境；据此重算 `hashes.json` 与 `bundleSelfSha256`。

## 已知缺口（非本任务引入）

- `tests.lock.json` 与仓库测试资产自 `origin/main` 起即不一致，需发布工程单独修复并签名。

## 本轮修订（B2 fail-open）

- 验收实测：未设 `ASTER_ENV` 时 `envName` 缺省 `development` 命中 `modes.development=mock`，`default:real` 永不可达；打包生产端会使用 mock 身份源。
- 修正：`resolveEnvName(explicitEnv, isPackaged)`——已打包恒 `production`（非 production 的 `ASTER_ENV` 被忽略并记 `ASTER-DEP-ENV-IGNORED` warn）；未打包缺省 `development`。
- 回退链：`modes[envName] ?? modes.default ?? 'real'`，全局兜底同为 `real`，任何情况下不回落 `mock`。
- 终局守卫：`production + mock` 无论来自 manifest / 策略 / 设置 / 显式 mode，一律 `ASTER-DEP-MODE-ILLEGAL`。
- 本包文档措辞与哈希已随之更新，见 `amendments[K3-AMD-04]`。

## 本包修正记录（K3-AMD-06）

- 事实：`a948c14` 对已发布的三个旧包做过**原位改写**（替换 `contract-requests.md` / `report.md` 正文，
  并把已签的 `K3-AMD-04.at` 由 `2026-11-03T02:36:45.227Z` 改为 `2026-11-03T02:45:26.862Z`，
  `bundleSelfSha256` 随之重算），导致本包不再是交付时的字节、签名事实失效。
- 处置：四个文件已按 `2daa7b8`（该包最后交付状态）恢复原字节；`K3-AMD-04.at` 恢复为原值。
- `bundleSelfSha256` 说明（**非静默替换**）：原位改写后的值为 `b5d7dd2693c3736b3fe1b31bbb4c1519ce72acb3ad222b0d90c4b9b8e60acd7e`；
  恢复原字节并追加本记录后重算，新值见 `hashes.json` 与 `report.json.hashes.bundleSelfSha256`。
- 原改写内容不再回填到本包正文；运行形态不可判定的最新口径见最新证据包
  `reports/K3-auth/20261103T024858Z-2ae575e/` 与后续包。
