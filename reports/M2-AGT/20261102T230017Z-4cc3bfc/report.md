# M2-AGT 任务报告（契约 PR #8 + M1 合并 + 契约修订 b1c6d42 后）

- 任务：M2-AGT / 分支 `feat/m2-agent-runtime`
- 交付源码提交（门禁实跑）：`4cc3bfc9e963357461dc578f61af46bcd25305c3`
- 基线：`origin/main` = `b1c6d42`（契约修订：`ASTER-MODEL-STREAM-MALFORMED` 改不可重试）
- 状态：**PENDING-ACCEPTANCE**（等待验收方签署；`signoff.acceptance = null`）
- 唯一真相：同目录 `report.json`；本文所有数字均取自它，不另立口径

> 旧证据包 `reports/M2-AGT/20261102T210139Z-d753ea2/` 已被本包取代（见该目录 `SUPERSEDED.md`）。
> 本包只保留一套数字：lock 23 条、drift 42、覆盖率 6917/7413（93.3%）与 1586/1863（85.13%）。

## 1. 合入

| 项目 | 结果 |
| --- | --- |
| 合并 A：契约 PR #8 → `a81f748` | `f9c26ec`，冲突 0 |
| 合并 B：M1 PR #5 → `5b34744` | `a365f25`，冲突 0 |
| 合并 C：契约修订 PR #9 → `b1c6d42` | `4cc3bfc`，冲突 0 |
| 合入对 M2 源码的影响 | `git diff --stat` 对 `packages/agent-runtime` 为空 |
| 根配置 / `tests.lock.json` | 均取 main；lock 保持 **23 条**，未签名、未加条目 |

## 2. 契约对齐

- 契约 `ERROR_REGISTRY` 共 **80** 码（含 `ASTER-MODEL-STREAM-MALFORMED`，PR #9 已改为不可重试）；M2 声明白名单 40 码全部已登记。
- 无第二份定义：`errors.ts` 不含 `ERROR_SPECS`，`message` / `retryable` 全部读契约注册表；`ToolError.code` 与 `ToolBus.synthetic()` 为 `ErrorCode`，未登记码编译期拦截。
- 40 码 retryable 全量对照：旧实现与新契约差异 **9 项**，均已修正（`ASTER-PLAN-INVALID`、`ASTER-MODEL-CONTEXT` true→false；`ASTER-NOT-EXECUTED`、`ASTER-CKPT-CONFLICT`、`ASTER-FS-PATCH-CONFLICT`、`ASTER-TERM-SPAWN-FAILED`、`ASTER-TERM-TIMEOUT`、`ASTER-TODO-VERSION-CONFLICT`、`ASTER-ASK-EXPIRED` false→true）。
- 点名五类码：`ASTER-MODEL-CONTEXT` false（已修正）、`ASTER-FS-CHANGED` false（一致）、`ASTER-APPROVAL-EXPIRED` false（一致）、`ASTER-MODEL-UNKNOWN` false（M2 不产出）、`ASTER-DEP-*` 5 码均 false（M2 不产出）。
- 旧码 `ASTER-FS-NOT-DIRECTORY`：`packages/agent-runtime`、`apps/desktop/src/preload`、`packages/workspace-fs`、`packages/editor-host` 全部 grep 无命中（exit 1）；M2 使用新码 `ASTER-FS-NOT-A-DIRECTORY`。

## 3. 门禁（全部在 `4cc3bfc` 上实跑，日志见 `logs/`）

| ID | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| G1 | `vitest run --config vitest.config.ts` | 0 | **43 文件 / 437 用例**，skip **0** |
| G2 | 同上 + `--coverage` | 0 | 行 **6917/7413 = 93.3%**；分支 **1586/1863 = 85.13%** |
| G3 | `tsc -p tsconfig.node.json` | 0 | 通过 |
| G4 | `tsc -p tsconfig.renderer.json` | 0 | 通过 |
| G5 | `eslint .` | 0 | 通过 |
| G6 | `ipc-ledger` | 0 | 契约 16 / preload 16，差集 0 |
| G7 | `no-skip` | 0 | 通过 |
| G8 | `secrets` | 0 | 230 文件，命中 0 |
| G9 | `tests-lock --verify` | **1** | locked **23** / checked **62** / **drift 42**（未签，等待验收方重签） |
| G10 | `vitest run packages/contracts/test` | 0 | 1 文件 / 15 用例 |

`drift 42` 构成：`origin/main`（`b1c6d42`）自身 28 条（changed 3 + new 25）+ M2 新增 14 条（全部 `packages/agent-runtime/src/**`，new），均未重签。

## 4. 覆盖率口径

- 分母已包含 M1 新增的 `packages/workspace-fs` 与 `editor-host`，故不再引用历史 93.67/84.99。
- 阈值：行 90 / 分支 80；实测 93.3 / 85.13 → `pass = true`。

## 5. 回滚（D7）

1. `git revert --no-edit a365f25 4cc3bfc` 撤销两次 main 合入，回到 `3a358bf`；
2. `git push origin feat/m2-agent-runtime`（不使用 force）；
3. `vitest run packages/agent-runtime` 复验 136 用例；
4. 核对 `tests.lock.json` 仍为 main 的 23 条基线，不回退签名。

## 6. 签off、签名与缺失项

- `signoff.implementer.id = sam-implementer`，`sig` 为对该 runId + headSha 的 sha256 自封。
- `signoff.acceptance = null`：验收方尚未签署，按 §5.2 不伪造。
- `bundle.sig`：仓库无实现侧签名密钥机制，**未伪造**；改由 `bundle.seal.json` 记录 `hashes.json` 的 sha256、`sealedBy=implementer` 与缺失原因，并在 `report.json.amendments` 标注待验收方补签。

## 7. 哈希与自校验

- `hashes.json` 覆盖 `logs/**`、`coverage/coverage-summary.json`、`report.md`；`report.json` 与 `hashes.json` 自身因自引用关系排除（`hashes.json.excluded` 已注明）。
- `report.json.hashes.bundleSelfSha256` = `hashes.json` 的实际 sha256；`hashes.testsLockSha256` 对齐仓库根 `tests.lock.json`。
- 自校验（**干净 worktree**，非本地树）：`git worktree add /tmp/m2-verify dfdd0d9 --detach` 后运行
  `node scripts/gates/evidence-verify.mjs reports/M2-AGT/20261102T230017Z-4cc3bfc/report.json` → **exit 0**（仅 `acceptance=null` 警告），日志见 `logs/g11-clean-worktree-verify.log`。

## 8. 覆盖率文件被 `.gitignore` 吞掉的根因与修复

- 第四轮验收发现：`report.json.artifacts[10]` 与 `hashes.json.files` 登记的 `coverage/coverage-summary.json`（sha256 `0672160e…`）**不在 git 树中**（`git ls-tree -r HEAD -- reports/M2-AGT/…/coverage` 为空）。
- 根因：根 `.gitignore:53` 的 `coverage/` **不带前导 `/`**，匹配任意层级同名目录；`reports/**/coverage/**` 因此被一并忽略。
- **验收记录称 main 已有 `!reports/**/coverage/**` 例外，实测不成立**：`git show origin/main:.gitignore | grep coverage` 只有 `53:coverage/` 一行，没有该否定规则。本分支 `.gitignore` 仅比 `fd61e12` 多 4 行（`!reports/**/logs/` 与说明），亦无 coverage 例外。故不存在"顺序/路径深度导致例外失效"的情况，而是规则本身不存在。
- 修复：按验收要求**不改根 `.gitignore`**，以 `git add -f reports/M2-AGT/…/coverage/coverage-summary.json` 强制入库（提交 `dfdd0d9`，blob `a15c21f6`）；**未重新生成**，文件 sha256 仍为 `0672160ee23a094cfecb89080332de05d77e13bf9270e1eea97a1c76aca3c6c2`，与 `hashes.json` 记录一致，无需重算。
- 验收方式已改为**干净 worktree**：仅在 `/tmp/m2-verify`（检出 `dfdd0d9`）中跑 `evidence-verify` 才算数，本地工作区结果不作为证据。

作者：Sam（@sam）
