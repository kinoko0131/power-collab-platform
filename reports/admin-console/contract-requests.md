# 契约请求（admin-console）

> 作者：Sam（@sam）
> 分支：`feat/admin-console`　工作树：`/tmp/admin-console`
> 说明：以下改动因集成方文件所有权（spec/35）不由本分支直接修改根配置，仅记录理由与最小 diff 建议。**未自签 `tests.lock.json`。**

## 1. `pnpm-lock.yaml` 新增依赖

**原因**：`apps/admin-console` 为新增 Vite + React 应用，需要 `react`、`react-dom`、`vite`、`@vitejs/plugin-react`、`vitest` 及类型包。安装时 pnpm 检测到锁文件与工作区包清单不一致，必须执行 `pnpm install --no-frozen-lockfile`。

**已发生的最小 diff**：仅 `pnpm-lock.yaml` 中新增/关联 `apps/admin-console` 的 8 个 specifier 及其传递依赖，共 `+44` 行；未改动其他 workspace 包版本。

**建议**：由集成方在合并前统一执行 `pnpm install` 并复核锁文件；无需改动 `pnpm-workspace.yaml`（`apps/*` 已覆盖）。

## 2. 根 `vitest.config.ts` 未收集 `apps/admin-console`

**原因**：根配置 `test.include` 只覆盖 `test/**`、`packages/**`、`apps/desktop/src/**`，不包含 `apps/admin-console`。

**当前做法**：`apps/admin-console/vitest.config.ts` 通过 `mergeConfig` 继承根配置，只补充：

```diff
+ include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
+ exclude: ['**/node_modules/**'],
```

不新增第二套阈值、不覆盖 coverage 配置。

**建议最小 diff（根配置）**：

```diff
     'packages/**/*.test.ts',
     'apps/desktop/src/**/*.test.ts',
+    'apps/admin-console/src/**/*.test.{ts,tsx}',
```

根配置纳入后，可删除 `apps/admin-console/vitest.config.ts`，并让 `package.json` 的 `test` 直接调用根配置。

## 3. `/admin/*` 接口形状尚未在 spec/25 定稿

**原因**：spec/25 只定义市场包接口（如 `/market/packages`）。后台 P0 依赖的以下接口在 spec 中尚无逐字段契约：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/me` | 会话、组织、布尔许可 |
| GET | `/admin/departments` | 部门树 |
| GET | `/admin/members` | 成员列表（q/deptId/role/status/cursor/limit） |
| GET | `/admin/entitlements/requests` | 待办许可申请 |
| POST | `/admin/entitlements/{requestId}/decision` | 允许/拒绝 + 理由 |
| GET | `/admin/audit` | 审计筛选与分页 |
| GET | `/admin/audit/export` | 带水印 CSV 导出 |
| GET | `/admin/dingtalk/snapshot` | 钉钉通讯录快照（`DingTalkDirectoryPort`） |

**当前做法**：字段命名对齐 spec/45 数据模型与 spec/15 审计事件；请求/响应类型集中在 `src/api/types.ts`，真实实现只在 `src/api/http/httpApi.ts`。接口定稿后改该文件即可，页面零改动。

**建议**：请 spec/25 或 spec/45 补充上述接口字段、错误码（至少 `APPROVAL_SELF_DENIED`、`SCOPE_DENIED`、`ROLE_ESCALATION_DENIED`、`SERVICE_BUSY`）与分页游标语义。

## 4. 根 ESLint 规则对本应用 fixture 的相对导入限制

**原因**：根 `eslint.config.js` 对 `**/*.ts` 禁止 `../../**`。本应用 `src/api/mock/fixtures/*` 需要引用同包 `src/api/types.ts`（路径 `../../types`），并非跨包依赖，但会被规则误伤。

**当前做法**：新增 `apps/admin-console/eslint.config.js` 继承根配置，仅对 `src/api/mock/fixtures/**/*.ts` 关闭 `no-restricted-imports`；其余规则原样生效。

**建议**（可选，二选一）：

```diff
   {
     files: ['**/*.ts'],
     ...
   },
+  {
+    files: ['apps/admin-console/src/api/mock/fixtures/**/*.ts'],
+    rules: { 'no-restricted-imports': 'off' },
+  },
```

或在根规则中把「同包内相对导入」纳入允许模式。

## 5. `tests.lock.json` 漂移（未自签）

新增 4 个测试文件，按 `gate:tests-lock` 规则进入锁定范围：

- `apps/admin-console/src/api/mock/mockApi.test.ts`
- `apps/admin-console/src/domain/permissions.test.ts`
- `apps/admin-console/src/lib/optimistic.test.ts`
- `apps/admin-console/src/pages/pages.test.tsx`

另有 8 条**既有**漂移（`docs/acceptance/M0-scaffold/**/cases/*.test.ts`，状态为 `new`），与本分支无关。

**请求**：由具备 verifier 工单号的集成方执行 `node scripts/gates/tests-lock.mjs --update --ticket <id>`，本分支不自行签署。
