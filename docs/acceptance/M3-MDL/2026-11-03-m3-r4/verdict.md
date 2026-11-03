# M3-MDL 第四轮定点复核（m3-r4）验收结论

- **复核对象**：PR #6 / 分支 `feat/m3-gateway-identity` / 最终 HEAD `1d35e55`（代码 HEAD `354717b`，merge commit `b9772c9`，父 `c835c54` + `a81f748`），**未合并**
- **上一轮基线**：`2026-11-03-m3-r3/verdict.md`（结论 GREEN）
- **隔离工作树**：`/tmp/m3-r4`（detached at `1d35e55`，复核结束时工作树干净）
- **复核方式**：不采信实现方自述，全部门禁在隔离工作树内自跑；`pnpm-lock.yaml` 因已知空 importer 缺陷被 `--frozen-lockfile` 写脏后已 `git checkout` 还原
- **复核人**：Sam（@sam）
- **结论：`PENDING-FIX`**

> **功能面与门禁全部为真、无行为缺陷；但两项非行为性返工未闭环前不判 GREEN：**
> 1. `contract-alignment.test.ts` 的对账是**单向**的——删除一个未被 TS 引用的码，`tsc` 与 47 条用例全绿（用户设定的「删一个码必须红」不成立）；
> 2. `ASTER-MODEL-STREAM-MALFORMED` 的 `retryable=true` **在 spec 中查无直接依据**，只能追溯到契约（`bc6f8b5`，M3 之前），属「实现服从契约」的循环论证；需补 spec/14 §4.4 一行或落 ADR 后方可定案。
>
> `gate:tests-lock` drift 69 仍按原纪律留合并阶段统一签，不构成 M3 返工。

---

## 0. 本轮独立实测汇总

| # | 核验点 | 命令/方法 | 实测 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | merge 真实性 | `git log --parents -1 b9772c9` | 父 = `c835c54` + `a81f748` | 真 |
| 2 | 关键路径对 main 空 diff | `git diff a81f748..1d35e55 -- packages/contracts apps/desktop/src/preload vitest.config.ts tests.lock.json package.json pnpm-lock.yaml` | **0 行** | 真 |
| 3 | 唯一冲突面 | merge-base 双侧改动交集 | **仅 `vitest.config.ts`**，取值 = main | 真 |
| 4 | 4 项原有 retryable | 源码/契约逐项 | 全部 `false`，未被改动 | 真 |
| 5 | STREAM-MALFORMED 依据 | 全 `docs/spec` 检索 | **0 命中**；§7.5 只到 class 粒度 | **缺依据** |
| 6 | 第二份定义消除 | 变异测试 4 组 | 改值红 / 删被引用码红 / **删未引用码绿** / 加未登记码红 | **部分成立** |
| 7 | 闭集有效性 | 探针 + 源码扫描 | 80 码、去重 80、注册表 80；M3 实际 19 码全在闭集 | 真 |
| 8 | 门禁自算 | 全量自跑 | tsc×3/eslint/prettier/vitest 38·319/覆盖率 94.3·82.1/ipc 16/scope 166/no-skip/secrets/identity 4·28 全 exit 0 | 真 |
| 9 | tests-lock | 自跑 | `locked=23 checked=89 testFiles=47 drift=69` = **66 new + 3 changed** | 真（口径需更正） |
| 10 | 证据包 | `evidence-verify` + 自算哈希 | exit 0，20/20，`acceptance=null`，15 gate / 8 cases | 真 |
| 11 | 越界 | 143/166 文件分类 | 根目录文件 **0**、M1/M2 业务目录 **0**、越界 **0** | 无越界 |

---

## 1. 合并真实性（真）

```
commit b9772c98d194fadcf34eb7b1bf37be2bd1f8a5ba  c835c54e6a818ea969fee9602d9a6d6fd4c17ea6 a81f74879dfdfadea74ccd362977db7734ebe958
Merge: c835c54 a81f748
```

- merge-base = `fd61e12`；**双侧都改过的文件只有 1 个：`vitest.config.ts`**，合并结果与 `a81f748` 逐字节相同。
- 用户点名的 6 条路径（`packages/contracts`、`apps/desktop/src/preload`、`vitest.config.ts`、`tests.lock.json`、`package.json`、`pnpm-lock.yaml`）对 `a81f748` 的 diff **全为空**。
- M3 单侧改动 142 个文件在 merge commit 中**零篡改**（逐文件比对 `c835c54` 与 `b9772c9`，异常 0）；merge 之后的 8 个提交中，代码提交只有 `d3a43a8`（错误码表）与 `354717b`（prettier 格式化），其余 7 个是 `docs(reports)`，`354717b..1d35e55` 非 reports 改动 **0 行**。
- 合并后 `vitest.config.ts` 仍是 main 版：`include` 含 `services/**/*.test.ts` 与 `packages/agent-runtime/src/**/*.ts`，`exclude` 无新增项，覆盖率分母含 M3 三包与主进程 services。

⇒ 「唯一冲突是 `vitest.config.ts`、取 main 版本、根配置零改动」**属实**。

---

## 2. `ASTER-MODEL-STREAM-MALFORMED` 的独立裁决（**缺规范依据**）

### 2.1 规范侧事实

- `grep -rn "STREAM-MALFORMED" docs/spec/` → **0 命中**。spec 从未逐码规定该错误码的重试性。
- spec/14 §4.4「错误映射表」只列了 12 行现象（400/401/402/429/422/5xx/网络/首字节超时/流空闲断流/内容审核/取消），**没有"SSE 帧非法/结构损坏"这一行**。
- spec/14 §7.5 是 **class 粒度**：`server`（典型来源 5xx）可重试且要求 `partial=false`；`unknown`（映射不到）不可重试；并明写「`retryableHint` 只是网关建议，最终以本表与运行时策略为准；**两者冲突时取更保守的一侧（不重试）**」。
- spec/17 ADR-025：网关内部不得重试，重试由运行时执行，且 **`partial=true` 时禁止重试**。

### 2.2 契约侧事实（非 M3 引入）

```
packages/contracts/src/errors.ts:337
['ASTER-MODEL-STREAM-MALFORMED', '模型流式响应结构损坏', true, ['retry'], true]
```

该行自 `bc6f8b5 feat(contracts): 错误码按域分组登记并补齐 M2 契约申请` 起即为 `true`，**不是 #8 改的，也不是 M3 改的**；M3 的 `false` 是实现侧漂移，`d3a43a8` 将其改为 `true`（该提交对 `errors.ts` 的语义改动**仅此 1 行**）。

### 2.3 裁决

1. **不能判为"合规修正"**：spec 未登记该现象，契约的 `true` 本身同样没有 spec 出处；"实现服从契约"是循环论证，不成立。
2. **也未构成"违反明文规范"**：若把该现象归入 `server`，§7.5 允许可重试；ADR-025 的 `partial=true` 禁令仍兜底，故无重复输出风险。
3. **归类本身没有依据**：`server` 的典型来源是 5xx，而"HTTP 200 上的协议级帧损坏"不在 §4.4 任何一行；若按 §7.5 的"保守侧"原则归入 `unknown`，则应为 `false`。这正是缺口所在。
4. **要求**（归属：契约负责人 / 集成方，**不是 M3 私改**）：合并前在 spec/14 §4.4 补一行——`流内 SSE 帧非法 JSON / 结构损坏 → ASTER-MODEL-STREAM-MALFORMED / server / 可重试但 partial=true 时禁止`；或在 spec/17 补一条 ADR 明确该归类。**文档闭环前，该项语义仍属无据**。
5. 合并后必须由运行时（M2/agent-runtime）按 ADR-025 校验 `partial`——M3 网关自身不重试（`gateway.ts` 无重试循环，仅随错误返回 `retryableHint`）。

### 2.4 另 4 项 retryable 未被动（真）

| 码 | 位置 | 当前值 |
| --- | --- | --- |
| `ASTER-MODEL-CONTEXT` | `packages/model-provider/src/errors.ts:25` | `false` |
| `ASTER-MODEL-UNKNOWN` | 同上 `:34` | `false` |
| `ASTER-FS-CHANGED` | `packages/contracts/src/errors.ts:296` | `false` |
| `ASTER-APPROVAL-EXPIRED` | 同上 `:267` | `false` |

---

## 3. 第二份定义是否真消除（**部分成立**）

### 3.1 已做到的部分

- `MODEL_ERRORS` 现为 `as const satisfies Partial<Record<ErrorCode, …>>`，**编译期闭集生效**：
  - 新增未登记码 `ASTER-MODEL-FOO` → `tsc` TS2353，exit 2；
  - 删除被 `classifyHttpStatus` 引用的 `ASTER-MODEL-CONTEXT` → `tsc` TS2322，exit 2。
- 运行时第二份"判断逻辑"确实不存在：`retryableHint` 只做字段透传（`errors.ts` → `gateway.ts`），网关内无任何重试分支，符合 ADR-025。
- 改值可被检出：把 `STREAM-MALFORMED` 改回 `false` → `contract-alignment.test.ts` 报「重试性漂移清单」失败（1 failed / 3 passed）。

### 3.2 未做到的部分（**本轮阻断项之一**）

- **值仍被复制了第二份**：`MODEL_ERRORS` 里 19 个 `retryableHint` 布尔值与 `ERROR_REGISTRY[code].retryable` 是两份独立存储，"唯一来源"只对**键集**成立，对**值**不成立（源码注释"唯一来源"属表述过强）。
- **对账是单向的**：`contract-alignment.test.ts` 遍历 `MODEL_ERRORS` 断言"本地 ⊆ 契约"，但没有断言"`M3_EMITTED_CODES` ⊆ `MODEL_ERRORS`"。实测变异：

```
删除 'ASTER-MODEL-CASSETTE-MISS'（未被 TS 类型引用）
→ tsc exit 0
→ packages/model-provider 8 文件 / 47 用例全过
```

  该码随后走 `lookup()` 的兜底 `{ unknown, retryableHint: false }`，恰好与契约 `false` 相同，因此**功能上无漂移，但测试强度不达标**——换成任何契约 `retryable=true` 且未被 TS 引用的码（如 `ASTER-MODEL-TOKEN-DRIFT`），删掉就会静默变成 `false` 而不报警。

### 3.3 最小修法（归属：M3 实现方）

在 `contract-alignment.test.ts` 第二条用例补 1 行反向断言（无需新增依赖、不改产品代码）：

```ts
expect(Object.keys(MODEL_ERRORS)).toEqual(expect.arrayContaining([...M3_EMITTED_CODES]));
```

同时把 `errors.ts:16-19` 的注释从"唯一来源"改为"码集唯一来源；`retryableHint` 值由用例与注册表逐项对账"。若希望彻底消除值的复制，可改为运行期 `ERROR_REGISTRY[code].retryable` 派生，但 `packages/model-provider/package.json` 目前**没有任何 dependencies**（仅类型导入，经 tsconfig paths 解析），需新增 workspace 依赖，属可选方案，非必须。

---

## 4. 闭集有效性与 `AUTH-2001…2012` 解释（成立）

- 探针实测：`ERROR_CODES.length=80`、`uniq=80`、`dup=[]`、`ERROR_REGISTRY` 键 80、`DEPRECATED_ERROR_CODES` 唯一项 `ASTER-FS-NOT-DIRECTORY`。
- 契约相对 main **零 diff**，故 80 码与 main 逐项一致（`bc6f8b5` 起登记，5 个 `ASTER-DEP-*` 命中 spec/30 §2.4）。
- M3 源码字面量扫描得 **19 码**，与用例 `M3_EMITTED_CODES` **19/19 无差集**：17 个 `ASTER-MODEL-*` + `ASTER-DEP-CREDENTIAL-MISSING` + `ASTER-DEP-PROFILE-NOT-FOUND`。
- `AUTH-2001…2012` 不在 `AppError` 闭集，**解释成立**：
  - 契约中 `ASTER-AUTH*` 命中 **0**；
  - spec/27 §9 明确这些是**身份网关 HTTP 层码**（行 353 起：HTTP 400/502/401/403/409/429/423/503），§9.1 规定对外映射到 spec/15 的符号码（`VALIDATION_FAILED`/`AUTH_INVALID`/…）；
  - `services/identity` 是独立 HTTP 服务，`packages/identity-client` 在客户端消费，IPC 侧 `AppError` 闭集不承担这层码。
- 需注意（非本轮阻断）：`packages/identity-client/src/view-model.ts` 的 `AUTH_RECOVERY` 是**第 3 份 retryable 值**（16 条 AUTH/ORG 码）。逐条比对 spec/27 §9，**当前值全部一致**（2006/2010/3003/3004 为 `false`，其余 `true`）；但 `view-model.test.ts` 仅 6 处断言到 `retryable`，未做 16 条表驱动锁定，建议后续补强。

---

## 5. 门禁自算（全部复现）

| 门禁 | 命令 | exit | 实测 |
| --- | --- | --- | --- |
| tsc node | `pnpm exec tsc -p tsconfig.node.json` | 0 | 0 输出 |
| tsc renderer | `pnpm exec tsc -p tsconfig.renderer.json` | 0 | 0 输出 |
| tsc identity | `pnpm exec tsc -p services/identity/tsconfig.json` | 0 | 0 输出 |
| eslint | `pnpm run lint` | 0 | — |
| prettier | `pnpm exec prettier --check .` | 0 | — |
| vitest | `pnpm g1` | 0 | **38 文件 / 319 用例** |
| 覆盖率 | `pnpm test:coverage` | 0 | **lines 94.3 / branches 82.1 / funcs 94.9 / stmts 94.3**（阈值 90/75） |
| ipc-ledger | `pnpm gate:ipc-ledger` | 0 | `contract=16 preloadOnly=0 mainOnly=0 contractMissing=0` |
| no-skip | `pnpm gate:no-skip` | 0 | `hits=0` |
| secrets | `pnpm gate:secrets` | 0 | `scanned=249 hits=0` |
| scope | `scope.mjs --claim … --diff a81f748..1d35e55` | 0 | **166 变更 / 166 范围内 / 0 越界** |
| tests-lock | `pnpm gate:tests-lock` | **1** | `locked=23 checked=89 testFiles=47 drift=69` |
| identity | `pnpm -C services/identity test` | 0 | **4 文件 / 28 用例** |

说明：证据包内 `gate:scope` 记的是 **143/143**，那是**代码 HEAD `354717b`** 的区间；最终 HEAD `1d35e55` 多出 23 个 `reports/M3-MDL/**` 文件，自跑为 **166/166**，仍在 claim 范围内。

### 5.1 drift 69 的构成（**事实更正**）

用户转述「64 new = 8 M0 + 56 M3；5 changed」与实现方自己的 `report.json`/`report.md` **以及我的重跑都不符**。实测：

| 类别 | 条数 |
| --- | --- |
| **changed** | **3** |
| new · M0 历史用例（`docs/acceptance/M0-scaffold/**`） | 8 |
| new · fixtures（idp 10 + deepseek 11 + private 11） | 32 |
| new · apps（host-channels 1 + model-gateway 4 + settings-service 1） | 6 |
| new · packages（identity-client 4 + model-provider 8 + settings 4） | 16 |
| new · services/identity | 4 |
| **new 小计** | **66** |
| **drift 合计** | **69** |

`report.md` 写的是 66 new / 3 changed，**报告本身是对的，是转述数字错了**。

### 5.2 3 条 changed 的归因（确为 main 侧改动）

| 文件 | 锁内哈希是否陈旧 | 分支相对 main | main 侧最近提交 |
| --- | --- | --- | --- |
| `packages/contracts/test/contracts.test.ts` | 是 | 0 行 | `7290554 fix(contracts): 补齐 spec/30 §2.4 的 5 个依赖统一错误码`（#8） |
| `apps/desktop/src/preload/api.test.ts` | 是 | 0 行 | `7343ca4 fix(preload): traceId 改为不可被入参覆盖并补对抗用例`（#8） |
| `apps/desktop/src/main/ipc/handlers.test.ts` | 是 | 0 行 | `1f4b673 test(main): 每通道覆盖未注册/参数/信封三态`（main 侧测试，**非 #8 契约 PR**） |

⇒ "5 changed 全是契约 PR 改的测试"这一表述**不准确**：实际 3 条，其中 2 条属 #8，1 条属 main 侧测试补强。三者都不是 M3 改的，锁定陈旧属预期。

### 5.3 8 条 M0 同源性（延续 r3 结论，仍成立）

`test/M2-AGT-acceptance:tests.lock.json` 中 8 条 M0 条目，与 M3 树当前文件逐一重算 sha256：**8/8 一致**。它们不是 M3 引入，是基线锁的历史欠账。

---

## 6. 证据包 `reports/M3-MDL/20261102T221516Z-354717b/`（真实，1 处追溯瑕疵）

- `evidence-verify` **exit 0**，`artifacts=20 / gates=15 / cases=8`。
- `hashes.json` 20 条，在包目录内自算 sha256：**20/20 匹配，0 缺失 0 不符**。
- `signoff.acceptance = null`，`status = PENDING-ACCEPTANCE`，符合 spec/33 预验收口径（未自签）。
- 15 条 gate 中唯一非 pass 是 `gate:tests-lock`（`result=fail`），**未粉饰**。
- 日志覆盖合并后真实运行：merge commit 06:11:20 → 日志时间 06:15:23，`headSha=354717b`（含 merge 之后的两条代码修复）；`baseSha=a81f748`。
- **追溯瑕疵（轻微）**：`report.json.headSha` 停在 `354717b`，而 PR 最终 HEAD 是 `1d35e55`（多 7 个 `docs(reports)` 提交，非 reports 改动 **0 行**）。代码未变，证据仍有效；但建议在 `amendments` 补一行"HEAD 仅追加 docs/reports 提交"，避免审计误读。
- 无残留旧 head 的"当前产物"：`701c639`/`af6fcb0` 仅作为区间内历史产物出现在 `changedFiles`，未进入 `artifacts`/`gates`。

---

## 7. 越界检查（无越界）

- `a81f748..354717b` = **143** 文件（证据包 `changedFiles` 与 `git diff` 集合**完全相等**，无多无少）；`a81f748..1d35e55` = 166（+23 个新报告文件）。
- 非 reports 的代码文件 **117**，全部落在 M3 范围：`packages/model-provider/**`、`packages/identity-client/**`、`packages/settings/**`、`services/identity/**`、`apps/desktop/src/main/services/model-gateway/**`、`apps/desktop/src/main/services/settings/**`、`fixtures/mock/**`。
- 根目录文件改动 **0**（`vitest.config.ts`、`tsconfig*.json`、根 `package.json`、`pnpm-lock.yaml`、`tests.lock.json` 全无）。
- M1/M2 业务目录（`workspace*`、`agent-runtime`、`checkpoint`、`tools/`）命中 **0**；`packages/contracts`、`apps/desktop/src/preload` 命中 **0**。
- `scope` 自跑：0 越界。

---

## 8. 合并 #6 前的风险点

1. **合并顺序**：`#8` 已进 main（`a81f748`），剩余 **`#5` → `#7` → `#6`**。#6 已含 `a81f748`，若 #5/#7 先合，**#6 必须再 merge 一次新 main**；`vitest.config.ts` 仍是唯一高概率冲突面，必须取三方并集（`include` 要同时保留 M1/M2 的 `*.test.ts`/`e2e` 口径、`packages/agent-runtime/src/**` 与 `services/**`），**不得让 #6 的"取 main"覆盖掉 #5/#7 后加的条目**。
2. **tests-lock**：只在全部合并完成后的新 main 上签一次（`--update --ticket` 独立票号）。`locked` 用合并树实测 `checked` 为准——当前 89，并入 M1/M2 后会变，**不要提前承诺数字**；不得在 #6 内签。
3. **覆盖率阈值**：main 配置为 90/75；并入 M1/M2 后分母会扩张（README/config 注释记录 checkpoint 单包 lines 74%）。合并后必须重跑，按 spec/16 补测而不是调阈值。
4. **settings 细码未闭环**：`packages/settings` 抛 `SETTINGS-*`/`SECRET-*` 细码，契约注释要求"M3 侧在装配适配层把它们映射到 `ASTER-SETTINGS-*`/`details.reason`"，但 `apps/desktop/src/main/services/settings/settings-service.ts` **尚未接 IPC 适配层**。合并后由集成方在 handlers 适配层补齐，否则 renderer 会收到闭集外的码。
5. **STREAM-MALFORMED 的 partial 约束**：`retryable=true` 生效后，下游运行时必须按 ADR-025 在 `partial=true` 时禁止重试；建议在 M2 的重试用例里加一条以该码 + `partial=true` 的对抗用例。
6. **`pnpm-lock.yaml` 空 importer 缺陷**：任何分支执行 `install --frozen-lockfile --offline` 都会把 4 个 `services/*` 空 importer 写进锁；本次已还原。建议与统一重签同批处理，且不与任何源码 PR 混提（SC-6）。
7. **证据包 headSha 追溯**：若 #6 后续再追加代码提交，需重新生成证据包；当前仅 docs 追加，可接受但应补 `amendments` 说明。

---

## 9. 结论与阻塞项归属

### 9.1 结论：`PENDING-FIX`

| 项 | 归属 | 具体动作 | 性质 |
| --- | --- | --- | --- |
| **B1 对账单向** | **M3 实现方** | `contract-alignment.test.ts` 补 `M3_EMITTED_CODES ⊆ Object.keys(MODEL_ERRORS)` 反向断言；修正 `errors.ts` 注释中"唯一来源"的过强表述 | 非行为性，1 行断言 |
| **B2 语义无据** | **契约负责人 / 集成方** | spec/14 §4.4 补"流内帧非法 → STREAM-MALFORMED / server / partial=true 禁止重试"一行，或 spec/17 落 ADR | 文档闭环，不得由 M3 私改语义 |
| `gate:tests-lock` drift 69 | 合并阶段（集成方） | 合并树统一 `--update --ticket`，独立 PR | 流程项，不阻塞 |

完成 B1、B2 后即可改判 `GREEN`。除此之外：

- 合并真实、根配置零改动、无越界、无旧 head 残留；
- 80 码闭集、19 个实际抛出码、AUTH 解释均成立；
- 13 项门禁自跑全部与声明一致（唯一红项为按纪律保留的 tests-lock）；
- 证据包 20/20 哈希、`evidence-verify` exit 0、`acceptance=null`、日志覆盖合并后真实运行。

### 9.2 明确交付口径

- **功能面已具备合入条件**，但按本轮验收标准，**B1、B2 未闭环前不判 GREEN**；`tests-lock` 仍留合并阶段统一签。
- 两者都不是业务逻辑缺陷，不改变 M3 的行为面与门禁结果。

---

## 10. 证据索引（`docs/acceptance/M3-MDL/2026-11-03-m3-r4/logs/`）

| 文件 | 内容 |
| --- | --- |
| [merge-verify.txt](logs/merge-verify.txt) | 父提交、关键路径空 diff、唯一冲突面、142 个 M3 单侧文件零篡改、143/166 规模 |
| [spec-basis.txt](logs/spec-basis.txt) | spec 全目录 0 命中断言、§4.4/§7.5 原文、ADR-025、契约引入提交、4 项 retryable 现值 |
| [mutation-tests.txt](logs/mutation-tests.txt) | 4 组变异：改值红 / 删被引用码红 / **删未引用码绿** / 加未登记码红；还原 diff=0 |
| [closure-check.txt](logs/closure-check.txt) | 80 码去重/注册表、19 个实际抛出码、AUTH 归属、retryableHint 全部出现点、第三份 AUTH 表 |
| [gates-selfrun.txt](logs/gates-selfrun.txt) | tsc×3 / eslint / prettier / vitest / coverage / ipc / no-skip / secrets / scope / identity 的 exit 与实测 |
| [tests-lock-selfrun.txt](logs/tests-lock-selfrun.txt) | `locked=23 checked=89 testFiles=47 drift=69`，66 new + 3 changed 全明细 |
| [drift-attribution.txt](logs/drift-attribution.txt) | 3 条 changed 的陈旧哈希、对 main 零 diff、来源提交、M0 8/8 同源 |
| [evidence-check.txt](logs/evidence-check.txt) | `evidence-verify` exit 0、20/20 哈希、15 gate/8 cases/`acceptance=null`、时间线与 headSha 差异 |

> 本轮全部操作在隔离工作树 `/tmp/m3-r4`（detached `1d35e55`）完成；**未提交、未推送、未合并**。主工作区仅新增本验收目录，`pnpm-lock.yaml` 已还原，工作树干净。
