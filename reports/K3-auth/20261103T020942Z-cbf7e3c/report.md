# K3 钉钉登录与 API Key 加密存储 — 自验证报告

- runId：`20261103T020942Z-cbf7e3c`
- 分支：`feat/auth-identity`；HEAD `cbf7e3c`；base `9b862b9`（= `origin/main` 合并基点）
- 状态：**PENDING-ACCEPTANCE**（实现方不自签，`signoff.acceptance=null`）

## 结论

1. 无真实凭证时默认走 mock 五件套，登录/组织同步/失败路径全部可在本机跑通。
2. 真实模式仅通过配置切换：同一适配器 + `createFetchTransport()`；本地 HTTP 回放证明与 mock 逐字段一致。
3. 脱敏规则已收敛到 `services/shared/redaction.ts`，auth 与 M3 model-gateway 共用同一实现。
4. 重启恢复仅依赖加密库中的 refreshToken，内存无旧 accessToken；轮换后旧密文因指纹不匹配立即失效。
5. `external-deps.manifest.json` 改为 `modes` 分环境表达，且环境名由运行形态决定：已打包恒 `production`，未打包缺省 `development`；未命中环境回退 `default`，再兜底 `real`，兜底永不 mock。
6. K3 设置服务导出改名 `createApiKeySettings`，与 M3 `createSettingsService` 不再同名同义。

## 门禁

| 门禁 | 命令 | exit | 说明 |
|---|---|---|---|
| G0-FORMAT | pnpm format:check | 0 | 全仓格式通过 |
| G0-LINT | pnpm lint | 0 | 无告警/错误 |
| G0-TYPECHECK | pnpm typecheck | 0 | node + renderer |
| G0-NO-SKIP | no-skip | 0 | 无跳过 |
| G0-SECRETS | secrets | 0 | 0 命中 |
| G0-HOOK-AUDIT | hook-audit | 0 | 通过 |
| G0-TESTS-LOCK | tests-lock --verify | **1** | 基线漂移（locked=23 / checked=160，drift 141 = 137 new + 4 changed；本分支未改未签 lock） |
| G0-SCOPE | scope（K3 声明，origin/main...HEAD） | 0 | 变更 68，越界 0 |
| G0-DOCTOR / G0-IPC-LEDGER | doctor / ipc-ledger | 0 / 0 | 通过 |
| G1 | pnpm test:unit | 0 | 90 文件 / 814 用例 |
| G2 | pnpm test:coverage | 0 | lines 16876/18031=93.59%，branches 3739/4473=83.59% |
| G3 | pnpm test:e2e | 0 | 1/1 冒烟 |

## 覆盖与安全证据

- 全仓 814 用例通过（90 文件）；auth/settings/共享模块相关 14 文件 126 用例。
- `encrypted-secrets.json` 仅含密文；测试直接断言新旧 accessToken/refreshToken 均不出现在磁盘。
- Keychain 锁定/不可用时读取返回 `ASTER-SECRET-UNAVAILABLE`，删除与列举仍可用。
- 诊断包/异常/日志三出口 `containsAnySecret() === false`。
- 共享脱敏：无 `sk-` 前缀长随机串命中；uuid、路径、域名不误伤（M3 原用例保持绿）。
- manifest modes：4 条解析断言（development→mock、production→real、production 强制 mock 抛错、test 走 modes.test）。

## tests-lock 漂移说明（合入 main 后）

- 上一轮：drift 130 = 126 new + 4 changed（checked=149）。
- 本轮合入 `origin/main=9b862b9`（CR-09 快照入锁）后：checked=160，drift 141 = 137 new + 4 changed。
- 增量 11 = main 新增 10 个测试文件（`apps/admin-console/**` 9 个 + `packages/contracts/test/admin-api.test.ts`）+ 1 个 `__snapshots__/*.snap`（CR-09 新纳入锁定集合）。
- 全部为既有资产基线漂移，K3 未修改、未签署 `tests.lock.json`。

## 已知缺口（非本任务引入）

- `tests.lock.json` 与仓库测试资产自 `origin/main` 起即不一致，需发布工程单独修复并签名。
- `evidence-verify` 的 `reqs` 为空限制不适用本包（已填 F-ACC 编号）。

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
- `bundleSelfSha256` 说明（**非静默替换**）：原位改写后的值为 `4f9cf2e68d4a81d1d6289c34a262f4cd9423e5909e6930dafd810ddc0ed36897`；
  恢复原字节并追加本记录后重算，新值见 `hashes.json` 与 `report.json.hashes.bundleSelfSha256`。
- 原改写内容不再回填到本包正文；运行形态不可判定的最新口径见最新证据包
  `reports/K3-auth/20261103T024858Z-2ae575e/` 与后续包。
