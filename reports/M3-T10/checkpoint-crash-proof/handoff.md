# R01 checkpoint-crash-proof：实现方交接

作者：Sam（@sam）。状态：待独立缺陷复验；G0 锁漂移未解决，非验收通过。

- 模块 agent；任务 M3-T10，关联 M0-T04；需求 F-AGT-06。
- 候选基点 514f201cfcc161df5f03cbf25cb31409a62a59a0；权威 main 46a46d1706a288eb795ee88c1e2665b23a0cdc4e。候选仅用于既有缺陷返工。
- 源码改动仅 checkpoint.test.ts 和 dev-only checkpoint-crash-helper.mjs；十个既有恢复用例正文逐字节保留；生产 io.ts 哈希与候选相同。
- 新测试由 helper 直接 import 产品 atomicWriteFile；仅拦截子进程文件系统边界，在实际前缀写入、rename 前、rename 后握手。父进程读取实物 SHA-256 后 SIGKILL，等待真实退出信号，再校验目标与范围外文件。无按 sleep 猜测杀点，无生产 API 后门。
- 实物断言：部分写入时注入物为新内容前 31 字节，rename 前为完整新内容；两者目标保持旧哈希。rename 后目标为新哈希。三阶段均保持 200001 字节完整目标与范围外二进制哈希。

## 证据

| 产物 | 实际结果与限制 |
| --- | --- |
| baseline-full.json | 原始旧测试 11 通过；未启用变异。 |
| baseline-run.json | 原始旧 kill 单例通过；使用过滤，其余未执行；未启用变异。不得计门禁。 |
| baseline-mutant.json | Vite 实际装载产品 direct-write 变异；旧 kill 单例仍通过，但另一条既有恢复负例失败。整套为 10 通过 / 1 失败，不是全绿。 |
| new-mutant-red.json | 首次 harness 误用 strip-only，不能加载既有参数属性；三条超时属于无效注入证据，不计有效反例。 |
| new-mutant-red-v2.json | 改为 Node22.15 原生 transform-types 后，有效产品变异为 11 通过 / 2 失败 / 0 pending。两失败均在真实 SIGKILL 后的目标 SHA 断言；事件文件记录三次实际装载的源码变异哈希。 |
| new-original-green.json | 未启用变异，13 通过 / 0 失败 / 0 pending。 |
| typecheck.log / lint.log / format-check.log | 各退出码 0。 |
| g0.log | 退出码 1，停止于 tests-lock 漂移；包含候选既有大量漂移与本次测试漂移。未自行刷新锁。后续 G1/G2 未执行。 |
| cleanup-scope-proof.json | Node helper 进程数 0；排除测试与 helper 自身后，生产引用搜索为 0；不是安装包验证。 |
| handoff.json | 各报告解释、源码冻结哈希与未作出的能力声明。 |

日志与 JSON 中工作树绝对前缀已替为 `${WORKTREE}`；redaction.json 保存脱敏前后哈希，未改断言与计数。

## 复现

以本 worktree 为 cwd，用既定 Node22.15.0/pnpm9.12.3 工具链。以下是针对性诊断，不代替失败的 G0 或正式 G1/G2：

```sh
corepack pnpm exec vitest run --config vitest.config.ts packages/agent-runtime/src/checkpoint/checkpoint.test.ts
NODE_OPTIONS='--import ./reports/M3-T10/checkpoint-crash-proof/direct-write-mutation.mjs' R01_MUTATION_REPORT=reports/M3-T10/checkpoint-crash-proof/review-mutation-events.jsonl corepack pnpm exec vitest run --config vitest.config.ts packages/agent-runtime/src/checkpoint/checkpoint.test.ts
```

第二条预期非零：partial-write 与 before-rename 的目标哈希必须失败。变异 loader 仅在内存将产品 `tempPath` 改为 `absPath`，生产文件不改。旧测试变异证据使用 baseline-mutant.config.mjs，在临时替换为候选原测试后运行并恢复新测试；原测试含十个有效负例，不能把另一条失败抹掉。

回退本次两个测试文件即可撤销本返工；不含生产或格式协议变更。实现方未执行 Git 写操作，未签署验收、打 GREEN、合入 main 或打包。
