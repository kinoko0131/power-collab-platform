# M1-WKS 第四轮证据包（**待验收**）

> 作者：Sam（@sam）
> runId：`20261102T221832Z-79592ce`（被验证提交 `79592ce`）
> 采集时间：2026-11-02（UTC）
> 回应：第三轮轻量复核 `PENDING-FIX`（仅剩 R4）+ 合入契约 PR #8（`a81f748`）后的旧错误码适配
> 姿态：**待验收**。本报告只陈述复跑结果，不构成验收结论。

## 1. 结论

| 验收项 | 结果 | 证据 |
|---|---|---|
| R4 用例不再依赖 skip | 删除 `it.skipIf(!isCaseInsensitivePlatform())`，改为用例内**探测文件系统真实折叠能力**后分别断言；三平台都执行、无 skip | §2、`logs/g1-unit.log` |
| 合入 main（`a81f748`） | `chore(merge)` 合并提交 `0e8f5dc`；根配置 / `packages/contracts/**` / `preload/**` / `main/ipc/**` 合并结果与 main **逐字节一致**（`git diff a81f748 -- <这些路径>` 为空） | §3 |
| 旧错误码适配 | M1 侧产出的旧 `NOT_DIRECTORY` 命名错误码全部改为保留码 `ASTER-FS-NOT-A-DIRECTORY`（旧字面量仅存于契约 `DEPRECATED_ERROR_CODES` 与 `aster.v1.workspace.open` 的声明） | §3、`logs/g1-unit.log` |
| 证据包 schema 严格合法 | 删除 `platformWaivers`、`approvedBy`、`approvedAt`、`skippedOn`、`executedOn` 等非 `spec/33 §5.1` 字段 | `report.json` |
| 自校验 | `node scripts/gates/evidence-verify.mjs <本包>/report.json` → **exit 0**，0 errors，1 warning（`acceptance=null`，不伪造验收签名） | `logs/g9-evidence-verify.log` |
| 纪律 | 未改 `tests.lock.json`、未改 schema、未改契约、未改 `preload/**`，未 rebase/force push | §5 |

**本轮为何是新证据包**：整改对象包含**测试源码**（R4）与**合入 main 后的错误码适配**（源码）。
按 `spec/33 §5.4-5`「命令记录必须与实际执行树一致」，两处一改，G1–G8 必须在改动后的提交上复跑，
因此本包 `headSha` 锚定在 `79592ce`（合并 + 适配后的提交）。上一包 `20261102T213227Z-8e71036`
保留并新增 `SUPERSEDED.md`（head 已变化、且其 G1 日志对应旧 `it.skipIf` 断言树）。

**`report.json.git` 两个 HEAD 字段**（沿用第三轮已确认的 R2 口径）：

- `headSha = 79592ce`：**门禁实跑时的提交**，`logs/g1..g8` 的每条命令与退出码都对应这棵树。
- `deliveryHeadSha`：**首次交付本包时的分支 HEAD**（本包完整入库的提交）。git 提交无法包含自身哈希，
  因此该字段指向「交付该证据包内容的提交」，其后仅本字段被改写的提交不改变该语义。

## 2. R4（方案 A）：用例改为平台无关且三平台真跑

**改动位置**：`packages/workspace-fs/src/path-guard.acceptance.test.ts`（提交 `a849308`，1 file, +40 / -14）

| 位置 | 改动 |
|---|---|
| L9 导入区 | 删除 `isCaseInsensitivePlatform`（不再用于用例分支），新增 `stat` 用于能力探测 |
| L154–L169 | 新增 `filesystemFoldsCase()`：临时目录写入 `Probe.txt`，再用小写 `probe.txt` 执行 `stat`，命中即折叠文件系统 |
| L171–L204 | 原 `it.skipIf(...)` 改为无条件 `it(...)`；按探测结果进入两个语义分支，**两边都是可失败的真断言** |

**分支断言**：

- 折叠分支：`absolutePath` 逐字节相同；目录内该文件仅 **1** 份；两次 `readTextFile` 结果相等。
- 非折叠分支：`absolutePath` **不同**；目录内存在 **2** 份；两次读取结果**不相等**（`inside` vs `lower`）。
- 公共断言：两条解析结果都 `isPathInside(realRootPath, ...) === true`，越界路径 `<outside>/SECRET.TXT`
  仍为 **false**，证明守卫不会因大小写处理放宽包含判定。

**三平台预期行为**（本机只能实测 darwin，另两平台由「用例无任何跳过机制 + 分支断言」保证）：

| 平台 | 典型文件系统 | 探测结果 | 执行分支 | 预期 skipped |
|---|---|---|---|---|
| darwin（实测） | APFS（默认折叠） | true | 折叠分支（同一实体） | **0** |
| linux（CI） | ext4（大小写敏感） | false | 非折叠分支（不得误折叠） | **0** |
| win32 | NTFS（默认折叠） | true | 折叠分支（同一实体） | **0** |

`skipped=0` 的保证不是「豁免」，而是用例内不存在 `skip`/`skipIf`/条件注册：`it(...)` 无条件注册，
分支只决定断言内容，任一分支断言失败都会让该用例变红。`spec/33 §6.3-2` 原文只规定
「skipped > 0 即失败」，**没有豁免机制**，故本轮不申请任何豁免，也不再写自造字段。

## 3. 合入 main（契约 PR #8）与旧错误码适配

**合并**：`git merge --no-ff origin/main`（`a81f748`）→ merge commit `0e8f5dc`，未 rebase、未 force push。

**冲突清单**：**0 个文本冲突**（git 自动合并全部文件）。按所有权原则逐路径复核，合并结果与 main 一致：

```
git diff --stat a81f748 -- .gitignore tsconfig.node.json tsconfig.renderer.json vitest.config.ts \
  packages/contracts apps/desktop/src/preload apps/desktop/src/main/ipc
（无输出）
```

即根配置、契约包、preload、main/ipc 全部是 main 的版本，本分支未对契约做任何改动。
（`tsconfig.renderer.json` 的 skipLibCheck 例外已被 main 的同名修复吸收，本轮不再有跨所有权改动。）

**旧错误码适配**（提交 `79592ce`，4 files, +10 / -9）：

| 文件 | 改动 |
|---|---|
| `packages/workspace-fs/src/errors.ts` | `WORKSPACE_FS_ERROR_CODES` 枚举、`ERROR_SPECS` 文案表、`mapNodeError('ENOTDIR')` 三处改为 `ASTER-FS-NOT-A-DIRECTORY` |
| `packages/workspace-fs/src/workspace.ts` | `openWorkspace` 的非目录分支改用保留码 |
| `packages/workspace-fs/src/workspace.test.ts` | 用例标题与断言改为 `ASTER-FS-NOT-A-DIRECTORY` |
| `reports/M1-WKS/contract-requests.md` | 3 处错误码声明同步为保留码 |

**验证**：`npx vitest run packages/contracts/test/contracts.test.ts` → **exit 0**（15 tests passed）。
全仓 grep 旧码的结果只剩：契约 `packages/contracts/src/errors.ts` 的弃用映射/说明、
`ipc/host.ts` 中 `aster.v1.workspace.open` 的声明、以及 main 自带的历史报告
`reports/INT-01/**/rework-report.md`；M1 产出行已 0 命中。

## 4. 门禁与测试（本轮实跑，日志见 `logs/`）

| 门禁 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| G1 单元 | `npx vitest run` | 0 | 29 files / **307 passed / 0 skipped**（含合并带入的契约与 M2 用例） |
| G2 覆盖率 | 见 `gates[1].command` | 0 | lines 92.20%（1562/1694）、branches 85.49%（507/593）、functions 95.28%（101/106） |
| G3 主进程类型 | `npx tsc -p tsconfig.node.json --noEmit` | 0 | pass（空输出） |
| G4 渲染进程类型 | `npx tsc -p tsconfig.renderer.json --noEmit` | 0 | pass（空输出） |
| G5 renderer 未豁免探针 | 注入 `const probe: string = 123` → tsc → 删除 → tsc | 0 | 探针 `probe_exit=2`、清理后 `probe_exit=0` |
| G6 静态检查 | `npx eslint . && npx prettier --check .` | 0 | eslint 0；prettier 全仓库通过 |
| G7 tests-lock | `node scripts/gates/tests-lock.mjs` | **1** | `locked=23 checked=48 drift=28`（M1 16 + M0 遗留 8 + main 带入 4），**按纪律不自签、不修** |
| G8 scope | `node scripts/gates/scope.mjs --claim <本包>/claim.json --diff a81f748..HEAD` | 0 | 变更 103，范围内 103，越界 0 |
| G9 证据包自校验 | `node scripts/gates/evidence-verify.mjs <本包>/report.json` | 0 | `ok=true`，0 errors，1 warning（`acceptance=null`） |

**G8 基线的说明（诚实记录）**：若按旧口径 `--diff fd61e12..HEAD` 运行，会得到
**exit 1 / changed=123 / 越界 19**——这 19 个文件全部是**已合入的 main 上游改动**
（`.gitignore`、`tsconfig.node.json`、`vitest.config.ts`、`packages/contracts/**` 8 个、
`apps/desktop/src/preload/**` 3 个、`apps/desktop/src/main/ipc/**` 3 个、`reports/INT-01/**` 2 个），
不属于本分支写面。因此 G8 改用「本分支自合并点起的自身改动」`a81f748..HEAD` 作为口径，
越界为 0；上游文件不在 claim 内是合并带入的既成事实，不是本分支越权。

## 5. 变更面与纪律

- 本分支自合并点（`a81f748`）起共 **103 个文件**：本轮新增源码改动为
  `packages/workspace-fs/src/{errors.ts,workspace.ts,workspace.test.ts}`（错误码适配）与
  `packages/workspace-fs/src/path-guard.acceptance.test.ts`（R4），其余为此前已交付的
  M1 源码/测试与 `reports/M1-WKS/**` 证据文档。
- 未修改 `tests.lock.json`；G7 漂移 28 项如实上报，请验收方统一重签。
- 未新增 `signoff.acceptance`（`acceptance: null`），不自签、不自判 GREEN。
- 未改 `packages/contracts/**`、`apps/desktop/src/preload/**`、`test/**`、`fixtures/**`、
  根 `vitest.config.ts` 与 `tsconfig.*.json`；未改证据包 schema（`scripts/gates/evidence-verify.mjs` 未动）。

## 6. 旧包处置

| 旧包 | 状态 | 说明 |
|---|---|---|
| `20261102T221832Z-79592ce` | **本包（有效）** | 唯一计入通过数的证据包 |
| `20261102T213227Z-8e71036` | **SUPERSEDED** | head 已变化（R4 改用例 + 合并 main + 错误码适配），其 G1 日志对应旧断言树，不再代表交付树 |
| `20261103T040000Z-29cddaa` | SUPERSEDED（exit 2） | 无 `report.json`，不计入通过数 |
| `20261103T043000Z-08626e9` | SUPERSEDED（exit 1） | `hashes.json` 引用未入包文件，不计入通过数 |
| `20261102T203221Z-dcb58ba` | SUPERSEDED（exit 0 但显式排除） | `headSha` 早于交付 HEAD 且自带 `G7: fail`，仅作历史快照 |

有效通过数：**1**（仅本包）。

## 7. 待验收声明

本分支状态为 **待验收**。以上为修复方复跑证据，是否通过以验收方独立签核为准。
