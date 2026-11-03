# M1-WKS 模块验收报告 · 第三轮定点复核（2026-11-03）

- **验收对象**：PR #5，分支 `feat/m1-workspace`，基线 `fd61e12`，**交付 HEAD `421b52e`**（`gh pr view 5` 实测 `headRefOid=421b52ef6d857024ff397224e1cf5f1ef0861a79`，state=OPEN，未合并）
- **本轮范围**：只复核实现方声称修复的 **F1（证据包）**、**F2（恒真断言）**，以及 `claim`/`diff`/`SUPERSEDED` 与门禁复跑。按要求**不重跑** 37 条路径探针（第二轮已全过，且本轮 `5b4bf47..421b52e` 未改动路径守卫实现）
- **隔离环境**：`git worktree add --detach /tmp/m1-accept-r3 421b52e`；未触碰共享主工作树代码，未提交/推送/合并
- **结论**：**GREEN（M1 功能面可合入）**，剩余 4 项集成项见 §7

> **口径声明（必须与结论一起读）**
> 本 GREEN 的判定范围是**实现方交付物**（路径守卫、编辑器库、回归测试、证据包）。F1/F2 已由验收方独立复验通过。
> 但按 `spec/33` §4.4，`AG-5`（tests 锁未漂移）仍是硬项「否」，所以**若组织口径要求 g0 全绿才计 GREEN，本结论应读作 PENDING-FIX，且只差集成项**。本轮按用户口径给 GREEN，并明确合入前置。

---

## 0. 本轮事实基线（命令均在 `/tmp/m1-accept-r3`）

| 项目 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 依赖 | `corepack pnpm install --frozen-lockfile` | **0** | 278 包 |
| 证据包校验 | `node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261102T213227Z-8e71036/report.json` | **0** | `ok=true`，`errors=[]`，1 warning（`acceptance=null`），checked `artifacts=16 / gates=9 / cases=12` |
| 全量测试 | `vitest run --config vitest.config.ts` | **0** | 28 文件 / **242 用例全通过**，0 失败、0 跳过 |
| tsc(node) | `tsc -p tsconfig.node.json --noEmit` | **0** | — |
| tsc(renderer) | `tsc -p tsconfig.renderer.json --noEmit` | **0** | — |
| eslint | `eslint .` | **0** | — |
| prettier | `prettier --check .` | **0** | 无验收方产物时 |
| no-skip | `node scripts/gates/no-skip.mjs` | **0** | — |
| tests-lock | `node scripts/gates/tests-lock.mjs --verify` | **1** | 仍 drift（集成项 I1） |
| scope（显式 claim） | `node scripts/gates/scope.mjs --claim reports/M1-WKS/20261102T213227Z-8e71036/claim.json --diff fd61e12..HEAD` | **0** | `ok=true`，changed=104，violations=[] |
| M1 覆盖率复算 | CLI include 两包 + 3 个 renderer 纯函数模型 | **0** | 16 文件 / **1694 行**：**92.2%** 行、**85.49%** 分支、**95.28%** 函数 |

---

## 1. F1 证据包：独立复算（通过）

我在**全新干净工作树**（421b52e）复跑，并**不依赖 `evidence-verify` 的自证**，用独立脚本逐文件重算 sha256：

```bash
node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261102T213227Z-8e71036/report.json; echo $?
# 0
# { ok:true, errors:[], warnings:[acceptance=null], checked:{artifacts:16,gates:9,cases:12} }
```

独立复算结果（脚本逐项比对，0 处不符）：

| 核对项 | 期望来源 | 实测 | 结论 |
|---|---|---|---|
| 16 个 artifact 的 `sha256` 与 `bytes` | `report.json.artifacts[]` | 16/16 一致（含 5 张截图、`report.md`、`claim.json`、9 份日志） | 通过 |
| 9 份 gate 日志 `logSha256` | `report.json.gates[]` | 9/9 一致（G1–G9） | 通过 |
| `bundleSelfSha256` | `report.json.hashes.bundleSelfSha256` | `sha256(hashes.json) = 9a3b1210cc9abbc588adb26c3ecbe1303b0d9b205b8b8c133eb7e8492c210f33`，与字段**逐字节相同** | 通过 |
| `hashes.json.files` | 包内实际文件 | 16 条，0 条不符，`report.artifacts` 无遗漏项 | 通过 |
| `hashes.testsLockSha256` | 仓库根 `tests.lock.json` | `991a4d744048af887227c4e2b3156e58694a54d552b1ed75f9ea448778bb4292`，与磁盘一致 | 通过 |
| 截图可读性 | 文件实体 | 5 张 PNG 均存在且哈希匹配（167738–181845 B） | 通过 |

**缺一个就判红 → 本轮未出现缺失。** 另实测包内 `logs/g9-evidence-verify.log` 自记 `exit=0`，与复跑一致。

---

## 2. `headSha` 解释的裁决：可接受，但「直接子提交」陈述不成立（需条件）

### 2.1 拓扑事实（我实测，不采信自述）

```bash
git log --format='%h %p %s' -6 421b52e
# 421b52e 6e56490 ...   ← 交付 HEAD 的父提交是 6e56490
# 6e56490 987469a ...
# 987469a d56911c ...
# d56911c 8e71036 ...   ← 8e71036 的父是 5b4bf47
git merge-base --is-ancestor 8e71036 421b52e; echo $?   # 0（是祖先）
git rev-parse 421b52e^                                  # 6e56490（不是 8e71036）
git diff --name-only 8e71036..421b52e | grep -v '^reports/' | wc -l   # 0
```

- `8e71036` **是 `421b52e` 的祖先，但不是直接父提交**；两者之间隔着 `d56911c / 987469a / 6e56490 / 421b52e` 4 个提交。
- 这 4 个提交合计 **21 个文件，全部在 `reports/`**；排除 `reports/` 后差集为 **0**，即**源码树逐字节一致**。
- 我在 `421b52e` 上复跑 tsc/vitest/prettier/eslint/scope/verify，与包内日志一致 → 证据对当前交付树**仍然有效**。
- 因此 report.md 第 18 行「包含本证据包的提交是该提交的**直接子提交**」是**事实错误**（应写「后续 4 个仅文档/证据提交」）。这句话不影响证据有效性，但影响审计可读性。

### 2.2 与 `spec/33 §5.4` 的对照

`§5.4` 的 7 种不合格证据包（命中即 RED）为：缺 `exitCode`、只有一句话无命令与日志、覆盖率无分子分母、性能无采样信息、**记录命令与实际执行命令不一致**、签名缺失/同 id、**文件哈希与实际内容不符**。本轮实测：`exitCode` 齐全、日志实体齐全、覆盖率有分子分母、命令可独立复跑、签名未伪造（`acceptance=null` 且门禁给出 warning）、哈希 0 不符 —— **7 种反例均未命中**。

`§4.3 AG-1` 只要求「`evidence-verify` 通过 + 随机抽 1 条命令独立复跑，退出码一致」。我抽了 G1（vitest 242/242）、G3/G4（tsc 0/0）、G9（verify 0），均一致 → **AG-1 成立**。

`§5.4` 与 schema（`git.headSha` 仅要求 40 位十六进制）**均未硬性规定 `headSha` 必须等于交付 HEAD**。所以「用父/祖先提交作为被验证提交」不构成 §5.4 反例。

### 2.3 裁决

**可接受**，附 3 个条件：

1. **必须修正 report.md 第 18 行**的「直接子提交」为「其后 4 个提交（d56911c/987469a/6e56490/421b52e）仅含 reports/ 文档与证据文件，源码树未变」（或等价表述）。理由：当前措辞与 git 拓扑不符。
2. **建议**在 `report.json.git` 增补 `deliveryHeadSha`（指向 421b52e）与 `verifiedTreeUnchanged: true`（或 `evidenceBinding` 对象）。理由：`headSha` 只能表达「门禁实跑提交」，无法表达「交付提交」；审计者若不看 diff 无法知道两者等价。**应绑的字段是 `git.deliveryHeadSha`（新增），而不是把 `headSha` 改写成交付 HEAD**——改 `headSha` 反而会变成「记录的命令与实际执行不一致」（§5.4-5）的伪造。
3. 若无法新增字段，则必须在 `report.md` 明确列出「被验证提交 → 交付提交」的 diff 范围与 `git diff --name-only` 证据，使审计可复现。

> 一句话：**头字段解释的方向是对的，措辞是错的，字段是不够的。** 证据本身真实有效，不属于「绕过绑定交付 HEAD」。

---

## 3. F2 三条断言：逐个变异测试（全部变红，通过）

修复 diff 限定在 1 个文件、1 个用例（`5b4bf47..8e71036` 仅 `path-guard.acceptance.test.ts`）：

- 断言 1：`expect(upper.value.absolutePath).toBe(lower.value.absolutePath)` —— 逐字节相同；
- 断言 2：`readdir` 后同名（忽略大小写）条目 `toHaveLength(1)`；
- 断言 3：两次 `readTextFile` 结果 `toEqual`；
- 并加 `it.skipIf(!isCaseInsensitivePlatform())`。

**变异方式（不修改生产代码）**：把该用例复制为 3 份验收方副本，各注入一个等价破坏，跑原断言。

| 变异 | 注入内容 | 实测 | 失败断言 |
|---|---|---|---|
| **MUT-A** 改坏 `absolutePath` | 模拟实现返回未折叠大小写路径（把 `upper.absolutePath` 全大写） | **EXIT=1** | `expected '/PRIVATE/VAR/FOLDERS/...' to be '/private/var/folders/...'` → 断言 1 生效 |
| **MUT-B** 塞第二份同名文件 | 模拟 `readdir` 返回 `['File.txt','FILE.TXT']` | **EXIT=1** | `expected [ 'File.txt', 'FILE.TXT' ] to have a length of 1 but got 2` → 断言 2 生效 |
| **MUT-C** 改一条读取结果 | 模拟一次读取返回不同 `content` | **EXIT=1** | `expected { ok:true, value:{…} } to deeply equal { ok:true, value:{…} }` → 断言 3 生效 |

三条断言**各红一次，无一条恒真**。

**残留恒真断言扫描**（29 个 `*.test.ts`，JS 正则含反向引用，`rg` 不支持 backref 故未采用）：

- `expect(true)` / `expect(false)` / `expect(x).toBe(x)` / `expect(x).toEqual(x)` / `expect(x).toStrictEqual(x)`：**0 处**；
- `toBeTruthy()`：0 处；
- `toBeDefined()`：3 处（`apps/desktop/src/main/ipc/router.test.ts`、`apps/desktop/src/preload/api.test.ts` ×2），属一般存在性断言，非恒真。
- 实现方「全库仅此 1 处」的说法与实测一致（原处已改为真实断言，现为 0）。

**`skipIf` 的合规性（需登记，不阻塞本机）**：

- `no-skip` 门禁 **exit 0**，全库仅 1 处 `it.skipIf(...)`，位于上述用例；
- macOS 本机不跳过（242/242 通过）；
- **风险**：若 CI 跑在 Linux（大小写敏感），该用例会被 skip，按 `spec/33 §6.3-2`「JUnit `skipped > 0` 即失败」会判红。条件：CI 平台若含 Linux，应把该用例改为平台无关断言（例如只在临时目录验证 `isPathInsensitive` 语义），或在 JUnit 中登记 `blocked` 而非 `skipped`。

---

## 4. `git diff` 与 `claim.json` 一致性（通过）

```bash
git diff --stat fd61e12..421b52e | tail -1
# 104 files changed, 11481 insertions(+), 1 deletion(-)
git diff --name-only fd61e12..421b52e | grep -v '^reports/' | wc -l   # 47
node scripts/gates/scope.mjs --claim <claim> --diff fd61e12..HEAD; echo $?
# 0，ok=true，changed=104，violations=[]
```

- `claim.paths.write` 覆盖 `packages/workspace-fs/**`、`packages/editor-host/**`、`apps/desktop/src/renderer/features/**`、`reports/M1-WKS/**`、`tsconfig.renderer.json`；**104 个变更 0 越界**。
- 非 `reports/**` 变更 = **47**（与实现方声称一致）。
- `report.json.changedFiles = 83`（`fd61e12..8e71036` 口径），与交付 HEAD 的 104 差额 **21 个全部是 `reports/`**（证据包本体与 `SUPERSEDED.md`），不影响代码范围判定。
- `tsconfig.renderer.json` 仍是**第一轮已批准的那 1 行**（`+ "skipLibCheck": true`），无新增 `exclude`、无放宽 `strict` 系、无 `types` 变更：

```diff
-    "types": []
+    "types": [],
+    "skipLibCheck": true
```
`git diff fd61e12..421b52e -- tsconfig.renderer.json` 仅此一处，未扩大例外。

---

## 5. 旧包 `SUPERSEDED.md` 与误算风险（通过）

三份旧包均新增 `SUPERSEDED.md`，写明作废时间、**可复现的作废原因**、替代包、处置（保留不删）：

| 旧包 | 标注原因（与实测退出码一致） | 实测 |
|---|---|---|
| `20261103T040000Z-29cddaa` | 无 `report.json`，verify 退出 2 | **EXIT=2** |
| `20261103T043000Z-08626e9` | 缺 5 图与 report.md 实体，G4 记录修复前失败，verify 退出 1 | **EXIT=1** |
| `20261102T203221Z-dcb58ba` | verify 0 但 `headSha=dcb58ba` 早于交付 HEAD、自带 G7 fail | **EXIT=0**（内容仍完整，但已声明作废） |

**是否误算**：`evidence-verify` 只接受单个 `<path>/report.json` 入参，**不扫描目录、不 glob**（`grep -nE 'readdir|glob' scripts/gates/evidence-verify.mjs` 无命中）。因此旧包不会被门禁自动计入；但 `dcb58ba` 单独调用仍 exit 0，**任何汇总脚本必须按 `SUPERSEDED.md` 显式排除**——这是一个使用条件，不是缺陷。

---

## 6. 门禁复跑（与包内日志一致性）

| 门禁 | 包内记录 | 我在 421b52e 复跑 | 一致 |
|---|---|---|---|
| G1 vitest | 28 文件 / 242 通过 | 28 / 242 通过 | 是 |
| G2 覆盖率 | `All files 92.2 / 85.52 / 95.28` | 1694 行 92.2、函数 95.28；分支分母 **593 vs 594**，85.49 vs 85.52 | 行/函数一致；分支差 1 个（v8 统计抖动，非代码差异，源码树与 8e71036 相同） |
| G3 tsc node | exit=0 | 0 | 是 |
| G4 tsc renderer | exit=0（**已非上轮的 fail**） | 0 | 是 |
| G5 renderer 探针 | exit=0 | — | — |
| G6 lint | exit=0 | eslint 0 + prettier 0 | 是 |
| G7 tests-lock | **fail / exit=1** | **1** | 是（如实记录失败，未伪造） |
| G8 scope | exit=0（显式 claim） | 0 | 是 |
| G9 verify | exit=0 | 0 | 是 |

补充：`report.json.status = PENDING-ACCEPTANCE`，`signoff.acceptance = null`，implementer `sam-implementer`，未自签 —— 符合 `§5.2`，门禁把伪造风险以 warning 明确提示。

---

## 7. 集成项清单（GREEN 的合入前置，归集成方）

| 编号 | 项 | 现状（本轮实测） | 为什么不是实现方修 |
|---|---|---|---|
| **I1** | tests-lock 漂移 | `tests-lock --verify` **EXIT=1**，`locked=23 / checked=47 / drift=24` | `spec/33 §6.2.3` 禁止同 PR 同时改 `src/**` 与 `test/**`；必须 verifier 工单或 `testsLockWaivers[]` |
| **I2** | 覆盖率仓库分母不含 M1 | 根 `vitest.config.ts` 未改；全局 18 文件/1138 行，M1 的 1694 行只在 CLI 口径 | 配置属集成方/门禁所有者；实现方不应改根配置 |
| **I3** | scope 默认 claim | M1 已有自身 `claim.json` 且显式 `--claim` 下 `ok=true`；但门禁默认仍读 M0-T04 default | 门禁默认行为需集成方调整 |
| **I7** | 契约码表与 P0 拒因不同步 | `ASTER-PATH-DENIED` / `ASTER-TRUST-REQUIRED` 不在 `ErrorCode`；`AppError` 无 `reason` 字段 | `packages/contracts/**` 属契约所有者（本轮实测实现方未改 contracts，合规） |

**不阻塞 M1 库出口、但阻塞 PBC 用户验收的 P2**：IPC/preload 接线、Monaco 实际接入（`monaco-editor` 全仓仍 0 引用）、ui-kit 包化 —— 本轮未变化（与第二轮一致）。

---

## 8. 合入前的最小整改（不改变 GREEN 判定，均为文档/声明级）

1. **R1** 修正 `report.md` 第 18 行「直接子提交」为「其后 4 个仅 reports/ 的提交」。
2. **R2** 在 `report.json.git` 增补 `deliveryHeadSha = 421b52e`（及 `verifiedTreeUnchanged` 或等价声明）；**不要改 `headSha`**。
3. **R3** 在 PR 描述写明「汇总证据包时按 `SUPERSEDED.md` 排除 0400/0430/dcb58ba」。
4. **R4**（条件）若 CI 含 Linux，处理 `it.skipIf` 产生的 `skipped=1`（§6.3-2）。

---

## 9. 未执行动作

未重跑 37 条路径探针（按要求；且 `5b4bf47..8e71036` 仅改测试文件、路径守卫实现未变）；未修改实现代码；未提交、未推送、未合并；`/tmp/m1-accept-r3` 内的变异副本与覆盖率产物未入库。

---

## 10. 结论（复述）

**GREEN —— M1 功能面可合入。**

依据：F1 证据包在干净工作树 verify `exit 0`，16 artifact / 9 日志 / `bundleSelfSha256` / `testsLockSha256` 独立复算 0 不符；F2 三条断言变异测试各红一次、全库 0 恒真断言；claim 与 diff 0 越界；旧包 SUPERSEDED 写清且不被门禁误算；除 tests-lock 外门禁全绿。

合入前置（集成方）：关闭 **I1 tests-lock**（硬前置）；处理 **I2/I3/I7**（可在 M1 合入后随集成批次完成，但须登记）。若组织口径要求 g0 全绿才算 GREEN，本结论等价于 **PENDING-FIX，且仅差 I1**。
