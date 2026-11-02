# 内部代码审查（独立上下文）— M0 工程基座

- 审查范围：`git diff e151385..96395a3`（提交 eb94623 / 4f974a6 / 91aec2d / 20485e0 / 46ceeb3 / 96395a3）
- 审查者：独立子代理（未参与实现、未读取实现方对话、只读）
- 说明：**本审查为内部审查，不等于验收。** 验收必须由验收代理独立复跑门禁并出具三态结论。

## 结论

**BLOCKER 1 / 风险 5 / 建议 3**

实测证据：`vitest run` 8 文件 45 用例全过；`--coverage` 总行覆盖 90.32%（仅统计 include 子集）；`eslint .` 0 错误；`tsc -p tsconfig.node.json` 0 错误。E2E 未执行（需 GUI）。

## 逐项

**[1] 阻断 | agent-supervisor.ts:132-134、155-158 ↔ agent-worker.ts:96-106**
观察：监督器在 `postMessage` 前就 `seqByTask.set(+1)`；发送抛错、请求超时、`signal` 已 abort 三种路径均不回退 seq。worker 端 `request.seq !== expectedSeq` 时 `replyError` 后直接 return，**不推进**期望值。
影响：同一 taskId 遭遇一次超时/取消（含 UI 的 `health-check` 伪任务）后，后续每请求都永久返回 `ASTER-AGENT-SEQ-INVALID`，而 `app.health` 仍报 `ready`，属静默功能锁死；现有“请求超时”用例未覆盖“超时后再发请求”。
建议：仅在响应成功/确认投递后推进 seq，或失败时回退；补一条“超时后再次请求仍成功”的用例。

**[2] 风险 | apps/desktop/src/main/ipc/router.ts:60-82、139-160、123-131**
观察：来源校验（主 frame + `frameTreeNodeId`/`processId` + URL 前缀）顺序正确且在 schema 校验前；但 `guard.ts:13` 用原始 `startsWith(prefix)`，未解析 URL。`window.ts:46-50` 只拦顶层 `will-navigate`，无 `web-contents-created` 全局兜底。
影响：当前前缀已精确到 `index.html`（security.ts:19-21），实际绕过面很窄；但 `index.html#`/`?` 变体、编码差异依赖 Chromium 归一化，静态不可判定。
建议：改为解析 URL 后比较 `protocol+host+pathname`；补全局导航/新 WebContents 拦截。

**[3] 风险 | router.ts（无行为测试）+ vitest.config.ts:31-39**
观察：`channel-contract.test.ts` 仅对 router 源码做字符串/括号计数断言，无“非主 frame 拒绝 / 非法参数不进业务 / 超时映射”的行为用例；coverage include 未含 `router.ts`、`window.ts`、`security.ts`、`handlers.ts`。
影响：spec/16 L1“安全/路径 ≥90%”对最关键的 IPC 入口实际为 0 度量。
建议：把 `handleInvocation` 依赖（event/handler）注入化后补三条反例测试并纳入 coverage。

**[4] 风险 | package.json:27-28**
观察：`g1` 调用 vitest 未加 `--coverage`，`vitest.config.ts` 也没有 `coverage.thresholds`；`g0` 只有 prettier/eslint/tsc，缺 spec/33 §3.1 的 `gate:no-skip`、`tests-lock`、`ipc-ledger`、`scan:secrets`、`gate:scope`（U-02 明确归口 M0-T04）。
影响：70%/安全 90% 门槛与测试篡改检查在当前门禁中完全不生效，“G0/G1 全绿”不可自动判定。

**[5] 风险 | tsconfig.node.json:6；apps/desktop/tsconfig.json:7**
观察：node 配置 `skipLibCheck:true` 是 typecheck 通过的必要条件——实测关掉后 electron 35 `electron.d.ts` 报 `MessagePort`/`HTMLElement` 等 8+ 错误（node 配置 `lib:["ES2022"]` 无 DOM）。桌面包 tsconfig 未开该选项，`tsc -p apps/desktop/tsconfig.json` 直接失败。
影响：只跳过 `.d.ts`，不削弱自有源码严格性；但违反 spec/11 §1.1 明文 `false`，且桌面包的 package 级 typecheck 实际不可用。
建议：登记 ADR 说明与升级路径（或为 electron 侧单开含 DOM 的配置），并修正/删除 apps/desktop/tsconfig.json。

**[6] 风险 | tsconfig.node.json:8-19**
观察：include 未含 `apps/desktop/src/e2e/**`、`apps/desktop/src/security/**`；`tsc --listFilesOnly` 实测不含 `m0-smoke.test.ts` 与 `renderer-isolation.test.ts`。
影响：E2E 冒烟与安全基线测试的类型错误不阻断 G0。

**[7] 风险 | eslint.config.js:47-56**
观察：renderer 段整体重写 `no-restricted-imports`，丢掉了基础规则里的 `@aster/storage`/`@aster/workspace-core` 与 `@aster/*/src/**` 两条。
影响：spec/11 §2.2 第 3 条静态防线在渲染进程失效（运行期仍靠 sandbox 兜底）。

**[8] 建议 | agent.ts:20-26、channel.ts:28、preload/index.ts:31-33**
观察：`errorCodes` 仅声明、无运行时校验（handlers 可返回未登记码如 `ASTER-CANCELLED`）；preload 对非契约通道返回 `ASTER-INTERNAL`，已登记的 `ASTER-IPC-UNKNOWN-CHANNEL` 成死码。

**[9] 建议 | agent-supervisor.ts:272-273、234-245；workers/agent/index.ts:59-61**
观察：消息回调里 `throw` 存在（当前 union 下不可达，但会抛入主进程事件循环）；worker 用 50ms 定时器退出属启发式；`ready` 消息与 `onMessage` 注册存在竞态，一旦丢失 `ready`，`checkHeartbeat` 因 `state!=='ready'` 永不触发，进程卡在 `starting`（静态不可判定，需运行时验证：循环拉起 200 次统计 `agent.ready` 到达率）。

## 重点三项专项结论

- **IPC 白名单绕过**：不成立。preload 逐个显式绑定契约通道（`preload/index.ts:20-34`），无 Proxy、无泛化 invoke；router 仅在 `IPC_CHANNELS` 循环内注册单个 `ipcMain.handle`（`router.ts:37-47`），无兜底通道；来源校验为“主 frame 身份 + 完整 `index.html` 前缀”，子 frame 被 `frameTreeNodeId` 比对拒绝。仅存建议级硬化（[2]）。
- **renderer 零 Node**：成立。`window.ts:29-39` 为 `contextIsolation/nodeIntegration/sandbox/webSecurity` 正确取值且无 `enableRemoteModule`；`main/index.ts:148` 在 ready 前 `app.enableSandbox()`；构建产物 preload 仅 `require("electron")`（实测），无任意模块 require；renderer 源码无 electron/node 导入；CSP `default-src 'none'` 禁远程脚本。
- **错误码吞没**：未发现吞没。preload catch 对 `isAppError` 原样透传（`preload/api.ts:42-50`，有对应用例）；router 超时→`ASTER-TIMEOUT`、abort→`ASTER-CANCELLED`、schema/响应非法→`INVALID-ARGS/INTERNAL`；日志只输出白名单字段并正则脱敏绝对路径，无堆栈/路径泄漏。仅 `app.start_failed` 完全丢弃异常，可诊断性偏弱。

## 测试与配置是否被放宽

无 `.skip/.only/.todo`（全仓扫描命中 0，均为 `emitExit` 误匹配）；无删除/重命名测试（`--diff-filter=DR` 为空）；46ceeb3 为纯新增，断言未放宽；96395a3 仅修正收集路径与补 `exclude`（属收紧）。但**门槛未落地**：覆盖率无 thresholds、g1 不跑覆盖率、缺 no-skip/tests-lock/ipc-ledger（[4]），tsconfig `skipLibCheck` 与 spec 明文冲突且漏检两个关键测试目录（[5][6]）。据此不能判“测试被篡改”，但“门禁达标”不成立。

本审查为内部审查，不等于验收；审查者独立上下文，未读取实现方对话。
