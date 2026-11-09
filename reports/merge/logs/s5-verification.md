# S5 验证证据（feat/admin-server-p0 → integration/s3）

> 作者：Sam（@sam）｜执行日期 2026-11-03｜工作区 `/private/tmp/integ-s3`

## 0. 合并结果

| 项 | 值 |
|---|---|
| 基线 | `integration/s3@6f1dbb4` |
| 分支 | `feat/admin-server-p0`（`git branch -a --contains d4aaea5` 与 `--contains 64e86e7` 均只命中该分支） |
| 分支头 | `d4aaea5`（`64e86e7` 是其父；两者同线，按含 `64e86e7` 的线取头 `d4aaea5`，即 PG 版） |
| 合并提交 | **`f5ecf44`**（`--no-ff`） |
| 冲突 | **0** |
| 带入 | `apps/admin-server`（含 `migrations/0001_init.sql`、`test/`、`scripts/verify-audit-concurrency.ts`）、`packages/contracts/src/admin-base.ts`、`admin-catalog.ts`、`vitest.config.ts` / `tsconfig.node.json` 的 admin-server 收集项 |

来源 worktree `temp_20261103_26/adm-server` 仅只读（`git show` / `git grep`），未进目录执行任何写操作。

## 1. 五项必核

### 1.1 迁移编号与 schema

| | admin-server | identity-gateway |
|---|---|---|
| 目录 | `apps/admin-server/migrations/` | `apps/identity-gateway/migrations/` |
| 编号 | `0001_init.sql`（3 位 → 4 位风格） | `001_init.sql`、`002_market_catalog.sql` |
| schema | 无前缀（public / 测试用随机 schema） | `idp` |
| runner | `src/db/migrate.ts`：`new URL('../../migrations/', import.meta.url)` → 固定指向 `apps/admin-server/migrations/` | `src/main.ts` 与 `src/migrate-cli.ts`：`new URL('../migrations/', import.meta.url)` → 固定指向 `apps/identity-gateway/migrations/` |
| 版本表 | `schema_migration`（public） | 各自 schema 内 |

两套 runner 均以自身文件位置解析相对路径，**不扫描仓库根或对方应用目录**，互不误读。

### 1.2 端口

- admin：`ADMIN_SERVER_PORT`，默认 **8787**（`config.ts:132`）
- gateway：`IDP_PORT`，默认 **8790**（`config.ts:256`）
- 均支持 env 覆盖；无冲突。

### 1.3 依赖

- admin `pg@8.13.1` / `zod@3.25.76` / `@types/pg@8.11.10`
- gateway `pg@8.13.1` / `zod@3.25.76` / `@types/pg@8.11.10`
- **版本完全一致**，lock 无冲突；未手改 lock，`pnpm install --frozen-lockfile` 直接通过（见 §2）。

### 1.4 fail-closed

- admin `config.ts:117`：缺 `DATABASE_URL` 或 `PGHOST/PGDATABASE/PGUSER` → 抛 ConfigError，明示「本服务已迁移到 Postgres，不存在 SQLite 或内存库回落」。
- `main.ts:59-60`：启动失败打印原因 + `process.exit(1)`。
- 测试夹具 `test/db-helper.ts` 同样 fail-closed：无真实 Postgres 即失败，不回落 pg-mem/内存库。
- 旧 SQLite 路径（`var/admin.db`、`database.ts` 的 DatabaseSync）只存在于 `64e86e7` 历史树，PG 版 `d4aaea5` 已删除该文件；`var/admin.db` 不再作为缺省。

### 1.5 审计链并发实现（逐项确认在 `f5ecf44` 树中）

| 机制 | 证据 |
|---|---|
| 命名锁 | `AUDIT_CHAIN_LOCK_KEY = 5_704_001`，`SELECT pg_advisory_xact_lock($1)`（`audit-repository.ts:75`） |
| 链尾行锁 | `SELECT seq, hash FROM audit_event ORDER BY seq DESC LIMIT 1 FOR UPDATE`（:80） |
| 显式 seq | `nextSeq = (tail?.seq ?? 0) + 1`，INSERT 显式写 seq（不依赖 IDENTITY） |
| 唯一冲突兜底 | `isUniqueViolation` 判 `23505`，整事务重试 `MAX_ATTEMPTS = 3` |
| 迁移注释 | `0001_init.sql:123` 记录三层防护设计 |

## 2. 门禁原始输出

```
[ipc-ledger] 契约 40 条，preload 40 条，差集 0 条            (exit 0)
[bridge-shape] 契约 40 条，暴露 40 条，缺 0 条，多 0 条        (exit 0)
```
两名字：contract 数组第 16/19 行、exposed 数组第 58/61 行。

```
test:contract  Test Files 3 passed (3) / Tests 33 passed (33)
g1            Test Files 123 passed (123) / Tests 1238 passed (1238)
root typecheck（tsc node + renderer）  exit 0
eslint apps/admin-server + contracts/admin-*  exit 0（无输出）
```

```
Scope: all 13 workspace projects
Lockfile is up to date, resolution step is skipped
Already up to date
Done in 446ms
```

说明：`test:contract` 由 31 → **33**，因为合并带入 `packages/contracts/test/admin-api.test.ts`（14 tests）；三文件构成为 admin-api 14 + contracts 17 + ipc-ledger-count 2。属新增，不是回退。

`g1` 1196 → **1238**（+42）：admin-server 2 文件 37 用例 + 契约侧 admin-api 等新增 5 用例。

## 3. admin-server 自身测试（真库实跑）

```
✓ apps/admin-server/test/authz.test.ts       (21 tests)
✓ apps/admin-server/test/hardening.test.ts   (16 tests)
Test Files  2 passed (2)
     Tests  37 passed (37)
```

口径澄清：开工令引用的「81 files / 740 tests」是迁移当时**全仓**数据；admin-server 自身是 **2 文件 / 37 用例**（`test/authz.test.ts` 与 `test/hardening.test.ts`）。

## 4. 真库验证（`powercollab-pg` 0.0.0.0:55440，库 `powercollab`）

`pnpm --filter @powercollab/admin-server verify:concurrency`，`VERIFY_EXIT:0`：

```
"ok": 20,
"elapsedMs": 52,
"totalRows": 20,
"seqFirst": 1,
"seqLast": 20,
"seqContiguous": true,
"duplicates": 0,
"gaps": [],
"chainValid": true,
"brokenAt": null
```
```
"restart": { "rowsAfterRestart": 20, "seqLast": 20, "chainValid": true }
```
```
"tamper": {
  "tamperedSeq": 3,
  "tamperedEventId": "evt_43a07ec-d9c0-4c86-a246-1bd3717791d6",
  "chainValid": false,
  "brokenAt": "evt_43a07ec-d9c0-4c86-a246-1bd3717791d6",
  "detected": true
}
```

两项此前验证过的事实均成立：① 20 并发 `ok=20/20`、seq 1..20 连续无重号无空洞；② 篡改第 3 行后 `chainValid=false` 且精确指出断点行 `eventId`。

## 5. spec/15 与错误码

- `§7.2`：846–885 行，**40 条**，编号 1..40 连续。
- 契约错误码：**120**（ASTER 103 + AUTH 13 + ORG 4），只数 `packages/contracts/src/errors.ts`。

## 6. 调查：自带 vitest 配置、不进根 g1 的应用

仓库内 `vitest.config*` 共 3 个：

| 配置 | 归属 | 是否进根 g1 | 测试数 |
|---|---|---|---|
| `vitest.config.ts`（根） | 全仓 | — | 123 文件 / 1238 用例 |
| `apps/identity-gateway/vitest.config.ts` | **应用**（唯一） | **否** | 4 文件 / 41 用例 |
| `docs/acceptance/M3-MDL/2026-11-03-m3/cases/vitest.config.ts` | 验收用例包（非应用） | 实测未独立收集（该目录执行仍走根配置） | 0（未产生独立用例） |

结论：**只有 `apps/identity-gateway` 一个有独立 vitest 配置、因此不在根 g1 里**，其用例数为 41。`apps/admin-console` 的 test 脚本显式 `--config ../../vitest.config.ts`，`apps/admin-server` / `apps/desktop` 无自定义配置，均已被根 include 覆盖。未修改任何 vitest 配置。

## 7. 纪律

- 未打包、未推送，本地提交；`tests.lock.json` 未改未签。
- 主工作区 `/Users/samqiu/Downloads/LocalAgent` 未执行任何操作；未跟踪的 47 v0.6 未提交/复制/清理。
- `/private/tmp` 下仅使用 `integ-s3`；`idp-gateway` 与 `adm-server` 均只读。
