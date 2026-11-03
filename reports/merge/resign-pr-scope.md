# 统一重签 PR 说明（草稿，待 K1/K2 合入后由验收方发起）

> 作者：Sam（@sam）· 由集成方整理，供重签 PR 直接引用

## 1. 签署前置与范围

| 项 | 状态 | 证据 |
|---|---|---|
| CR-09 快照入锁 | 已落地（未合并） | `scripts/gates/tests-lock.mjs`，commit `99f5e28`，分支 `chore/cr09-snapshot-lock`；`**/__snapshots__/**` 下 `.snap` 并入扫描集合；内置自测四条反例（断言/夹具/阈值/快照）全过 |
| 阈值单点 `ops/gates/thresholds.yaml` | 已在 main | blob `115f4abb8170ff2fb3afa04c38abbfcb24a2c511`，sha256 `56bb362ce3b040bf983bf6ec51e02500892cbbaf298f555b39b5df3bee909fee` |
| `.gitignore` 覆盖率例外 | 已随 PR #4 落地 | 第 55–56 行 `!reports/**/coverage/`、`!reports/**/coverage/**` |
| 重签基线（`origin/main` = `11dd004`） | 未签 | `locked=23 checked=132 drift=113`（new 109 + changed 4；含 CR-09 新纳入的快照 1 条） |

重签方式：合并 `chore/cr09-snapshot-lock` 后执行 `gate:tests-lock --update --ticket <id>`，一次性签署上述 113 条。

## 2. 证据包 `GATE-TESTS-LOCK` 口径修正（归属：验收方）

`report.json.gates[]` 中 `GATE-TESTS-LOCK` 条目在 B1 验收包里报 `exitCode=0 / result=pass`，但 `note` 与日志为 `ok:false`（观察项 O-1）。这些 `report.json` 由**验收侧**产出，不在仓库生成器内。

- 归属：**验收方**统一修正，**不由实现方改动历史证据**。
- 目标口径：`exitCode=1 / result=fail / failureClass=TESTS-LOCK-DRIFT-UNSIGNED`。
- 落地方式：对已发布证据包走 amendments（`amendments/`）记录差异，或在新证据包中按正确口径重新生成；**禁止直改原始字段**。
