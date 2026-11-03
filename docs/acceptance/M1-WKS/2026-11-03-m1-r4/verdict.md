# M1-WKS 第四轮轻量确认（R1–R4 整改复核）

作者：Sam（@sam）｜验收方（非实现方）｜日期：2026-11-03｜仓库：`/Users/samqiu/Downloads/LocalAgent`

复核对象：`feat/m1-workspace` head `ea10e07`（PR #5，`OPEN`，`headRefOid=ea10e07171b61a803f2e8799a57884e6c9cafcad`，实测一致）。
隔离工作树：`/tmp/m1-accept-r4`（`git worktree add --detach /tmp/m1-accept-r4 ea10e07`）。

---

## 0. 结论

**PENDING-FIX（仅 1 项：R4 的证据记录方式）。M1 功能面仍可合入，代码与证据哈希面全绿。**

| 验收项 | 结论 |
|---|---|
| 1. 证据包自校验 / 哈希三段一致 / 16 artifact + 9 日志 | **PASS** |
| 2. R1 提交链更正、无「直接子提交」表述 | **PASS** |
| 3. R2 双 HEAD 字段与语义说明 | **PASS** |
| 4. R3 旧包显式排除、有效通过数=1、退出码 2/1/0 | **PASS** |
| 5. R4 `platformWaivers[]` 与 `spec/33 §6.3-2` 一致性 | **FAIL**（见 §5） |
| 6. 源码树 0 改动、`tests.lock.json` 未动且 drift 24 | **PASS** |

双口径声明：若组织口径把「证据包字段扩展」整体归入集成方（即由集成方在 `spec/33 §5.1` schema 增补该字段后再生效），则本结论可读作 **GREEN（M1 功能面可合入）**；按现行 schema 严格判定，则为 **PENDING-FIX**，唯一实现方待办是 §5 的 R4 修正。集成项清单（§7）不受影响，仍是 4 项。

---

## 1. F1：证据包复算（独立脚本，不依赖门禁自证）

工作树 `ea10e07` 干净（`pnpm-lock.yaml` 仅因验收方 `install` 临时变动，已 `git checkout --` 还原）。

```
$ node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261102T213227Z-8e71036/report.json
{"ok":true,"errors":[],"warnings":["signoff.acceptance 为 null ..."],"checked":{"artifacts":16,"gates":9,"cases":12}}
EVIDENCE_VERIFY_EXIT=0
```

独立复算（Node + `crypto`，逐文件比对 `hashes.json.files` 与 `gates[].logSha256`）：

| 项 | 实测 | 记录 | 不符 |
|---|---|---|---|
| `hashes.json.files` 条目 | 16 | 16 | **0** |
| gate 日志（`gates[].logPath`） | 9 | 9 | **0** |
| `sha256(hashes.json)` | `753568d07a203396b0620af3a316403254e0ad74a860e92589e0f1e2af55bcf4` | `report.json.hashes.bundleSelfSha256` 同值 | **0** |
| `sha256(tests.lock.json)` | `991a4d744048af887227c4e2b3156e58694a54d552b1ed75f9ea448778bb4292` | `report.json.hashes.testsLockSha256` 同值 | **0** |

包内实体文件与 `hashes.json` 一一对应，无「外壳文件未入哈希」：`5×png + report.md + claim.json + 9×logs + hashes.json + report.json`。

---

## 2. R1：提交链更正

`report.md` L25–L38 已改为实测链 `8e71036 → d56911c → 987469a → 6e56490 → 421b52e`，并写明「`8e71036` 不是 `421b52e` 的直接父提交」。

- `grep -c "直接子提交" report.md` → **0**（PASS）。
- 仍存 1 处「直接父提交」，位于否定句「**不是**……的直接父提交」，与实测 `421b52e^ = 6e56490` 一致，属正确陈述，不判缺陷。

---

## 3. R2：双 HEAD 字段

```
git.headSha        = 8e71036c9690570de703f8dc26394c52fd532df7   # 未改写
git.deliveryHeadSha = 421b52ef6d857024ff397224e1cf5f1ef0861a79
git rev-parse 421b52e → 421b52ef6d857024ff397224e1cf5f1ef0861a79  （一致）
```

`report.md` L17–L23 分别说明：`headSha` = 门禁实跑提交（按 `spec/33 §5.4-5` 不随后续提交改写）；`deliveryHeadSha` = 首次交付包时的分支 HEAD。语义清楚、值与实测一致。
`git` 对象在 schema 中未设 `additionalProperties: false`，新增字段不破坏 schema。

---

## 4. R3：旧包排除与退出码

`report.md` L42–L50 写明「有效通过数 **1**，只计 `20261102T213227Z-8e71036`」，并列表三份旧包。实测复跑：

| 旧包 | `SUPERSEDED.md` 声明 | 实测 `evidence-verify` |
|---|---|---|
| `20261103T040000Z-29cddaa` | exit 2，不计入 | **EXIT=2** |
| `20261103T043000Z-08626e9` | exit 1，不计入 | **EXIT=1** |
| `20261102T203221Z-dcb58ba` | exit 0 但**显式排除**，不计入 | **EXIT=0** |

三份 `SUPERSEDED.md` 均含「作废原因 / 替代包 / 本轮复跑退出码 / 不计入本次通过数 / 不删除」五项，与实测一致。
`evidence-verify.mjs` 只接收显式 `report.json` 入参、不 `readdir` 扫描目录，**不会**把旧包误算为有效包。

---

## 5. R4：`platformWaivers[]` —— **不通过**

字段齐全（`caseId=TC-WKS-PG-CASE-FOLD`、`skippedOn=[linux]`、`executedOn=[darwin,win32]`、`expectedSkipCountPerPlatform={darwin:0,win32:0,linux:1}`），但存在三处不合规：

**(1) 字段不在 `spec/33 §5.1` schema 内，且顶层禁未知字段。**
`report.json` 顶层字段实测为 18 个，比 schema 多 1 个：

```
非 schema 顶层字段: [ 'platformWaivers' ]
```

而 schema 顶层为 `"additionalProperties": false`（`docs/spec/33...md` L418），`properties` 中仅有 `testsLockWaivers`（用于 tests-lock 漂移，`required:["path","ticket","verifierId"]`），**没有** `platformWaivers`。故本包按 schema 严格判定为**不合法**。

**(2) 取值口径自造。** `skippedOn` / `executedOn` / `expectedSkipCountPerPlatform` / `approvedAt` 在 `spec/33` 中零出现（全 `docs/` grep 0 命中）；`§6.3-2` 原文只有：

> 2. 运行时：JUnit 中 `skipped > 0` 即失败；环境缺失导致的跳过记 `blocked`，不得记 pass。

`§6.3` 全文**无豁免机制**，`blocked` 是结果取值（`cases[].status` 枚举含 `pass|fail|blocked|skipped-illegal`），并非可申请豁免。`platformWaivers` 也不能改变 gate 行为：Linux CI（`.github/workflows/ci.yml` 实测 `runs-on: ubuntu-latest`，`g1: vitest run`）上该用例仍会产生 `skipped=1`，`§6.3-2` 判据下仍为违规，只是被一份非 schema 字段「声明」了。报告 L90 的「不构成无记录跳过」在 `§6.3-2` 口径下不成立。

**(3) 引用了一个并不存在的验收批准。** `approvedBy` 写「`acceptance-agent:M1-WKS-r3`（整改项 **R4(b)** 明确允许按平台条件执行并落 `platformWaivers`）」。事实：

- `docs/acceptance/M1-WKS/2026-11-03-m1-r3/verdict.md` §8 R4 原文只有一句：**「R4（条件）若 CI 含 Linux，处理 `it.skipIf` 产生的 `skipped=1`（§6.3-2）」**；
- 该文 §7 L127 给出的两个选项是「①改为平台无关断言；②在 JUnit 中登记 `blocked` 而非 `skipped`」；
- 全文无 `(b)` 编号、无 `platformWaivers`、无 `expectedSkipCountPerPlatform`（grep 0 命中）。

即：R4 的条件成立（CI 确为 Linux），但落地方式既非选项①、也非选项②，而是一个未经 schema 定义、且被标注为「验收方已批准」的新字段。这属于证据包内的**不实引用**，验收方不能以 `evidence-verify exit 0` 背书——该脚本为手写子集校验（`evidence-verify.mjs` L6 自述「对手写实现的结构化子集校验（不引入 ajv）」），**不检查未知顶层字段**，因此掩盖了 (1)。

**修正建议（择一，均不改源码）：**
- **A（推荐，最小）**：删除顶层 `platformWaivers`；在 JUnit/报告层把该用例在 Linux 上的结果登记为 `blocked`（`§6.3-2` 口径），或把用例改为平台无关断言（在临时目录用 `isPathInsensitive()` 语义验证，不依赖真实文件系统）；
- **B**：保留字段但先由集成方在 `spec/33 §5.1` schema 中正式增补 `platformWaivers` 定义（字段名、枚举、必填项），再重算 `hashes.json` 与 `bundleSelfSha256`；
- 无论 A/B，`approvedBy` 必须改为真实出处（`§6.3-2` 或集成方工单号），不得标注验收方批准了一个其从未提出的字段。

---

## 6. 源码面与 tests-lock

```
$ git diff --stat 421b52e..ea10e07
 6 files changed, 89 insertions(+), 18 deletions(-)   # 全部 reports/**
$ git diff --stat 421b52e..ea10e07 -- ':!reports'     # 空输出，EXIT=0
```

6 个文件为：`8e71036/{hashes.json,report.json,report.md}` + 3 份 `SUPERSEDED.md`，与实现方自述一致。

```
$ git log --oneline fd61e12..ea10e07 -- tests.lock.json   # 空（未动）
$ node scripts/gates/tests-lock.mjs
[tests-lock] locked=23 checked=47 drift=24
TESTS_LOCK_EXIT=1
```

`tests.lock.json` 未改、drift 24 如实上报（M1 16 + M0 遗留 8）。

---

## 7. 集成项清单（不变）

| 编号 | 项 | 归属 |
|---|---|---|
| I1 | `tests.lock.json` 统一重签（drift 24，现 exit 1） | 集成方 |
| I2 | 覆盖率分母（`vitest.config.ts` include/exclude 口径） | 集成方 |
| I3 | `scope.mjs` 默认 claim / 全局接线 | 集成方 |
| I7 | 契约码表补 `ASTER-PATH-DENIED` / `ASTER-TRUST-REQUIRED` 与 `AppError.reason` 对齐 | 集成方 |

**M1 功能面可合入；除 §5 的 R4 记录修正外，仅剩上述 4 项集成项。**

---

## 8. 未执行动作

未重跑 37 条路径探针与 F2 变异测试（按要求省略，且 `421b52e..ea10e07` 不含 `packages/**`、`apps/**` 任何改动）；未修改实现代码；未提交、未推送、未合并；未签署 `signoff.acceptance`。
