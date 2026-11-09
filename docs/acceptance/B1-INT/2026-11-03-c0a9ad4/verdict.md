# B1-INT 第二轮定点复核（c0a9ad4）验收结论

- **复核对象**：PR #8 / 分支 `chore/integration-contracts` / head `c0a9ad4`（原 `97ef533`，未合并，状态「待验收」）
- **隔离工作树**：`/tmp/b1-int-r2`（detached at `c0a9ad4`）
- **上一轮**：`../2026-11-03-97ef533/verdict.md`（PENDING-FIX）
- **复核方式**：**新建 `2026-11-03-c0a9ad4/`**，不追加到 r1。r1 是 8 项全量复核，本轮是「6 项声明 + 8 项自算」的定点复核；分轮保留便于追溯
- **复核人**：Sam（@sam）
- **结论：`GREEN`**

> **契约已可被 M1/M3 依赖、可进合并队列。**

---

## 0. 实测汇总

| # | 项 | 自跑命令 | 退出码 | 实测 |
| --- | --- | --- | --- | --- |
| 1 | 增量文件数 | `git diff 97ef533..c0a9ad4 --name-only` | 0 | **9 文件** |
| 2 | tsc（node） | `tsc -p tsconfig.node.json` | **0** | 无错误 |
| 3 | tsc（renderer） | `tsc -p tsconfig.renderer.json` | **0** | 无错误 |
| 4 | eslint | `eslint .` | **0** | 移除验收临时用例后为 0（见 §1 注） |
| 5 | vitest | `pnpm g1` | **0** | **13 文件 / 162 用例 全过** |
| 6 | 覆盖率 | `pnpm test:coverage` | **0** | 行 **95.99** / 分支 **85.61** / 函数 94.31 / 语句 95.99 |
| 7 | doctor / no-skip / secrets / coverage-core | 逐条 | **0/0/0/0** | 全绿 |
| 8 | ipc-ledger | `pnpm gate:ipc-ledger` | **0** | `ok=true`，16 通道，差集 **0** |
| 9 | scope | `pnpm gate:scope --claim reports/INT-01/.../claim.json --diff origin/main...HEAD` | **0** | 变更 **20**，越界 **0** |
| 10 | tests-lock | `pnpm gate:tests-lock` | **1** | `locked=23 checked=32 testFiles=22 **drift=12**`（如实红） |
| 11 | 依赖安装 | `pnpm install --frozen-lockfile --offline` | **0** | lock **未被写脏** |
| 12 | lock vs main | `git diff origin/main..c0a9ad4 -- pnpm-lock.yaml \| wc -l` | 0 | **0 行** |

---

## 1. traceId 覆盖（原阻断项）——已真修，16/16 全覆盖

### 1.1 代码面

`apps/desktop/src/preload/api.ts` 的全部带入参方法均为 **`{ ...input, traceId }`**：实测 12 处 `...input` 展开，顺序一致（`grep -n 'traceId, ...input'` = 0 命中）。其余 4 条通道无入参：

| 类别 | 通道 | 组包形态 |
| --- | --- | --- |
| 带入参（12） | `workspace.open/create/listRecent/removeRecent/setTrust`、`fs.readDir/readFile/save/watch/unwatch`、`settings.save`、`model.chat` | `{ ...input, traceId }` |
| 无入参（4） | `app.getVersion`、`app.health`、`agent.ping`、`settings.get` | `{ traceId }` |

12 + 4 = **16/16**，与 `IPC_CHANNELS` 完全一致；不存在「只抽查 3 条」的情况。

### 1.2 自建对抗 + 变异测试

用例：[cases/traceid.accept.test.ts](cases/traceid.accept.test.ts)（在隔离树内运行，跑完已移除）

- 伪造值使用**schema 合法的 26 位 ULID**（`01ARZ3NDEKTSV4RRFFQ69G5FAV`），确保它真能通过 Zod 校验，使「覆盖」成为唯一防线；若用 `attacker` 这种非法串，schema 会直接拒绝，测试会失去意义（首版即因此失败，已修正）。
- 断言：16 条通道实际发出的 `request.traceId` **全部为合法 ULID 且 ≠ 伪造值**；且调用名集合与 `IPC_CHANNELS` 一一相等。
- 变异测试：把 `api.ts` 复制为 `api.mutated.ts` 并将顺序改回 `{ traceId, ...input }`，同一断言必须红。实测 **12/12 带入参通道全部透传伪造值**（检出成功）。
- 结果：`3 passed`，退出码 0。日志：[logs/traceid-adversarial.txt](logs/traceid-adversarial.txt)

### 1.3 一处残留观察（不阻断）

`model.chat` 的 `request.metadata.traceId` 仍是**渲染进程可控的嵌套字段**，preload 只覆盖顶层通道 traceId。若主进程把它当作审计主键，存在伪造空间。建议 M3/M4 在主进程侧校验「metadata.traceId 与通道 traceId 一致」或由主进程生成。此项不在本轮 6 项声明内，不阻断。

---

## 2. SC-6（依赖变更单列）——已修

- 全仓（排除 `node_modules`/`pnpm-lock.yaml`）`monaco-editor`、`jsdom` **0 引用**：`grep -rn` 无命中（`pnpm-lock.yaml` 内仅剩 `vitest` 的 **可选 peerDependencies 元数据**行 `jsdom: '*'`，不是项目依赖）。
- `git diff origin/main..c0a9ad4 -- pnpm-lock.yaml` = **0 行**（锁文件已回到 main 原状）。
- `pnpm install --frozen-lockfile --offline` **exit 0**，且 `git status` 无 `pnpm-lock.yaml` 变更 → 不写脏。
- 结论：97ef533 引入的 `monaco-editor`/`jsdom` 与 lock 改动已完全撤回，SC-6 满足。日志：[logs/pnpm-install.txt](logs/pnpm-install.txt)

---

## 3. 错误码（76→80）——两处「自行扩大改动面」均属**规范内必要修正**，非扩权

### 3.1 自算完整性

用例：[cases/errors.accept.test.ts](cases/errors.accept.test.ts)

| 断言 | 实测 |
| --- | --- |
| `ERROR_CODES.length` | **80** |
| 重复 | **0**（`new Set` 大小 = 80） |
| `ERROR_REGISTRY` ↔ `ERROR_CODES` | **1:1**（键集合完全相等） |
| `ASTER-DEP-*` 恰 5 项 | 与 spec/30 §2.4 逐项一致 |
| `retryable` | MODEL-CONTEXT / MODEL-UNKNOWN / FS-CHANGED / APPROVAL-EXPIRED 均 **false** |

结果 `5 passed`，exit 0。日志：[logs/errors-accept.txt](logs/errors-accept.txt)

### 3.2 规范对照（逐条裁决）

| 改动 | 规范依据 | 裁决 |
| --- | --- | --- |
| `ASTER-MODEL-CONTEXT`、`ASTER-MODEL-UNKNOWN` 由 `true`→`false` | spec/14 §7.5：`context_overflow` 与 `unknown` 均「不可重试」 | **必要修正**（r1 阻断项，已修） |
| `ASTER-FS-CHANGED` `true`→`false` | spec/13 §1.4 错误表：`ASTER-FS-CHANGED` 可重试=**否** | **必要修正**，非擅自扩权 |
| `ASTER-APPROVAL-EXPIRED` `true`→`false` | spec/13 §1.4 错误表：`ASTER-APPROVAL-EXPIRED` 可重试=**否** | **必要修正**，非擅自扩权 |
| 新增 4 个 `ASTER-DEP-*`（76→80） | spec/30 §2.4 明列 5 项 DEP 码，全部可重试=否 | **必要补全**（原 76 项缺 4 项） |

> 判定：实现方虽超出「r1 点名的 2 项」，但 4 项改动**逐条能在规范原文找到对应条目**，属于把契约与 spec 对齐的应有修正，不构成扩权。相反，若只改 2 项反而会与 spec/13 和 spec/30 继续冲突。

---

## 4. 弃用计划——已落地且有测试锁定

- `DEPRECATED_ERROR_CODES = { 'ASTER-FS-NOT-DIRECTORY': 'ASTER-FS-NOT-A-DIRECTORY' }`，两码**都仍在册**（旧码未提前删除）。
- `errors.ts:180-199` 注释写明 **M4 才移除旧码**，并在 M2/M3 期间按弃用映射适配。
- `contracts.test.ts` 用源码扫描锁定「旧码只允许 `aster.v1.workspace.open` 引用」：实测 `referencing === ['aster.v1.workspace.open']`。
- 结论：弃用计划真实存在、可执行、有测试守护。**通过。**

---

## 5. vitest 并集——已并集，无新增 exclude，M2 分母未漏

`git diff 97ef533..c0a9ad4 -- vitest.config.ts` 仅 3 处：

```diff
- test: { include: [...,'test/unit/**/*.test.ts'], ... }
+ test: { include: [...,'test/unit/**/*.test.ts', 'services/**/*.test.ts'], ... }
- coverage: { include: [app/**/src, packages/**, ...] }
+ coverage: { include: [...,'services/**/src/**/*.ts'] }
- // packages/agent-runtime/src/**/*.ts（注释）
+ // ...（注释措辞更新）
```

- `services/**/*.test.ts` 与 `services/**/src/**/*.ts` **均已进 include**。
- `exclude` **无任何新增/删除**（仍为 `**/node_modules/**` 与 `apps/desktop/src/e2e/**`）。
- `packages/agent-runtime/src/**` **glob 原样保留**，M2 的 `checkpoint/store.ts` 不会被漏出分母。
- 现状 `services/` 只有 `.gitkeep` + `README.md`，通配**当前匹配 0 文件**，所以覆盖率分母未被稀释；M3 合入后自动生效。

---

## 6. 第 6 项（lock 的 4 个 importer）故意未修——**裁决：可接受，推给合并树是正确解法**

### 6.1 事实核对

- `services/` 下**只有** `.gitkeep` 与 `README.md`，**没有任何 `package.json`**（`find services -type f` 实测）。
- 工作区包清单（`packages/`、`apps/` 下的 package.json）中**不含** `services/*`。
- 因此 `pnpm-lock.yaml` 的 `importers` 里**不应**存在这 4 个条目——缺失是**正确状态**，而非缺陷。r1 记录的「缺 4 个 importer」是拿 **M3 合并树**（有 `services/identity/package.json`）的锁与 INT 分支对比得出的**伪差异**。

### 6.2 「预置空 importer 会被 pnpm 裁剪」——实测成立

在隔离树把 `services/identity: {}` 手工插入 `importers:`，再执行 `pnpm install --offline --lockfile-only`：

```
install EXIT=0
grep -c 'services/identity' pnpm-lock.yaml → 0（条目被裁剪）
```

→ 预置空 importer **保不住**，必然被 pnpm 删掉。所以「先补 4 个空壳 importer」既无效也无意义。日志：[logs/lock-importer-trim.txt](logs/lock-importer-trim.txt)（实验后已 `git checkout` 还原锁）

### 6.3 结论与最终补法

- 裁决：**故意未修可接受**，不构成阻塞项。
- 最终补法：在 **M3 合入后的合并树** 上执行 `pnpm install --frozen-lockfile`，4 个 importer 会随真实 `services/identity/package.json` 自然出现；随后按统一流程执行 `tests-lock --update` / 证据包重签。**不要在 #8 里预埋。**

---

## 7. 越界检查

`git diff origin/main...HEAD --name-only` = **20 文件**（相对 97ef533 的增量为 **9 文件**），全部落在集成方范围：

```
.gitignore
apps/desktop/src/main/ipc/handlers.ts / handlers.test.ts / host-channels.test.ts
apps/desktop/src/preload/api.ts / api.test.ts / index.ts
packages/contracts/src/{errors,events,index}.ts
packages/contracts/src/ipc/{channel,host,public-api,registry}.ts
packages/contracts/test/contracts.test.ts
tsconfig.node.json / tsconfig.renderer.json / vitest.config.ts
reports/INT-01/...
```

- `packages/workspace-fs/**`（M1）、`packages/agent-runtime/**`（M2）、`services/**`（M3）：**均未出现**。
- `pnpm-lock.yaml`、根 `package.json`、`apps/desktop/package.json`：**均未出现**（已回到 main 原状）。
- 结论：**无越界**。

---

## 8. tests-lock drift 12（如实红）

`locked=23 checked=32 testFiles=22 drift=12`，构成：

- **8 条 M0 历史基线**（`docs/acceptance/M0-scaffold/**/cases/*.test.ts`）——main 基线欠账，与 M2/M3 同源；
- **4 条本分支新增**：`handlers.test.ts`、`host-channels.test.ts`、`preload/api.test.ts`、`contracts/test/contracts.test.ts`。

属「合并阶段统一重签」范畴，不是 #8 的代码缺陷。日志：[logs/tests-lock.txt](logs/tests-lock.txt)

---

## 9. 合并顺序 #8→#5→#7→#6 的风险点（逐条核对）

| 风险 | 实测 | 处置 |
| --- | --- | --- |
| `vitest.config.ts` 冲突 | 仅 #8 修改根配置；**#5/#6/#7 均未改** | 无冲突，#8 先合即定型 |
| `tests.lock.json` 冲突 | 仅 **#7** 改（+21/-5，44 条目）；#5/#6/#8 未改 | 无文本冲突；但见下条 |
| #7 锁内容 | M2 分支锁 44 条：**8 条 M0 哈希与其树 8/8 一致**（会自动消掉 8 条 M0 漂移）；但 **5 条**（`checkpoint/checkpoint`、`context/compaction`、`state/rules`、`state/task-machine`、`tool-bus/bus`）哈希**与其树不一致（陈旧）** | 合 #7 后 drift 仍 ≥5 → **必须在四线合并后再统一重签一次**，不得依赖 #7 的锁收尾 |
| 业务文件冲突 | #8 只动契约/preload/配置；M1/M2/M3 业务目录未触碰（§7） | 低风险 |
| 旧码适配 | #8 弃用 `ASTER-FS-NOT-DIRECTORY`，M1 的 `workspace-fs/src/errors.ts` 仍可能产出旧码 | 合 #5 后核对弃用映射；`contracts.test.ts` 的「旧码只允许 workspace.open 引用」是硬闸 |
| retryable 语义 | r1 记录 M2 有 10 项与契约相反；#8 已把契约对齐 spec | 合 #7 后必须重跑契约一致性对比，防止回退 |

> **修正上一轮 M3 r3 的一处表述**：我在 M3 r3 verdict 里写「三条实现分支的 `tests.lock.json` 均未改动」，对 M2 不成立——`feat/m2-agent-runtime` 实际改了 `tests.lock.json`（44 条、5 条陈旧）。M3 r3 的结论与数字不受影响（M3-only 仍为 87、全量并集仍为 117），但合并阶段须按上表处理。

---

## 10. 结论

**`GREEN`**

6 项声明中：

1. traceId 覆盖：**已真修**，16/16 通道全覆盖，自建对抗 3/3 通过，变异测试可反向检出；
2. SC-6：**已修**，monaco/jsdom 零引用、lock 相对 main 0 行、frozen offline 不写脏；
3. 错误码：**合规**，80 项无重复、registry 1:1；「自行扩大」的 4 项逐条命中 spec/13 §1.4、spec/14 §7.5、spec/30 §2.4，属必要修正；
4. 弃用计划：**已落地**，旧码保留至 M4，且有测试锁定唯一引用点；
5. vitest 并集：**已并集**，无新增 exclude，agent-runtime glob 原样保留；
6. lock importer：**可接受**，services 无 package.json 时缺失即正确，空 importer 会被 pnpm 裁剪（实测），推给合并树合理。

其余 7 项自算全部通过（两套 tsc、eslint、13/162 用例、95.99/85.61、ipc 16/16 差集 0、scope 20/0、tests-lock drift 12 如实）。

> **契约已可被 M1/M3 依赖、可进合并队列。**
> tests-lock 的 12 条漂移归「合并阶段统一重签」，不属实现方返工；合并顺序仍为 **#8 → #5 → #7 → #6**，需按 §9 的 3 个注意点执行，并在四线合并后统一重签一次锁。

---

## 11. 证据索引

| 文件 | 内容 |
| --- | --- |
| [logs/pnpm-install.txt](logs/pnpm-install.txt) | frozen+offline 安装，EXIT=0，lock 未脏 |
| [logs/tsc-node.txt](logs/tsc-node.txt) / [logs/tsc-renderer.txt](logs/tsc-renderer.txt) | 两套 tsc，EXIT=0 |
| [logs/eslint.txt](logs/eslint.txt) | eslint EXIT=0（已移除验收临时用例） |
| [logs/vitest.txt](logs/vitest.txt) | 13 文件 / 162 用例，EXIT=0 |
| [logs/coverage.txt](logs/coverage.txt) | 95.99 / 85.61，EXIT=0 |
| [logs/ipc-ledger.txt](logs/ipc-ledger.txt) | 16 通道、差集 0 |
| [logs/scope.txt](logs/scope.txt) | 变更 20、越界 0 |
| [logs/tests-lock.txt](logs/tests-lock.txt) | drift=12（8 M0 + 4 本分支） |
| [logs/traceid-adversarial.txt](logs/traceid-adversarial.txt) | 16/16 覆盖 + 变异检出 |
| [logs/errors-accept.txt](logs/errors-accept.txt) | 80 项、1:1、retryable 断言 |
| [logs/lock-importer-trim.txt](logs/lock-importer-trim.txt) | 空 importer 被 pnpm 裁剪 |
| [cases/traceid.accept.test.ts](cases/traceid.accept.test.ts) / [cases/errors.accept.test.ts](cases/errors.accept.test.ts) | 自建用例源码 |

> 全部操作在隔离工作树 `/tmp/b1-int-r2`（detached `c0a9ad4`）完成；临时验收用例已从工作树移除并单独归档；**未提交、未推送、未合并**。
