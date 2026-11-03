# 契约请求（admin-console）

> 作者：Sam（@sam）
> 分支：`feat/admin-console`（已合入 `origin/main` @ `db996f9`，merge commit `fe48350`，未合并、未开 PR）
> 原则：根配置属集成方（spec/35），本分支不改根 `vitest.config.ts` / `eslint.config.js` / 根 `tsconfig` / `tests.lock.json`；**未自签任何锁**。

## 1. 根 `vitest.config.ts` 未收集 `apps/admin-console`（必须由集成方处理）

**实测**：`pnpm g1` 为 `43 files / 437 tests`，日志中没有 admin-console 测试文件；根 `test.include` 仅覆盖 `test/**`、`packages/**`、`apps/desktop/src/**`。

**当前处置**：已删除自建 `apps/admin-console/vitest.config.ts`；`apps/admin-console/package.json` 的 `test` 直接指向 `../../vitest.config.ts`。本地为了自证，用**临时覆盖文件**（仅补 include，跑完即删、不入库）执行：

```
52 files / 519 tests 通过，其中 admin-console 9 个文件 / 82 例：
  api/mock/mockApi.test.ts 13、domain/permissions.test.ts 10、pages/pages.test.tsx 7、
  lib/optimistic.test.ts 2、api/auditChain.test.ts 5、auth/guard.test.ts 15、
  api/apiConfig.test.ts 6、api/http/httpApi.test.ts 7、pages/containers.test.tsx 17
```

**建议最小 diff（根配置，集成方）**：

```diff
     'packages/**/*.test.ts',
     'apps/desktop/src/**/*.test.ts',
+    // 管理后台：DOM 用例在文件头声明 @vitest-environment jsdom
+    'apps/admin-console/src/**/*.test.{ts,tsx}',
```

对 `coverage.include` 同样追加：

```diff
+    'apps/admin-console/src/**/*.{ts,tsx}',
```

注意：默认环境为 `node`；需要 DOM 的用例由文件头 `// @vitest-environment jsdom` 指定，不改根 environment。

**新增测试依赖（app 级，已安装在 `apps/admin-console`）**：`jsdom@25.0.1`、`@testing-library/react@16.1.0`、`@testing-library/dom@10.4.0`。根 vitest 从 workspace 解析到这些包即可，无需加入根 devDependencies；若集成方希望统一版本，可提升到根并在 admin 复用。

## 2. 覆盖率分母未含 admin（同上，必须由集成方处理）

**实测**：根 `pnpm test:coverage` exit 0，`43 files / 437 tests`，`All files 93.3% 行 / 85.13% 分支`，**分母不含 `apps/admin-console`**。

**本地临时验证**（根配置 + 临时 include / coverage.include，未入库）：

| 指标 | 含 admin（全部 src，含 fixtures） | 含 admin（剔除 fixtures） |
|---|---|---|
| 测试 | 52 files / 519 tests 全部通过 | 同左 |
| admin 行覆盖 | **93.16%**（4983/5349） | **91.68%**（4034/4400） |
| admin 分支覆盖 | **82.07%**（705/859） | 82.07% |
| 含 admin 的全局 | **93.24% 行 / 84.16% 分支** | 同左（分母略小） |

两项均超过根阈值（lines 90 / branches 80 的更严 75 要求），**不再依赖阈值豁免**。exclude 仅保留 `*.test.*`、`api/fixtures/**`、`vite-env.d.ts`（与根同名规则一致），未使用 istanbul ignore。

## 3. `pnpm-lock.yaml` 新增 workspace importer（需集成方复核）

**原因**：`apps/admin-console` 新增 React/Vite 相关依赖。

**实测最小 diff**：`git diff origin/main --numstat -- pnpm-lock.yaml` = **+980 / -11**，全部为 `apps/admin-console` importer 及其传递依赖（vite、@vitejs/plugin-react、jsdom、@testing-library 等），未改动既有包的版本条目（-11 行是 lockfile 版本头与排序变化）。

**建议**：由集成方在合并前执行一次 `pnpm install` 复核并纳入总锁文件 PR；`pnpm-workspace.yaml` 的 `apps/*` 已覆盖，无需改。

## 4. `/admin/*` 契约未定稿（spec/25 补充）

当前 `src/api/types.ts` 是按 spec/45 数据模型推定的形状，真实实现只在 `src/api/http/httpApi.ts`。建议补充/确认：

| 方法 | 路径 | 本次新增或变更 |
|---|---|---|
| GET | `/me` | 会话（Cookie/OIDC），未认证返回 401 |
| GET | `/admin/entitlements/requests` | 既有 |
| GET | `/admin/entitlements/grants` | **新增：生效对象列表（grantId / scope / expiresAt）** |
| POST | `/admin/entitlements/{requestId}/decision` | 响应新增 `grant`；理由 <5 字返回 400 `REASON_REQUIRED`；自审 403；故障 503 |
| GET | `/admin/audit` | 响应新增 `chainBrokenAt`（断链事件 ID） |
| GET | `/admin/audit/export` | 导出动作名 `admin.export` |
| POST | `/admin/audit/events` | **新增：未认证访问留痕 `{action:'auth.guard', result:'deny', route}`（服务端 401 处记录）** |
| GET | `/admin/dingtalk/snapshot` | `DingTalkDirectoryPort` |

错误码建议纳入：`REASON_REQUIRED(400)`、`APPROVAL_SELF_DENIED(403)`、`SCOPE_DENIED(403)`、`ROLE_ESCALATION_DENIED(403)`、`SERVICE_BUSY(503)`；分页继续用 `cursor/limit/nextCursor`。

## 5. `tests.lock.json` 漂移（未自签）

- `git diff origin/main -- tests.lock.json` = **0**，与 main 基线一致（23 条）。
- `node scripts/gates/tests-lock.mjs --verify` 实测 `locked=23 checked=68 drift=48`：本分支 9 个新增测试文件，其余为 main 上既有漂移（desktop、packages、docs/acceptance 等，含 #7 M2 的新增用例）。

**请求**：由具备 verifier 工单号的集成方执行 `node scripts/gates/tests-lock.mjs --update --ticket <id>` 统一重签；本分支不自行签署。

## 6. ESLint 同包相对导入（已在分支内消除，无需根规则例外）

原 5 个 `no-restricted-imports` 命中已通过**迁移 fixture 目录**（`src/api/mock/fixtures` → `src/api/fixtures`，改为单层 `../types`）解决；自建 `eslint.config.js` 已删除，`pnpm -C apps/admin-console lint` 走根配置 exit 0。无需新增根规则例外。

## 7. claim 与范围门禁

`reports/admin-console/claim.json` 已随分支交付（写路径：`apps/admin-console/**`、`reports/admin-console/**`、`pnpm-lock.yaml`）。本地 `gate:scope` 以该 claim + 工作区变更运行 exit 0、越界 0；合并后请集成方按总 claim 收口。
