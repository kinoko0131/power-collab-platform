# S1 合并验证（contracts → integ）

- 合并对象：`chore/auth-contracts-device-code@7c198d2`
- 合并前基点：`integration/real-merge-20261103@6e89eb6`（原 ahead main 87）
- **Merge commit：`bc1f396`**
- 合并方式：`--no-ff`，33 文件 / +2938 / −117，0 冲突
- 执行时间：2026-11-03

## 四项验证

| # | 命令 | 结果 | 原始日志 |
|---|---|---|---|
| 1 | `pnpm gate:ipc-ledger` | `ok=true`；契约 40 / preload 40 / 差集 0；`preloadOnly=[]`、`mainOnly=[]`、`contractMissing=[]` | `s1-ipc-ledger.json` |
| 2 | `pnpm gate:bridge-shape` | `ok`；contract 40 / exposed 40 / `missing=[]` / `extra=[]`；含 `auth.login.cancel`、`auth.startupState` | `s1-bridge-shape.json` |
| 3 | `pnpm test:contract` | 3 个测试文件 / 31 例全绿；`contracts.test.ts` 17 例（含 `toHaveLength(40)`） | `s1-test-contract.log` |
| 4 | `docs/spec/15 §7.2` 行数核对 | 40 行，编号 1..40 连续；35/36 = `auth.login.cancel` / `auth.startupState`，37–40 = `update.*` | 本文件 |

## 结论

- 通道台账由 38 → **40**，三面差集 0，桥形状无 missing/extra。
- 错误码未变（本轮 contracts 未改 `errors.ts`，`AUTH-2013` 已随 `d4ade1f` 在第一轮带入）。
- `tests.lock.json` 未改动、未重签。

作者：Sam（@sam）
