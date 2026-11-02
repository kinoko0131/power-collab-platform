# M3-MDL 证据报告 · PENDING-FIX 修复轮

| 项目 | 值 |
| --- | --- |
| 任务 | M3-MDL（模型网关 / 能力降级 / 设置与密钥 / 钉钉登录骨架 / UI 骨架） |
| 轮次 | 验收 PENDING-FIX 修复（r1：`docs/acceptance/M3-MDL/2026-11-03-m3/verdict.md`；r2：`.../2026-11-03-m3-r2/verdict.md`） |
| runId | `20261103T051500Z-af6fcb0` |
| 分支 | `feat/m3-gateway-identity`（worktree `/tmp/m3-gateway`，基于 `origin/main` = `fd61e12`；**未新开分支**） |
| 修复范围 | r1：BI-1…BI-6 + 覆盖率入根门禁分母；r2：BI-5 包脚本回归、证据补报 `gate:scope`/`gate:tests-lock` |
| 状态 | **待验收（PENDING-ACCEPTANCE）**；实现方不自签 GREEN |
| 环境 | macOS arm64、Node v22.23.2、pnpm 9.12.3、Electron 35.7.5、Vitest 2.1.9 |

> 本报告只陈述真实执行的命令、退出码与实测数值；未联网、未使用真实凭证。
> 契约缺口登记在 [contract-requests.md](./contract-requests.md)，不在代码中绕过。

## 1. 结论先行：六项必改逐条闭环

| BI | 结论 | 关键证据（文件:行 / 用例） |
| --- | --- | --- |
| BI-1 | **已修**：`classifyHttpStatus` 覆盖 5xx 全段（500–599）→ `ASTER-MODEL-SERVER` / `server` / 可重试；429 仍 `rate_limit` 且读取 `Retry-After`；其余 4xx 不可重试 | [errors.ts:133](../../../packages/model-provider/src/errors.ts#L133)；[deepseek.test.ts:196-233](../../../packages/model-provider/test/deepseek.test.ts#L196-L233)；[live-mock.test.ts:80](../../../packages/model-provider/test/live-mock.test.ts#L80) |
| BI-2 | **已修**：`malformed_chunk` 由 live mock 消费并产生明确错误事件（不污染后续回合）；`slow_first_byte` 按 `timing.json` 注入；控制面 `target` 非白名单 400 拒绝且不入队 | [live-mock.test.ts:131](../../../packages/model-provider/test/live-mock.test.ts#L131)、[:141](../../../packages/model-provider/test/live-mock.test.ts#L141)、[:156](../../../packages/model-provider/test/live-mock.test.ts#L156)；[extra.test.ts:173](../../../services/identity/test/extra.test.ts#L173)；[mock-service.ts](../../../services/identity/src/mock-service.ts)、[faults.ts](../../../services/identity/src/faults.ts) |
| BI-3 | **已补**：`report.json`（17 个顶层字段 + gates/cases/coverage/artifacts/hashes/amendments）+ `hashes.json` 自哈希；`evidence-verify` 退出 **0**；r2 补报 `gate:scope`（0）与 `gate:tests-lock`（**1，红**，待验收方重签） | 本目录 `report.json`、`hashes.json`；§3 第 16 行与 §3.1 |
| BI-4 | **已修**：`redactText/redactDeep` 在日志写入、诊断包生成、异常序列化三个出口强制脱敏；覆盖 `sk-`、`Bearer`、`api_key=`、URL query、长随机串启发式 | [redaction.ts:14-74](../../../apps/desktop/src/main/services/model-gateway/redaction.ts#L14-L74)、[gateway.ts:87](../../../apps/desktop/src/main/services/model-gateway/gateway.ts#L87)、[diagnostics.ts:54](../../../apps/desktop/src/main/services/model-gateway/diagnostics.ts#L54)、[errors.ts](../../../apps/desktop/src/main/services/model-gateway/errors.ts)；[redaction.test.ts:71](../../../apps/desktop/src/main/services/model-gateway/redaction.test.ts#L71) |
| BI-5 | **已修 + r2 收尾**：删除 `services/identity/vitest.config.ts`，身份服务用例由根配置 `include: 'services/**/*.test.ts'` 收集，阈值只有根一套；包脚本改指根配置并限定 `services/identity` | [vitest.config.ts:31](../../../vitest.config.ts#L31)、[:40](../../../vitest.config.ts#L40)；[package.json](../../../services/identity/package.json#L12-L15)；§2.7 |
| BI-6 | **已补**：`fixtures/mock/model.deepseek-v1/**`、`fixtures/mock/model.private-v1/**` 五件套（manifest/schema/timing/cassette/faults）；HTTP 层用例 C-MDL-04/05/06 走真实 HTTP/SSE | [model.deepseek-v1](../../../fixtures/mock/model.deepseek-v1)、[model.private-v1](../../../fixtures/mock/model.private-v1)、[live-mock.test.ts](../../../packages/model-provider/test/live-mock.test.ts) |

## 2. 反例与正例（逐项可复核）

### 2.1 5xx 全段映射表（BI-1）

`classifyHttpStatus(status)` 的实测断言（`packages/model-provider/test/deepseek.test.ts` 参数化表）：

| HTTP 状态 | 期望错误码 | errorClass | 可重试 | 说明 |
| --- | --- | --- | --- | --- |
| 400 | `ASTER-MODEL-BAD-REQUEST` | bad_request | 否 | 4xx 其余仍不可重试 |
| 401 | `ASTER-MODEL-AUTH` | auth | 否 | |
| 402 | `ASTER-MODEL-QUOTA` | quota | 否 | |
| 404 / 410 / 418 / 451 | 对应 4xx 分类 | bad_request 等 | **否** | 显式反例：非 429 的 4xx 一律不可重试 |
| **429** | `ASTER-MODEL-RATE-LIMIT` | rate_limit | **是** | 且 `headers['retry-after'] = 2` → `retryAfterMs = 2000` |
| 500 / 503 | `ASTER-MODEL-SERVER` | server | 是 | |
| **505** | `ASTER-MODEL-SERVER` | server | **是** | 修复前被判 bad_request |
| **520** | `ASTER-MODEL-SERVER` | server | **是** | CDN/WAF 非标准 5xx |
| **522** | `ASTER-MODEL-SERVER` | server | **是** | |
| **524** | `ASTER-MODEL-SERVER` | server | **是** | |
| **599** | `ASTER-MODEL-SERVER` | server | **是** | 上界闭区间 |
| 408 | `ASTER-MODEL-TIMEOUT` | timeout | 是 | 非 5xx 但可重试（既有行为保持） |

覆盖写法：`$spec/14 §7.5` 要求"5xx 视为上游服务端故障、可重试"，实现改为单条闭区间判断：

```ts
} else if (status >= 500 && status <= 599) code = 'ASTER-MODEL-SERVER';
```

### 2.2 畸形分片事件（BI-2）

注入 `malformed_chunk`（`fixtures/mock/model.deepseek-v1/faults/malformed-chunk.json`，`afterFrames: 1`）后：

| 阶段 | 观测 |
| --- | --- |
| 第 1 回合 | 第 1 帧正常，随后写入非法 JSON 分片；`parseStream` 抛 `ASTER-MODEL-STREAM-MALFORMED`，被 `collect()` 显式 reject —— **不是静默丢弃** |
| 故障消费 | live mock 的故障队列按次消费（`consume()`），第 1 回合用掉即出队，`/__mock/state` 可查剩余数量 |
| 第 2 回合 | 同一 server、同一 endpoint 再次请求 → 正常收敛到 `gateway.done` / `finishReason: 'stop'`，**未被前一回合污染** |

对应用例：`live-mock.test.ts:131`（`rejects.toMatchObject({ code: 'ASTER-MODEL-STREAM-MALFORMED' })` + 第二回合断言 `finishReason: 'stop'`）。

错误事件口径：畸形分片不产生 `gateway.text_delta`，`onDiagnostic` 记录诊断码，错误对象向上层抛出，由网关映射为带 `code` 的 `GatewayError`。

### 2.3 `slow_first_byte` 时序（BI-2）

`slow_first_byte` 是 `spec/30` 故障闭集第 8 类，模型侧此前完全缺失。现按 `timing.json` 注入：

| 场景 | 注入参数 | 客户端约束 | 观测结果 |
| --- | --- | --- | --- |
| 显式延迟 | `{ delayMs: 500 }` | `AbortSignal.timeout(200)` | 200ms 内无首字节 → `ASTER-MODEL-TIMEOUT`（`retryableHint=true`），且实际耗时 < 500ms（证明是超时中止，不是等服务端） |
| 缺省延迟 | 不传 `delayMs` | `AbortSignal.timeout(100)` | `/__mock/state` 回读 `lastDelayMs = 30000`，取自 `fixtures/mock/model.deepseek-v1/timing.json` 的 `slowFirstByteMs` —— **无代码硬编码** |

对应用例：`live-mock.test.ts:101`（C-MDL-05）、`live-mock.test.ts:141`。

### 2.4 模型侧其它 HTTP 用例（BI-6 落地为真实 HTTP/SSE）

| 用例 | 剧本 | 断言 |
| --- | --- | --- |
| C-MDL-04 | `rate_limit` 连续 2 次后恢复，`Retry-After: 2` | 前两次 `classifyError` → `ASTER-MODEL-RATE-LIMIT` / `retryableHint=true` / `retryAfterMs=2000`；第 3 次完整流 |
| C-MDL-06 | `disconnect`，`afterFrames: 2` | 仅 2 个 `text_delta`；末事件 `gateway.done` 的 `finishReason='length'`；诊断含 `MODEL-DONE-MISSING`；`state.receivedDeltas=2`；**不发 `[DONE]`** |
| 私有端点 | `model.private-v1`（`usageInStream=false`） | `data: [DONE]` 正常终止，**无 usage 事件**，能力声明生效 |
| cassette 一致性 | 两个 profile | `requestHash` 由真实 `buildRequest` 计算，与 `cassette.jsonl` 中记录逐一相等 |

### 2.5 控制面 `target` 拒绝（BI-2）

| 请求体 | 期望 | 实测 |
| --- | --- | --- |
| `{target:'idp.dingtalk', type:'rate_limit'}` | 200，入队 | 通过 |
| `{target:'model.deepseek', type:'rate_limit'}`（身份服务） | **400** `MOCK-CONTROL-TARGET` | 通过；`state().faults` 长度 0 |
| `{target:'model.private', ...}`（DeepSeek 服务） | **400** `MOCK-CONTROL-TARGET` | 通过 |
| `{target:'idp.dingtalk', type:'malformed_chunk'}` | **400** `MOCK-CONTROL-FAULT-NOT-APPLICABLE` | 流式故障不适用于无 SSE 的身份 API，显式拒绝而不是静默入队 |
| `{target:'idp.dingtalk', type:'not-a-fault'}` | **400** `MOCK-CONTROL-FAULT` | 非闭集类型拒绝 |
| 被拒绝后紧接业务请求 | 正常 | `POST /auth/dingtalk/exchange`（缺参）→ 400 `AUTH-2001`，证明未污染 |

闭集定义集中在 `services/identity/src/faults.ts`（`FAULT_TYPES` 8 类 + `STREAM_ONLY_FAULTS`），模型侧 `packages/model-provider/test/mock-server.ts` 复用同一集合。

### 2.6 非 `sk-` 前缀密钥脱敏（BI-4）

| 出口 | 反例输入 | 断言 |
| --- | --- | --- |
| 异常序列化 | 上游 401 回显 `Zx9Qw8Er7Ty6Ui5Op4As3Df2`（20 位无前缀随机串） | `GatewayError.message` 不含明文，含 `[REDACTED]`（`deepseek.test.ts`「上游回显无前缀密钥时错误消息必须脱敏」） |
| 日志写入 | `message` 与 `fields` 中注入 `sk-`、`Bearer`、`api_key=`、URL query、长随机串 | 注入 logger 收到的全部文本已脱敏（`redaction.test.ts:37`） |
| 诊断包 | 诊断包体含 `SECRET` 与 `OPAQUE` | `JSON.stringify(bundle)` 不含两者，`countPlaintextSecrets === 0`（`diagnostics.test.ts:60`） |
| 误伤保护 | uuid、文件路径、域名 | 保持不变（`redaction.test.ts:29`） |

实现要点（[redaction.ts](../../../apps/desktop/src/main/services/model-gateway/redaction.ts)）：
`redactText` 处理 URL query → `Bearer` → `api_key/authorization/access_token` 键值 → `sk-` → 长随机串启发式（≥20 字符、字母+数字混合、排除 uuid/路径/域名）；`redactDeep` 递归结构做字符串级脱敏；`createRedactingLogger` 包装 `GatewayLoggerPort`。

### 2.7 身份服务用根配置跑通（BI-5）

| 检查 | 结果 |
| --- | --- |
| `services/identity/vitest.config.ts` | 已删除（`git ls-files` 无此路径） |
| 根配置收集 | `vitest run` 收集到 `services/identity/test/{scenarios,extra,profile,http}.test.ts` |
| 阈值来源 | 仅 [vitest.config.ts](../../../vitest.config.ts) 的 `lines ≥90 / branches ≥75`，无第二套 |
| 覆盖率分母 | 根 `coverage.include` 含 `services/**/src/**/*.ts`（实测 lines 90.72 / branches 82.97，计入全项目分母） |
| 包脚本（r2 回归修复） | [package.json](../../../services/identity/package.json#L12-L15)：`cd ../.. && vitest run --config vitest.config.ts services/identity` |
| `pnpm -C services/identity test` | **exit 0**，4 文件 / 28 用例（修复前 exit 1：`Could not resolve .../services/identity/vitest.config.ts`） |

## 3. 全量验证（真实退出码，日志同目录 `logs/`）

| # | 门禁 | 命令 | 退出码 |
| --- | --- | --- | --- |
| 1 | tsc（主进程） | `./node_modules/.bin/tsc -p tsconfig.node.json --noEmit` | **0** |
| 2 | tsc（渲染进程） | `./node_modules/.bin/tsc -p tsconfig.renderer.json --noEmit` | **0** |
| 3 | ESLint | `./node_modules/.bin/eslint .` | **0** |
| 4 | Prettier（分支改动） | `git diff --name-only origin/main..HEAD \| xargs prettier --check` | **0** |
| 5 | Vitest（根配置） | `./node_modules/.bin/vitest run` | **0**（**36 文件 / 250 用例全过**） |
| 6 | 覆盖率 | `./node_modules/.bin/vitest run --coverage` | **0** |
| 7 | tsc（身份服务） | `./node_modules/.bin/tsc -p services/identity/tsconfig.json --noEmit` | **0** |
| 8 | `gate:doctor` | `node scripts/gates/doctor.mjs` | **0** |
| 9 | `gate:no-skip` | `node scripts/gates/no-skip.mjs` | **0**（扫描 234 文件，命中 0） |
| 10 | `gate:secrets` | `node scripts/gates/secrets.mjs` | **0**（扫描 245 文件，命中 0） |
| 11 | `gate:ipc-ledger` | `node scripts/gates/ipc-ledger.mjs` | **0**（差集 0） |
| 12 | `gate:coverage-core` | `node scripts/gates/coverage-core.mjs` | **0**（核心 5 文件全部达标） |
| 13 | `gate:scope` | `node scripts/gates/scope.mjs --claim reports/M3-MDL/20261103T051500Z-af6fcb0/claim.json --diff origin/main...HEAD` | **0**（**140/140 在 claim 内，越界 0**） |
| 14 | `gate:tests-lock` | `node scripts/gates/tests-lock.mjs --verify` | **1（红）**：`locked=23 checked=87 drift=64`；**未自签，待验收方重签**（见 §3.1） |
| 15 | 身份包脚本 | `pnpm -C services/identity test` | **0**（4 文件 / 28 用例） |
| 16 | `evidence-verify` | `node scripts/gates/evidence-verify.mjs reports/M3-MDL/20261103T051500Z-af6fcb0/report.json` | **0** |

### 3.1 `gate:tests-lock` 红项（如实披露，不自签）

| 项目 | 实测 |
| --- | --- |
| 命令 | `node scripts/gates/tests-lock.mjs --verify` |
| 退出码 | **1** |
| 计数 | `locked=23` / `checked=87` / **`drift=64`** |
| drift 拆分 | **8 条 M0 历史**（`docs/acceptance/M0-scaffold/**/cases/*.test.ts`，M2 遗留基线）+ **56 条 M3**（model-provider 7、model-gateway 5、settings 4、identity-client 4、services/identity 4、fixtures 等 32） |
| 实现方处置 | **未修改、未重签 `tests.lock.json`**（M2 曾因自签被判 AI-01 复发）；本轮只如实报告 drift，重签由验收方在独立分支执行（M3-MDL/2026-11-03-m3-r2） |
| 状态 | **待验收方重签**；重签后该门禁转绿，本轮不声称其通过 |

原始日志：[logs/14-gate-tests-lock.txt](./logs/14-gate-tests-lock.txt)、[logs/13-gate-scope.txt](./logs/13-gate-scope.txt)、[logs/15-identity-pkg-test.txt](./logs/15-identity-pkg-test.txt)。

## 4. 覆盖率（根配置，分母含 M3）

| 指标 | covered / total | 百分比 | 门槛 | 判定 |
| --- | --- | --- | --- | --- |
| 行 | 4077 / 4375 | **93.18%** | ≥90 | 达标 |
| 分支 | 1082 / 1333 | **81.17%** | ≥75 | 达标 |
| 函数 | 282 / 298 | **94.63%** | — | — |

分母范围（[vitest.config.ts](../../../vitest.config.ts#L38-L52) `coverage.include`）：`packages/contracts/src`、`packages/agent-runtime/src`、`packages/model-provider/src`、`packages/settings/src`、`packages/identity-client/src`、`apps/desktop/src/main/services/**`、`services/**/src/**`、既有安全核心文件。
M3 各包**均通过 include 计入**，未使用 `exclude` 排除任何 M3 目录（仅沿用 `**/index.ts`、`**/*.test.ts` 两条既有规则）。

分包实测（节选）：

| 包 / 目录 | 行 | 分支 |
| --- | --- | --- |
| `packages/model-provider/src` | 93.18（全项目） | 81.17（全项目） |
| `packages/settings/src` | 95.73 | 83.33 |
| `services/identity/src` | 90.72 | 82.97 |

## 5. 提交粒度与所有权

- 修复轮提交按 ≤400 行 / ≤10 文件切分：`fix(model)`（BI-1/BI-4）、`test(config)`（BI-5）、`feat(fixtures)` ×2、`feat(fixtures)` 故障剧本 ×2、`feat(model-provider)` ×2、`test(model-provider)`（BI-6 用例）、`fix(identity-service)`（BI-2 控制面），逐笔 `git show --numstat` 均在限额内。
- 仅写入授权路径：`packages/model-provider/**`、`packages/settings/**`、`packages/identity-client/**`、`services/identity/**`、`apps/desktop/src/main/services/{model-gateway,settings}/**`、`fixtures/mock/**`、`reports/M3-MDL/**`、`vitest.config.ts`（本轮为满足 BI-5 的根配置接线）。
- 未修改：`apps/desktop/src/preload/**`、`packages/contracts/**`、`apps/desktop/src/workers/agent/**`、`packages/agent-runtime/**`、`test/**`。
- 未使用 `--no-verify` / force push / `git add -A`。

## 6. 已知限制（如实列出）

| # | 限制 | 影响 | 处理 |
| --- | --- | --- | --- |
| L-01 | 渲染层 UI 未落地（`preload/**`、`packages/contracts/**` 禁改，无 IPC 通道） | 登录页/设置页只有视图模型 + 静态预览 | 预览见 [ui-preview.html](./ui-preview.html)；接线需求 CR-01 |
| L-02 | `usage_records` 只有仓储端口与内存实现，未落 SQLite | 计量正确性可验证，重启后不保留 | CR-02 |
| L-03 | 无真实联网验证（按任务要求只用 cassette / live mock） | 真实上游字段漂移靠 `probe` 与诊断计数兜底 | 接受；录制模式待 M4 |
| L-04 | 二维码过期时间冲突：`spec/27 §3.2` 与 `spec/31` 为 180s，`PBC-ACC-01` 为 60s | 实现只从 `timing.json` 读取（当前 180） | CR-06 请求裁决 |
| L-05 | fixture 路径：任务书写 `fixtures/mock/dingtalk-v1/**`，`spec/31 D-EXT-03` 写 `fixtures/mock/idp.dingtalk/dingtalk-v1` | 按 spec 落地 | CR-05 请求统一 |

> 前轮的 L-06（`services/**` 未被根配置覆盖）与 L-07（分支覆盖率偏低）已分别由 BI-5 修复与 §4 实测关闭。

## 7. 姿态

本报告为**待验收**材料：实现方完成自测与证据采集，验收结论由验收方给出；本包不包含任何自签 GREEN 标记。
