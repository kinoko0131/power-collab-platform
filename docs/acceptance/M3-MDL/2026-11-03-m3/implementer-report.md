# M3-MDL 证据报告（模型网关 + 钉钉登录骨架 + 设置与密钥）

| 项目 | 值 |
| --- | --- |
| 任务 | M3-MDL（模型网关 / 能力降级 / 设置与密钥 / 钉钉登录骨架 / UI 骨架） |
| runId | `20261102T201359Z-701c639` |
| 分支 | `feat/m3-gateway-identity`（worktree `/tmp/m3-gateway`，基于 `origin/main` = `fd61e12`） |
| 提交 | 38 个，全部 ≤400 行 / ≤10 文件（见 §4） |
| 状态 | **待验收（PENDING-ACCEPTANCE）**；实现方不自签 GREEN |
| 环境 | macOS arm64、Node 22.15.1、Vitest 2.1.9、TypeScript 5.x（strict） |

> 本报告只陈述真实执行的命令、退出码与实测数值；未联网、未使用真实凭证。
> 契约缺口不在代码里绕过，统一登记在 [contract-requests.md](./contract-requests.md)。

## 1. 四项确认（结论先行）

| # | 确认项 | 结论 | 证据 |
| --- | --- | --- | --- |
| ① | 两个适配器的流式归一化（`data: [DONE]`、`finish_reason`、usage 缺失降级）是否有 cassette 回放用例 | **有**（两个 Provider 各 2 例，共 4 例，全过） | [cassette-replay.test.ts](../../../packages/model-provider/test/cassette-replay.test.ts)：回放记录由 `buildRequest → hashProviderRequest → CassetteTransport.open → parseStream` 真实链路驱动 |
| ② | `endpointId` 白名单能否拒绝直连；密钥是否只在网关内存；日志/诊断包 0 明文是否有断言 | **能 / 是 / 有**（断言 `transport.calls === 0`、`countPlaintextSecrets(...) === 0`） | [gateway.test.ts:49](../../../apps/desktop/src/main/services/model-gateway/gateway.test.ts#L49)、[:60](../../../apps/desktop/src/main/services/model-gateway/gateway.test.ts#L60)、[:115](../../../apps/desktop/src/main/services/model-gateway/gateway.test.ts#L115)、[:138](../../../apps/desktop/src/main/services/model-gateway/gateway.test.ts#L138)；[diagnostics.test.ts:34](../../../apps/desktop/src/main/services/model-gateway/diagnostics.test.ts#L34) |
| ③ | 钉钉 PKCE mock 全流程 + refresh 重放拒绝 | **跑通**（授权码单次、state 校验、verifier 校验、重放吊销家族、客户端强制下线） | [scenarios.test.ts:92](../../../services/identity/test/scenarios.test.ts#L92)、[:125](../../../services/identity/test/scenarios.test.ts#L125)、[:137](../../../services/identity/test/scenarios.test.ts#L137)、[:241](../../../services/identity/test/scenarios.test.ts#L241)；[session.test.ts:94](../../../packages/identity-client/test/session.test.ts#L94) |
| ④ | 零改动切换是否可证明（mock/real 只差配置） | **可证明**（业务代码 0 处 `mode` 分支；同一 `MockIdentityService` 仅换 profile 产出同构响应） | [extra.test.ts](../../../services/identity/test/extra.test.ts)：仅改 `manifest.mode`/`credentialKeys`；`grep -rn "mode" services/identity/src` 仅命中 `view-model` 文件名，无模式分支 |

## 2. 全量验证（真实退出码）

| 步骤 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 类型检查（主进程） | `./node_modules/.bin/tsc -p tsconfig.node.json --noEmit` | **0** | 无诊断 |
| 类型检查（渲染进程） | `./node_modules/.bin/tsc -p tsconfig.renderer.json --noEmit` | **0** | 无诊断 |
| 静态检查 | `./node_modules/.bin/eslint .` | **0** | 无告警 |
| 主测试集 | `./node_modules/.bin/vitest run --config vitest.config.ts` | **0** | 30 文件 / **207** 用例全过 |
| 身份服务测试集 | `./node_modules/.bin/vitest run --config services/identity/vitest.config.ts` | **0** | 4 文件 / **28** 用例全过 |
| 服务包类型检查 | `./node_modules/.bin/tsc -p services/identity/tsconfig.json --noEmit` | **0** | 无诊断 |

## 3. 覆盖率（实测）

根配置门槛：行 ≥90、分支 ≥75（[vitest.config.ts](../../../vitest.config.ts#L8-L11)）。

| 范围 | 行 | 分支 | 函数 | 判定 |
| --- | --- | --- | --- | --- |
| `packages/model-provider` + `packages/settings` + `packages/identity-client` + `apps/desktop/src/main/services/**` | **93.23%** | **79.49%** | 94.79% | 达标 |
| `services/identity/src/**` | **90.49%** | **82.95%** | 92.85% | 达标 |

命令：

```
./node_modules/.bin/vitest run --coverage --coverage.reporter=text \
  --coverage.include='packages/model-provider/src/**' \
  --coverage.include='packages/settings/src/**' \
  --coverage.include='packages/identity-client/src/**' \
  --coverage.include='apps/desktop/src/main/services/**'

./node_modules/.bin/vitest run --config services/identity/vitest.config.ts \
  --coverage --coverage.include='src/**' --coverage.reporter=text
```

> `services/**` 不在根 vitest `include` 内，故用独立配置执行（接线需求见 contract-requests CR-04）。

## 4. 零改动切换证明（①-④ 合并证据）

1. **实现侧无模式分支**：`services/identity/src` 与 `packages/identity-client/src` 中不存在 `if (mode === 'mock')` 之类分支；`loadProfile()` 根本不读取 `manifest.mode`（[profile.ts](../../../services/identity/src/profile.ts#L64-L101)）。
2. **测试侧只换配置**：`extra.test.ts` 复制同一 profile，仅修改 `manifest.mode = 'real'` 与 `credentialKeys`，仍由同一个 `MockIdentityService` 处理请求，断言响应结构与 `qrTtlSec` 取自新 profile。
   - 单测命令：`vitest run --config services/identity/vitest.config.ts` → 退出码 **0**（含该用例）。
3. **模型侧同理**：适配器构造只接收 `Transport` 实例（[cassette.ts](../../../packages/model-provider/src/transport/cassette.ts#L76-L120)），cassette 与真实 HTTP 传输走同一 `parseStream`；切换点是注入实例而不是业务分支。
4. **凭证缺失 fail-closed**：`credentialKeys` 缺失或键名不存在时按 `missingCredentialPolicy=fail-closed` 拒绝（manifest + `loadProfile` 校验），不会静默回落真实网络。

## 5. 提交粒度与所有权

- `git log --format=%h origin/main..HEAD`：**38 个代码提交 + 1 个证据提交（共 39 个）**；逐提交 `git show --numstat` 统计，**最大 402 行的提交已拆分为 2 个**（`feat(desktop): 网关编排…（1/2）` 343 行 + `feat(desktop): 诊断包…（2/2）` 59 行），其余均 ≤400 行、≤10 文件。
- 仅写入授权路径：`packages/model-provider/**`、`packages/settings/**`、`packages/identity-client/**`、`services/identity/**`、`apps/desktop/src/main/services/model-gateway/**`、`apps/desktop/src/main/services/settings/**`、`fixtures/mock/idp.dingtalk/dingtalk-v1/**`、`reports/M3-MDL/**`。
- 未修改：`apps/desktop/src/preload/**`、`packages/contracts/**`、`apps/desktop/src/workers/agent/**`、`packages/agent-runtime/**`、根配置、`test/**`。
- 未使用 `--no-verify` / force push / `git add -A`；`fixtures/**` 提交由仓库钩子要求 `ALLOW_VERIFIER_WRITE=1` 显式放行（钩子输出已记录在提交时的终端）。

## 6. 已知限制（如实列出）

| # | 限制 | 影响 | 处理 |
| --- | --- | --- | --- |
| L-01 | 渲染层 UI 未落地（`preload/**`、`packages/contracts/**` 禁改，无 IPC 通道） | 登录页/设置页只有视图模型 + 静态预览，不是可交互页面 | 预览见 [ui-preview.html](./ui-preview.html)；接线需求 CR-01 |
| L-02 | `usage_records` 只有仓储端口与内存实现，未落 SQLite | 计量正确性可验证，重启后不保留 | CR-02 |
| L-03 | 全链路无真实联网验证（按任务要求只用 cassette / 仿真） | 真实上游字段漂移只能靠 `probe` 与诊断计数兜底 | 接受；录制模式待 M4 |
| L-04 | 二维码过期时间冲突：`spec/27 §3.2` 与 `spec/31` 为 180s，`PBC-ACC-01` 为 60s | 实现只从 `timing.json` 读取（当前 180） | CR-06 请求裁决 |
| L-05 | fixture 路径：任务书写 `fixtures/mock/dingtalk-v1/**`，`spec/31 D-EXT-03` 写 `fixtures/mock/idp.dingtalk/dingtalk-v1` | 按 spec 落地 | CR-05 请求统一 |
| L-06 | `services/**` 未被根 vitest include 覆盖 | CI 默认不会跑身份服务用例 | CR-04 |
| L-07 | 分支覆盖率 79.49%（服务包 82.95%） | 达标但偏低，主要在异常/防御分支 | 后续补例，不阻塞 |

## 7. 姿态

本报告为**待验收**材料：实现方完成自测与证据采集，验收结论由验收方给出。本包不包含任何自签 GREEN 标记。
