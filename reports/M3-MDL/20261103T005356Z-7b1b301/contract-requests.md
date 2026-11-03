# M3-MDL 契约缺口登记（contract-requests）

> 本文件只登记**需要其他所有者配合**的改动；实现侧不绕过、不私自修改禁改路径。
> 每条给出缺口、当前替代方案、影响与建议归属。

| 编号 | 缺口 | 当前替代 | 影响 | 建议归属 |
| --- | --- | --- | --- | --- |
| CR-01 | 渲染层未接线：缺 `settings.get/save`、`model.chat` 流事件、`auth.login.begin/complete`、`auth.session.get`、`diagnostics.export` 的 preload 通道与 contracts 类型 | 视图模型（`packages/settings/src/view-model.ts`、`packages/identity-client/src/view-model.ts`）+ 静态预览 | 登录页/设置页不可交互，无法做 IPC 级 E2E | `packages/contracts`、`apps/desktop/src/preload` 所有者 |
| CR-02 | `usage_records` 无持久化仓储（`spec/15` 只定义了字段与查询面） | `UsageRecord` + 内存仓储端口（`GatewayDeps.usageRecords`） | 计量可验证但不落库，重启丢失；`R-MDL-05` 只能做进程内断言 | 数据层 / `packages/contracts` |
| CR-03 | 根 `tsconfig.base.json` 的 `paths` 与 `apps/desktop/package.json` 依赖未包含 `@aster/model-provider`、`@aster/settings`、`@aster/identity-client`；ESLint 又禁止跨包相对导入 | 主进程以端口注入（`GatewayAdapterPort` / `SecretResolverPort` / `IdentityGatewayPort`）镜像依赖 | 真实装配需在 `main` 里手写适配层；包入口暂不可被应用直接 `import` | 根配置所有者 |
| CR-04 | ~~根 `vitest.config.ts` 的 `include` 不含 `services/**`~~ **已由 main 解决（r3 合并 `a81f748` 起）**：根配置含 `services/**/*.test.ts` 与覆盖率分母 | 无（`services/identity` 的 `test` 脚本指向根配置） | 无 | 已关闭 |
| CR-05 | fixture 路径冲突：任务书写 `fixtures/mock/dingtalk-v1/**`，`spec/31 D-EXT-03` 写 `fixtures/mock/idp.dingtalk/dingtalk-v1/**` | 按 spec 落地（`fixtures/mock/idp.dingtalk/dingtalk-v1/**`） | 若验收脚本按任务书路径查找会落空 | spec / 验收脚本所有者 |
| CR-06 | 二维码有效期冲突：`spec/27 §3.2` 与 `spec/31` 为 180s，`PBC-ACC-01` 为 60s | 仅从 `timing.json` 读取（当前 `qrTtlSec=180`），不写死 | 验收断言若按 60s 会失败 | spec 裁决 |
| CR-07 | `spec/30` 启动命令 `pnpm mock:start --dep=... --profile=... --port=4319` 尚未有脚本接线（规范已声明"脚本未实现"） | 提供 `startMockIdentityServer()`（仅 127.0.0.1，端口 0 可自选） | 验收需手动调用或自行加脚本 | `scripts/**` 所有者 |
| CR-08 | 诊断导出 IPC 与文件落盘（`spec/30 §5`）未接 | `createDiagnosticsBundle()` 纯函数 + `countPlaintextSecrets()` 断言 | 只能验证"包内 0 明文"，不能验证落盘路径权限 | 主进程 IPC 所有者 |
| CR-09 | 快照防护缺口：`scripts/gates/tests-lock.mjs` 的锁定集合未包含 `packages/**/__snapshots__/**`，`vitest -u` 可静默重写抛出点计数快照（实测 exit 0 且改动 2 行），使变异④的防线靠"CI 不带 -u"的软约束 | 在 report.md §6 明示该软约束；本地/CI 均禁用 `-u`（仅首次生成快照时人工执行并复核 diff） | 若有人误用 `-u`，抛出点计数快照可被无痕放宽，对账只余集合相等（变异④将失效） | `scripts/gates/**` 所有者（门禁脚本改动不在 M3 实现范围） |
| CR-10 | 规范内部冲突：`spec/14 §4.2` 表格写"缺失 `[DONE]` 但连接关闭：视为 `length` 并告警"，而 `spec/14 §4.4` 把"断流"归 `ASTER-MODEL-STREAM-STALLED` | 按 §4.4 实现：EOF 前无 `[DONE]` 且无 `finish_reason` → `STREAM-STALLED`；仅在已收到 `finish_reason`、仅缺 `[DONE]` 时保留 `MODEL-DONE-MISSING` 诊断并按已收原因收尾 | 若验收按 §4.2 旧表断言 `finishReason=length`，会与实现不符 | `docs/spec/**` 所有者（建议修订 §4.2 与 §4.4 对齐） |
| CR-11 | 验收物料 `fixtures/mock/model.deepseek-v1/faults/disconnect-mid.json` 与 `model.private-v1` 同名文件的 `expected` 仍为 `{"finishReason":"length","partial":true,"receivedDeltas":2,"diagnostic":"MODEL-DONE-MISSING"}`，与 §4.4 的断流口径冲突；且 `fixtures/**` 受 pre-commit 保护（验收物料只能由验收方变更） | 实现侧不改夹具；C-MDL-06 已在 `packages/model-provider/test/live-mock.test.ts` 实测新口径（2 段 delta + `STREAM-STALLED` / `partial:true` / `receivedDeltas:2`） | 夹具期望与实现不一致，按夹具跑验收会落红 | 验收方（建议改为 `{"errorCode":"ASTER-MODEL-STREAM-STALLED","errorClass":"timeout","partial":true,"receivedDeltas":2}`） |

## 已与实现对齐、无需契约变更的约定

- 错误码：`AUTH-2001..2012`、`ORG-3001..3004` 按 `spec/27 §9` 实现；`AUTH-2007` 为刷新并发冲突，refresh 重放统一按 `AUTH-2008` 撤销会话。
- 错误响应体四字段（`code/message/requestId/details`）按 `spec/27` 与 `spec/30 EQ-02` 输出。
- 端点白名单：`endpointId` 只接受注册表键，不允许 URL；HTTPS 或回环 HTTP；重定向目标二次校验。
- 密钥只在网关进程内解密并以 `Buffer.fill(0)` 清零，日志与诊断包只出现遮罩值。
- 流式超时口径：首字节 30s 归 `ASTER-MODEL-TIMEOUT`（§4.4 首字节前超时行、§7.3 连接超时行）；流空闲 60s 归 `ASTER-MODEL-STREAM-STALLED`（§4.4、§7.3、`spec/12 §5.2`）。两者均不自动重试；`partial=true` 时仅允许用户显式 retry。
