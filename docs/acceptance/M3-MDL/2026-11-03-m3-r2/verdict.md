# M3-MDL 第二轮复验报告（PR #6）

- 验收对象：`feat/m3-gateway-identity`，head `38a7bc3`，未合并
- 验收方式：隔离工作树 `/tmp/m3-r2`（detached at `38a7bc3`），未触碰实现方工作树；验收后工作区已还原干净
- 验收时间：2026-11-03
- 结论：**PENDING-FIX**
- 定性：BI-1～BI-6 的行为修复**全部通过自建反例**；剩余为 BI-5 的一处删除后遗症、锁文件 importer 缺失、证据报告漏报两项红门禁，以及 `tests-lock` 待验收方重签。无模型/身份运行时行为缺陷。

---

## 0. 事实基线

| 项目 | 实测 | 实现方自述 | 判定 |
|---|---|---|---|
| 分支规模 | 140 文件（相对 `origin/main`） | — | — |
| `tsc -p tsconfig.node.json` | exit 0 | 0 | 一致 |
| `tsc -p tsconfig.renderer.json` | exit 0 | 0 | 一致 |
| `tsc -p services/identity/tsconfig.json` | exit 0 | 0 | 一致 |
| `eslint .` | exit 0 | 0 | 一致 |
| `prettier --check .` | exit 0 | 0（仅分支文件） | 一致 |
| `vitest run --coverage` | 36 文件 / **250 用例**全过，exit 0 | 36 / 250 | 一致 |
| 覆盖率 | 行 **93.18** / 分支 **81.17**，分母 61 文件 | 93.18 / 81.17 | 一致 |
| 证据校验 | `evidence-verify` exit 0 | 0 | 一致 |
| `tests-lock --verify` | **exit 1，drift 64** | 未披露 | **红** |
| `gate:scope` | exit 0（140/140，越界 0） | 未披露 | 绿 |

证据：`logs/01-tsc-node.txt`、`logs/02-tsc-renderer.txt`、`logs/03-tsc-identity.txt`、`logs/04-eslint.txt`、`logs/05-prettier.txt`、`logs/06-vitest-coverage.txt`、`logs/07-coverage-denominator.txt`、`logs/evidence-verify.txt`。

---

## 1. BI-1：HTTP 状态闭区间

自建反例：`cases/bi1-http.test.ts`（14 条，全过）。实现为 `if/else` 闭区间（`status >= 500` 单分支），非逐值枚举。

| 输入 | 期望 | 实测 | 判定 |
|---|---|---|---|
| 500 / 505 / 520 / 522 / 524 / 599 | `server`、`ASTER-MODEL-SERVER`、可重试、保留 `httpStatus` | 全部符合 | ✅ |
| 429 + `Retry-After: 2` | `rate_limit`、可重试、`retryAfterMs=2000` | 符合 | ✅ |
| 404 / 410 / 418 / 451 | 不可重试（`bad_request`） | 全部符合 | ✅ |
| 408 | `timeout`、可重试 | 符合 | ✅ |

---

## 2. BI-2：畸形分片、首字节延迟、控制面白名单

自建反例：`cases/bi2-faults.test.ts`（5 组，全过），全部走真实 HTTP mock。

| 场景 | 实测 | 判定 |
|---|---|---|
| `malformed_chunk` `afterFrames:1` 第一回合 | 拒绝，code `ASTER-MODEL-STREAM-MALFORMED` | ✅ |
| 故障按次消费 | `/__mock/state` 队列 `faults=[]` | ✅ |
| 第二回合同 server | `gateway.done`、`finishReason: 'stop'` | ✅ |
| `slow_first_byte delayMs=500` + `AbortSignal.timeout(200)` | 约 200ms 抛 `ASTER-MODEL-TIMEOUT`、`retryableHint=true`；总耗时 <500ms；`open()` 未在 200ms 内返回首字节 | ✅ |
| 不传 `delayMs` | `/__mock/state.lastDelayMs = 30000`，与 `timing.json.slowFirstByteMs` 一致 | ✅ |
| deepseek 服务打 `model.private` / private 服务打 `model.deepseek` | 400，队列空 | ✅ |
| 未知故障类型 | 400，队列空 | ✅ |
| 身份 API 注流式故障（`malformed_chunk`/`slow_first_byte`） | 400 `MOCK-CONTROL-FAULT-NOT-APPLICABLE`，队列空 | ✅ |
| 被拒后业务请求 | 模型流正常 `stop`；身份二维码 200 | ✅ |

---

## 3. BI-3：证据包真实性与 `acceptance=null`

- `node scripts/gates/evidence-verify.mjs reports/M3-MDL/20261103T051500Z-af6fcb0/report.json` → **exit 0**，`acceptance=null` 仅告警（预验收提交允许）。
- 自算哈希：`hashes.json` 17 项全部匹配，0 缺失 / 0 不符；盘上 19 文件，未纳入哈希的仅 `report.json` 与 `logs/_meta.tsv`（自引用/索引文件，合理）。
- `claim.json`、`report.json`、`report.md`、`logs/`、AMD-01…06 均存在；`report.json` 的 headSha 为 `af6fcb0`，其后 3 个提交仅新增证据文件，代码未变。
- **报告完整性缺陷**：`report.md` 与 `report.json` 的“门禁”表只有 6 项（doctor/no-skip/secrets/ipc-ledger/coverage-core/evidence-verify），**漏掉 `gate:scope` 与 `gate:tests-lock`**；其中 tests-lock 实为红。属于披露不完整（P2）。

证据：`logs/hashes-recalc.txt`、`logs/evidence-verify.txt`。

---

## 4. BI-4：非 `sk-` 20 位密钥三出口

自建反例：`cases/bi4-secrets.test.ts`（5 条，全过）。密钥 `Zx9Qw8Er7Ty6Ui5Op4As`（20 位、非 `sk-`、字母+数字）。

| 出口 | 结果 |
|---|---|
| `GatewayError.message` | 0 明文，替换为 `[REDACTED]` |
| `JSON.stringify(error)` | 0 明文 |
| 脱敏日志 `message` / `fields` | 0 明文；`requestId` 保留 |
| 诊断包整体 `JSON.stringify(bundle)` | 0 明文；`requestId` 保留 |
| uuid / 路径 / 域名 | 不被误伤 |

**边界（P3，非原始缺陷复现）**：脱敏依赖“≥20 且字母+数字混合”。纯字母 20 位（`abcdefghijklmnopqrst`）实测仍明文（`cases` 外的边界探针，已删除）。原始 BI-4 复现值（混合型）已修复；若要求任何字符构成的 20 位串都 0 明文，需扩大启发式并评估路径误伤。

---

## 5. BI-5：身份测试配置收敛

| 检查 | 实测 | 判定 |
|---|---|---|
| `services/identity/vitest.config.ts` | 已删除 | ✅ |
| 根 `vitest.config.ts` include | 含 `services/**/src/**/*.ts`、`services/**/*.test.ts` | ✅ |
| 阈值套数 | 仅根 `vitest.config.ts` 一处 thresholds；无第二套 | ✅ |
| 身份 28 用例 | 已进入根 250 用例（`services/identity` 4 文件 / 28 用例） | ✅ |
| **`pnpm -C services/identity test`** | **exit 1**：`Could not resolve .../services/identity/vitest.config.ts` | ❌ 回归 |

`services/identity/package.json` 仍写着 `"test": "vitest run --config vitest.config.ts"`，配置删除后脚本悬空。属 BI-5 删除动作未收尾（实现方修，P2）。

---

## 6. BI-6：模型 mock 五件套与 HTTP 层用例

- `fixtures/mock/model.deepseek-v1/`、`model.private-v1/` 均含 `manifest.json`、`timing.json`、`cassette.jsonl`、`faults/`、`schema/` 五件套。
- `--reporter=verbose` 实跑 `packages/model-provider/test/live-mock.test.ts`：
  - C-MDL-04 429 两次后恢复（520ms）✓
  - C-MDL-05 slow_first_byte 首字节超时映射 ✓
  - C-MDL-06 断流不发 `[DONE]`、partial 与增量一致（470ms）✓
  - 畸形分片不污染后续回合 ✓、控制面拒绝越界 target ✓
- 自建 `cases/bi2-faults.test.ts` 同样走真实 socket，证明不是只测适配器纯函数。

---

## 7. 门禁自算（含退出码）

| 门禁 | 命令 | 退出码 | 备注 |
|---|---|---|---|
| tsc node | `./node_modules/.bin/tsc -p tsconfig.node.json` | 0 | — |
| tsc renderer | `./node_modules/.bin/tsc -p tsconfig.renderer.json` | 0 | — |
| tsc identity | `./node_modules/.bin/tsc -p services/identity/tsconfig.json` | 0 | 含 `test/**` |
| eslint | `./node_modules/.bin/eslint .` | 0 | — |
| prettier | `./node_modules/.bin/prettier --check .` | 0 | — |
| vitest | `./node_modules/.bin/vitest run --coverage` | 0 | 36 / 250 |
| coverage-core | `node scripts/gates/coverage-core.mjs` | 0 | 5 核心文件 100/100 |
| doctor | `node scripts/gates/doctor.mjs` | 0 | 版本匹配 |
| ipc-ledger | `node scripts/gates/ipc-ledger.mjs` | 0 | 差集 0 |
| no-skip | `node scripts/gates/no-skip.mjs` | 0 | 234 文件命中 0 |
| secrets | `node scripts/gates/secrets.mjs` | 0 | 245 文件命中 0 |
| scope | `node scripts/gates/scope.mjs --claim reports/M3-MDL/20261103T051500Z-af6fcb0/claim.json --diff origin/main...HEAD` | 0 | 140/140，越界 0 |
| tests-lock | `node scripts/gates/tests-lock.mjs --verify` | **1** | drift 64 |
| evidence-verify | `node scripts/gates/evidence-verify.mjs <report.json>` | 0 | — |
| identity 包脚本 | `pnpm -C services/identity test` | **1** | 悬空 config |

`tests-lock` drift 64 拆分：8 条 M0 历史基线 + 56 条 M3（model-gateway 5、model-provider 7、settings 4、identity-client 4、services/identity 4、fixtures/其它 32）。实现方不得自签；需验收方重签后转绿。

覆盖率分母 61 文件，M3 各包与 `services/identity/src` 均在分母内，无 exclude 排除；行 93.18 / 分支 81.17。

---

## 8. 越界

- `git diff origin/main...HEAD`：140 文件，`scope` 门禁 140/140 全在 claim 内，越界 0。
- `packages/contracts`、`apps/desktop/src/preload`：**无改动**。
- 根配置仅改 `vitest.config.ts`（BI-5 要求把身份测试收进根配置，属必要且经本轮验收口径授权）；其余改动均在 M3 自有模块与本服务目录。
- 合并注意：与 PR #8 合入时 `vitest.config.ts` 会冲突；必须取**并集**，保留 `services/**/src/**/*.ts`、`services/**/*.test.ts` 与 INT 的 `checkpoint` glob，否则身份源码会漏出分母。

**额外发现（P2，实现方修）**：`pnpm-lock.yaml` 缺少 `packages/model-provider`、`packages/settings`、`packages/identity-client`、`services/identity` 四个 importer。实测 `pnpm install --frozen-lockfile` exit 0 但**会写脏锁文件**（+8 行）；CI 若校验工作区干净会失败。`pnpm install --lockfile-only` 补齐即可。

---

## 9. 阻塞项

### 实现方修

1. **BI-5 收尾**（P2，阻断 BI-5 闭环）：修正 `services/identity/package.json` 的 `test` 脚本指向已删除的 `vitest.config.ts`。复现：`pnpm -C services/identity test` → exit 1。建议改为根配置执行（如 `pnpm -w vitest run --config vitest.config.ts services/identity`），验证 exit 0。
2. **锁文件 importer 补齐**（P2）：`pnpm install --lockfile-only`，确保 `--frozen-lockfile` 后 `git status` 干净。
3. **证据报告补全**（P2）：`report.json` / `report.md` 增列 `gate:scope` 与 `gate:tests-lock` 的真实退出码，不得只列绿项。
4. （P3，可选）`mock-server.ts` 的 `state()` 返回对象缺 `lastDelayMs`（类型声明有、实现无）；`packages/*/test/**` 不在任何 tsc 工程内，测试代码未类型检查——建议把包测试纳入 node 工程或单列 `tsconfig.test.json`。

### 集成方修

1. 合并 PR #8 时 `vitest.config.ts` 取并集（见 §8），并复核合并后根覆盖率仍 ≥90/75。
2. 确认 M3 未改 contracts/preload（已确认 0 改动）；如后续需要 `auth.*`/`diagnostics.export` 通道，另行走契约流程，不能塞进本 PR。

### 验收方动作

1. 合并前在独立分支重签 `tests.lock.json`（drift 64：8 M0 历史 + 56 M3），ticket 建议 `M3-MDL/2026-11-03-m3-r2`；重签后 `tests-lock --verify` 必须 exit 0，并复跑 `pnpm g0`。
2. 重签与实现方三处小修完成后再复验一次，即可转 GREEN。

---

## 10. 结论

**PENDING-FIX。**

- BI-1～BI-6 的**行为面**全部通过自建反例：5xx 全段、429/Retry-After、4xx/408、畸形分片按次消费、首字节 200ms 超时、控制面四类越界拒绝、证据哈希、三出口脱敏、单阈值与身份入根分母、五件套与 HTTP 层用例。
- 未通过的是工程收尾：身份包测试脚本悬空（BI-5 回归）、锁文件 4 个 importer 缺失、证据报告漏报两项门禁、`tests-lock` 红（待验收方重签）。
- 上述三项实现方小修 + 验收方重签完成前，不应合并；完成后无需再改运行时逻辑。
