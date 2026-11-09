# S4 验证证据（feat/identity-gateway → integration/s3）

> 作者：Sam（@sam）｜执行日期 2026-11-03｜工作区 `/private/tmp/integ-s3`

## 0. 合并结果

| 项 | 值 |
|---|---|
| 基线 | `integration/s3@8534580` |
| 来源 | `feat/identity-gateway@a87c6f1`（39 文件 / +5323，`pnpm-lock.yaml` +177） |
| 合并提交 | **`5e9bfdb`**（`--no-ff`） |
| 冲突 | **0**（`git merge-tree` 预演与实合并一致） |

来源 worktree `/private/tmp/idp-gateway` 合并前后：HEAD `a87c6f1`、工作区 0 项改动；全程未做 rebase / reset / checkout。

## 1. 四项风险预判与结论

### 1.1 lockfile

- `pnpm-lock.yaml` 仅新增（无与其他线冲突）。
- 合并后 `pnpm install --frozen-lockfile`：`Lockfile is up to date, resolution step is skipped`，`Packages: +22`，**Done in 448ms**。
- 未手工编辑锁文件；未触发 `--lockfile-only` 重生成（无冲突）。
- 新增依赖在 lock 中解析：`pg@8.13.1`（此前 lock 无 pg）、`zod@3.25.76`（lock 已有同版本）、`@types/pg@8.11.10`。

### 1.2 `apps/identity-gateway` vs `apps/admin-server`

| 维度 | identity-gateway | admin-server | 结论 |
|---|---|---|---|
| 目录 | `apps/identity-gateway` | `apps/admin-server` | 互不重叠（admin-server 尚未进入本基线） |
| 迁移目录 | `apps/identity-gateway/migrations/` | `apps/admin-server/migrations/` | 物理隔离 |
| 迁移编号 | `001_init.sql`、`002_market_catalog.sql`（3 位） | `0001_init.sql`（4 位） | 不互相覆盖 |
| schema | `idp.*`（`CREATE SCHEMA IF NOT EXISTS idp`） | 无前缀表（public） | 隔离 |
| 默认端口 | `IDP_PORT` 8790 | `ADMIN_SERVER_PORT` 8787 | 不冲突 |

### 1.3 依赖注入

- 网关 `package.json` 无 `workspace:` 依赖，仅 `pg / zod / @types/pg`。
- 根 `pnpm typecheck`（node + renderer）exit 0；网关自身 `tsc -p tsconfig.json --noEmit` exit 0。
- 不影响 desktop / admin-console / market-server 构建（g1 120 文件全绿）。

### 1.4 fail-closed 未被破坏

- 网关：`main.ts` 全量 catch → `[identity-gateway] 启动失败：<原因>` + `process.exit(1)`；无内存库回落。
- 实测（清空 `IDP_DATABASE_URL / DATABASE_URL / IDP_TOKEN_SIGNING_KEY / IDP_PUBLIC_BASE_URL / PGHOST`）：

```
[identity-gateway] 启动失败：ASTER-DEP-CREDENTIAL-MISSING 缺少 IDP_PUBLIC_BASE_URL（钉钉回调必须由服务端公网地址接收）
START_EXIT:1
```

- 另一次实测（缺签名密钥）：`ConfigError: ASTER-DEP-CREDENTIAL-MISSING 缺少 IDP_TOKEN_SIGNING_KEY`，exit 1。
- admin-server（只读核对）：`main.ts:59-60` 启动失败 + `process.exit(1)`；`config.ts:98` 明示「宁可起不来，也不能悄悄退回 SQLite / 内存库」。

## 2. 门禁原始输出

```
[ipc-ledger] 契约 40 条，preload 40 条，差集 0 条            (exit 0)
[bridge-shape] 契约 40 条，暴露 40 条，缺 0 条，多 0 条        (exit 0)
```

bridge-shape JSON：`auth.login.cancel` / `auth.startupState` 各出现 2 次——contract 数组第 16/19 行，exposed 数组第 58/61 行。

```
test:contract  Test Files 3 passed (3) / Tests 31 passed (31)
g1            Test Files 120 passed (120) / Tests 1196 passed (1196)
```

`g1` 与 S3 基线同为 1196：网关测试由 `apps/identity-gateway/vitest.config.ts` 单独收集（根 `vitest.config.ts` 的 include 未覆盖该应用，文件内已注明）。

```
root typecheck（tsc node + renderer）  exit 0
gateway typecheck（tsconfig.json）      exit 0
eslint apps/identity-gateway            exit 0（无输出）
```

## 3. 网关自身测试

单测：

```
Test Files  4 passed (4)
     Tests  41 passed (41)
```

端到端（真库，容器 `powercollab-pg` 宿主端口 55440，库 `powercollab`，schema `idp`）：

```
PASS_COUNT:25
FAIL_COUNT:0
E2E_EXIT:0
结果：全部通过
```

覆盖：核对页（大小写不敏感、不回显 device_code）→ 假钉钉授权回调 → 换 token 与组织同步 → 会话恢复 → 按 license 过滤市场内容 → refresh 轮换 → 旧 refresh 重放撤销整族 → 登出后会话失效。重复执行两次均全通过（脚本自带种子与限流重置）。

## 4. spec/15 与错误码口径

- `docs/spec/15 §7.2`：846–885 行，40 条，编号 1..40 连续。
- 契约错误码唯一总数 **120**（ASTER 103 + AUTH 13 + ORG 4），仅统计 `packages/contracts/src/errors.ts`。
- 网关自有 `apps/identity-gateway/src/errors.ts` 引用的 16 个码（AUTH-2001…2013、ORG-3001…3003）属于网关实现侧错误表，**不计入**上述 120；其中 AUTH/ORG 码名与契约同源，不新增通道错误码。

## 5. 网关在 integ 树里的依赖与迁移清单

依赖：
- `pg@8.13.1`
- `zod@3.25.76`
- dev：`@types/pg@8.11.10`
- 无 workspace 包依赖

迁移：
- `apps/identity-gateway/migrations/001_init.sql`（`idp` schema：device_transactions / orgs / departments / members / entitlements / market_items / sessions / refresh_families / refresh_tokens / rate_limits）
- `apps/identity-gateway/migrations/002_market_catalog.sql`

## 6. 纪律

- 未打包、未推送，本地提交。
- `tests.lock.json` 未改、未签。
- 未修改 `/private/tmp` 下其他 worktree；`/private/tmp/idp-gateway` 仅只读。
- 主工作区 `/Users/samqiu/Downloads/LocalAgent` 未执行任何操作；未跟踪的 47（v0.5）未提交、未复制、未清理；tree 内 47（v0.4）保持原样。
