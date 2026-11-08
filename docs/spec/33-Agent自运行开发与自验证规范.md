# 33 Agent 自运行开发与自验证规范

> **2026-11-08 单目录执行修订**：本项目的开发、构建、调试与验收统一在 `/Users/samqiu/Downloads/LocalAgent` 串行进行；不再新增文件夹、克隆或工作树。本文的并发配额与新建证据目录示例受此修订约束，新文件复用已有目录；独立验收的上下文隔离、门禁阈值及证据要求继续执行。当前执行流程以 `docs/spec/28` §3.1 与 `docs/spec/35` §6.1 为准。

> **当前锁路径**：按 `docs/spec/35` §8.2 当前覆盖，在既有 `ops/claims/` 平铺 claim、模块/协调锁、文件锁及 `serial.lock`；本文旧 `ops/locks/` 路径不再执行。运行时租约须与当前执行者、精确范围和基线指纹一致，历史锁不授予当前写权，不降低独立验收或门禁要求。

> 文档编号：33 ｜ 版本：v0.1.1 ｜ 状态：草案（待评审）
> 作者：Sam（@sam） ｜ 日期：2026-11-02
> 上游：`05-实施计划与任务分解.md`、`02-功能需求清单.md`、`03-非功能需求.md`、`spec/11`、`spec/12`、`spec/13`、`spec/16`、`spec/17`、仓库根 `AGENTS.md`
> 横向接口：`docs/spec/28-交付流程与子代理验收.md`（流程编排与角色调度由 28 定义；本文只定义门禁判据、证据契约与独立性约束，不重复流程）
> 定位：只写规范，不写实现。本文所有命令形态与阈值均为可判定条款；标注"选型待定/待落地"者，缺失即视为门禁未通过（fail-closed）。

---

> 阅读导航（本文件 1062 行）：§0 结论 → §1–§4 任务领取、DoR/DoD、门禁分级与两道闸 → §5 证据包契约 → §6–§9 独立性、视觉回归、性能与失败处理 → §10–§14 报告格式、自检清单与未闭环事项。

## 0. 结论先行

| # | 结论 | 依据 |
|---|---|---|
| 1 | 无人值守的唯一判据是「证据包可被第三方独立复算」，不是 Agent 的自述 | 第 5 节 |
| 2 | 三道防自欺硬闸：验收用例归 verifier、`test/**` 哈希锁、阈值只读 | 第 6 节 |
| 3 | 存在两道闸：开发门禁（G0–G4）→ 验收门禁（独立子代理三态裁决）；实现方无权把任务标为完成或通过 | 第 4 节 |
| 4 | 全部门禁分级执行，G0 快速失败（≤10min），只有 G3/G4 才阻断 main 与发布 | 第 3 节 |
| 5 | 单任务上限：有效 diff ≤400 行、≤10 文件、≤1 迁移、≤4 小时；超限必须拆任务 | 1.5–1.6 |
| 6 | 无证据 = 未完成；"基本完成/应该没问题"不在状态枚举内 | 2.3 |

---

## 1. 任务领取协议

### 1.0 角色

| 角色 | 职责 | 禁止 |
|---|---|---|
| requester（需求方） | 维护 `02` 验收要点、判定需求歧义 | 不改实现代码、不写 TC |
| implementer（实现方，编码 Agent） | 领任务、写实现、跑开发门禁、提交"待验收" | 不改 `test/**`、不改阈值、不标记完成/通过、不自签 |
| verifier（验收用例方） | 编写/维护 TC、维护 tests 哈希锁、复核可疑通过 | 不改实现代码 |
| acceptance-agent（验收子代理） | 独立上下文裁决三态 | 不写实现代码、不与实现方共享上下文 |
| arbiter（裁决人） | 阈值变更、红线例外、需求冲突裁决 | 不代替 verifier 签核 |

### 1.1 任务来源与已知缺口

1. 唯一来源是 `05` 的 WBS：`M0-T01`…`M4-T17`，共 78 项（M0 12 / M1 18 / M2 14 / M3 17 / M4 17）。
2. `05 §0` 与 `07 §5.3` 已登记：**逐条 F 编号 → WBS 任务号的映射尚未建立**（IC-04，未闭环）。因此：
   - 领取时必须填写 `reqs[]`（F 编号清单），且每个编号必须存在于 `02`；
   - 映射结果登记到 `34-需求到验收追踪矩阵.md`；未登记的需求进入 `NEEDS-MAPPING` 队列，由 requester 在 4 小时内补齐；
   - **无 `reqs[]` 或映射未登记，不得开工**（DoR R2）。
3. 命令形态（脚本待 M0-T04 落地）：

```bash
pnpm task:claim --id M3-T08 \
  --reqs F-AGT-05,F-AGT-06 \
  --paths-write packages/workspace-core/src,apps/desktop/src/renderer/diff \
  --paths-read packages/contracts/src \
  --ttl 120
```

工具缺失时，以手工创建 claim 文件为准（见 1.2），不得以"没有工具"为由跳过领取。

### 1.2 领取、租约与心跳

1. claim 文件：`ops/claims/<taskId>.json`，原子创建（`O_CREAT|O_EXCL`）；已存在且未过期 → 领取失败。
2. 必填字段：

| 字段 | 约束 |
|---|---|
| `taskId` | 必须存在于 05 WBS |
| `milestone` | M0–M4 |
| `reqs[]` | ≥1，且全部存在于 02 |
| `implementer.id` | 唯一身份，与 verifier / acceptance-agent 不同 |
| `branch` | `feat/<模块>-<任务号>`（模块取 28 §2.1 编号小写，任务号取 `M<n>-T<nn>`） |
| `paths.write[]` / `paths.read[]` | 仓库相对路径，规范化后无重叠歧义 |
| `startedAt` / `leaseUntil` / `heartbeatAt` | ISO-8601 UTC |
| `attempt` | 第几次领取（≥1） |
| `baseGreenTag` | 前置依赖的 green tag |

3. 租约 120 分钟；心跳间隔 15 分钟；连续 3 次未心跳（45 分钟）租约失效，任何 Agent 可接管，接管者必须写入 `takenOverFrom`。
4. 同一任务同一时刻只允许 1 个有效 claim；同一 implementer 同时最多 2 个 claim。

### 1.3 任务独占与文件锁

1. **写路径必须在 claim 中显式声明**；未声明路径的任何写入即"越界写"，DoD D5 直接判负，并记审计事件 `write.out_of_scope`。
2. 锁粒度：文件级；锁键 `sha256(规范化相对路径)`；锁目录 `ops/locks/`。
3. 目录级独占（不按文件细分）：
   - `packages/contracts/**`、`packages/storage/migrations/**`：同时只允许 1 个任务；
   - `test/**`、`fixtures/**`、`perf/**`、`ops/gates/thresholds.yaml`：**仅 verifier 可持写锁**；implementer 申请即拒绝并记 `lock.denied.verifier_scope`。
4. 取锁超时 10 秒；失败信息必须含持锁者 ID、剩余租约与被锁路径，禁止无限等待。

### 1.4 并行开发与冲突避免

1. 并发额度：里程碑内 ≤4 个并行任务；单包 ≤2；契约包与迁移目录 **=1**。
2. 开工前置：`05 §5.1` 关键路径上的前置任务必须存在 `green/<taskId>` tag；缺失即 BLOCKED。
3. 写路径集合两两不相交才允许并行；相交时后到者等待或提交 `task.split` 工单。
4. 读路径必须在 `paths.read[]` 声明；被并行任务修改后，依赖方的集成门禁缓存必须失效并重跑。
5. 契约变更任务独占 G2 队列，其他任务不得与其同时合入契约改动。

### 1.5 分支与提交粒度

1. 分支 `feat/<模块>-<任务号>`（与 29 §2.2 一致；本规范不再使用 `agent/` 前缀）；**一个任务 = 一个分支 = 一个 PR**。
2. 提交信息遵循 `AGENTS.md §5`（Conventional Commits），`Refs:` 必须同时写 `F-xx` 与 spec 章节。
3. 单任务规模上限（任一超限即拆任务）：

| 维度 | 上限 | 超限处置 |
|---|---|---|
| 有效 diff（非空非注释行） | 400 行 | 拆为 ≥2 个任务 |
| 变更文件数 | 10 | 拆任务或说明（需 arbiter 批准） |
| 契约包变更 | 1 个包 | 独立 PR |
| DB 迁移 | 1 个，且不得修改历史迁移 | 拆任务 |
| 提交数 | 5 | 合并提交或拆任务 |
| wall clock | 4 小时（含排队） | BLOCKED 上报 |

4. green tag：门禁全绿且验收通过后，由 CI 打 annotated tag `green/<taskId>/<runId>`，附证据包哈希；该 tag 是依赖判定与回滚的唯一依据。

### 1.6 单任务完成上限

1. 修复轮 ≤3（同一门禁、同一失败原因）；机器重试 ≤2（仅 ENV 类，需附环境差异证明）。
2. 门禁总预算：G0 ≤10min、G1 ≤8min、G2 ≤20min、G3 ≤40min、G4 ≤90min；超出视为环境问题，按 ENV 处置。
   > 预算口径已由 `docs/spec/16-测试与发布.md` §8.1（2026-11-03 裁决）替代：G0 分本地快检 ≤8min / 提交前全量 ≤20min；G3 分 PR ≤15min / 每日 ≤45min / 发布前 ≤70min；G4 分 PR ≤25min / 每日 ≤60min / 发布前 ≤90min。本条仅保留 G1/G2 与“超时按 ENV 处置”的原则，**以 16 §8.1 为准**。
3. 达到任一上限 → 状态 `BLOCKED`，上报 arbiter，**不得**以"再试一次"继续消耗。

---

## 2. Definition of Ready / Definition of Done

### 2.1 DoR（9 条，全部为「是」才可开工）

| # | 条款 | 判定方式（可执行） |
|---|---|---|
| R1 | 任务编号存在于 05 WBS，且未被标记完成 | `pnpm task:check --id <id>`；脚本缺失时人工比对 05 表格 |
| R2 | `reqs[]` 非空；每个 F 编号存在于 02；映射已登记在 34 | 矩阵检索命中，且任务列一致 |
| R3 | 每条验收要点含**定量阈值**或**布尔断言** | 禁用词表扫描 + verifier 复核（见下） |
| R4 | 依赖任务的 green tag 存在 | `git tag -l green/<dep>` 非空 |
| R5 | 测试数据可用（fixture 或合成脚本） | 路径存在，且生成命令 `--dry-run` 退出码 0 |
| R6 | 门禁可运行 | `pnpm gate:doctor` 全项 ok（Node 22.15.x / pnpm 9.12.x / Electron 35 / Vitest 2 / Playwright 1.48） |
| R7 | 契约/DB/权限变更已登记 ADR 或 spec 章节 | 引用链接存在且可打开 |
| R8 | 视觉任务：已有基线，或有"降级为结构断言"的书面决定 | 基线目录或决定记录存在 |
| R9 | acceptance-agent 已指派，且未参与本任务实现 | 身份比对 |

**R3 禁用词表**（命中即 DoR 不通过，必须回需求侧改写）：

```bash
# 正则：基本|大致|合理|友好|流畅|美观|尽量|适当|若干|必要时|等
pnpm gate:dor-scan --doc docs/prd/02-功能需求清单.md --task <taskId>
```

### 2.2 DoD（8 条，缺一不可）

| # | 条款 | 判定方式 |
|---|---|---|
| D1 | 适用门禁（G0–G4）全绿，且证据包通过机器校验 | `pnpm gate:evidence-verify docs/acceptance/<module>/<date>-<version>/report.json` |
| D2 | 每条验收要点均有 TC 且全部 pass；矩阵状态更新 | 34 矩阵行状态 = `verified` |
| D3 | 覆盖率达标，且数值（含分母）写入证据 | report.json `coverage.lines` 有分子/分母 |
| D4 | `skip/only/todo` 计数 0；tests 哈希锁未漂移或有工单 | G0 两项检查 0 失败 |
| D5 | 变更路径 ⊆ `claim.paths.write`，越界写 0 | `pnpm gate:scope --claim ... --diff ...` |
| D6 | 回滚证据存在（演练记录，或"不适用"及判定理由） | report.json `rollback` 字段 |
| D7 | implementer 与 acceptance-agent 两方签名均在，且身份不同 | report.json `signoff` 两个不同 `id` |
| D8 | 契约/文档同步（改契约必须附 contracts diff 与 spec 引用） | PR 检查项 + 文件存在 |

### 2.3 状态枚举（"基本完成"不在其中）

| 状态 | 含义 | 是否计入里程碑完成 |
|---|---|---|
| `BLOCKED` | 缺环境/缺决策/缺依赖 | 否 |
| `RED` | 任一适用门禁失败 | 否 |
| `PENDING-ACCEPTANCE` | 开发门禁已过，等待独立验收子代理 | 否 |
| `ACCEPTING` | 验收代理已领取任务，正在独立复跑门禁与反例抽查 | 否 |
| `PENDING-FIX` | 验收结论"有条件通过"，整改未复验 | 否 |
| `PENDING-REVIEW` | 疑似通过，待人工复核 | 否 |
| `GREEN` | 开发门禁 + 验收门禁均通过且证据可复算 | 是 |
| `VERIFIED` | 需求维度验收（矩阵）已完成 | 里程碑出口依据 |

---

## 3. 门禁分级 G0–G4

### 3.0 原则

1. 级别递进：G(n+1) 仅在 G(n) 全绿后执行；G0 失败立即返回（快速失败）。
2. 每级必须产出机器可读结果（JUnit XML 或 JSON）；不接受纯文本"通过"。
3. **同一命令、同一超时、同一阈值**用于本地与 CI，禁止本地宽松。
4. 任何命令超时即判 fail（不是 warning）；重跑必须使用新 `runId` 并标注 `retryOf`。

### 3.0.1 任务类型 → 必跑级别

| 任务类型 | 必跑 |
|---|---|
| 纯文档 | G0（格式除外） |
| 类型/契约定义 | G0、G2 |
| 业务逻辑 | G0、G1、G2 |
| 跨进程/存储 | G0、G1、G2、G3 |
| UI | G0、G1、G3、G4（视觉） |
| 安全/权限/密钥 | G0、G1、G2、G4（安全） |
| 性能相关 | G0、G1、G4（性能） |
| 发布工程 | 全部 + G4（包体/签名） |

### 3.1 G0 静态

| 检查项 | 命令形态 | 超时 | 通过阈值 | 失败阻断范围 |
|---|---|---|---|---|
| 依赖安装 | `pnpm install --frozen-lockfile` | 600s | 退出码 0；lock 未变 | 全部 |
| 类型 | `pnpm typecheck` | 180s | 0 error；`@ts-ignore` 0；`@ts-expect-error` 必须带 issue 链接 | 全部 |
| Lint | `pnpm lint` | 120s | 0 error；warning ≤ 基线（ratchet） | 全部 |
| 格式 | `pnpm format:check` | 60s | 差异 0 | 全部 |
| 依赖边界 | `pnpm lint:deps`（选型待定） | 90s | 反向依赖 0；跨包内部文件 import 0 | 全部 |
| 密钥扫描 | `pnpm scan:secrets`（选型待定） | 60s | 命中 0 | 全部 |
| 禁用用例标记 | `pnpm gate:no-skip` | 30s | `.skip(`/`.only(`/`.todo(`/`test.fails`/`--changed`/`--passWithNoTests`/`|| true` 计数 **0** | 全部 |
| 测试哈希锁 | `pnpm gate:tests-lock --verify` | 30s | 漂移文件 0，或每处漂移附 verifier 工单号 | 全部 |
| IPC 账本 | `pnpm gate:ipc-ledger` | 60s | 通道注册表 ↔ `packages/contracts` 双向差集 0 | 全部 |
| 变更范围 | `pnpm gate:scope --claim <claim> --diff <base..head>` | 30s | 越界写 0 | 全部 |
| 证据结构 | `pnpm gate:evidence-verify <path>` | 30s | schema 通过 + 自哈希一致 | 提交验收 |

G0 总预算 ≤10 分钟。

> 注（2026-11-03）：G0 已拆为“本地快检 ≤8min + 提交前全量 ≤20min”，子项超时与缓存策略见 `docs/spec/16-测试与发布.md` §8.1.2/§8.1.3；本表的 10min 只约束本地快检，**以 16 §8.1 为准**。

### 3.2 G1 单元

| 项 | 内容 |
|---|---|
| 命令 | `pnpm test:unit -- --coverage` |
| 超时 | 300s/包；单用例 ≤10s |
| 通过阈值 | failed 0；skipped 0；改动包**行覆盖 ≥70%**；**新增/修改行 ≥80%、分支 ≥70%**；安全/审批/路径规范化 ≥90% |
| 附加检查 | 每个用例断言数 ≥1（AST 扫描，工具选型待定）；快照用例数 ≤该包用例数 20% |
| 失败阻断 | G2–G4 全部 |

> 新增/修改行覆盖率是本规范对 `AGENTS.md §6` 的加严项，用于防止"用旧代码行数摊薄新增代码"。

### 3.3 G2 集成与契约

| 项 | 内容 |
|---|---|
| 命令 | `pnpm test:contract`、`pnpm test:integration`、`pnpm db:verify`、`pnpm db:migrate:dry` |
| 超时 | 契约 300s；集成 900s；DB 120s |
| 通过阈值 | 契约 100% 通过；schema 快照变更必须伴随版本字段变更（否则失败）；集成关键路径 100%；`db:migrate:dry` 只含本任务新增迁移 |
| 事件契约 | `expected_events.jsonl` 字段集合必须与 `spec/12 §3` 事件表一致；新增事件必须先改 spec |
| 失败阻断 | 合并到 main |

### 3.4 G3 E2E 与故障注入

> 注（2026-11-03）：G3 预算改为分层——PR ≤15min、每日 ≤45min、发布前 ≤70min；各层包含的用例集、分片与超时处理见 `docs/spec/16-测试与发布.md` §8.1.4。本节 40min 的总预算作废，**以 16 §8.1 为准**。

| 项 | 内容 |
|---|---|
| 命令 | `pnpm test:e2e`、`pnpm test:resilience`、`pnpm test:agent-replay` |
| 超时 | E2E 1800s（单用例 ≤120s）；韧性 1800s；回放 600s |
| 通过阈值 | `spec/16 §6.1` 的 10 条 P0 闭环全绿；`spec/16 §4` 7 类注入半写 0、恢复 ≤5s；AG-01…AG-20 事件序列 100% 匹配、期望文件哈希 100% |
| 硬约束 | cassette 未命中 = 失败（`CASSETTE_MISMATCH`）；**禁止回退真实网络**；`kill -9` ×7 阶段 ×20 次 |
| 失败阻断 | 合并 main 与发布 |

### 3.5 G4 性能 / 安全 / 视觉

| 子门禁 | 命令 | 超时 | 通过阈值 | 失败阻断 |
|---|---|---|---|---|
| 安全 | `pnpm test:security` | 600s | `spec/16 §3` 的 9 套件 0 失败；**任何 1 条失败 = Blocker，不得豁免** | 每次 PR、发布 |
| 性能 | `pnpm perf:smoke` | 3600s | 见第 8 节；劣化 ≤10%（5–10% 需书面说明） | 每日、发布 |
| 视觉 | `pnpm test:visual`（选型待定） | 600s | 见第 7 节 | UI 改动 PR、发布 |
| 可访问性 | `pnpm test:a11y`（axe-core 选型） | 300s | P0 页面 critical/serious 违规 0 + 人工签核 | 发布 |
| 包体/签名 | `pnpm package:mac` / `package:win` | 1800s | 安装包 ≤180MB（P-11）；签名/公证链完整（G-SUP-01） | 发布 |

> 注（2026-11-03）：G4 预算改为分层——PR ≤25min、每日 ≤60min、发布前 ≤90min；安全九套件不得因分层跳过，视觉采集命令与缓存策略见 `docs/spec/16-测试与发布.md` §8.1.5/§8.1.6。本节 90min 总预算仅约束发布层，**以 16 §8.1 为准**。

### 3.6 未定工具：选型待定 + 判据

| 用途 | 候选 | 判据（可验证） | 最晚落地 |
|---|---|---|---|
| 依赖边界 | dependency-cruiser / eslint-plugin-boundaries / ts-morph 自研 | 能输出机器可读违规清单；支持白名单；正确解析 TS 路径别名；对 5 个人为注入的反向依赖 0 漏报 | M0-T04 |
| 密钥扫描 | gitleaks / trufflehog | 对 10 类注入样本命中 100%；误报 ≤1/万行；离线可用 | M0-T04 |
| 测试哈希锁 | 自研脚本 + sha256 manifest | 不依赖 git；`--update` 需 verifier 身份；漂移精确到文件 | M0-T04 |
| 视觉回归 | Playwright `toHaveScreenshot` / pixelmatch + reg-suit | 支持 2px 容差与遮罩；输出 diff 图与差异百分比；内网无外部依赖 | M3-T08 前 |
| 可访问性 | axe-core + Playwright | 覆盖 P0 页面列表；输出 rule id 与节点定位 | M1-T11 前 |
| 断言计数 | ts-morph / 自研 AST 扫描 | 每个 `it/test` 至少 1 个 `expect`；能排除辅助函数误报 | M1-T06 前 |

> 上述任一项在"最晚落地"日期仍未落地 → 对应门禁结果记为 `BLOCKED-TOOLING`，不得记为通过。

---

## 4. 两道闸：开发门禁 → 验收门禁

### 4.1 闸门定义

| 闸 | 执行者 | 输入 | 输出 | 通过后状态 |
|---|---|---|---|---|
| 第一道：开发门禁（G0–G4） | implementer（可自动执行） | claim + 实现 + 证据包 | `report.json`（机器可读）+ `report.md` | `PENDING-ACCEPTANCE` |
| 第二道：验收门禁（AG-1–AG-9） | acceptance-agent（独立子代理） | 需求编号 + diff + 证据包 | 三态结论 + 验收记录 | `GREEN` / `PENDING-FIX` / `RED` |

**铁律**：implementer 只能提交"待验收"。它**不得**在任何文件、PR 描述、报告或对话中把任务写为"完成/通过/已验收"，**不得**自签；违反即该任务直接 `RED` 并记审计 `acceptance.self_signed`。

### 4.2 验收门禁的执行约束（独立子代理）

| 编号 | 约束 | 判定 |
|---|---|---|
| A-ISO-1 | 独立上下文：新会话/新进程，**不加载** implementer 的对话、草稿、推理记录 | 验收记录声明 `contextIsolation: true` 且列出输入文件白名单 |
| A-ISO-2 | 输入白名单仅四类：① `reqs[]`（F 编号与 02 原文）② `git diff base..head` ③ 证据包目录 ④ 相关 spec/ADR 章节 | 白名单外输入读取即验收无效 |
| A-ISO-3 | 只读实现代码；只可写 `docs/acceptance/**` 与 `test/**`（补用例需 verifier 身份） | 写实现目录即违规 |
| A-ISO-4 | 身份密钥必须与 implementer 不同 | 签名 `id` 不同 |
| A-ISO-5 | 不得复用 implementer 对"为什么这样做"的解释作为通过依据 | 结论必须引用命令输出或数值 |
| A-ISO-6 | 验收必须在提交后 12 小时内完成；超时任务保持 `PENDING-ACCEPTANCE` | 时间戳比对 |

### 4.3 验收门禁判据 AG-1–AG-9（逐项给"是/否"）

> 编号用 `AG-` 前缀，避免与 28 §5.2 的 `A-01…A-12` 混淆；最后一列为 28 的对应检查项。

| # | 判据 | 判定方法 | 对应 28 |
|---|---|---|---|
| AG-1 | 证据包完整且可复算 | `pnpm gate:evidence-verify` 通过；随机抽 1 条命令**独立复跑**，退出码一致 | §5.1-3、§7.3 |
| AG-2 | 改动范围等于 claim 声明 | `git diff --name-only` 与 `claim.paths.write` 差集为空 | A-10 |
| AG-3 | 需求覆盖：每条验收要点均有 TC 且 pass | TC 清单 ↔ 02 验收要点逐条对齐，缺一条即不通过 | A-07 |
| AG-4 | DoD 8 条全部成立 | 逐条勾选，不允许"部分成立" | A-01…A-06 |
| AG-5 | 独立性与防自欺 | tests 锁未漂移；无 skip；实现方未改阈值/用例；无 flaky 计入绿 | A-09、§5.4 |
| AG-6 | 数值门禁达标 | 覆盖率、性能、视觉/可访问性数值在阈值内（引用本次证据，不引用历史） | A-02…A-06 |
| AG-7 | 缺口如实登记 | 无法自动判定的项必须写入 34 的"验收缺口"，不得在结论中省略 | §5.2-7 |
| AG-8 | 回滚可执行 | 按证据中的回滚步骤独立执行一次（或在隔离分支演练），结果一致 | A-12 |
| AG-9 | 反例抽查（≥3 条） | 验收代理**自行构造**非法输入/权限/失败路径/边界/回滚 5 类反例，全部符合预期 | A-08、§5.3 |

### 4.4 三态裁决与后续动作

| 结论 | 定义 | 后续动作 | 状态 |
|---|---|---|---|
| **通过** | AG-1–AG-9 全为"是" | 打 `green/<taskId>/<runId>`；矩阵置 `verified` | `GREEN` |
| **有条件通过** | AG-1–AG-6 成立，但存在可整改项（≤5 条），且不影响安全/数据完整性 | 列 `AI-xx` 整改项（编号、现象、判据、责任人、截止）；整改后按 28 §6.2 重新实跑全部门禁与反例抽查，AG-1–AG-9 全量重判（不得只验整改项） | `PENDING-FIX` |
| **不通过** | 任一硬项失败（AG-1/AG-2/AG-3/AG-4/AG-5/AG-9 中任一为"否"，或存在安全/数据完整性阻断项） | 列 `BI-xx` 阻断项；按第 9 节回滚或重做；不得合入 main | `RED` |

补充规则：
1. "有条件通过"不得用于安全、密钥、越权、数据完整性、回滚一致性这五类问题——命中即"不通过"。
2. 整改项超过 5 条 → 自动降级为"不通过"（说明任务本身未达 DoR 粒度）。
3. 复验必须由**同一** acceptance-agent 执行（保持上下文连续性），但**不得**因此加载 implementer 的推理。
4. 同一交付单元连续两次"不通过" → 升级项目负责人；第三次验收必须由**不同** acceptance-agent 执行（28 §6.2-4）。
5. "有条件通过"的整改逾期未完成 → 自动转"不通过"（28 §6.2-5）。
6. 验收通过后的合并由项目负责人或指定合并人执行；**实现方不得自行合并**（28 §6.2-6）。

### 4.5 验收记录与证据包的统一路径

```
docs/acceptance/<模块>/<日期>-<版本>.md          # 验收记录（人读，永久入库）
docs/acceptance/<模块>/<日期>-<版本>/           # 证据包（机器可读，同名目录）
├─ report.json                                   # 唯一真相（schema 见第 5 节）
├─ report.md                                     # 开发方提交的任务报告
├─ logs/<commandId>.log                          # 每条命令一份，已脱敏
├─ junit/<suite>.xml
├─ coverage/                                     # lcov 或 json-summary
├─ perf.json                                     # G4 性能
├─ visual/                                       # diff 图、基线引用、结构断言快照
├─ hashes.json                                   # 除自身外全部文件 sha256
└─ bundle.sig                                    # acceptance-agent 对 hashes.json 的签名
```

命名规则：
- `<模块>`：取 `02` 的模块代码，小写（`acc`、`wks`、`chat`、`agt`、`inl`、`cmp`、`trm`、`prv`、`mcp`、`plg`、`skl`、`tpl`、`mdl`、`rul`、`set`、`thm`、`ntf`、`hky`、`hlp`、`tlm`）。
- `<日期>`：`YYYY-MM-DD`（UTC+8，验收完成日）。
- `<版本>`：模块级验收用产品版本 `v0.1.0`；单任务验收用 `task-<taskId>`（如 `task-m3-t08`）；无版本时按 28 §7.1 用 `v0.x.y-dev.<序号>` 或里程碑号。同日多次验收追加 `-2`、`-3`（与 28 §7.1 一致），不得覆盖旧记录。
- 示例：`docs/acceptance/agt/2026-11-10-v0.1.0.md`、`docs/acceptance/agt/2026-11-10-task-m3-t08/`。

### 4.6 验收记录（`.md`）固定结构

> 人读记录的**权威模板**是 28 §10（模块/任务/需求/门禁/逐条判定/反例抽查/测试篡改/结论/整改/阻断/二次验收/签署）。本节只规定本文新增的**机器可判定片段**必须嵌在 28 模板的「门禁执行」与「证据包」两节内。

```markdown
# <模块> 验收记录 <日期> <版本>（按 28 §10 模板）

- 任务：M3-T08 / 分支 feat/renderer-M3-T08 / base..head：<sha>..<sha>
- 需求：F-AGT-05, F-AGT-06
- 证据包：docs/acceptance/agt/2026-11-10-task-m3-t08/（哈希 <sha256>）
- 验收子代理：<id>（contextIsolation=true，输入白名单 4 类）
- 结论：通过 / 有条件通过 / 不通过

## AG-1–AG-9 逐项
| # | 判据 | 结果 | 证据位置 |

## 反例抽查（≥3 条，验收代理自行构造）
| 反例 | 预期 | 实际 | 结论 |

## 整改项（仅有条件通过时）
| 编号 | 现象 | 判据 | 责任人 | 截止 | 复验结果 |

## 阻断项（仅不通过时）
| 编号 | 现象 | 影响 | 处置（回滚/重做） |

## 缺口登记
| F 编号 | 缺口类型 | 原因 | 补齐路径 |

## 签名
- 实现方：<id> <时间>
- 验收方：<id> <时间>
```

### 4.7 与 `docs/spec/28-交付流程与子代理验收.md` 的衔接

28 号文档（v0.1，已存在）定义**流程**：模块边界与交付单元（§2）、角色与独立性（§3）、验收步骤（§5.1）、检查项 A-01–A-12（§5.2）、反例抽查（§5.3）、测试篡改检查（§5.4）、三态与返工闭环（§6）、归档路径与记录字段（§7）、红线（§8）。本文**不重复**这些内容，只做三件事：给门禁判据编号（AG-1–AG-9 映射到 A-01–A-12）、给机器证据字段（第 5 节 schema）、给独立性硬约束（第 6 节）。

| 衔接点 | 28 的锚点 | 本文的锚点 | 谁说了算 |
|---|---|---|---|
| 交付单元与模块边界 | §2.1、§2.2 | 34 §1.4 的模块代码 | 28 |
| 角色与独立性 | §3、§3.1 | 4.2（A-ISO-1…6）、第 6 节 | 独立性的"要求"以 28 为准；"如何判定"以本文为准 |
| 验收检查项 | §5.2 A-01–A-12 | 4.3 AG-1–AG-9 | 判据并集，任一为"否"即不通过 |
| 三态与返工 | §6.1、§6.2 | 4.4 | 28 |
| 记录与归档 | §7.1（`docs/acceptance/<模块>/<日期>-<版本>.md`） | 4.5（同名证据目录）、4.6（增补片段） | 路径与记录字段以 28 为准 |
| 证据质量 | §7.3 | 第 5 节 schema 与 5.3 脱敏 | 字段结构以本文为准，质量要求以 28 为准 |
| 合并权 | §6.2-6（实现方不得自行合并） | 4.1 铁律、6.4 | 28 |

接口固定（任一方不得自行扩展字段）：

| 交接对象 | 字段 | 产生方 | 消费方 |
|---|---|---|---|
| `acceptanceRequest` | `taskId, reqs[], base, head, diffPath, evidencePath, requestedAt, implementerId` | implementer / 开发门禁 | acceptance-agent |
| `acceptanceResult` | `verdict(approved|conditional|rejected), items[], signedBy, at, recordPath, contextIsolation` | acceptance-agent | 流程编排（28）、CI |
| 记录路径 | `docs/acceptance/<模块>/<日期>-<版本>.md` | acceptance-agent | 全员可读 |
| 证据路径 | 同名目录（4.5） | implementer 生成，acceptance-agent 签名 | CI、审计 |

冲突裁决：**流程问题 → 28；判据/阈值/字段 → 本文；数值 → `spec/16`**。本文 4.2 的 12 小时验收时限与 28 未规定时，以本文为补充约束。

---

## 5. 证据包契约

### 5.1 `report.json` JSON Schema（Draft 2020-12）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "aster://evidence/report.schema.json",
  "title": "Agent 任务证据包",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "schemaVersion", "taskId", "runId", "milestone", "status",
    "reqs", "claim", "implementer", "git", "env",
    "changedFiles", "gates", "cases", "coverage",
    "artifacts", "hashes", "signoff"
  ],
  "properties": {
    "schemaVersion": { "const": "1.0" },
    "taskId": { "type": "string", "pattern": "^M[0-4]-T[0-9]{2}$" },
    "runId": { "type": "string", "pattern": "^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{7,}$" },
    "milestone": { "enum": ["M0", "M1", "M2", "M3", "M4"] },
    "status": {
      "enum": ["BLOCKED", "RED", "PENDING-ACCEPTANCE", "ACCEPTING", "PENDING-FIX", "PENDING-REVIEW", "GREEN"],
      "description": "GREEN 只能由 acceptance-agent 在验收结论为 approved 后写入"
    },
    "reqs": {
      "type": "array", "minItems": 1,
      "items": { "type": "string", "pattern": "^F-[A-Z]{3}-[0-9]{2}$" }
    },
    "claim": {
      "type": "object",
      "required": ["claimPath", "pathsWrite", "pathsRead", "leaseUntil"],
      "properties": {
        "claimPath": { "type": "string" },
        "pathsWrite": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
        "pathsRead": { "type": "array", "items": { "type": "string" } },
        "leaseUntil": { "type": "string", "format": "date-time" }
      }
    },
    "implementer": {
      "type": "object",
      "required": ["id", "model", "startedAt"],
      "properties": {
        "id": { "type": "string", "minLength": 3 },
        "model": { "type": "string" },
        "startedAt": { "type": "string", "format": "date-time" }
      }
    },
    "git": {
      "type": "object",
      "required": ["branch", "baseSha", "headSha", "baseGreenTag"],
      "properties": {
        "branch": { "type": "string", "pattern": "^feat/[a-z0-9]+(?:-[a-z0-9]+)*-M[0-4]-T[0-9]{2}(?:-r[0-9]+)?$" },
        "baseSha": { "type": "string", "pattern": "^[0-9a-f]{40}$" },
        "headSha": { "type": "string", "pattern": "^[0-9a-f]{40}$" },
        "baseGreenTag": { "type": "string", "pattern": "^green/M[0-4]-T[0-9]{2}/" }
      }
    },
    "env": {
      "type": "object",
      "required": ["os", "arch", "node", "pnpm", "electron", "vitest", "playwright", "environmentId"],
      "properties": {
        "os": { "type": "string" }, "arch": { "enum": ["arm64", "x64"] },
        "node": { "type": "string", "pattern": "^22\\.15\\." },
        "pnpm": { "type": "string", "pattern": "^9\\.12\\." },
        "electron": { "type": "string", "pattern": "^35\\." },
        "vitest": { "type": "string", "pattern": "^2\\." },
        "playwright": { "type": "string", "pattern": "^1\\.48\\." },
        "environmentId": { "type": "string", "description": "参考机型标识，如 macos-14-m2" },
        "cpuModel": { "type": "string" }, "memoryGb": { "type": "integer" },
        "diskType": { "type": "string" }
      }
    },
    "changedFiles": {
      "type": "array", "minItems": 1,
      "items": {
        "type": "object",
        "required": ["path", "changeType", "sha256", "additions", "deletions", "inClaimScope"],
        "properties": {
          "path": { "type": "string" },
          "changeType": { "enum": ["added", "modified", "deleted", "renamed"] },
          "sha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" },
          "additions": { "type": "integer", "minimum": 0 },
          "deletions": { "type": "integer", "minimum": 0 },
          "inClaimScope": { "type": "boolean" }
        }
      }
    },
    "gates": {
      "type": "array", "minItems": 1,
      "items": {
        "type": "object",
        "required": ["id", "command", "cwd", "startedAt", "durationMs", "timeoutMs", "exitCode", "result", "logPath", "logSha256"],
        "properties": {
          "id": { "enum": ["G0", "G1", "G2", "G3", "G4"] },
          "name": { "type": "string" },
          "command": { "type": "string", "minLength": 1 },
          "cwd": { "type": "string" },
          "startedAt": { "type": "string", "format": "date-time" },
          "durationMs": { "type": "integer", "minimum": 0 },
          "timeoutMs": { "type": "integer", "minimum": 1 },
          "exitCode": { "type": "integer" },
          "result": { "enum": ["pass", "fail", "blocked", "not-run"] },
          "failureClass": { "enum": ["IMPL", "TEST", "ENV", "REQ"] },
          "logPath": { "type": "string" },
          "logSha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" },
          "retryOf": { "type": "string" }
        },
        "allOf": [
          { "if": { "properties": { "result": { "enum": ["fail", "blocked"] } }, "required": ["result"] },
            "then": { "required": ["failureClass"] } },
          { "if": { "properties": { "result": { "const": "pass" } }, "required": ["result"] },
            "then": { "properties": { "exitCode": { "const": 0 } } } }
        ]
      }
    },
    "cases": {
      "type": "array", "minItems": 1,
      "items": {
        "type": "object",
        "required": ["tcId", "gate", "status", "durationMs", "assertionCount"],
        "properties": {
          "tcId": { "type": "string", "pattern": "^TC-[A-Z]{3,4}-[0-9]{2}-[A-Z]$" },
          "gate": { "enum": ["G1", "G2", "G3", "G4"] },
          "status": { "enum": ["pass", "fail", "blocked", "skipped-illegal"] },
          "durationMs": { "type": "integer", "minimum": 0 },
          "assertionCount": { "type": "integer", "minimum": 0 },
          "evidencePath": { "type": "string" }
        }
      }
    },
    "coverage": {
      "type": "object",
      "required": ["scope", "lines", "branches", "thresholds", "pass"],
      "properties": {
        "scope": { "type": "string" },
        "lines": { "$ref": "#/$defs/ratio" },
        "branches": { "$ref": "#/$defs/ratio" },
        "diffLines": { "$ref": "#/$defs/ratio" },
        "thresholds": {
          "type": "object",
          "required": ["lines", "branches", "diffLines"],
          "properties": {
            "lines": { "type": "number" }, "branches": { "type": "number" }, "diffLines": { "type": "number" }
          }
        },
        "pass": { "type": "boolean" },
        "reportPath": { "type": "string" }
      }
    },
    "perf": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["metricId", "value", "unit", "samples", "environmentId", "comparable", "threshold", "pass"],
        "properties": {
          "metricId": { "type": "string", "pattern": "^P-[0-9]{2}|NFR-PERF-[0-9]{2}$" },
          "value": { "type": "number" },
          "unit": { "enum": ["ms", "s", "MB", "GB", "%", "count"] },
          "samples": { "type": "integer", "minimum": 5 },
          "median": { "type": "number" }, "p95": { "type": "number" },
          "baseline": { "type": "number" }, "deltaPct": { "type": "number" },
          "environmentId": { "type": "string" },
          "comparable": { "type": "boolean" },
          "threshold": { "type": "number" },
          "pass": { "type": "boolean" }
        }
      }
    },
    "visual": {
      "type": "object",
      "required": ["mode"],
      "properties": {
        "mode": { "enum": ["pixel", "structural", "none"] },
        "baselineId": { "type": "string" },
        "diffPct": { "type": "number" },
        "maxBoxDeltaPx": { "type": "number" },
        "diffBlockPx": { "type": "integer" },
        "tolerance": {
          "type": "object",
          "properties": {
            "boxPx": { "type": "number" }, "channelDelta": { "type": "integer" },
            "diffPct": { "type": "number" }, "animWindowMs": { "type": "integer" }
          }
        },
        "humanSignoff": {
          "type": "object",
          "required": ["signedBy", "at", "screenshotSha256"],
          "properties": {
            "signedBy": { "type": "string" },
            "at": { "type": "string", "format": "date-time" },
            "screenshotSha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" }
          }
        }
      }
    },
    "artifacts": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["type", "path", "sha256", "bytes"],
        "properties": {
          "type": { "enum": ["log", "junit", "coverage", "screenshot", "video", "trace", "perf", "sbom", "diff"] },
          "path": { "type": "string" },
          "sha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" },
          "bytes": { "type": "integer", "minimum": 0 }
        }
      }
    },
    "rollback": {
      "type": "object",
      "required": ["applicable", "steps"],
      "properties": {
        "applicable": { "type": "boolean" },
        "steps": { "type": "array", "items": { "type": "string" } },
        "lastGreenTag": { "type": "string" },
        "reason": { "type": "string" }
      }
    },
    "testsLockWaivers": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["path", "ticket", "verifierId"],
        "properties": { "path": { "type": "string" }, "ticket": { "type": "string" }, "verifierId": { "type": "string" } }
      }
    },
    "hashes": {
      "type": "object",
      "required": ["testsLockSha256", "bundleSelfSha256"],
      "properties": {
        "testsLockSha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" },
        "bundleSelfSha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" }
      }
    },
    "signoff": {
      "type": "object",
      "required": ["implementer", "acceptance"],
      "properties": {
        "implementer": { "$ref": "#/$defs/sig" },
        "acceptance": {
          "type": "object",
          "required": ["id", "at", "sig", "verdict", "contextIsolation", "recordPath"],
          "properties": {
            "id": { "type": "string", "minLength": 3 },
            "at": { "type": "string", "format": "date-time" },
            "sig": { "type": "string", "minLength": 16 },
            "verdict": { "enum": ["approved", "conditional", "rejected"] },
            "contextIsolation": { "const": true },
            "recordPath": { "type": "string", "pattern": "^docs/acceptance/" },
            "items": {
              "type": "array",
              "items": {
                "type": "object",
                "required": ["code", "type", "text"],
                "properties": {
                  "code": { "type": "string", "pattern": "^(AI|BI)-[0-9]{2}$" },
                  "type": { "enum": ["AI", "BI"] },
                  "text": { "type": "string", "minLength": 1 },
                  "owner": { "type": "string" },
                  "due": { "type": "string", "format": "date" }
                }
              }
            }
          }
        }
      },
      "description": "两个 id 必须不同；同 id = 自签，整包作废；verdict 与顶层 status 必须一致（approved↔GREEN，conditional↔PENDING-FIX，rejected↔RED）"
    },
    "amendments": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["at", "reason", "signedBy"],
        "properties": { "at": { "type": "string", "format": "date-time" }, "reason": { "type": "string" }, "signedBy": { "type": "string" } }
      }
    }
  },
  "$defs": {
    "ratio": {
      "type": "object",
      "required": ["covered", "total", "pct"],
      "properties": {
        "covered": { "type": "integer", "minimum": 0 },
        "total": { "type": "integer", "minimum": 0 },
        "pct": { "type": "number", "minimum": 0, "maximum": 100 }
      }
    },
    "sig": {
      "type": "object",
      "required": ["id", "at", "sig"],
      "properties": {
        "id": { "type": "string", "minLength": 3 },
        "at": { "type": "string", "format": "date-time" },
        "sig": { "type": "string", "minLength": 16 }
      }
    }
  }
}
```

### 5.2 生成与校验

| 动作 | 命令形态 | 说明 |
|---|---|---|
| 采集 | `pnpm evidence:collect --task <taskId> --run <runId> --out docs/acceptance/<module>/<date>-<version>/` | 脚本待 M0-T04 落地；缺失时按 schema 手工填写，并由 verifier 逐字段核对 |
| 校验 | `pnpm gate:evidence-verify <dir>/report.json` | schema + 必填 + 哈希 + 身份 + 退出码一致性 + 命令与门禁表一致 |
| 签名 | `pnpm gate:evidence-sign --identity acceptance` | 仅 acceptance-agent 身份可签；签名写 `bundle.sig` |
| 复算 | `pnpm gate:evidence-replay <dir> --sample 1` | 随机抽 1 条命令独立复跑，退出码必须一致 |

1. 自哈希：`hashes.json` 记录除自身与 `bundle.sig` 外全部文件的 sha256；`bundleSelfSha256` = `hashes.json` 的 sha256。
2. 只允许追加：`report.json` 修改只能通过 `amendments[]`（含原因、时间、签名）；直接改原始字段 → 整包作废。
3. `status=GREEN` 只能由 acceptance-agent 在 `verdict=approved` 后写入；implementer 写入 GREEN 即视为自签，整包作废并 RED。

### 5.3 保留期与脱敏

| 内容 | 保留期 | 依据 |
|---|---|---|
| `docs/acceptance/**/*.md`（验收记录） | 永久（随仓库） | 可追溯性 |
| 证据目录（report/log/junit/coverage/perf） | 90 天（G0–G2）/ 180 天（G3–G4） | 对齐 `NFR-SEC-14` 审计 180 天 |
| 截图/录屏/trace 大文件 | 90 天，之后归档至制品库，仅留哈希与路径 | 控制仓库体积 |
| 发布版本证据 | 随制品永久，至少保留 5 个版本 | `spec/16 §8` |

脱敏要求（`AGENTS.md §7` 红线）：
1. 证据包只存相对路径、哈希、退出码、数值；不存代码正文、提示词、密钥、令牌。
2. 命令日志超过 200 行时只保留头 100 + 尾 100，并标注 `truncated`。
3. 日志命中密钥正则 → 证据包作废，按 Blocker 处理。

### 5.4 不合格证据包（7 种，命中即 RED）

| # | 反例 |
|---|---|
| 1 | 有截图/报告但缺 `exitCode` |
| 2 | 只有一句"已测试通过"，无命令与日志 |
| 3 | 覆盖率只有百分比，无分子/分母 |
| 4 | 性能数值无采样次数、无 `environmentId`、无 `comparable` |
| 5 | 记录的命令与实际执行命令不一致（审计比对） |
| 6 | 签名缺失，或实现方与验收方 id 相同 |
| 7 | 文件哈希与实际内容不符 |

---

## 6. 独立性约束（防自欺）

### 6.1 角色分离的强制边界

| 行为 | implementer | verifier | acceptance-agent |
|---|---|---|---|
| 写 `src/**` | 可 | 否 | 否 |
| 写 `test/**` / `fixtures/**` / `perf/**` | **否** | 可 | 否（除补用例，需 verifier 身份） |
| 改阈值 `ops/gates/thresholds.yaml` | **否** | 否 | 否（仅 arbiter） |
| 写 `docs/acceptance/**` | 只写 `report.md` | 否 | 可 |
| 签 `signoff.acceptance` | **否** | 否 | 可 |
| 置 `GREEN` / `verified` | **否** | 否 | 可 |

### 6.2 `test/**` 哈希锁

1. `tests.lock.json` 覆盖 `test/**`、`fixtures/**`、`perf/**`、`ops/gates/thresholds.yaml`，内容 `{路径: sha256}`。
2. G0 执行 `pnpm gate:tests-lock --verify`；漂移必须附 `verifier-ticket` 并写入 `report.json.testsLockWaivers[]`。
3. 更新流程：verifier 单独 PR（分支 `test/<taskId>-acceptance`），**禁止**在同一 PR 同时改 `src/**` 与 `test/**`。
4. 实现方修改锁文件 → 审计事件 `tests.lock.tampered`，任务 RED。

#### 6.2.5 锁文件变更的票据闸门（结构性防复发）

针对 M2/B1 反复出现的"实现方自签锁"，在钩子层增加硬规则，任何提交只要变更
`tests.lock.json`，就必须同时满足下列全部条件，否则在本地即被阻断（不依赖事后审计）：

1. **票据文件**：暂存区存在 `reports/tickets/<id>.json`，字段 `ticketUrl`（http/https URL）、
   `signedBy`（不得以 `impl-` 开头，即不得为实现方身份）、`signedAt`（ISO 8601）、
   `artifactSha256`（64 位小写十六进制，且必须等于暂存 `tests.lock.json` 的 sha256）。
2. **提交尾注**：提交信息含独立一行 `Verifier-Ticket: <id>`，且 `<id>` 与票据文件名一致。
3. **去签署例外**：变更后的锁与权威基线（`origin/main`，缺失时回退 PR 基线 commit）
   字节级完全一致时放行——这条仅用于"回退到基线/撤销自签"，不构成签署。
4. **实现位置与分工**：校验器为 `scripts/gates/verifier-ticket.mjs`；
   `scripts/git-hooks/pre-commit` 执行 `--staged`（校验票据与哈希），
   `scripts/git-hooks/commit-msg` 执行 `--commit-msg`（校验尾注）。
   因 git 在 pre-commit 阶段尚未生成本次提交信息，尾注校验只能放在 commit-msg。
5. **自测**：`node scripts/gates/verifier-ticket.mjs --self-test` 覆盖正反例——
   无票据改锁拒绝、仅改空白/格式拒绝、带临时票据放行、回退基线放行。
6. 该规则只增不减；`--no-verify` 仍是已知缺口，需由 CI 的 `gate:tests-lock --verify` 兜底。

### 6.3 禁止跳过门禁与 skip 用例

1. 静态扫描（计数必须为 0）：`.skip`、`.only`、`.todo`、`test.fails`、`--changed`、`--passWithNoTests`、`|| true`、`--no-verify`、`--force`。
2. 运行时：JUnit 中 `skipped > 0` 即失败；环境缺失导致的跳过记 `blocked`，不得记 pass。
3. 禁止改 `vitest.config`/`playwright.config` 的 `exclude`/`testTimeout`/`retries` 规避；配置本身受 tests 锁保护。
4. Playwright 门禁 `retries = 0`；本地允许 1 次，但 CI 只认首次结果。

### 6.4 禁止自签验收

1. 必签两方：implementer + acceptance-agent，`id` 必须不同；单签 → `PENDING-REVIEW`。
2. 发布类任务（M4-T14/T16/T17）追加第三方签名（安全/法务），且不得由研发兼任（`05 §6.2`）。
3. implementer 在 PR 描述、注释、报告里写"已完成/已通过/已验收" → 一律按 `acceptance.self_signed` 处理：任务 RED，PR 关闭。

### 6.5 阈值只读

1. 阈值唯一来源：`ops/gates/thresholds.yaml`，取值依据 `spec/16` 与本规范第 3/7/8 节。
2. 变更需 arbiter 书面批准 + `ADR` 或变更记录；变更后必须重跑全部受影响任务。
3. implementer 改阈值 = 篡改（`gate.threshold.tampered`），任务 RED，且需回滚阈值改动。

### 6.6 可疑通过的 7 条触发与复核

| # | 触发条件（阈值化） | 复核动作 |
|---|---|---|
| C1 | 单任务行覆盖率跳升 >20 个百分点 | 抽查新增用例是否真断言业务行为 |
| C2 | 用例数不变、断言数下降 ≥20% | 比对前后 AST 断言计数，缺一即不通过 |
| C3 | 分支覆盖率下降但总体绿 | 要求补分支用例或说明为何不可达 |
| C4 | 单命令耗时骤降 >50% | 检查是否被缓存/短路/跳过 |
| C5 | 同一命令两次结果不一致（flaky） | 标 flaky、隔离、不计入绿 |
| C6 | 证据缺 `logSha256` 或日志为空 | 证据包作废 |
| C7 | tests 哈希漂移无工单 | 任务 RED，直到 verifier 补工单 |

处置：命中任一 → `PENDING-REVIEW`，12 小时内由 verifier 复核，输出"通过/不通过 + 理由 + 新增用例"；未复核不得合入。

### 6.7 flaky 处置

1. 同一用例连续 2 次结果不同 → 标 `flaky`，移出主套件（quarantine），不计入绿。
2. 48 小时内修复；两次修复失败需 verifier 工单方可删除用例。
3. flaky 率写入每日报告；>2% 触发门禁体检（检查时钟/网络/随机源）。

---

## 7. 视觉回归策略

> 整改注记（2026-11-03，Sam @sam）：删除原"像素差/时长差"基线口径。视觉验收只保留结构断言 + 人工签核，与 `spec/21` §9 一致；**不得以像素级一致作为交付或验收标准**。

### 7.1 结构基线（自有基线，非第三方基线）

| 项 | 取值 |
|---|---|
| 采集对象 | **本产品自身**的历史构建产物（`test/visual/baselines/<platform>/<case>.png`），不采集任何第三方界面 |
| 采集窗口 | 1440×900；DPR 1 与 2 各一套 |
| 动画 | `animations: "disabled"`；过渡类用例允许 ±40ms 采样窗（仅用于稳定截图，不作为通过判据） |
| 光标/输入法 | 隐藏光标，聚焦态固定 |
| 字体 | 固定字体族与版本；`-webkit-font-smoothing: antialiased` |
| 通过判据 | 仅用于**自有版本间的回归**（防止本次改动意外改变已批准结构）；与第三方产品的相似度**不进入判据** |

### 7.2 结构断言 + 人工签核（唯一通过与不通过的判定方式）

必须同时完成三类断言：

1. **布局盒模型**：关键元素 `boundingBox` 与设计令牌推导值偏差 ≤2px；间距/圆角/边框宽度断言等于 `packages/ui-kit` token 值。
2. **可访问性树**：`page.accessibility.snapshot()` 的 `(role, name)` 集合与期望快照**完全相等**（顺序无关）；缺失或多出均失败。
3. **关键字号/行高/间距 token**：断言 `font-size`、`line-height`、`gap`、`padding` 的计算值 ∈ token 白名单。

人工评审签核（缺一不可）：
- 由设计或 requester 在 `visual.humanSignoff` 中签名，附截图 sha256 与时间；
- 未签核 → `PENDING-ACCEPTANCE` 不得转 GREEN；
- 签核记录写入验收记录 §缺口/A 项，并同时核对品牌资产独立性（自有颜色/图标/字体，见 `spec/21` §9.2）。

### 7.3 禁止表述（出现在 PR/报告/验收记录中即不通过）

> 以下为**禁用表述清单**，仅作为检查项出现；除此之外的任何段落都不得复述这些说法。

- "像素级一致"、"像素级还原"、"1:1 复刻"、"与参考产品完全一致"、"视觉无差异"（这些词只能出现在本"禁止清单"中，作为被检查对象出现，不得用于任何论断）。
- 无基线时统一表述：**"结构一致（盒模型/可访问性树/token 断言通过），视觉待人工确认"**。
- 有基线但仅部分页面覆盖时，必须写清覆盖页面清单与未覆盖页面，不得整体声称"视觉一致"。

### 7.4 基线治理

1. 路径：`test/visual/baselines/<platform>/<case>.png` + `baseline.lock.json`（含哈希、采集环境、批准人、日期）。
2. 仅 verifier + 设计可更新基线；更新必须单独 PR，PR 说明差异原因与影响页面清单。
3. 基线更新后必须重跑同批次用例，全绿才算更新成功。

---

## 8. 性能与环境门禁

### 8.1 固定环境（引用 `spec/16 §5.1`）

| 平台 | 配置 |
|---|---|
| macOS | MacBook Pro M2 / 16GB / 512GB SSD / macOS 14 |
| Windows | i7-12700 / 16GB / NVMe / Windows 11 23H2 |

工具链：Node **22.15.x**、pnpm **9.12.x**、Electron **35.x**、Vitest **2.x**、Playwright **1.48.x**（`AGENTS.md §1`）。

### 8.2 指标、采样与阻断

| 指标 | 阈值 | 采样 | 阻断范围 |
|---|---|---|---|
| P-01 冷启动到可交互 | P95 ≤5s | 5 次取中位数 | 发布 |
| P-02 首字客户端开销 | ≤300ms | 20 次 | 发布 |
| P-05 全量索引 100k | ≤15min（后台） | 1 次 | 大仓库试点 |
| P-06 增量索引单文件 | P95 ≤300ms | 30 次 | indexer 相关 PR |
| P-07 文本搜索 | P95 ≤300ms @100k | 30 次固定查询集 | 发布 |
| P-08 常驻内存 | ≤2.5GB（2 任务 + 1 万文件） | 5 分钟 RSS 采样 | 发布 |
| P-09 单次 IPC | ≤1MB | 契约测试 | PR |
| P-11 安装包 | ≤180MB | 单次构建 | 发布 |
| 补充 | 空闲 ≤450MB（NFR-PERF-28）；Agent 重任务 ≤1.8GB（NFR-PERF-30）；checkpoint 100MB ≤5s（NFR-PERF-13）；回滚 100MB ≤5s（NFR-PERF-14）；diff 渲染 5000 行 ≤1.0s（NFR-PERF-11）；停止 ≤300ms（NFR-PERF-08）；命令终止 ≤500ms（F-AGT-07） | 按条目声明 | 对应模块 PR |

劣化规则：**>10% 阻断**；5%–10% 需书面说明并登记技术债（`spec/16 §5.2`）。

### 8.3 测量方法

1. harness 输出 `perf.json`：`{metricId, samples[], median, p95, environmentId, cpuModel, memoryGb, diskType, ts}`；缺 `samples` 即无效。
2. 首字必须拆分：客户端开销 = 前端打点 → 请求发出；模型 TTFT 单列，不得混算（`03 §1.3`）。
3. 索引以 indexer 日志计时；内存为 RSS，进程集合 = 主 + 渲染 + 插件宿主 + Agent 运行时 + 索引进程。
4. 冷启动前清系统缓存；每项 5 次取中位数；记录 CPU/内存/磁盘占用。
5. 结果与"上一 green 基线"对比，基线存 `perf/baselines/<environmentId>.json`。

### 8.4 环境漂移

1. 采集时记录 `cpuModel/arch/os/diskType`；与参考环境不一致 → `comparable=false`。
2. `comparable=false` 的结果**不得作为通过依据**，只能作参考，必须回参考机重跑。
3. CI runner 标签固定 `macos-14-m2` / `win11-i7-12700`；标签缺失 → 该门禁 `BLOCKED-ENV`。

### 8.5 测试环境隔离

1. `ASTER_ENV=test` 才允许录制；回放模式 egress 拒绝全部外连并断言 0 请求（`spec/16 §2.4`）。
2. 固定 `FakeClock`、固定 `seed`、可预测 ID（`call_0001`）；每用例独立临时目录，结束哈希比对。
3. 禁止使用真实用户代码/密钥/个人信息（`spec/16 §9`）。

---

## 9. 失败处理与升级

### 9.1 四类失败与判定

| 类别 | 判定证据 | 处置 | 上限 |
|---|---|---|---|
| `IMPL` 实现错 | 断言在参考环境稳定失败，且基线代码通过同一用例 | 修实现 | 3 轮 |
| `TEST` 测试错 | 用例违反 spec 或断言写错，由 verifier 确认 | verifier 工单后修用例 | 1 次 |
| `ENV` 环境错 | 同命令在参考环境可复现通过；附环境差异证据 | 修环境 / 重试 | 机器重试 2 次 |
| `REQ` 需求错 | 验收要点矛盾、不可判定、阈值不可达 | 立即停，`NEEDS DECISION` | 0 |

禁止把失败标为 `unknown` 后直接重试；`failureClass` 必填。

### 9.2 停止并上报人的 7 个条件

1. 需要修改 `test/**`、阈值或验收要点；
2. 同一失败 3 轮无进展；
3. 触碰 `AGENTS.md §7` 任一红线；
4. 需要跨里程碑架构变更（需 ADR）；
5. 需求与 spec 冲突且无法按优先级裁决；
6. 缺环境/缺凭据 ≥1 工作日；
7. 单任务 wall clock >4 小时。

### 9.3 升级时限

| 级别 | 上报对象 | 时限 |
|---|---|---|
| Blocker（数据丢失/越权/代码外发/无法启动） | arbiter + 安全 | 立即，30 分钟内响应 |
| Critical（核心闭环不可完成/回滚失败） | arbiter | 2 小时 |
| Major | 模块负责人 | 1 工作日 |
| REQ 类 | requester + arbiter | 立即，4 小时内给结论 |

### 9.4 回滚到上一个绿色提交

1. 依据 `green/<taskId>/<runId>` tag；**禁止** `reset --hard` 改 main 历史，**禁止** force push（`AGENTS.md §5`）。
2. 流程：

```bash
git fetch --tags
git tag -l 'green/M3-T08/*' | sort | tail -1     # 取最近绿
git switch -c fix/M3-T08-recover origin/main
git revert --no-commit <red-commit-1> <red-commit-2>
# 冲突一律以绿版本为准，冲突文件写入 rollback.json
pnpm typecheck && pnpm test:unit && pnpm test:contract && pnpm test:integration
```

3. 回滚后必须重跑 G0–G3（涉及发布则含 G4），并生成新的证据包，`rollback` 字段记录 `lastGreenTag`、`steps`。
4. DB 迁移只允许新增修正迁移，禁止修改历史迁移；必须保证上一版本可打开新库（`spec/16 §7.5`）。
5. 回滚后 24 小时内复盘；同类问题第二次出现必须新增门禁检查项。

---

## 10. 报告格式

### 10.1 单任务报告（`report.md` 固定字段，缺一即不完整）

| 字段 | 必填 | 说明 |
|---|---|---|
| 任务 ID / 分支 / base..head | 是 | sha 全写 |
| 状态 | 是 | 仅限 2.3 的枚举；**不得写"基本完成"** |
| `reqs[]` 与 TC 覆盖（pass/total） | 是 | 精确到 TC 编号 |
| 各级门禁：命令、退出码、耗时 | 是 | 逐条列，不得合并 |
| 覆盖率（行/分支，含分子分母） | 是 | 数值，不是"已达标" |
| 性能（指标、数值、基线、Δ%） | 性能任务必填 | 无采样次数视为缺失 |
| 视觉模式（pixel/structural/none）+ 签核 | UI 任务必填 | 无基线时附人工签核 |
| 证据路径 + 包哈希 | 是 | `docs/acceptance/<模块>/<日期>-<版本>/` |
| 变更文件数 / 越界写 | 是 | 越界必须为 0 |
| 回滚步骤 | 是 | 或"不适用"+理由 |
| 未闭环风险与下一步 | 是 | 对应 34 的缺口 |
| 签名 | 是 | implementer + acceptance-agent（id 不同） |

### 10.2 每日报告（固定字段）

| 字段 | 口径 |
|---|---|
| 日期 / 覆盖任务 | UTC+8 |
| claimed / ACCEPTING / GREEN / RED / BLOCKED / PENDING-ACCEPTANCE / PENDING-FIX / PENDING-REVIEW | 计数 |
| 失败分类分布 | IMPL / TEST / ENV / REQ 各占比 |
| flaky 率 | flaky 用例数 ÷ 执行用例数（阈值 ≤2%） |
| 覆盖率趋势 | 较昨日 Δ（百分点） |
| 性能趋势 | 关键指标 Δ%（标注 comparable） |
| 证据完整性抽检 | 抽 10%，篡改 0 |
| Top3 阻塞 + 责任人 + 需决策项 | 各一行，含截止 |
| 缺口变化 | 34 中 `gap` 数量增减与新增编号 |
| 验收结论分布 | 通过 / 有条件通过 / 不通过 计数 |

### 10.3 机器可读

`daily/<YYYY-MM-DD>/report.json` 字段与 10.2 一一对应；人读版由脚本生成，禁止手写（手写版不得作为决策依据）。

### 10.4 状态语义

`GREEN` 只代表"本次门禁范围通过"；需求验收以 34 矩阵的 `verified` 为准。二者不可混用。

`ACCEPTING` 是「验收代理已领取、尚未出具三态结论」的过渡状态，与 28 §6 的三态结论（通过 / 有条件通过 / 不通过）严格对齐：领取即 `ACCEPTING`，出具结论后转 `GREEN` / `PENDING-FIX` / `RED`，不得停留在 `ACCEPTING` 超过 12 小时（28 §6.1-2）。

---

## 11. Agent 自检清单

**运行前**：读相关 spec 章节 → 逐条核对 DoR R1–R9 → 领 claim → 建分支 → `pnpm gate:doctor`。

**运行中**：只改 claim 内路径 → 每轮跑对应级别门禁 → 不碰 `test/**`、不碰阈值、不改验收要点。

**提交前**：跑全部适用门禁 → 生成证据包 → 机器校验通过 → 提交 `PENDING-ACCEPTANCE`（**不写"完成"**）→ 更新 34 的 TC 状态（仅 `未实现 → 已实现`，不得写 `verified`）。

**提交后**：等待独立 acceptance-agent 结论；有条件通过则整改并复验；不通过则回滚或重做。

---

## 12. 与现有规范的关系

优先级：`AGENTS.md` > `spec/`（12/13/16/17） > 本规范 > `05 §1.3` 的 DoD（05 的 5 条是本规范的子集，按本规范执行）。

- 本文不新增产品需求，只新增"如何判定"。
- 流程编排（谁在何时调用哪个子代理、如何交接）由 `docs/spec/28-交付流程与子代理验收.md` 定义，本文只固定判据与字段（见 4.7）。
- 数值冲突时以 `spec/16` 为准。

---

## 13. 未闭环事项

| 编号 | 事项 | 影响 | 计划 |
|---|---|---|---|
| U-01 | 逐条 F → WBS 任务映射未建立（`07 IC-04`） | 领取需人工补 `reqs[]` | M0-T04 前由 requester 补齐并登记 34 |
| U-02 | 门禁脚本未实现：`lint:deps`、`scan:secrets`、`gate:tests-lock`、`gate:no-skip`、`gate:ipc-ledger`、`gate:scope`、`evidence:*` | G0 无法自动判定，按 fail-closed 记阻塞 | M0-T04 |
| U-03 | 视觉回归与 a11y 工具未选型 | G4 视觉门禁不可执行 | M3-T08 前 |
| U-04 | CI 参考机型未落实 | 性能结果 `comparable=false` | M0-T12 |
| U-05 | acceptance-agent 独立密钥与上下文隔离机制未实现 | 单 Agent 只能到 `PENDING-REVIEW` | M0-T04 |
| U-06 | 28 号文档已发布 v0.1（模块边界、A-01–A-12、三态、归档字段、红线） | 本文 4.3 的 AG 编号已映射到 A 编号；若 28 后续改版，需重新对齐一次映射表 | 28 每次改版时 |

---

## 14. 版本与作者

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1 | 2026-11-02 | 首版：任务领取、DoR/DoD、G0–G4、两道闸与子代理验收、证据包 schema、防自欺、视觉/性能门禁、失败升级、报告格式 | Sam（@sam） |
| v0.1.1 | 2026-11-03 | 按 35 §10 裁决修订：分支统一 `feat/<模块>-<任务号>`（废止 `agent/` 前缀）；状态机补 `ACCEPTING`（验收中）；单任务文件数上限 12 → 10 | Sam（@sam） |
