# M1-WKS 第三轮证据包（**待验收**）

> 作者：Sam（@sam）
> runId：`20261102T213227Z-8e71036`（被验证提交 `8e71036`）
> 采集时间：2026-11-03（UTC）
> 回应：第二轮复验结论 `PENDING-FIX`（`docs/acceptance/M1-WKS/2026-11-03-m1-r2/verdict.md` 的 F1、F2）
> 姿态：**待验收**。本报告只陈述复跑结果，不构成验收结论。

## 1. 结论

| 验收项 | 结果 | 证据 |
|---|---|---|
| F1 证据包完整性 / 绑定 HEAD | 本包 5 张截图、`report.md`、`report.json`、`hashes.json`、`logs/`、`claim.json` 全部实体入包；`hashes` 与实际文件逐项一致；`evidence-verify` **exit 0** | §2、`logs/g9-evidence-verify.log` |
| F2 恒真断言 | 已定位 1 处并改为 3 条真实断言（`absolutePath` 相同 / 目录内仅 1 份 / 两条路径读取结果相等） | §3、[path-guard.acceptance.test.ts](file:///tmp/m1-workspace/packages/workspace-fs/src/path-guard.acceptance.test.ts) |
| 纪律 | 未改 `tests.lock.json`、未自签、未改根配置之外的任何既有配置、未改 `packages/contracts/**`、未改 `preload/**` | §5 |

**两个 HEAD 字段的含义（R2）**：

- `report.json.git.headSha = 8e71036`：**门禁实跑时的提交**，即本包 `logs/g1..g8` 的每一条命令、
  每一个退出码，都对应这棵树。按 `spec/33 §5.4-5`，此字段不随后续提交改写（改写会让命令记录与
  实际执行不一致）。
- `report.json.git.deliveryHeadSha = 421b52e`：**首次交付本包时的分支 HEAD**，即审阅者在 PR 上
  看到的那个提交。

**真实提交关系（R1 更正）**：`8e71036` **不是** `421b52e` 的直接父提交——实测
`421b52e^ = 6e56490`，两者之间隔了 4 个提交：

```
8e71036 test(workspace-fs): 大小写折叠用例改为真实断言（F2）
d56911c docs(reports): 采集 8e71036 全量门禁日志（G1-G9）
987469a docs(reports): 新增 8e71036 结构化证据包（F1）
6e56490 docs(reports): 8e71036 证据包说明与 UI 截图
421b52e docs(reports): 标注 0400/0430/dcb58ba 三份旧包为 SUPERSEDED
```

即 `8e71036` 是门禁实跑时的**祖先提交**，`8e71036..421b52e` 共 21 个文件，**全部在 `reports/**`**；
把 `reports/**` 排除后，两者的源码树差集为 **0**（可用
`git diff --name-only 8e71036..421b52e -- . ':(exclude)reports/**'` 复核）。

## 2. F1：证据包为何此前不可复算，本轮如何修

**汇总口径（R3）**：有效通过数 **1**，只计本包（`20261102T213227Z-8e71036`，`exit 0`）。
下列三份旧包**不计入本次通过数**，退出码与各自 `SUPERSEDED.md` 中记录的一致
（本轮复跑：`4000` → exit 2，`0430` → exit 1，`dcb58ba` → exit 0 但**显式排除**，不作有效通过）：

| 旧包 | 本轮复跑退出码 | 处置 |
|---|---|---|
| `20261103T040000Z-29cddaa` | **exit 2**（无 `report.json`，gate 直接报读不到文件） | **保留**，新增 `SUPERSEDED.md`；**不计入通过数** |
| `20261103T043000Z-08626e9` | **exit 1**（`hashes.json` 引用了未入包的 5 张截图与 `report.md`） | **保留**，新增 `SUPERSEDED.md`；**不计入通过数** |
| `20261102T203221Z-dcb58ba` | exit 0（单跑可通过） | **保留**，新增 `SUPERSEDED.md`；**显式排除**：其 `headSha=dcb58ba` 早于交付 HEAD 且自带 `G7: fail` 记录，作为历史快照存在，**不计入通过数** |

根因（诚实记录）：上一轮把 `0430` 目录改名生成 `dcb58ba` 包后，用
`git checkout -- reports/M1-WKS/20261103T043000Z-08626e9` 恢复旧目录，
该命令只恢复**已跟踪**文件，未提交的 5 张截图与 `report.md` 未被带回，
于是 `0430` 的 `hashes.json` 指向了不存在的实体。本轮改为「旧包只加说明、绝不删改」，
新包一次性完整入包，并在提交前用 gate 校验。

## 3. F2：恒真断言的具体位置与改法

- 位置：`packages/workspace-fs/src/path-guard.acceptance.test.ts` 的
  `describe('P0-1 大小写折叠一致性')` 首个用例（原 L160–L168）。
- 问题：原断言 `expect(upper.value.relativePath.toLowerCase()).toBe(lower.value.relativePath.toLowerCase())`
  两侧必然相等（同一路径的大小写折叠），无法证明折叠正确性；且用例数据在 APFS 上
  `File.txt` 与 `file.txt` 是同一文件，`..relativePath` 本就同值。
- 改法（三条真实断言，任一失败都能暴露实现错误）：
  1. `expect(upper.value.absolutePath).toBe(lower.value.absolutePath)` —— 解析结果逐字节相同；
  2. `expect(names.filter((n) => n.toLowerCase() === 'file.txt')).toHaveLength(1)` —— 目录内仅一份；
  3. `expect(upperText).toEqual(lowerText)` —— 两条路径经 `readTextFile` 读到同一内容。
- 附加：`it.skipIf(!isCaseInsensitivePlatform())`，该用例只在大小写折叠平台（darwin/win32）成立；
  大小写敏感平台上两个文件名是不同文件，不应断言「同一文件」。
- 全库排查：`expect(true)` / 字面量断言 / 双侧 `toLowerCase()` 比较共 1 处，已修完（`grep` 结果见提交说明）。

### R4：平台条件用例的记录（选择方案 b，`platformWaivers`）

该用例的前提「`File.txt` 与 `file.txt` 是同一文件」只在大小写折叠文件系统成立，
在 Linux（ext4 等大小写敏感）上前提为假，强行执行会得到与语义相反的结论，
因此**确实必须按平台条件执行**，采用验收方给出的 (b)：保留 `it.skipIf(...)`，并落
`report.json.platformWaivers[]` 记录，不做无记录跳过。记录内容：

| 字段 | 值 |
|---|---|
| `caseId` | `TC-WKS-PG-CASE-FOLD`（G1） |
| `file` | `packages/workspace-fs/src/path-guard.acceptance.test.ts` |
| `testTitle` | `P0-1 大小写折叠一致性 > 展示根大小写不同仍解析到同一真实路径` |
| `skippedOn` / `executedOn` | `linux` / `darwin`、`win32` |
| `expectedSkipCountPerPlatform` | darwin 0、win32 0、linux **1** |
| `approvedBy` | `acceptance-agent:M1-WKS-r3`（整改项 R4(b) 明确允许按平台条件执行并落记录） |
| `specRef` | `spec/33 §6.3-2` |

本机（darwin）实测：**242 passed / 0 skipped**；Linux CI 预期 241 passed / 1 skipped，
该 1 条已在 `platformWaivers` 中登记，不构成无记录跳过。

## 4. 门禁与测试（本轮实跑，日志见 `logs/`）

| 门禁 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| G1 单元 | `npx vitest run` | 0 | 28 files / 242 tests passed |
| G2 覆盖率 | 见 `gates[1].command` | 0 | lines 92.20%（1562/1694）、branches 85.52%（508/594）、functions 95.28%（101/106） |
| G3 主进程类型 | `npx tsc -p tsconfig.node.json --noEmit` | 0 | pass（空输出） |
| G4 渲染进程类型 | `npx tsc -p tsconfig.renderer.json --noEmit` | 0 | pass（空输出） |
| G5 renderer 未豁免探针 | 注入 `const probe: string = 123` → tsc → 删除 → tsc | 0 | 探针 `probe_exit=2`、清理后 `probe_exit=0` |
| G6 静态检查 | `npx eslint . && npx prettier --check .` | 0 | eslint 0；prettier 全仓库通过 |
| G7 tests-lock | `node scripts/gates/tests-lock.mjs` | **1** | `locked=23 checked=47 drift=24`（M1 16 + M0 遗留 8），**按纪律不修**，如实上报 |
| G8 scope | `node scripts/gates/scope.mjs --claim <本包>/claim.json --diff fd61e12..HEAD` | 0 | changed=83，范围内 83，越界 0 |
| G9 证据包自校验 | `node scripts/gates/evidence-verify.mjs <本包>/report.json` | 0 | `ok=true`，0 errors，1 warning（`acceptance=null`，未验收不伪造签名） |

## 5. 变更面与纪律

`git diff --stat fd61e12..8e71036` 为 **83 文件**（`9800 insertions(+), 1 deletion(-)`）：
源码/测试 47 个（`packages/workspace-fs/**`、`packages/editor-host/**`、
`apps/desktop/src/renderer/features/**`）、报告与证据 36 个（`reports/M1-WKS/**`）、
配置 1 个（`tsconfig.renderer.json`，第一轮 S1 的 1 行最小修复，已在 `claim.json` 声明例外）。
本证据包与三份 `SUPERSEDED.md` 在 8e71036 之后以独立文档提交入库，不改变上述源码面。

- 未修改 `tests.lock.json`；G7 漂移 24 项如实上报，请验收方统一重签。
- 未新增任何 `signoff.acceptance` 自签字段（`acceptance: null`）。
- 未改 `packages/contracts/**`、`apps/desktop/src/preload/**`、`test/**`、`fixtures/**`、根 `vitest.config.ts`。
- 未改 `pnpm-lock.yaml`（P3-1 归集成方）。

## 6. 未完成（归集成方 / 等通知）

- I1 tests-lock 重签、I2 覆盖率分母（`vitest.config.ts`）、I3 claim/scope 全局接线、
  I7 契约码表补 `ASTER-PATH-DENIED`/`ASTER-TRUST-REQUIRED` 与 `AppError.reason`；
- Monaco 真实接入、8 个 IPC 通道接线、preload 暴露、ui-kit token 替换、覆盖率分母调整。
  契约最终版见 [contract-requests.md](../contract-requests.md)。

## 7. 待验收声明

本分支状态为 **待验收**。以上为修复方复跑证据，是否通过以验收方独立签核为准。
