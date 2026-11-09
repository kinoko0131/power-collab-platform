# M3-MDL 模块验收报告（2026-11-03）

- 验收对象：PR #6，分支 `feat/m3-gateway-identity`
- 基线：`origin/main` = `fd61e12`（与 M1 同一基线，`main` 未漂移）
- 被验 HEAD：`35535e4`（40 提交：38 代码 + 1 证据 + 1 证据校正）
- 隔离工作树：`/tmp/m3-accept`（`git worktree add --detach origin/feat/m3-gateway-identity`），全程未触碰实现方工作树
- 验收代理：独立复核，不采信 `report.md` 结论；命令行均自行复跑
- 结论：**PENDING-FIX**（详见第 11 节）

> 说明：本报告只以 `feat/m3-gateway-identity` 自身内容为准，未参考同时在飞的其他分支。
> 验收方的一切临时文件位于 `/tmp/m3-accept/.accept-m3/`，未提交、未推送、未合并。

---

## 0. 事实基线（我自己跑的）

| 项 | 命令 | 退出码 | 实测结果 | 与实现方声明 |
|---|---|---|---|---|
| 类型检查（主进程） | `tsc -p tsconfig.node.json` | **0** | 无诊断 | 一致 |
| 类型检查（渲染进程） | `tsc -p tsconfig.renderer.json` | **0** | 无诊断 | 一致 |
| 身份服务类型检查 | `tsc -p services/identity/tsconfig.json --noEmit` | **0** | 无诊断 | 一致 |
| 静态检查 | `eslint .`（排除验收方 `.accept-m3/`） | **0** | 无告警 | 一致 |
| 格式检查 | `prettier --check` 仅限本分支 94 个改动文件 | **0** | 全部合规 | 一致（注：仓库全量 `prettier --check .` 会因 M0 历史文档失败，与本分支无关） |
| 主测试集 | `vitest run --config vitest.config.ts` | **0** | **30 文件 / 207 用例** | 一致 |
| 身份服务测试集 | `vitest run --config services/identity/vitest.config.ts` | **0** | **4 文件 / 28 用例** | 一致 |
| 门禁 `gate:doctor` | `node scripts/gates/doctor.mjs` | **0** | — | — |
| 门禁 `gate:no-skip` | `node scripts/gates/no-skip.mjs` | **0** | 无 skip | — |
| 门禁 `gate:secrets` | `node scripts/gates/secrets.mjs` | **0** | 仓库内无明文密钥命中 | — |
| 门禁 `gate:ipc-ledger` | `node scripts/gates/ipc-ledger.mjs` | **0** | 通道登记一致 | — |
| 门禁 `gate:tests-lock --verify` | `node scripts/gates/tests-lock.mjs --verify` | **1** | `locked=23 checked=63 drift=40`（32 属 M3 + 8 属 M0 历史） | ❌ |
| 门禁 `gate:coverage-core` | 完整 coverage 后执行 | **0** | 安全核心达标 | — |
| 证据校验 | `node scripts/gates/evidence-verify.mjs` | **2** | `artifacts=0 gates=0 cases=0`（缺 `report.json`） | ❌ |
| 范围门禁 | `node scripts/gates/scope.mjs` | **1** | 越界项仅为**验收方临时文件** `.accept-m3/**` 与本地安装产生的 `pnpm-lock.yaml`，不在分支内 | 无分支越界 |

证据日志：[logs/01-tsc-node.txt](logs/01-tsc-node.txt)、[02-tsc-renderer.txt](logs/02-tsc-renderer.txt)、[03b-eslint-branch.txt](logs/03b-eslint-branch.txt)、[04b-prettier-branch.txt](logs/04b-prettier-branch.txt)、[05-vitest-main.txt](logs/05-vitest-main.txt)、[06-vitest-identity.txt](logs/06-vitest-identity.txt)、[10-tsc-identity.txt](logs/10-tsc-identity.txt)、[gate-tests-lock.txt](logs/gate-tests-lock.txt)、[gate-evidence-verify.txt](logs/gate-evidence-verify.txt)、[gate-scope.txt](logs/gate-scope.txt)。

---

## 1. 覆盖率：同一分母吗？——**不是**

### 1.1 根门禁的真实口径

`vitest run --config vitest.config.ts --coverage`（即 `pnpm test:coverage` 前半段）→ **exit 0**，结果：

```
All files | 92.97 | 82.73 | 93.05 | 92.97
```

这正是 M1 的旧口径：`coverage.include` 仅含 `packages/contracts`、`packages/agent-runtime` 与少量 `apps/desktop` 安全核心文件（共 17 个文件）。**`packages/model-provider`、`packages/settings`、`packages/identity-client`、`apps/desktop/src/main/services/**`、`services/identity/**` 一个都不在分母内**，因此 M3 新增的 ~3.4k 行源码对根覆盖率贡献为 0。日志：[07-coverage-main.txt](logs/07-coverage-main.txt)。

### 1.2 实现方数字复算

按 `report.md` 给出的 ad-hoc 命令复算，结果**完全吻合**，说明数字本身没有造假：

| 范围 | 报告（行/分支/函数） | 我复算 | 判定 |
|---|---|---|---|
| `model-provider` + `settings` + `identity-client` + `main/services/**` | 93.23 / 79.49 / 94.79 | **93.23 / 79.49 / 94.79** | 一致 |
| `services/identity/src/**` | 90.49 / 82.95 / 92.85 | **90.49 / 82.95 / 92.85** | 一致 |

日志：[08-coverage-m3.txt](logs/08-coverage-m3.txt)、[09-coverage-identity.txt](logs/09-coverage-identity.txt)。

### 1.3 判定

- **未靠排除文件凑数**：ad-hoc 分母包含 `types.ts`（0%）、`cassette.ts`（87%）、`crypto.ts`（93%）等低覆盖文件，没有剔除；`index.ts` 的排除是根配置既有规则（`**/index.ts`），与 M1 口径相同。
- **但口径未进 CI**：`pnpm test:coverage` 依旧只统计旧文件，M3 的 93.23% 不会被任何门禁复验。属于**集成方修**（CR-03/CR-04），不是实现方造假。
- **`services/identity` 用私有 vitest 配置**：`services/identity/vitest.config.ts` 在模块内新建了测试配置，字面违反 spec/35 **SC-4「不得私建 vitest.config」**。CR-04 已登记根因，但「登记」不能替代「不自建」。归实现方流程问题（见 8.2）。
- **根 `tsconfig.node.json` 不包含 `services/**`**：`tsc` 只覆盖 `packages/*/src/**`，身份服务源码只有它自己的 `tsconfig.json` 在查。CR-04 只登记了 vitest，**未登记 tsc 缺口** → 缺口登记不完整（AG-7 打折）。

---

## 2. 流式归一化（cassette / 虚拟时钟，我自建用例）

用例：[cases/model-stream.test.ts](cases/model-stream.test.ts)（8 条，全绿）。用 `createDeepSeekAdapter` + `createTimedTransport` + `VirtualClock` 真实链路驱动，不走 mock 适配器。

| 验收点 | 结果 | 证据/说明 |
|---|---|---|
| `data: [DONE]` 终止 | **通过** | `[DONE]` 之后插入的 `textChunk('乙')` 未被产出，仅 `['甲']`，末事件 `gateway.done` |
| chunk 顺序 / 事件保序 | **通过** | reasoning → 一 → 二 → usage → done，五类事件顺序严格一致 |
| `finish_reason` 映射 | **通过** | `length` 原样；`weird_reason` → `stop` 且产生 `MODEL-FINISH-UNKNOWN` 诊断；`content_filter` 零增量 → 抛 `ASTER-MODEL-CONTENT-FILTER` |
| 缺 `[DONE]` 且无 finish | **通过** | 归 `length` + `MODEL-DONE-MISSING` 诊断，未静默按 `stop` |
| 首包延迟取自 `timing.json` | **通过（非硬编码）** | 同一用例把 `firstByteDelayMs` 由 40 → 1234 → 9 变化，`firstTokenAt` 同步为 1234 / 9；实现侧 `cassette-replay.test.ts` 也从 `test/fixtures/timing.json`（420ms/35ms）读值，源码无 `setTimeout` 写死 |
| usage 缺失不出用量事件 | **通过** | 流中没有 `gateway.usage`；网关用量记录 `source='estimated'`，没有用 0 冒充 `provider` |
| usage 存在时字段 | **通过** | `inputTokens=12 / outputTokens=3`，`source='provider'` |

结论：流式归一化面**达标**，没有发现「硬编码时序」或「缺 usage 时补 0」的问题。

---

## 3. 故障注入与 `classifyError`（spec/14 §7.5）

用例：[cases/faults.test.ts](cases/faults.test.ts)（9 条：8 绿 + 1 故意失败作为缺陷证据）。

### 3.1 状态码映射（逐条实测）

| 状态 | 期望（§7.5） | 实测 | 判定 |
|---|---|---|---|
| 400 / 422(无提示) | bad_request / 不可重试 | bad_request / false | ✅ |
| 401 / 403 | auth / 不可重试 | auth / false | ✅ |
| 402 | quota / 不可重试 | quota / false | ✅ |
| 408 | timeout / 可重试 | timeout / true | ✅ |
| 429 | rate_limit / 可重试 | rate_limit / true | ✅ |
| 422 + 上下文超限文案 | context_overflow / 不可重试 | context_overflow / false | ✅ |
| 500 / 502 / 503 / 504 | server / 可重试 | server / true | ✅ |
| **505 / 506 / 507 / 508 / 511 / 520 / 522 / 524 / 599** | **server / 可重试** | **bad_request / false** | ❌ **偏差** |

**这是必须修的实现缺陷**：`packages/model-provider/src/errors.ts` 的 `classifyHttpStatus` 只写了 `status >= 500 && status <= 504`，其后 `else if (status >= 400)` 把 505–599 一律吞成 `bad_request` 且 `retryableHint=false`。spec/14 §7.5 明确「`server`｜5xx｜是」，且 Cloudflare 的 520/522/524 在私有化兼容端点上是真实可能出现的。**把可重试判成不可重试**，违反用户本轮第 3 项的直接要求。最小修复 1 行：`else if (status >= 500)`，并补 505/520/599 三条回归用例。

### 3.2 传输异常映射
`TimeoutError` → timeout/可重试；`AbortError` → `ASTER-MODEL-CANCELLED`；`ECONNRESET` → network/可重试；错误消息中的 `sk-` 前缀密钥被脱敏 —— 均符合预期。

### 3.3 身份 mock 控制面七类故障（`POST /__mock/control/fault`）

| 故障类型 | 注入后观测 | 判定 |
|---|---|---|
| `timeout` | exchange → 502 / `AUTH-2002` | ✅ |
| `server_error` | exchange → 503 / `AUTH-2012` | ✅ |
| `rate_limit` | exchange → 429 / `AUTH-2009`，`retry-after: 2` | ✅ |
| `auth_fail` | exchange → 401 / `AUTH-2003` | ✅ |
| `disconnect` | 二维码轮询 → `status 0`（无字节） | ✅ |
| `usage_missing` | 组织增量同步 → 502 / `ORG-3001` | ✅ |
| **`malformed_chunk`** | **无任何路由消费**：exchange 仍返回 400 / `AUTH-2001`，故障仍留在队列；`faults.ts` 对该类型只会落到 `501 不支持`，但没有任何 SSE 消费方调用它 | ❌ **缺口** |

补充事实：
- `spec/30 §3.6` 的 `type` 闭集实为 **8 类**（多一个 `slow_first_byte`），实现只定义了 7 类（`services/identity/src/types.ts`）。
- 控制面载荷带 `target`（如 `model.deepseek`），但 `MockIdentityService` 未校验 `target`，按「下一个匹配类型」消费；多依赖并行注入时存在串扰风险（当前只有身份一个 mock，未暴露）。
- **模型侧根本没有 live mock/控制面**：仓库只有 `transport/cassette.ts`，无真实 HTTP 传输，`fixtures/mock/model.deepseek/**` 与 `fixtures/mock/model.private-openai/**`（spec/31 D-EXT-01/02 明确要求）**完全缺失**。因此 spec/30 §3.5 的「故障注入、限流/超时序列必须 live mock + 控制面」「禁止把 cassette 回放当作端到端证据」对模型侧无法满足，C-MDL-04/05/06 一条也无法在 HTTP 层执行。

---

## 4. 密钥泄漏与出口白名单

用例：[cases/egress-leak.test.ts](cases/egress-leak.test.ts)（15 条，全绿）。

### 4.1 白名单 fail-closed（必须 `transport.calls === 0`）

| 输入 | 结果 |
|---|---|
| 合法 `https://api.deepseek.com/v1` | 放行 |
| 白名单外 host `evil.example.com` | 拒绝 |
| 同前缀伪造 `api.deepseek.com.evil.com` | 拒绝 |
| 尾点变体 `api.deepseek.com.` | 拒绝 |
| userinfo 混淆 `api.deepseek.com@evil.com` | 拒绝（不得内嵌凭证） |
| 明文 `http://api.deepseek.com` | 拒绝 |
| `file:///etc/passwd` | 拒绝 |
| `endpointId` 直接是 URL | 拒绝（零出网） |
| `endpointId` 是 `//evil.example.com` | 拒绝 |
| 未注册 `dep.not-registered` | `ASTER-MODEL-ENDPOINT-UNKNOWN`，`transport.calls=0`，`usage=0` |
| 注册表内 `id` 是 URL | `ASTER-MODEL-EGRESS-DENIED`，`transport.calls=0` |
| 白名单外 host（经注册表） | `ASTER-MODEL-EGRESS-DENIED`，`transport.calls=0` |
| 端点 `enabled=false` | 拒绝，`transport.calls=0` |
| 回环 HTTP 未列入白名单 | 拒绝；显式列入 `127.0.0.1` 才放行 |
| 重定向到白名单外 / 协议降级 / `javascript:` | 均抛 `ASTER-MODEL-EGRESS-DENIED` |

结论：三道防线（禁 URL 标识、HTTPS/回环、host 精确白名单）在**网关层先于 `open()` 执行**，拒绝时确无出网调用。

### 4.2 明文扫描

| 扫描对象 | 结果 |
|---|---|
| `JSON.stringify(h.logs)`（真实适配器链路，上游把 `sk-` 密钥回显在异常消息/401 响应体） | **0 命中**，日志保留 `ASTER-MODEL-AUTH` 等诊断码 |
| 异常对象 `message` 与 `{...err}` 序列化 | **0 命中** |
| 诊断包 `JSON.stringify(bundle)` + `countPlaintextSecrets(bundle,[SECRET])` | **0** |
| 仓库级 `gate:secrets` | exit 0 |

### 4.3 非阻塞但必须记录的边界

- 脱敏是 **pattern-based**：`sanitizeErrorMessage` 只处理 URL 查询串、`Bearer`、`api_key=`、`sk-` 前缀四类。**非 `sk-` 前缀的自有密钥若被上游回显，会原样进入 `GatewayError.message`，再进日志**（我的用例已用 `PLAINSECRETabcdefg` 复现）。
- value-based 的 `redactSecrets` / `containsAnySecret` 已实现，但 **`redactSecrets` 在生产代码中 0 调用点**（仅测试引用），即「有能力、未接线」。spec/14 §3.1 对「消息不得包含密钥」是无条件要求，因此这仍是实现侧的安全缺陷（P1）。
- `assertRedirectAllowed` 同样只有测试引用；因模型侧没有真实 HTTP 传输，重定向防护当前是**死代码**（随真实 transport 接线一并生效）。

---

## 5. 身份（PKCE / refresh / 72h / 强制下线 / mock-real 切换）

用例：[cases/identity.test.ts](cases/identity.test.ts)（10 条，全绿）。

| 验收点 | 结果 | 说明 |
|---|---|---|
| PKCE 全流程 | **通过** | `codeChallenge = base64url(sha256(verifier))`，`state` 与 `redirectUri` 均回传校验 |
| 授权码单次 | **通过** | 重放 → 401 / `AUTH-2004` |
| state / verifier / redirectUri 错误 | **通过** | 均 401 / `AUTH-2003` |
| refresh 轮换 | **通过** | 旧 refreshToken 重放 → 401 / `AUTH-2008`，且**轮换后的新令牌同时失效**（家族吊销生效）；设备不匹配 → `AUTH-2008`；登出后同家族失效 |
| 72h 离线宽限 | **通过** | `+71h59m` → `OFFLINE_GRACE`；`+72h01m` → `OFFLINE_LOCKED/grace_expired`；**恰好 `+72h` 已锁定**（`withinGrace()` 用严格 `<`，边界保守） |
| 强制下线 | **通过** | `AUTH-2008`（及 `AUTH-2006` 组织移除，见 `FORCED_OUT_CODES`）→ `SIGNED_OUT/forced_logout`，secret 被 delete，audit 记 `auth.forced_logout` |
| mock→real 零改动切换 | **通过（结构证明）** | `services/identity/src/profile.ts` 全文无 `mode` 分支；`extra.test.ts` 只改 `manifest.mode='real'` 与 `credentialKeys`，同一 `MockIdentityService` 代码路径产出同构响应，`expiresIn` 取自 profile 的 `qrTtlSec` |

> 说明：这里的「real」仍是仿真 profile 注入（spec/30 §2.2 允许的唯一切换点），不是真实联网。符合 M3 任务约束。

---

## 6. 越界检查与 `contract-requests.md` 必要性

### 6.1 越界

| 禁改路径 | 是否被改 |
|---|---|
| `packages/contracts/**` | **未改** |
| `apps/desktop/src/preload/**` | **未改** |
| 根配置（`tsconfig*`、`vitest*.ts`、`turbo.json`、`eslint.config.js`、`package.json`、lockfile） | **未改** |
| `packages/agent-runtime/**`、`apps/desktop/src/workers/**`、`test/**` | **未改** |

改动 94 文件全部落在：`packages/model-provider/**`、`packages/settings/**`、`packages/identity-client/**`、`services/identity/**`、`apps/desktop/src/main/services/{model-gateway,settings}/**`、`fixtures/mock/idp.dingtalk/**`、`reports/M3-MDL/**`。

**观察（不计阻塞）**：`packages/settings/**`（9 个源文件）与 `packages/identity-client/**` 在 spec/35 中未被明列为 M3 写权路径，需集成方按 claim 核对归属；本次不判越界。

### 6.2 8 项 contract-requests 逐条核验

| 编号 | 是否属实 | 是否有能力自行解决 | 判定 |
|---|---|---|---|
| CR-01 preload/contracts 通道缺失 | 属实 | 无（禁改路径） | **必要** |
| CR-02 `usage_records` 无持久化 | 属实（`packages/storage` 属 storage 模块） | 无（跨 owner）；已先给端口，做法正确 | **必要** |
| CR-03 根 `paths`/desktop 依赖未含新包 | 属实（`tsconfig.node` 已含 `packages/*/src`，真正缺的是 paths/依赖与 `services/**`） | 无（根配置禁改） | **必要**，但应补登 `services/**` 的 tsc 缺口 |
| CR-04 根 vitest 不含 `services/**` | 属实 | 无（根配置禁改） | **必要**；但私建 `vitest.config` 违反 SC-4，属实现方流程问题 |
| CR-05 fixture 路径冲突 | spec/31 明确 `fixtures/mock/idp.dingtalk/dingtalk-v1`，按 spec 落地正确；任务书路径在仓库内无法取证 | 可实现（已按 spec 落地） | 属**文档对齐**，不构成阻塞 |
| CR-06 二维码时效 180s vs PBC 60s | 属实（`docs/p0-behavior-contract.md` PBC-ACC-01 写 60s，spec/27 §3.2 写 180s） | 无（需 spec 裁决） | **必要（spec 侧）** |
| CR-07 `mock:start` 脚本不存在 | 属实（根 `package.json` 无该 script）；已提供 `startMockIdentityServer()` 等价入口 | 无（`scripts/**` 禁改） | **必要** |
| CR-08 诊断导出 IPC/落盘未接 | 属实 | 无（preload/contracts 禁改） | **必要** |

结论：**7 项属实必要且实现方无法自行解决**；CR-05 是文档口径问题，可自行消化，不应计为「推给集成方」的缺口。没有「能自己解决却推给别人」的情况。

---

## 7. UI 预览与「未接 renderer」定性

- 预览页 [ui-preview.html](ui-preview.html)（自 `reports/M3-MDL/20261102T201359Z-701c639/` 原件归档）通过 `<link>` 直接引用 `packages/ui-kit/src/tokens/theme-light.css`；**19 个 `var(--pn-color-*)` 全部存在于该 token 文件，裸 hex/rgb 计数为 0**（脚本核验）。
- 未新增任何 `apps/desktop/src/renderer/**` 文件；登录页/设置页只有 `view-model.ts` + 静态预览，不可交互、无 IPC。
- **定性：集成待办，不是 M3 实现缺陷**。`preload/**` 与 `packages/contracts/**` 是禁改路径，且 renderer 页面所有权不在 M3；缺的是 CR-01/CR-08 的通道接线。但必须明确：**在 CR-01 落地前，登录/设置的 PBC 用户级验收不可达**。
- 附带事实：`packages/ui-kit` 仍无 `package.json`（M1 已记录），预览只靠相对路径引用 CSS，不能作为包被消费。

---

## 8. 阻塞项

### 8.1 实现方修（不修不可能 GREEN）

| 编号 | 现象 | 判据 | 最小修复 |
|---|---|---|---|
| **BI-1** | `classifyHttpStatus` 只把 500–504 判为 `server`，505–599（含 520/522/524）落为 `bad_request` 且不可重试 | spec/14 §7.5 `server｜5xx｜是` | `else if (status >= 500)`；补 505/520/599 回归用例（1 行改动） |
| **BI-2** | `malformed_chunk` 故障无消费方，注入后被静默忽略；`slow_first_byte` 未实现（spec/30 §3.6 闭集 8 类，实现 7 类）；控制面未校验 `target` | spec/30 §3.6 | 要么在对应路由/SSE 消费处实现并补用例，要么从支持清单移除并在已知限制中写明；补 `target` 校验 |
| **BI-3** | 证据包缺 `report.json`（和 `tests.lock`）→ `gate:evidence-verify` exit 2（`artifacts=0 gates=0 cases=0`） | spec/33 §4.5「`report.json` 唯一真相」 | 按 schema 产出 `report.json`，把 22 条命令的退出码/用例数/覆盖口径写入机器可读字段 |
| **BI-4** | 非 `sk-` 前缀密钥被上游回显时明文进入 `GatewayError.message` → 日志/诊断；`redactSecrets` 生产 0 调用点 | spec/14 §3.1「消息不得包含密钥」 | 在 `toGatewayError`/日志落盘前接 value-based `redactSecrets(message, [secret])`；补非 `sk-` 反例 |
| **BI-5** | `services/identity/vitest.config.ts` 私建测试配置 | spec/35 SC-4 | 删除私有配置，改由根 `vitest.config.ts` include `services/**`（共享变更申请 CR-04）；在此之前用 `--config` 临时执行需在 PR 说明豁免依据 |
| **BI-6** | 模型侧无 live mock/控制面，`fixtures/mock/model.{deepseek,private-openai}/**` 缺失；C-MDL-04/05/06 无法在 HTTP 层执行 | spec/31 D-EXT-01/02；spec/30 §3.5「禁止把 cassette 当端到端证据」 | 补齐模型夹具与 mock server（或在 PR 中由 spec owner 明示豁免 M3，并同步修订 AG/证据口径） |

> BI-6 的工作量最大，且可能涉及 spec 裁决；若判定 M3 不承诺 live mock，也必须把「模型侧故障注入未验证」写成明确的验收缺口，而不是用 cassette 结果替代。

### 8.2 集成方修（决定能否出 GREEN）

| 编号 | 项 | 依据 |
|---|---|---|
| **II-1** | 根 `vitest.config.ts`：`include` 增 `services/**`、`coverage.include` 增三个新包与 `main/services/**` | CR-03/CR-04；否则 93.23% 永不进入门禁 |
| **II-2** | 根 `tsconfig.node.json` 增 `services/identity/src/**`（并考虑把 CR-04 补登为 tsc 缺口） | 当前根 `pnpm typecheck` 不检查身份服务源码 |
| **II-3** | `tests.lock` 更新：本次 drift=40（**32 属 M3**、8 属 M0 历史） | spec/33 §6.2.3：实现方不得在同一 PR 改 src 与 tests.lock；需独立 PR（同 M1 的 I1） |
| **II-4** | 根 `paths` 与 `apps/desktop/package.json` 依赖：`@aster/model-provider`、`@aster/settings`、`@aster/identity-client`；`services/identity` 依赖/脚本 | CR-03、CR-07 |
| **II-5** | preload/contracts 通道：`settings.get/save`、`model.chat` 流、`auth.login.*`、`auth.session.get`、`diagnostics.export` | CR-01/CR-08；决定 renderer 可交互与 PBC 用户验收 |
| **II-6** | `usage_records` 持久化仓储（SQLite） | CR-02 |
| **II-7** | spec 裁决：二维码 180s vs 60s；C-MDL-05 期望 `ASTER-MODEL-NETWORK` 与 spec/14 §7.5 `timeout` 冲突；`target` 语义 | CR-06 + 3.3/BI-2 观察 |

---

## 9. 非阻塞观察

1. `ASTER-MODEL-STREAM-MALFORMED` 归 `server` 但 `retryableHint=false`：按「冲突取更保守」可接受，但不应被读写为「server 一律可重试」。
2. `parseRetryAfter` 同时支持秒数与 HTTP 日期，`retry-after` 头大小写均能读；实测 429 带 `retry-after: 2` 正确透出。
3. `spec/30` C-MDL-05 要求 `details.phase="first-byte"`，而 `GatewayError` 无 `details` 字段（spec/14 §3 也未定义）→ 需 spec 对齐。
4. 根 `tsconfig.node.json` 只覆盖 `packages/*/src`，`packages/*/test/**` 不在类型检查范围；本次 207 个用例的类型错误不会被 `tsc` 拦截（沿用 M0/M1 既有约定）。
5. 仓库全量 `prettier --check .` 因 M0 历史文档失败（AGENTS.md、`docs/acceptance/M0-*` 等），与本分支无关；本分支 94 个改动文件全部合规。
6. `packages/settings/src/types.ts` 覆盖率为 0（纯类型文件仍进分母），与 ad-hoc 口径一致，未做排除。
7. `packages/ui-kit` 仍无 `package.json`，预览页只能按相对路径引用 CSS。

---

## 10. spec/33 §4.3 AG-1–AG-9 逐项

| 判据 | 是否 | 依据 |
|---|---|---|
| AG-1 证据包完整且可复算 | **否** | 缺 `report.json`/`tests.lock`，`evidence-verify` exit 2 |
| AG-2 改动范围等于 claim | **是（限分支）** | 分支 94 文件全在授权路径；scope gate 的越界项仅为验收方临时文件 |
| AG-3 需求覆盖每条 TC 且 pass | **否（部分）** | 模型侧 C-MDL-04/05/06 无 HTTP 层证据；`malformed_chunk` 无用例 |
| AG-4 DoD 8 条全部成立 | **否** | 无 live mock/端到端证据；证据包不完整 |
| AG-5 独立性与防自欺 | **否** | tests.lock drift 32、私建 vitest 配置 |
| AG-6 数值门禁达标 | **有条件** | ad-hoc 口径达标且可复算，但未接入根门禁 |
| AG-7 缺口如实登记 | **否（部分）** | 8 项 CR 质量较高，但漏登 `services/**` 的 tsc 缺口与模型侧 mock 缺失 |
| AG-8 回滚可执行 | **否** | `report.md` 无回滚步骤 |
| AG-9 反例抽查 ≥3 条 | **是** | 验收方自建 42 条（4 文件），覆盖非法端点/协议降级/redirect/非 sk- 密钥/7 类故障/PKCE 重放/72h 边界 |

> 严格按 spec/33 §4.3，AG-1、AG-3、AG-4、AG-5、AG-7、AG-8 为「否」，已构成 **RED 硬条件**（硬项含 AG-1/AG-3/AG-4/AG-5）。按本轮只允许 `GREEN` / `PENDING-FIX` 的口径，落为 **PENDING-FIX**，但请知悉：不整改即不得合入 main。

---

## 11. 结论

**PENDING-FIX。**

- **通过的部分（可证明）**：流式归一化（`[DONE]`/顺序/`finish_reason`/timing 非硬编码/usage 缺失不补 0）、出口白名单 fail-closed（含 `transport.calls=0` 的 6 类拒绝）、`sk-` 类密钥零明文、身份 PKCE/授权码单次/refresh 家族吊销/72h 严格边界/强制下线、mock-real 结构等价切换、UI 预览零裸色值、越界为零。
- **阻塞的部分**：BI-1（5xx 尾部误判不可重试）、BI-2（`malformed_chunk`/`slow_first_byte`/`target`）、BI-3（无 `report.json`）、BI-4（非 `sk-` 密钥明文）、BI-5（私建 vitest 配置违反 SC-4）、BI-6（模型侧无 live mock 与夹具，spec/30 §3.5 证据不成立）。
- **集成侧**：II-1..II-7（覆盖率分母/tsconfig/tests.lock/paths 与依赖/preload 通道/usage 持久化/spec 裁决）。
- 未提交、未推送、未合并；PR #6 状态保持「待验收」。整改后需按 spec/28 §6.2 重跑全部门禁与反例抽查，并对 AG-1–AG-9 全量重判。

---

验收方：Sam（@sam）｜证据目录：[logs/](logs/)、[cases/](cases/)
