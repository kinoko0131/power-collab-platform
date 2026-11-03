# K3-AUTH 第二轮复核记录

- 复核对象：PR #11 `feat/auth-identity`，head `0290e62`（未合并）；已合入 `origin/main = 9b862b9`
- 证据包：`reports/K3-auth/20261103T020942Z-cbf7e3c/`（新）、`reports/K3-auth/20261103T013500Z-27267be/`（旧，供 B1 复核）
- 复核方式：隔离 worktree `/private/tmp/auth-identity`，只读；未提交、未推送、未合并
- 复核日期：2026-11-03

## 结论

**PENDING-FIX**

- B1（假 baseSha）**已闭环**：`git.baseSha` 原值未被直改，修正只落 `amendments.K3-AMD-02`（`at`/`signedBy` 非空）；旧包 51 项与新包 68 项的路径与 sha256 均与真实两点 diff 逐条相等，无 `admin-console` 混入。属"标签错、数据对"。
- B2（manifest 语义）**未闭环**：四条正向断言全部通过，但用户指定的反例在未设 `ASTER_ENV` 时回落为 `mock`，属 fail-open，按验收标准判红。更严重的是：**推荐片段本身在未设 `ASTER_ENV` 时也解析为 `mock`**，`default: real` 不可达，`contract-requests.md` 中"未知环境回退 `default: real`"的承诺与代码行为不符。
- 合并与回归本身健康：`4a4c8ae` 双亲正确、冲突 0、关键路径相对 main 0 差异、90 文件 / 814 用例全绿、`tests-lock` 漂移 141 = 137 new + 4 changed；但覆盖率实测数字与包内声明有 ±0.02pp 偏差（均达标）。

> 若 B2 修复后判 GREEN，"GREEN"仅指 K3 代码可合入，**不等于登录可用**；登录可用仍差下方第 5 节的三个集成动作。

---

## 1. B1：`git.baseSha` 修正是否只是"标签错、数据对"

### 1.1 原值未被直改，修正只在 `amendments`

旧包 `reports/K3-auth/20261103T013500Z-27267be/report.json`：

```
git.baseSha = 11dd004187734533a48190b18653db980e024cec   （原值，保持不动）
git.headSha = 27267be192cec63fce3e700fddfba8bb06816d42
amendments:
  K3-AMD-02  field=git.baseSha
             at=2026-11-03T02:09:20.749Z
             signedBy=sam-trae-agent
             originalValue=11dd004187734533a48190b18653db980e024cec
             correctedValue=a1b7ca2d3858b8d4deb404087fd4f1e4cdb3a7ec
  K3-AMD-03  at=2026-11-03T02:09:20.749Z  signedBy=sam-trae-agent
```

结论：`baseSha` 字段未被直改，修正只新增于 `amendments`，`K3-AMD-02` 的 `at` / `signedBy` 均非空。**通过**。

> 观察（非阻塞）：旧包 `K3-AMD-01`（tests-lock 说明）无 `at` / `signedBy`，其 `reason` 自称"本任务不修改不签名"。它与 B1 无关，但同属 `amendments` 却未签名，建议后续统一。

### 1.2 两遍独立核算（自己算，不采信断言脚本）

| 命令 | 实测 | 说明 |
|---|---|---|
| `git diff --name-only 11dd004..27267be` | **125** | A=50 / D=71 / M=4 |
| 其中路径含 `admin-console` 的删除项 | **69** | `apps/admin-console/` 53 + `reports/admin-console/` 16，全部为 D |
| `git diff --name-only a1b7ca2..27267be` | **51** | 与旧包 `changedFiles.length=51` 相等 |
| `git merge-base a1b7ca2 27267be` | `a1b7ca2` | 真实合并基点 |
| `git merge-base --is-ancestor 11dd004 27267be` | rc=1 | `11dd004` 不是祖先，证实标签错误 |

修正说明文本中的"125 个文件（含 69 个 admin-console 删除项）"与实测完全一致。

### 1.3 逐条 sha256 对比（关键：别只信断言脚本）

用 `git show <base>:<path>` 取内容重算 sha256，与包内 `changedFiles[].sha256` 逐条比对：

```
### OLD pack vs a1b7ca2..27267be
actual=51 report=51
onlyActual(0)=[]        onlyReport(0)=[]
sha256 checked=51 mismatch=0 []
admin-console in report=0
```

即：旧包 `changedFiles` 的 51 条路径与 `a1b7ca2..27267be` 的真实集合**逐条相等**，51 条 sha256 **全部相等**，无 `admin-console`、无他支文件。**"数据本来就对"成立**。

### 1.4 新包 `20261103T020942Z-cbf7e3c`

```
### NEW pack vs 9b862b9..cbf7e3c
actual=68 report=68
onlyActual(0)=[]        onlyReport(0)=[]
sha256 checked=68 mismatch=0 []
admin-console in report=0
```

- `git.baseSha = 9b862b95be8dac9a763425a8698d77385b3b5f6b`
- `git.headSha = cbf7e3c7b8100c148880ad725862a4c93a1331ed`
- `changedFiles = 68`，与 `git diff --name-only 9b862b9..cbf7e3c` 逐条一致；68 中含旧 `reports/K3-auth/20261103T013500Z-27267be/**` 17 项，不含 `admin-console` 删除项、不含他支文件。
- `evidence-verify`：旧包与新包均 **exit 0**（`--allow-empty-reqs`），`checked = {artifacts:15, gates:13, cases:13/14}`。
- `0290e62` 相对 `9b862b9` 共 **85** 个文件 = 上述 68 + 新包自身 17 项（`reports/K3-auth/20261103T020942Z-cbf7e3c/**`），无越界。
- 新包 `K3-AMD-02` 已签名并说明"headSha 为代码提交，证据包自身随后入库，故 changedFiles 不含本包新增文件"，口径与上一轮一致，可接受。

### 1.5 B1 结论

**通过。** 旧包是"标签错（baseSha 写了非祖先的 `11dd004`）、数据对（51 项与真实集合/哈希全等）"；修正以追加 amendment 的方式完成，符合"不篡改原始记录"的要求。

---

## 2. B2：manifest 语义是否真的能救生产

复核方法：把 `contract-requests.md` 的推荐片段真写进隔离 worktree 的 `config/external-deps.manifest.json`（**仅本次临时写入，复核后已删除，未提交**），并用临时测试直接调用 `resolveIdentityDependency`。日志见 `logs/manifest-counterexample.log`。

### 2.1 四条正向断言（全部通过）

| 输入 | 期望 | 实测 |
|---|---|---|
| `ASTER_ENV=development` + 推荐片段 | `mock` | `mock` ✅ |
| `ASTER_ENV=production` + 真实凭证 + 推荐片段 | `real` | `real` ✅ |
| `ASTER_ENV=production` + `ASTER_DEP_IDP_DINGTALK_MODE=mock` | 抛 `ASTER-DEP-MODE-ILLEGAL` | 抛出 ✅ |
| `ASTER_ENV=test` + 推荐片段 | `mock` | `mock` ✅ |

### 2.2 用户指定反例（判红）

删除 `modes.default`、只留 `modes.production=real`，在**未设 `ASTER_ENV`** 的进程中解析：

```
[R2-6][COUNTEREXAMPLE] 无 default + 未设 ASTER_ENV -> mock
AssertionError: expected 'mock' not to be 'mock'
```

根因（[dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L126-L140)）：

```ts
const envName = env['ASTER_ENV'] ?? 'development';        // ← 未设时静默按 development
const configMode = await readManifestMode(options.configManifestPath, envName);
const fallback: DepMode = env['ASTER_ENV'] === 'production' ? 'real' : 'mock';  // ← 未设时回落 mock
```

`envName` 缺省为 `'development'`，随后 `modes['development']` 命中 `mock`，兜底又是 `mock`。**未设 `ASTER_ENV` → `mock` = fail-open，按验收标准判红。**

### 2.3 更严重：推荐片段自身也 fail-open

用**文档推荐的完整片段**（含 `default: real`），同样未设 `ASTER_ENV`：

```
[R2-5] 推荐片段 + 未设 ASTER_ENV -> mock (期望观察: default=real 是否生效)
```

因为 `envName` 已被强制为 `'development'`，`map['development'] = 'mock'` 先命中，`map['default'] = 'real'` **永远不可达**。也就是说：

- `contract-requests.md` 声称"未命中的环境走 `default`"、"未知环境回退 `default: real`"——**与实现不符**；
- 即使集成方完全照抄推荐片段，只要进程没有显式 `ASTER_ENV=production`，生产仍会解析成 `mock`。

这比"反例少写 default"更严重：它说明 manifest 方案在"环境变量缺失"这一最常见的生产事故场景下**默认不安全**。

### 2.4 `requiredEnv` 与 `contractVersion` 一致性

| 项 | 文档/包内 | 代码/夹具 | 结论 |
|---|---|---|---|
| `requiredEnv[0]` | `ASTER_DEP_IDP_DINGTALK_APP_ID` | `APP_ID_ENV_KEY` 同值（L25） | 一致 |
| `requiredEnv[1]` | `ASTER_DEP_IDP_DINGTALK_APP_SECRET` | `APP_SECRET_ENV_KEY` 同值（L26） | 一致 |
| `contractVersion` | `2026-11-03.1` | `fixtures/mock/dingtalk-oidc/dingtalk-v1/manifest.json = 2026-11-03.1` | 一致 |
| `profile` | `dingtalk-v1` | `DEFAULT_PROFILE_ID = 'dingtalk-v1'` | 一致 |

符合 `spec/30 §3.4` 的 `YYYY-MM-DD.<n>` 格式。**通过**。

### 2.5 `"mode": "mock"` 残留

`grep -rn '"mode": "mock"' reports/K3-auth/20261103T020942Z-cbf7e3c/` 仅命中 1 处，是 `contract-requests.md:41` 的**禁止性声明**（"绝不能被写成 `"mode": "mock"`"），不是配置片段；`report.md` 无 `"mode": "mock"`。**字面残留已清除**。

但 `report.md` 第 13 行"production 解析为 real，development/test 为 mock"与 2.2/2.3 的反例冲突：它只描述了"`ASTER_ENV` 已显式设置"的理想路径，未覆盖缺失场景。属语义表述不完整。

### 2.6 B2 结论

**未通过（判红）。** 四条正向断言满足，但缺失 `ASTER_ENV` 时 fail-open；推荐片段中的 `default: real` 不可达。需修 `resolveMode`/`readManifestMode` 的环境选择语义（未设 `ASTER_ENV` 时先取 `modes.default`，无 `default` 时 fail-closed 为 `real` 或显式报错，**不得回落 `mock`**），并补一条"未设 `ASTER_ENV`"的回归用例。

---

## 3. 合并与回归

### 3.1 `4a4c8ae` 双亲、冲突

```
4a4c8ae  parents = 9c92435（原分支头） + 9b862b9（origin/main）
git merge-tree --write-tree --messages 9c92435 9b862b9
  → tree 3c522acc61e1726f9b23b56bdf808fbd41d98217，rc=0，<<<<<<< 计数 0
```

双亲正确、冲突真为 0。**通过**。

### 3.2 关键路径相对 main 零差异

```
git diff --name-only 9b862b9..0290e62 -- \
  packages/contracts apps/desktop/src/preload tests.lock.json vitest.config.ts
→ 0 行
```

四类关键路径相对 `9b862b9` **均为 0 差异**。**通过**。

### 3.3 用例与覆盖率（自己数）

```
Test Files  90 passed (90)
     Tests  814 passed (814)
```

用例规模 **90 文件 / 814 用例**，与声明一致。**通过**。

覆盖率（本次独立运行 `test:coverage`，退出码 0）：

| 指标 | 本次实测 | 包内 `report.json` 声明 | 偏差 |
|---|---|---|---|
| lines | **16872/18031 = 93.57%** | 16876/18031 = 93.59% | −4 覆盖行 |
| branches | **3741/4476 = 83.58%** | 3739/4473 = 83.59% | −2 覆盖分支 / +3 分支总数 |
| functions | **919/1002 = 91.72%** | 919/1002 = 91.71% | 舍入 |

包内 `logs/g2-coverage.log` 的 vitest 表头为 `All files 93.59 / 83.59 / 91.71 / 93.59`，本次为 `93.57 / 83.57 / 91.71 / 93.57`。同 commit、同测试集复跑出现 ±0.02pp 抖动，未能归因（疑似 v8 分支统计在异步/定时路径上的非确定性）。**两次均高于阈值，不影响达标**，但包内精确到个位的 `covered/total` 无法从当前树完全复现，需如实记录。

阈值口径核对：

- `vitest.config.ts` 全局：`lines 90 / branches 75`
- `ops/gates/thresholds.yaml`（单一来源）：`core 90/80`、`global 90/75`
- `coverage-core.mjs` 下限守卫：核心 `lines 90 / branches 80`
- 包内 `report.json.coverage.thresholds = {lines:90, branches:80, diffLines:80}`：`branches:80` 用的是**核心**门槛，不是全局门槛；`diffLines:80` 是 `spec/33` 证据包 schema 字段，不是 vitest 门槛。数值上 83.58% 同时满足 80%，故不构成假通过，但 `report.md` / `cases[TC-ACC-06-C]` 写的"全仓 lines ≥90、branches ≥80"混淆了全局与核心口径，**表述不准**。

### 3.4 `tests-lock` 漂移

```
locked=23  checked=160  drift=141
  new=137  changed=4
changed:
  apps/desktop/src/e2e/m0-smoke.test.ts
  apps/desktop/src/main/ipc/handlers.test.ts
  apps/desktop/src/preload/api.test.ts
  packages/contracts/test/contracts.test.ts
```

**141 = 137 new + 4 changed，locked 23**，与预期完全一致。`g0` 的 `tests-lock --verify` 退出码 1 属**已知漂移**（`K3-AMD-01` 已登记：`origin/main` 侧新增测试未签名，本任务不改不签），不构成本次阻塞。**通过**。

### 3.5 同名导出

```
grep -rn "export .*createSettingsService|export .*createApiKeySettings" --include='*.ts'
→ settings-service.ts:50   export async function createSettingsService
→ api-key-settings.ts:102  export function createApiKeySettings
```

两个工厂各 **1 处定义，无同名**。引用点均正确：

- `settings-service.test.ts:7` → `createSettingsService`（`./settings-service.js`）
- `secret-store.test.ts:19/184` → `createApiKeySettings`（`./api-key-settings.js`）

**但存在遗留同名异义类型**：`SettingsService` 接口在两处重复导出且成员不同——

- `settings-service.ts:39`：`{store, storageMode, degraded, storageNotice}`
- `api-key-settings.ts:57`：`{snapshot(), save(), readApiKey()}`

当前无任何跨模块 `import type { SettingsService }`，故无运行时风险；但若未来从聚合入口再导出会产生遮蔽。属**非阻塞观察项**，建议改名区分（如 `SecretBackedSettingsService` / `ApiKeySettingsService`）。

---

## 4. 数字 / 路径 / 表述偏差清单

| # | 项 | 包内声明 | 实测 | 影响 |
|---|---|---|---|---|
| D1 | 覆盖率 lines | 16876/18031 = 93.59% | 16872/18031 = **93.57%** | 非阻塞，均达标 |
| D2 | 覆盖率 branches | 3739/4473 = 83.59% | 3741/4476 = **83.58%** | 非阻塞，均达标 |
| D3 | 阈值口径 | `branches 80`（称"全仓"） | 全局 **75**，核心 80 | 表述不准，非假通过 |
| D4 | `diffLines 80` | 列为覆盖率阈值 | `spec/33` 证据包 schema 字段，非 vitest 门槛 | 表述混淆 |
| D5 | manifest "未知环境回退 default: real" | 文档承诺 | 未设 `ASTER_ENV` 实际 → `mock`，`default` 不可达 | **阻塞（B2）** |
| D6 | `report.md` "production real / development·test mock" | 只述理想路径 | 缺 `ASTER_ENV` 时 fail-open | 与 D5 同源 |
| D7 | 旧包 `K3-AMD-01` 无签名 | 自称"不修改不签名" | `at`/`signedBy` 缺省 | 非阻塞观察 |

无路径级偏差：B1 的 51/68 项、`0290e62` 的 85 项、`admin-console` 的 69 项删除，全部与 git 实测一致。

---

## 5. 合入硬前置（不改代码，但必须明确）

K3 只提交了**契约请求**，未提交契约实现与配置落盘。合 #11 之前，集成方必须完成以下三件事；**三件未做就合 #11，登录在生产是死的**：

1. **登记 16 个错误码**：在 `packages/contracts/src/errors.ts` 登记 `AUTH-2001…AUTH-2012`（12 个）与 `ORG-3001…ORG-3004`（4 个），每条含 `message / retryable / recoverActions / reportTelemetry`，语义以 `reports/K3-auth/20261103T020942Z-cbf7e3c/contract-requests.md` §1 表为准。
   现状实测：`grep -c "AUTH-20|ORG-30" packages/contracts/src/errors.ts` = **0**，即完全未登记。

2. **落盘 manifest**：创建 `config/external-deps.manifest.json`，内容采用 `contract-requests.md` §2 片段（`modes` 分环境 + `requiredEnv` 两项 + `contractVersion 2026-11-03.1`）。
   现状实测：`git cat-file -e 0290e62:config/external-deps.manifest.json` → **ABSENT**。
   **注意**：落盘前必须先修复 B2 的环境选择语义，否则照抄片段仍会在 `ASTER_ENV` 缺失时解析为 `mock`。

3. **接入 `configManifestPath`**：在主进程装配 `DependencyRegistry` / `resolveIdentityDependency` 时把仓库清单路径传入。
   现状实测：`configManifestPath` 仅出现在 `dependency-registry.ts:75/129` 定义与测试用例，**没有任何生产调用点**（`new DependencyRegistry(` / `resolveIdentityDependency(` 的调用全部在 `*.test.ts`）。即读取逻辑已实现但未接线，等于不生效。

补充（同为生产可用性前置，但属集成方职责）：

4. 生产进程必须显式设置 `ASTER_ENV=production` 与 `ASTER_DEP_IDP_DINGTALK_APP_ID/APP_SECRET`；在 B2 修复前，这是避免落到 `mock` 的唯一手段。

> 判 GREEN 时的口径：**GREEN 指 K3 代码可合入，不等于登录可用**；登录可用 = K3 代码 + 上述 1/2/3 + 生产环境变量。当前因 B2 未闭环，结论为 **PENDING-FIX**。

---

## 6. 复现命令与证据

- B1 集合与 sha256：`logs/b1-sha256-compare.log`
- manifest 四条断言 + 两个反例：`logs/manifest-counterexample.log`
- 全量单测：`logs/g1-unit.log`（90/814）
- 覆盖率：`logs/g2-coverage.log`
- `tests-lock`：`logs/tests-lock.json`（141 = 137 + 4，locked 23）
- `evidence-verify`（新包）：`logs/evidence-verify.log`（exit 0）
- `scope`：`logs/scope.log`（68 变更 / 68 范围内 / 0 越界）
- 其他门禁：`logs/no-skip.log`、`logs/secrets.log`、`logs/ipc-ledger.log`、`logs/hook-audit.log`、`logs/doctor.log`

> 本轮新增日志：`b1-sha256-compare.log`、`manifest-counterexample.log`（已覆盖旧版，含 `[R2-5]`/`[R2-6]`）。
> 临时 `config/external-deps.manifest.json` 与临时测试文件已在复核后删除，worktree 保持干净（`docs/acceptance/**` 属 gitignored 交付物目录）。

作者：Sam（@sam）
