# M3-MDL 第五轮定点复核结论

- 模块 / 里程碑：M3 / MDL（模型网关与身份）
- 分支：`feat/m3-gateway-identity`（PR #6，未合并）
- 复核 HEAD：`90ea2a0`（文档 HEAD；代码 HEAD `6f3383e`，merge commit `32b3527`，父 `1d35e55` + `b1c6d42`）
- 验收日期：2026-11-03（UTC+8）
- 复核方式：`git worktree add --detach /tmp/m3-r5 90ea2a0` + `corepack pnpm install`，全部命令自跑
- 采集环境：macOS，Node `v22.23.2`，pnpm `9.12.3`，Vitest `2.1.9`

---

## 结论：**PENDING-FIX**

三项返工中 **两项真正闭环**（STREAM-MALFORMED、不自动重试用例），第三项「双向对账」**只做到"表 ↔ 手写常量"**，对源码侧零约束，仍可伪造。

- 代码语义无风险，门禁全绿、证据包合规、越界为零。
- 阻塞项 **B1**：`M3_MODELLED_CODES` 是手工固化的字面量，不是源码派生；**删掉源码真实抛出点、保留键与常量，全部用例仍绿**（实测 model-provider 8 文件/49 例全过，且无任何行为断言校验该码）。
- 勘误项 **B2**：report.md §4.1 的 drift 拆分数字与实测差 1（写 56 M3 + 18 main，实为 57 + 17）。

---

## 一、必验结论表

| # | 必验项 | 结论 | 关键实测 |
|---|---|---|---|
| 1 | 合并真实性 | **通过** | `32b3527` 双亲 `1d35e55`+`b1c6d42`；自动合并树 == 实际树（零冲突）；对 main 的 contracts/preload/tests.lock/vitest.config/package.json/pnpm-lock/turbo/eslint **全 0 行**；锁 23 条 |
| 2 | 码数口径 18 vs 19（重点） | **不通过（B1）** | 19 码集合 r4→r5 **未变**（无删码）；18 = 模型域（17 MODEL + DEP-CREDENTIAL-MISSING），第 19 个 `ASTER-DEP-PROFILE-NOT-FOUND` 单独在 `M3_DEP_CODES`；但反向清单**非源码派生**，删源码抛点不红 |
| 3 | STREAM-MALFORMED 闭环 | **通过** | 契约 `false` + 实现 `false` + `transport.calls=1` + 网关无重试循环，四者一致 |
| 4 | 证据包 | **通过** | 新包 `evidence-verify` exit 0、20/20 哈希一致、`bundleSelfSha256` 对得上、`acceptance=null`；旧包仅 +10 行追加 AMD-12/13 |
| 5 | 门禁自算 | **通过**（数字全对） | 54 文件/467 例；93.87%/83.08%；ipc 差集 0；no-skip 0；secrets 295/0；scope 189/189；identity 4/28；drift 85 |
| 6 | 越界 | **通过** | 189 文件全在 M3 范围 + reports；根级文件 0 改动；M1/M2 业务目录命中 **0** |

---

## 二、重点项详证

### 2.1 码数 18 vs 19：不是删码，是分域

```
$ git grep -hoE "ASTER-(MODEL|DEP)-[A-Z0-9-]+" <rev> -- packages/model-provider/src apps/desktop/src/main/services services | sort -u | wc -l
1d35e55(r4) → 19
90ea2a0(r5) → 19
两集合 diff → 完全相同
```

19 = 17 × `ASTER-MODEL-*` + `ASTER-DEP-CREDENTIAL-MISSING` + `ASTER-DEP-PROFILE-NOT-FOUND`。
`Object.keys(MODEL_ERRORS)` = 18（不含 identity 域的 PROFILE-NOT-FOUND）。
→ 第四轮我数 19、本轮实现方写 18，**口径差异来自是否把 identity 依赖码计入模型分类表**，不存在"删了一个码"。

### 2.2 双向断言是否循环定义：不是循环，但**对源码无约束**（B1）

`packages/model-provider/test/contract-alignment.test.ts:24-50` 原文：

```
/**
 * 由 M3 源码实际抛出的 model 域码（从源码清单导出，改动源码需同步此常量）：
 * grep -rho "ASTER-MODEL-[A-Z-]*" packages/model-provider/src apps/desktop/src/main/services
 */
const M3_MODELLED_CODES = [ … 18 项 … ] as const;
```

- 正向：`MODEL_ERRORS` → `ERROR_REGISTRY`（含 retryableHint 逐项等值）
- 反向：`M3_MODELLED_CODES` → `Object.keys(MODEL_ERRORS)`

常量是**独立字面量**，不从 `MODEL_ERRORS` 反推 → **不构成循环定义**（这一条实现方的说法成立）。
但它也不是源码扫描的产物，"实际抛出码"由人手同步。变异实测：

| 变异 | 结果 |
|---|---|
| M-A `cassette.ts` 的 `ASTER-MODEL-CASSETTE-MISS` → `ASTER-MODEL-UNKNOWN`（真实抛点消失，键与常量都在） | contract-alignment **6 passed，不红** |
| M-A′ 同上，扩跑 `packages/model-provider/src/transport` + `test`（8 文件/49 例） | **49 passed，不红**（无任何用例断言该码） |
| M-B 删除 `MODEL_ERRORS` 的 `CASSETTE-MISS` 键 | **红** |
| M-C `RATE-LIMIT` retryableHint `true→false` | **红** |
| M-D `tool-calls.ts` 一处 `TOOL-ARGS-INVALID` → `UNKNOWN` | **不红** |

`deepseek.test.ts:259` 虽名为「未命中时探测失败且不回落真实网络」，实际只断言 `probe.status==='failed'`，不校验错误码。

> 也就是说：**「源码新增一个码但没登记进表」永远不会被发现**——这正是双向对账要防的方向。当前只防住了「表里多码/漏码/retryable 写错」，没防住「源码偷偷加码/删码」。

**为什么仍判阻塞**：r4 B1 的原始诉求是"不再可以伪造"；本轮实现把它降级为两张手写清单互相对照，核心风险面（源码）没有进入断言。修正成本很低（见整改清单），不应留到合入后。

### 2.3 STREAM-MALFORMED 闭环：四者一致

| 侧 | 值 | 证据 |
|---|---|---|
| 契约 | `retryable=false` | `packages/contracts/src/errors.ts:338` `[..., false, ['retry'], true]` |
| 实现 | `retryableHint: false` | `packages/model-provider/src/errors.ts` `STREAM-MALFORMED: { errorClass:'permanent', retryableHint:false }` |
| 运行时 | 只发 1 次 | `gateway.test.ts:183` `expect(transport.calls).toBe(1)`，全量 467 例通过 |
| 重试路径 | 无 | `gateway.ts` 只有 `for await (chunk of stream)`；`grep retry` 仅分类映射与 `canRetry` 输出，无二次请求分支 |

注：契约第 5 列 `recoverActions=['retry']` 是"用户可手动重试"的 UI 语义，与"网关自动重试"无关，建议在 ADR-025 里明确这层区分，避免后续误解。

### 2.4 证据包

新包 `reports/M3-MDL/20261102T225342Z-6f3383e/`：

- `gate:evidence-verify report.json` → **ok=true / exit 0**
- 20 个声明文件：missing 0、mismatch 0；`bundleSelfSha256` 与实际 sha256 相同
- `signoff.acceptance = null`（待验收签）
- 覆盖率字段含分子/分母：lines 6297/6708、branches 1577/1898、functions 380/401

旧包 `reports/M3-MDL/20261102T221516Z-354717b/`：

- `git diff 1d35e55 90ea2a0 -- <旧包>/report.json` = **10 行新增**，仅 AMD-12、AMD-13，无原始字段改写（符合 §5.2-2 只追加）
- 旧包 `evidence-verify` 同样 exit 0
- ⚠ 观察（不阻塞）：13 条 amendments 的 `at`、`signedBy` 均为 `null`，与 §5.1 的 `required:["at","reason","signedBy"]` + date-time 类型不符；`evidence-verify` 只做存在性检查，未做类型校验

差异复算：`354717b..1d35e55` 代码 0 行、`6f3383e..90ea2a0` 代码 0 行（两段都排除 docs/reports）。

另：分支内实有 **4** 个证据包（多出 `20261103T051500Z-af6fcb0`，headSha=`564fb41`，由早期提交 5810794 引入）。不影响本轮判定，但报告未提及，建议注明"历史包/已废止"。

### 2.5 门禁自算（全部与自报一致）

| 门禁 | 实测 |
|---|---|
| tsc node / renderer | exit 0 / 0 |
| eslint / prettier | exit 0 / 0 |
| vitest | **54 文件 / 467 用例**，skip 0 |
| coverage | **93.87%（6297/6708） / 83.08%（1577/1898）**，functions 94.76% |
| coverage-core | exit 0，guard/router/handlers/window/security 全 pass |
| ipc-ledger | exit 0，16 频道，`preloadOnly/mainOnly/contractMissing` 全空 |
| no-skip | exit 0，`count=0` |
| secrets | exit 0，`scanned=295`、`hits=[]` |
| scope | exit 0，**189 变更 / 189 范围内 / 0 越界** |
| identity | **4 文件 / 28 用例**，exit 0 |
| tests-lock | **exit 1**，`locked=23 checked=105 testFiles=63 drift=85` |

drift 85 构成（验收方逐条判定，依据"该路径是否已存在于 main `b1c6d42`"）：

- `new` **82** = main 侧 **25**（M0-scaffold 8 + apps/desktop 4 + editor-host 4 + workspace-fs 9）+ M3 侧 **57**（fixtures 32 + main/services 5 + renderer 4 + model-provider 8 + settings 4 + identity-client 4 + services/identity 4）
- `changed` **3**：`ipc/handlers.test.ts`、`preload/api.test.ts`、`contracts/test/contracts.test.ts`

> **B2 勘误**：report.md §4.1 写「8 M0 + **56** M3 + **18** main 其他」，实测为「8 M0 + **57** M3 + **17** main 其他（非 M0）」。总数 82/85 正确，子项差 1，须改。

### 2.6 越界

```
$ git diff --name-only b1c6d42 90ea2a0 | wc -l
189
  72 reports/M3-MDL
  32 fixtures/mock
  27 packages/model-provider
  16 packages/settings
  14 services/identity
  14 packages/identity-client
  14 apps/desktop（main/services/model-gateway + settings）
$ … | grep -cE "packages/workspace-fs|packages/editor-host|packages/agent-runtime"
0
$ … | grep -vE "^(apps|packages|services|fixtures|docs|reports)/"
（空）
```

- M1（workspace-fs / editor-host）与 M2（agent-runtime）业务目录 **0 命中**。
- 根级文件 **0 改动**（vitest.config.ts / package.json / pnpm-lock.yaml / tests.lock.json / turbo.json / eslint.config.js 全取 main）。
- 契约与 preload 均 0 行差异。

---

## 三、整改清单

### 实现方须修（转 GREEN 前置）

1. **B1（阻塞）把"实际抛出码"变成可复算的事实**，二选一即可：
   - 首选：新增 `scripts/gates/error-codes.mjs`（`gate:error-codes`），从 `packages/model-provider/src` 与 `apps/desktop/src/main/services` 扫 `ASTER-MODEL-*` 实抛点，与 `Object.keys(MODEL_ERRORS)` 做双向比对；`contract-alignment.test.ts` 引用该扫描结果，删除手写常量。
   - 次选：至少补一条行为断言锁定 `CASSETTE-MISS` 等 fail-closed 码（例如 `probe()`/`open()` 未命中时 `err.code` 必为 `ASTER-MODEL-CASSETTE-MISS`），并把常量生成方式写进 `docs/spec/14 §7.5` 的补充说明。
2. **B2（勘误）** report.md §4.1 改为 `8 M0 + 57 M3 + 17 main 其他 = 82`；同时把第 4 个证据包 `20261103T051500Z-af6fcb0` 标注为历史/不参与本轮。

### 验收方 / 集成方须做

3. `tests.lock.json` 统一重签（§6.2 的独立 PR + verifier ticket），`testsLockWaivers[]` 写入新包；**实现方不得自签**。
4. 新包复核通过后由 acceptance-agent 写 `signoff.acceptance` 与 `bundle.sig`。
5. 顺带把 amendments 的 `at`/`signedBy` 补齐（可放到 §5.1 schema 收紧的独立任务里）。

---

## 四、若 B1/B2 修完：合入 #6 的注意事项

1. **覆盖率分母会变**：当前 93.87/83.08 是在 `32b3527` 树上（已含 main 的 M1，但 **不含 M2 的 `packages/agent-runtime`**）。合并 #7（M2）后 `agent-runtime` 进入分母，行/分支比例大概率下降，须在合并树**重采**，不得沿用本轮数字。
2. **lock importer 会冒出来**：`pnpm install`（含 `--frozen-lockfile`）在 main 上会追加 `packages/editor-host: {}`、`packages/workspace-fs: {}` 两行。这属于 M1 侧的 lock 缺口，应随统一重签 PR 一次性补齐，**不得夹带进 M3 分支**（SC-6）。复核时我已 `git checkout -- pnpm-lock.yaml` 还原，工作树干净。
3. **tests-lock 一次性重签**：合并 #6 后 drift 会是 main 28 + M2 14 + M3 57 的并集（去重后约 88–90 条，`changed` 仍为 3），必须在最终合并树生成，**禁止分批签**（否则前一批哈希失效）。
4. **契约风险已解除**：M2 对 `packages/contracts` 0 改动，M3 也 0 改动；合并后跑一次 `vitest run packages/contracts/test`（当前 15 例）即可确认无回退。

---

## 五、证据文件索引

| 文件 | 内容 |
|---|---|
| [logs/merge-verify.txt](logs/merge-verify.txt) | 双亲、合并树相等、8 条路径 0 差异、配置并集逐条、两段代码差异 0 行 |
| [logs/code-count.txt](logs/code-count.txt) | 19/18 码口径、双向断言来源、5 组变异（含"删源码抛点不红"） |
| [logs/stream-malformed.txt](logs/stream-malformed.txt) | 契约/实现/运行时三方一致与无重试路径 |
| [logs/evidence.txt](logs/evidence.txt) | 新包校验、20 项哈希、自哈希、旧包只追加、第 4 包说明 |
| [logs/gates.txt](logs/gates.txt) | 13 项门禁自跑 + drift 85 归因 |
| [logs/scope.txt](logs/scope.txt) | 189 文件分布、M1/M2 命中 0、根级 0 改动 |

---

作者：Sam（@sam）
