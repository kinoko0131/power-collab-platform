# S3 验证证据（auth → integ，再 k2 → integ）

> 作者：Sam（@sam）｜执行日期 2026-11-03｜工作区 `/private/tmp/integ-s3`（独立 worktree）

## 0. 分支与提交

| 步骤 | 内容 | 提交 |
|---|---|---|
| 起点 | integ `0eae13f`（工作分支 `integration/s3` 由此创建） | `0eae13f` |
| 第 1 步 | `feat/auth-identity@6e8ee1e` → integ | `f04b5f0`（0 冲突，26 文件 +1454/−84） |
| 第 2 步 | `feat/k2-auth-ui-wiring@c891f57` → integ | `aedd6c5`（1 冲突） |

第 1 步合并完成后 `git diff 6e8ee1e f04b5f0` 为空，即合并树与 auth 分支 HEAD 完全一致，未回退任何内容。

## 1. 冲突清单与裁决

| 文件 | 步骤 | 类型 | 裁决依据 |
|---|---|---|---|
| `reports/K2-ui/contract-requests.md` | 第 2 步 | add/add（content） | 取 k2/`c891f57` 版（已是 40 基线、为内容超集，含 §5 K8 更新浮层与 §6 K11 登录页），补回 ours 独有的 3 条事实：设备码事务 300s / 契约超时 330s、落盘期取消 `sessions.discard()`、开发回环 `finally` 中 `receiver.close()` |

第 1 步（auth → integ）无冲突。第 2 步其余文件自动合并；auth 域文件 `f04b5f0→aedd6c5` diff 为空，k2 未回退宿主实现。

编号基线核查：两版文本均无 `#3x` 旧编号引用；46/47 与 update.* 编号以 `docs/spec/15 §7.2` 的 40 条权威表为准（35/36 = `auth.login.cancel` / `auth.startupState`，37–40 = `update.*`）。

## 2. 门禁原始输出

### 第 1 步（`f04b5f0`）

```
[ipc-ledger] 契约 40 条，preload 40 条，差集 0 条            (exit 0)
[bridge-shape] 契约 40 条，暴露 40 条，缺 0 条，多 0 条        (exit 0)
```

bridge-shape JSON 中两名字各出现 2 次：contract 数组第 16/19 行，exposed 数组第 58/61 行。

```
test:contract  Test Files 3 passed (3) / Tests 31 passed (31)
g1            Test Files 115 passed (115) / Tests 1136 passed (1136)
```

### 第 2 步（`aedd6c5`）

```
[ipc-ledger] 契约 40 条，preload 40 条，差集 0 条            (exit 0)
[bridge-shape] 契约 40 条，暴露 40 条，缺 0 条，多 0 条        (exit 0)
contract 40 exposed 40 missing 0 extra 0 ok true
```

bridge-shape JSON 中两名字各出现 2 次：contract 数组第 16/19 行，exposed 数组第 58/61 行。

```
test:contract  Test Files 3 passed (3) / Tests 31 passed (31)
g1            Test Files 120 passed (120) / Tests 1196 passed (1196)
```

`g1` 从 1136 → 1196（+60）：k2 删除 `workbench/__tests__/login.test.ts`（3），新增 auth 3 文件（36）与 updates 3 文件（27），净增 60。

### 两次共有的静态核对

- `docs/spec/15 §7.2`：846–885 行，40 条，编号 1..40 连续；35/36 = cancel / startupState，37–40 = update.*
- 错误码唯一码总数 **120**（ASTER 103 + AUTH 13 + ORG 4）
- 启动态装配用例 `gateway-session.test.ts:462`（restoring → AUTH-2002、ready 后放行）在 g1 中实跑，无 `skip`/`todo`

## 3. 46/47 文档现状（integ `aedd6c5`）

| 文档 | 版本 | 来源提交 |
|---|---|---|
| `docs/spec/46-国企办公模板库内容清单.md` | v0.1 / 草案 | `e668d42`（k2 分支） |
| `docs/spec/47-企业管理式Agent市场架构.md` | v0.4 | `e668d42`（k2 分支） |

47 的 v0.4 仅作为 `e668d42` 的历史版本随合并进入 integ 树，**未**被当作最新版提交或覆盖；最新的 47 是否单独提交由用户决定。

## 4. 纪律

- 未打包、未推送；两次合并均为本地提交。
- `tests.lock.json` 未改、未签（本次改动文件均不在锁内）。
- 主工作区 `/Users/samqiu/Downloads/LocalAgent` 未执行任何 merge/checkout，HEAD 仍为 `0eae13f`，未跟踪的 47 未被触碰。
