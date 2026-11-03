# K3 钉钉登录与 API Key 加密存储 — 自验证报告

- runId：`20261103T034106Z-4ed0bc4`
- 分支：`feat/auth-identity`；HEAD `4ed0bc4`；base `46a46d1`（= `origin/main` 合并基点）
- 状态：**PENDING-ACCEPTANCE**（实现方不自签，`signoff.acceptance=null`）

## 结论

1. 无真实凭证时默认走 mock 五件套，登录/组织同步/失败路径全部可在本机跑通。
2. 真实模式仅通过配置切换：同一适配器 + `createFetchTransport()`；本地 HTTP 回放证明与 mock 逐字段一致。
3. 脱敏规则已收敛到 `services/shared/redaction.ts`，auth 与 M3 model-gateway 共用同一实现。
4. 重启恢复仅依赖加密库中的 refreshToken，内存无旧 accessToken；轮换后旧密文因指纹不匹配立即失效。
5. `external-deps.manifest.json` 改为 `modes` 分环境表达，且环境名由运行形态决定：已打包恒 `production`，未打包缺省 `development`；**运行形态不可判定时按已打包处理**（`ASTER-DEP-PACKAGED-UNKNOWN` warn）；未命中环境回退 `default`，再按环境兜底（production→`real`、其他→`mock`），保证生产永不静默 mock、裸开发仍可跑通。
6. `SettingsService` 同名异义接口已拆分：K3 为 `ApiKeySettings`，M3 为 `AppSettings`。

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
| G0-SCOPE | scope（K3 声明，origin/main...HEAD） | 0 | 变更 142，越界 0 |
| G0-DOCTOR / G0-IPC-LEDGER | doctor / ipc-ledger | 0 / 0 | 通过 |
| G1 | pnpm test:unit | 0 | 90 文件 / 822 用例 |
| G2 | pnpm test:coverage | 0 | lines 93.58%（阈值 90）、branches 83.58%（阈值 80） |
| G3 | pnpm test:e2e | 0 | 1/1 冒烟 |

## 覆盖与安全证据

- 全仓 822 用例通过（90 文件）；auth/settings/共享模块相关 14 文件 132 用例。
- `encrypted-secrets.json` 仅含密文；测试直接断言新旧 accessToken/refreshToken 均不出现在磁盘。
- Keychain 锁定/不可用时读取返回 `ASTER-SECRET-UNAVAILABLE`，删除与列举仍可用。
- 诊断包/异常/日志三出口 `containsAnySecret() === false`。
- 共享脱敏：无 `sk-` 前缀长随机串命中；uuid、路径、域名不误伤（M3 原用例保持绿）。
- manifest modes：8 条解析断言（打包+无 env→real、打包+development→real+warn、打包+删 default→real、未打包+development→mock、运行形态不可判定→production+real+warn、非布尔替身（null/字符串/数字）→production+real+恰好 1 条 warn、裸开发（显式 isPackaged:false 且无 manifest）→mock、production 强制 mock 抛错）。

## 覆盖率口径（结论）

- **只报百分比阈值，包内精确整数不得作为门禁基准**：v8 采集不可逐字节复现。
- 同一 HEAD 双跑实测：行覆盖数差 4、分支总数差 1、分支覆盖数差 0；跨包分支总数在 4489–4494 漂（极差 5）。
- `16913/18076` 按四舍五入为 **93.57%**（原 93.56% 为向下截断，已改正）。
- 不得以「docs 变更导致采集波动」解释 83.55%→83.54%：`01c62f9..46a46d1` 仅改 `docs/PROGRESS.md`，代码零改动，差异来自 v8 抖动。

## 集成方范围改动（需合并时复核）

- `packages/contracts/src/errors.ts`：登记 `AUTH-2001…2012` 与 `ORG-3001…3004` 共 16 个码，字段与既有 85 码同构（`message` / `retryable` / `recoverActions` / `reportTelemetry`）。**未触碰 K1 在动的 `ASTER-MODEL-UNAVAILABLE`。**
- `config/external-deps.manifest.json`：新增，`idp.dingtalk` 按环境 `modes`（development/test=mock、production/default=real）+ `profile` / `contractVersion` / `requiredEnv`；默认 mode 非 mock。
- `apps/desktop/src/main/index.ts`：装配处传入真实 `configManifestPath` 与 `app.isPackaged`，启动解析一次并写日志（失败只记码值，不阻断启动）。


## 合并记录

- `c83839e`：合入 `origin/main=01c62f9`（docs 打包纪律），随后在本分支提交证据 `a948c14`。
- `2ae575e`：合入 `origin/main=46a46d1`（docs 仅 `docs/PROGRESS.md` +9/-4，K 线登记），无冲突。
- 本包即在该 HEAD 上重跑全量门禁后采集：base=merge-base `46a46d1`。

## tests-lock 漂移说明（合入 main 后）

- 上一轮：drift 130 = 126 new + 4 changed（checked=149）。
- 合入 `origin/main=9b862b9`（CR-09 快照入锁）后：checked=160，drift 141 = 137 new + 4 changed。
- 增量 11 = main 新增 10 个测试文件（`apps/admin-console/**` 9 个 + `packages/contracts/test/admin-api.test.ts`）+ 1 个 `__snapshots__/*.snap`（CR-09 新纳入锁定集合）。
- 本轮再合 `01c62f9` / `46a46d1` 均为 docs-only，drift 维持 141 = 137 new + 4 changed。
- 全部为既有资产基线漂移，K3 未修改、未签署 `tests.lock.json`。

## 已知缺口（非本任务引入）

- `tests.lock.json` 与仓库测试资产自 `origin/main` 起即不一致，需发布工程单独修复并签名。
- `evidence-verify` 的 `reqs` 为空限制不适用本包（已填 F-ACC 编号）。
