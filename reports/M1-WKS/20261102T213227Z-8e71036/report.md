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

`report.json.git.headSha = 8e71036`，即**被验证的代码提交**（F2 修复提交）。
包含本证据包的提交是该提交的直接子提交（仅文档与证据文件），因此
`git rev-parse HEAD` 会比 `headSha` 多一层；`headSha` 指向的树与门禁实跑时的 HEAD 完全一致，
采集时刻 `git rev-parse HEAD` 与 `headSha` 相同。这是 git 内容寻址的固有限制
（提交无法包含自身哈希），已在 PR 中如实声明，不作伪造。

## 2. F1：证据包为何此前不可复算，本轮如何修

| 旧包 | 上一轮实测 | 本轮处置 |
|---|---|---|
| `20261103T040000Z-29cddaa` | 只有 `report.md` + 5 张截图，无 `report.json`，`evidence-verify` exit 2 | **保留**，目录内新增 `SUPERSEDED.md` 说明原因；内容不再变更 |
| `20261103T043000Z-08626e9` | `evidence-verify` exit 1：缺 5 张截图与 `report.md` 实体（`hashes.json` 引用了未入包文件）；且 `G4` 记录的是修复前失败 | **保留**，新增 `SUPERSEDED.md`；内容不再变更 |
| `20261102T203221Z-dcb58ba` | exit 0，但 `headSha=dcb58ba` 早于交付 HEAD，且自带 `G7: fail` | **保留**，新增 `SUPERSEDED.md`；内容不再变更 |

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
