# M2-AGT 第五轮轻量复核结论

> 验收方：独立验收代理（非实现方）｜日期：2026-11-03
> 被验对象：`origin/feat/m2-agent-runtime` @ `0aa16fe`（修复提交 `dfdd0d9`）
> 复核范围：仅验证第四轮唯一硬阻塞（coverage artifact 未入库）及其回归，不重跑全量行为面
> 方式：自建干净检出 `git worktree add --detach /tmp/m2-r5-verify 0aa16fe`，未改实现、未提交、未推送、未合并

---

## 0. 结论

**GREEN —— M2 可合入 main。**

第四轮唯一阻塞已闭环：`coverage/coverage-summary.json` 以 `git add -f` 入库，**内容未被重建**（sha256 仍为 `0672160e…`），在我自己的干净检出上 `evidence-verify` **exit 0**（13 artifacts / 11 gates / 6 cases，0 error，仅 `acceptance=null` 的预期警告）。哈希 13/13 命中、`bundleSelfSha256` 与 `bundle.seal.json` 自洽、无伪造签名；vitest 43/437、tests-lock drift 42（锁 23 未签）、install 写脏已还原、工作树干净。

**合入后仅剩两项集成方事项：**
1. `tests-lock` 统一重签（当前 locked 23 / drift 42）；
2. `pnpm-lock.yaml` importer 补齐（`editor-host` / `workspace-fs` 两个空 importer，`--frozen-lockfile` 每次都会写脏 +4 行）。

另有一项集成方待办（不判实现方缺陷）：main 的 `.gitignore` 缺 `!reports/**/coverage/**` 例外，导致证据包覆盖率产物必须靠 `git add -f` 才能入库，建议在统一重签 PR 中补规则。

---

## 1. 入库真实性（通过）

```text
$ git ls-tree -r 0aa16fe -- reports/M2-AGT/20261102T230017Z-4cc3bfc/coverage
100644 blob a15c21f6f2d3104e480a1d29b92ea020a8a054ec  .../coverage/coverage-summary.json

$ git show 0aa16fe:reports/.../coverage/coverage-summary.json | shasum -a256
0672160ee23a094cfecb89080332de05d77e13bf9270e1eea97a1c76aca3c6c2
```

- blob **确实存在于提交树**（非工作区未跟踪）。
- 内容 sha256 = `0672160e…`，与 `hashes.json.files["coverage/coverage-summary.json"]` **一致**。
- 与 `report.json.artifacts[10].sha256` **一致**。
- 内容与原包记录一致 ⇒ **未重新生成**（对比第四轮我重建的 `e4813c4c…`，本轮不是重建产物）。

## 2. 干净检出（通过）

我自己新建的检出（不借用实现方工作树）：

```text
$ git worktree add --detach /tmp/m2-r5-verify 0aa16fe
HEAD=0aa16fe
$ git status --porcelain        # 校验前为空（干净）
$ ls -l .../coverage/coverage-summary.json          # 22237 字节，在树内
$ shasum -a256 .../coverage-summary.json            # 0672160e…
```

```text
$ node scripts/gates/evidence-verify.mjs reports/M2-AGT/20261102T230017Z-4cc3bfc/report.json
exit=0
{
  "ok": true,
  "errors": [],
  "warnings": ["signoff.acceptance 为 null：PENDING-ACCEPTANCE，按 spec/33 §5.2 不得伪造验收签名"],
  "checked": { "artifacts": 13, "gates": 11, "cases": 6 }
}
```

**exit 0 复现**，且校验发生在 `git status` 干净的树内，无未跟踪文件参与。

## 3. 哈希自洽与 seal（通过）

| 项 | 实测 | 判定 |
|---|---|---|
| `hashes.json` 条目 | 13 项，**missing=0 mismatch=0** | 通过 |
| g11 日志被覆盖 | `logs/g11-clean-worktree-verify.log` 在 `files` 中 | 通过 |
| 更新后的 `report.md` 被覆盖 | 在 `files` 中，哈希命中 | 通过 |
| `bundleSelfSha256` | 磁盘 `hashes.json` = `d38ca3cf…`，report 记录一致 | 通过 |
| `bundle.seal.json.sha256` | `d38ca3cf…`，与 `hashes.json` 实际哈希一致 | 通过 |
| 签名诚实性 | `sealedBy=implementer`、`signedByAcceptance=false`、amendments 明写"待验收方补签" | 未伪造，降级沿用上轮接受 |

- `report.json.gates` = `G1..G8 pass / G9 fail（预期）/ G10 pass / G11 pass`，G11 为干净 worktree 自校验记录。
- `report.json.git.headSha = dfdd0d9`，`deliveryHeadSha = dfdd0d9`；`0aa16fe` 仅追加 reports（见 §4），口径自洽。

## 4. 回归（通过）

```text
$ git diff --stat dfdd0d9 0aa16fe -- ':!reports'    # 空（0 改动）

$ corepack pnpm exec vitest run --config vitest.config.ts
exit=0
Test Files 43 passed (43)
Tests      437 passed (437)

$ node scripts/gates/tests-lock.mjs --verify
exit=1（预期）
[tests-lock] locked=23 checked=62 drift=42

$ corepack pnpm install --frozen-lockfile
exit=0
git diff --stat pnpm-lock.yaml → 1 file changed, +4（editor-host / workspace-fs 空 importer）
git checkout -- pnpm-lock.yaml
git status --porcelain → 空（干净）
```

- 用例数、锁状态、install 写脏后还原、工作树干净 **均与自报一致**。
- lock 与 tests.lock 未自签：`tests.lock.json` 仍 23 条，drift 42 = main 28 + M2 14（第四轮已归因，本轮未变）。

## 5. 补充事实核对

```text
$ git show origin/main:.gitignore | grep -nE '^coverage/|^!reports'
49: !reports/**/logs/
50: !reports/**/logs/**
53: coverage/
```

- 确认 main **没有** `!reports/**/coverage/**` 例外；实现方只能靠 `git add -f` 入库，**不是实现方缺陷**。
- 记为**集成方待办**：在统一重签 PR 中补 `!reports/**/coverage/**` 例外（与 `!reports/**/logs/**` 并列），避免后续证据包再次踩坑。
- 根 `coverage/` 规则本身不应删除（本地/构建产物仍需忽略）。

---

## 6. 残余事项（合入后处理，不阻塞本结论）

| 责任方 | 事项 | 依据 |
|---|---|---|
| 集成方 | `tests-lock` 统一重签（23 条基线 + 42 条 drift 逐条核对；若与 #6 合并则预计 69 条） | G9 预期红；`spec/33 §6.2` |
| 集成方 | `pnpm-lock.yaml` 补齐 `packages/editor-host`、`packages/workspace-fs` importer | install 写脏 +4 |
| 集成方 | `.gitignore` 补 `!reports/**/coverage/**` | §5 实测 |
| 验收方 | 在验收分支补 `bundle.sig` 与 `signoff.acceptance`（D7 形式闭合） | 本 verdict 即验收签署依据；不改实现分支 |

> D7 说明：本轮 `signoff.acceptance` 仍为 `null`，这是"实现方不得伪造签名"的正确表现。正式 `bundle.sig` 由验收流程在独立验收分支补签，不改本实现分支，属收尾动作，不阻塞代码合入。

---

## 7. 可复算证据（命令 + 退出码）

```bash
# 入库
git ls-tree -r 0aa16fe -- reports/M2-AGT/20261102T230017Z-4cc3bfc/coverage     # blob a15c21f6
git show 0aa16fe:reports/.../coverage/coverage-summary.json | shasum -a256     # 0672160e…
# 干净检出
git worktree add --detach /tmp/m2-r5-verify 0aa16fe
cd /tmp/m2-r5-verify && git status --porcelain                                  # 空
node scripts/gates/evidence-verify.mjs reports/M2-AGT/20261102T230017Z-4cc3bfc/report.json  # exit 0
# 哈希
node -e "…"   # 13/13 命中；bundleSelf=seal=d38ca3cf…
# 回归
corepack pnpm exec vitest run --config vitest.config.ts                        # 0，43/437
node scripts/gates/tests-lock.mjs --verify                                     # 1（预期）locked=23 drift=42
corepack pnpm install --frozen-lockfile                                        # 0，lock +4 → checkout 还原 → status 干净
git diff --stat dfdd0d9 0aa16fe -- ':!reports'                                 # 空
git show origin/main:.gitignore | grep -nE '^coverage/|^!reports'              # 无 coverage 例外
```

---

## 8. 与自报对照

| 自报 | 实测 | 判定 |
|---|---|---|
| coverage blob 已入库、sha256 仍 `0672160e…` | 一致（未重建） | 属实 |
| 干净 worktree `evidence-verify` exit 0（`dfdd0d9`、`0aa16fe`） | 我在 `0aa16fe` 自建树复现 exit 0 | 属实 |
| 新增 g11 日志并重算 hashes/seal | 13/13 命中，g11 在册，seal 自洽 | 属实 |
| vitest 43/437 | 一致 | 属实 |
| drift 42 / locked 23 | 一致 | 属实 |
| install 写脏已还原、status 干净 | 一致（+4 行后还原） | 属实 |
| `dfdd0d9..0aa16fe` 非 reports 0 | 一致 | 属实 |
| main 无 `!reports/**/coverage/**` 例外 | 一致 | 属实，转集成方待办 |
