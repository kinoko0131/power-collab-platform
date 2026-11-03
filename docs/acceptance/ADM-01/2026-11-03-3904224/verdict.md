# ADM-01 第三轮验收（Web 管理后台）

- 验收对象：`feat/admin-console` @ `3904224`（merge commit `fe48350`，父 = `d485b61` + `db996f9`）
- 上一轮：`docs/acceptance/ADM-01/2026-11-03-d485b61/verdict.md`（N-01/N-02/N-03 三条阻塞）
- 验收方式：独立工作树 `/tmp/adm-r3`（`git worktree add --detach`），干净 `pnpm install --offline`，全部命令自跑
- 验收人：独立验收方（非实现方）
- 日期：2026-11-03
- 证据日志：同目录 `logs/01-n02-failclosed.txt`、`02-n03-shots.txt`、`03-n01-coverage.txt`、`04-gates.txt`、`05-merge-scope.txt`

---

## 1. 结论

**GREEN**

上一轮三条阻塞 N-01 / N-02 / N-03 **全部实质闭环**，本轮没有发现新的功能造假或绕过：

| 编号 | 上一轮问题 | 本轮实测 | 判定 |
|---|---|---|---|
| **N-02** | 生产构建默认走 Mock 数据层 | 干净重建 `pnpm build` exit 0；产物 `MockAdminApi/mockApi/fixtures/tamperAuditForDemo/sessionStorage/VITE_ADMIN_MOCK_AUTH` **全 0**；`Mock 数据` 仅 2 处且均为 **throw 文案**；非 DEV + `VITE_ADMIN_API_MODE=mock` 构建 **exit 1**；运行期二次 throw；无静默回退路径 | **闭环** |
| **N-03** | `01/02` 截图字节相同 | 12 张 sha256 **全互异**、与 `shots-log.json` 逐条一致；抽查 03/11/12 画面与文件名/路由一致；8 条受保护路由逐条 `ok:true` | **闭环** |
| **N-01** | admin 覆盖率 69.92%，纳入根分母后全局跌到 79.95% | 严格口径 admin **92.60%（4580/4946）**、分支 81.52%；单次运行全局含 admin **93.02%（11497/12359）/ 84.05%**，均过 90/75；82 例无 `skip/only`、无恒真断言 | **达标（附数字更正）** |

同时确认：`db996f9..3904224` 越界仅 `pnpm-lock.yaml`（claim 已授权）、`tests.lock.json` 0 差异；`git merge-tree 3904224 15d8f20` **无冲突**。

**唯一需要实现方更正的，是自报覆盖率数字的口径（不是补测）：**

| 自报 | 实测真相 | 问题 |
|---|---|---|
| admin 93.16%（4983/5349） | 复现同口径得 **93.15%**；但分母含 `containers.test.tsx` 271 行 + `pages.test.tsx` 132 行 = **403 行测试代码**；剔除后 **92.60%** | 测试文件被计入生产分母 |
| 保守 91.68%（4034/4400） | 可逐字复现，但同样含 403 行 test.tsx；**真保守**（再剔 test.tsx）为 **90.84%（3631/3997）** | "保守"不保守 |
| 全局 93.24% / 84.18% | 系 `root 6917/7413 + admin 4983/5349` **跨树相加** = 93.25%/84.17%；**单次真实运行**为 **93.02% / 84.05%** | 非一次运行结果，且含 403 行 test.tsx |

结论不影响达标（真值仍 ≥90/≥75），但对外报告必须改成 92.60 / 90.84 / 93.02 / 84.05，否则等于用"测试代码给测试代码打分"。

---

## 2. N-02：真 fail-closed —— 通过

### 2.1 干净重建产物

```
cd apps/admin-console && rm -rf dist && pnpm build      → EXIT=0
dist/assets/index-0fIBArnT.js  221.83 kB   （js chunk 数 = 1）
```

| 敏感标识 | 命中 |
|---|---|
| `MockAdminApi` / `mockApi` / `fixtures` / `tamperAuditForDemo` | **0 / 0 / 0 / 0** |
| `sessionStorage` / `VITE_ADMIN_MOCK_AUTH` | **0 / 0** |
| `Mock 数据` | **2** |

### 2.2 那两处 `Mock 数据` 已逐字读取，确认是 fail-closed 文案

```
…if(t==="mock"){if(!e.DEV)throw new Error("生产构建禁止 Mock 数据源：VITE_ADMIN_API_MODE=mock 仅允许在开发环境使用（fail-closed）");…
…throw new Error("生产运行时禁止加载 Mock 数据源（fail-closed）")
```

两处都是 `throw new Error` 的字符串常量，不存在"Mock 数据"徽标/标签的渲染代码。**与自述一致，非数据。**

### 2.3 非 DEV + 显式 mock → 构建期 exit 1

```
VITE_ADMIN_API_MODE=mock pnpm build
Error: 生产构建禁止 VITE_ADMIN_API_MODE=mock：Mock 数据源仅允许开发环境使用（构建期 fail-closed）
    at vite.config.ts.timestamp-…mjs:9:11
ELIFECYCLE Command failed with exit code 1.        EXIT=1
```

### 2.4 无"捕获异常后静默回退 mock"

- `resolveApiConfig`：`'' | 'http'` → http；`'mock' && !DEV` → throw；`'mock' && DEV` → mock；**未知取值 → throw**。
- `loadAdminApi`：mock 分支先 `if (!import.meta.env.DEV) throw`（运行期双保险），仅此后才 `await import('./mock/mockApi')`。
- `main.tsx`：`bootstrap().catch()` 渲染「管理后台初始化失败」页，注释明确"绝不回落到 Mock"，无兜底 mock 分支。
- `App.tsx:241` / `App.tsx:255` 的两处 `.catch(() => undefined)` 分别是 OIDC `/me` 静默校验与审计写入失败忽略，**不切换 api 实例**。

**边界说明（非阻塞）**：构建期拦截条件是 `mode === 'production'`。`vite build --mode staging` + mock 不会在构建期抛错，但产物 `DEV` 恒为 false → 运行期 throw、mock 分支被 Rollup 剔除，仍 fail-closed，只是失败点后移。

---

## 3. N-03：截图证据 —— 通过

### 3.1 12 张 sha256 全互异（自算）

```
3edbd0…  01-login          58335B      07b788…  05-guard-matrix       65246B
c75a9b…  02-guard-workbench 62627B      db30aa…  06-guard-plugins      66058B
fafd97…  03-guard-members   65931B      e1a999…  07-guard-skills       64740B
e41796…  04-guard-entitlem  67003B      7f3670…  08-guard-templates    66038B
f0dbf3…  09-guard-audit     64660B      807687…  10-workbench         289414B
fb2f9f…  11-audit-chain-broken 470618B  64fced…  12-grant-result      247614B
```

脚本比对：`records=12 unique=12 mismatch=none`（与 `shots-log.json` 中登记的 sha256 逐一相符）。

### 3.2 画面抽查 3 张（不只靠文件名）

| 文件 | 画面实际内容 | 与记录一致性 |
|---|---|---|
| `03-guard-members.png` | 登录页；「登录后将返回 **/members**」；脚注 `URL: …/#/login \| hash: #/login` | 一致（访问 members 被弹回登录） |
| `11-audit-chain-broken.png` | 审计日志页；右上「哈希链断裂 **@ AUD-20261102-0010**」；21 记录/15 允许/6 拒绝/10 操作人；脚注 `hash: #/audit` | 一致 |
| `12-grant-result.png` | 许可审批页；Toast「已生成生效许可 **GRT-0002**；范围 **org-huayuan / D-0201**；到期 **2027-05-02 08:32**」；表首行 GRT-0002/李慧；脚注 `hash: #/entitlements` | 一致 |

### 3.3 8 条受保护路由断言

`guardLog` 8 条（workbench / members / entitlements / matrix / plugins / skills / templates / audit），每条均记录 `requested → finalHash '#/login'`、`title`、`intendedRouteVisible`、`defaultHome`，**全部 `ok:true`**；统一 `capturedAt = 2026-11-03T00:32:29.973Z`。

**证据形式瑕疵（非阻塞）**：`shots-log.json` 无 per-route 时间戳、无 `exitCode` 字段；仓库内无截图生成脚本，无法一条命令复现。建议后续把采集脚本入库，本轮不据此判红（图片内容与互异性已构成可核查证据）。

> 注：截图页显示「钉钉扫码登录（Mock）」，说明取自 DEV mock 环境，属证据用途，与 N-02 生产 fail-closed 不矛盾。

---

## 4. N-01：覆盖率 —— 达标，但自报数字需更正

### 4.1 四种口径自算（同一临时 overlay，不改仓库）

| 口径 | 行覆盖 | 分支 | 说明 |
|---|---|---|---|
| A 严格（仅 admin，排除 `*.test.ts`+`*.test.tsx`） | **92.60%**（4580/4946） | **81.52%**（653/801） | 真实生产代码口径；82 例 / 9 文件全过 |
| B 复现实现方主口径（只排除 `*.test.ts`） | 93.15%（4983/5349） | 82.09%（706/860） | 分母含 403 行 test.tsx |
| C 实现方"保守"（剔 fixtures，仍含 test.tsx） | 91.68%（4034/4400） | 82.09% | 可逐字复现，但仍含 403 行 |
| D 真保守（剔 fixtures + test.tsx） | **90.84%**（3631/3997） | 81.51%（639/784） | 余量仅 0.84pp |
| 全局单次运行（root 全量 + admin） | **93.02%**（11497/12359） | **84.05%**（2241/2666） | 52 文件 / 519 例；阈值 90/75 通过 |
| 跨树相加（自报 93.24 来源） | 93.25%（11900/12762） | 84.17%（2292/2723） | 非一次运行结果 |

关键机制：根配置（及临时 overlay 的 variant）`coverage.exclude` 只写了 `**/*.test.ts`，**没有 `**/*.test.tsx`**，于是两个 tsx 测试文件（271 + 132 = 403 行）被当成生产代码 100% 计入分母，把 92.60 抬到 93.15、把 90.84 抬到 91.68。

### 4.2 测试质量

- `it.only / describe.only / it.skip / describe.skip / test.skip`：**0 命中**
- `expect(true) / expect(1).toBe(1)`：**0 命中**
- 弱断言（`toBeTruthy/toBeDefined/toBeGreaterThan(0)/toMatchSnapshot`）18 处 / 82 例，平均 4.5 断言/例，未发现"只断言 truthy"的用例
- 用例数：52（上轮）→ **82**，+30 与自述一致

### 4.3 低覆盖 Top（严格口径）

`PackageMarketPage 76.05%`、`MembersPage 79.59%`、`TemplatesPage 75.10%`、`main.tsx 0%（30 行入口胶水）`、`Modal 85.36%`、`AuditPage 93.12%`。`main.tsx` 未测试也未 exclude，实现方自述属实。

### 4.4 稳定性观察（非阻塞）

与另一 vitest 进程**并发**运行时，`containers.test.tsx:51`（`getByText('李慧')`）失败 1 例；随后单进程重复 5 次（其中 2 次带 coverage）**全部 82/82**，数字完全一致。判定为时序敏感用例，建议改用 `findByText` 或显式 await 加固。

---

## 5. 基线、合并与越界

### 5.1 拓扑与基线

- `3904224` 父 = `fe48350`（merge，父 = `d485b61` + `db996f9`）→ 基线确为 `db996f9`，与自述一致。
- `origin/main` 已到 **`15d8f20`**（Merge PR #4 chore/gate-hardening），`db996f9` 是其祖先（落后 1 次合并 / 51 文件 +4137/-49）。
- `git merge-tree --write-tree --name-only 3904224 15d8f20` → **EXIT=0，无冲突文件**（树 `da2c810…`），含 `pnpm-lock.yaml` 亦无文本冲突。

### 5.2 越界

| 检查 | 实测 |
|---|---|
| `db996f9..3904224` 文件 | 70 = `apps/admin-console` 53 + `reports/admin-console` 16 + `pnpm-lock.yaml` 1 |
| 非 admin/reports 文件 | **仅 `pnpm-lock.yaml`（+980/-11）**，`claim.paths.write` 显式包含 |
| `tests.lock.json` | **0 差异** |
| 根 `vitest.config.ts` / `eslint.config.js` / `tsconfig*` / 桌面端 / contracts | **未改** |

### 5.3 合并顺序建议

1. 集成方先把 main 推到 `15d8f20`（已完成）；
2. admin 分支 **merge `origin/main`**（文本无冲突），合并后 `install` 复核 lock 语义；
3. 改根 `vitest.config.ts` 纳入 admin（见 §6 第 1 项）；
4. 一次性重签 `tests.lock.json`；
5. 重跑 `g0/g1/test:coverage/scope`，确认 `g1` 43/437 → **52/519**、coverage **93.02/84.05** 仍过阈值；
6. 最后合并 PR。**不要先合 admin 再拉 main**，否则 lock 要签两次、g0 中间态持续红。

---

## 6. 门禁（真实退出码）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `prettier --check .` | 0 | 全部合规 |
| `eslint .` | 0 | 无输出 |
| `tsc -p tsconfig.node.json --noEmit` | 0 | — |
| `tsc -p tsconfig.renderer.json --noEmit` | 0 | — |
| `no-skip.mjs` | 0 | — |
| **`tests-lock.mjs --verify`** | **1** | `locked=23 checked=71 drift=51`（48 new + 3 changed），admin 9 条 |
| `secrets.mjs` | 0 | 283 文件 / 0 命中 / 0 豁免 |
| `g1`（根 vitest，不含 admin） | 0 | **43 文件 / 437 例**，`apps/admin-console` 收集 **0** |
| `test:coverage`（根配置） | 0 | **6917/7413 = 93.30%**、1586/1863 = 85.13%；`coverage-core {"ok":true}`，5 核心文件全 pass（阈值 90/80） |
| `gate:scope --claim … --diff db996f9..3904224` | 0 | **70 / 70 / 越界 0** |

**g0 唯一红 = tests-lock，与自述一致。** 补充对照：`main 15d8f20` 自身 `tests-lock` 也是 **EXIT=1**（`locked=23 checked=64 drift=45`，admin 0）——即"锁红"是既有状态，本轮并非新增超额部分，admin 只贡献 9 条待签。

**集成前置**：`apps/admin-console/package.json` 的 `test` 仍为 **EXIT=1 "No test files found"**，根 include 纳入后自然转绿；CI 在此之前不要把 workspace 全量 `test` 设为必需。

---

## 7. 合入前必须由集成方做的三件事

### ① 根 `vitest.config.ts` 纳入 admin（含一个容易漏的点）

```ts
// test.include 追加
'apps/admin-console/src/**/*.test.ts',
'apps/admin-console/src/**/*.test.tsx',

// coverage.include 追加
'apps/admin-console/src/**/*.ts',
'apps/admin-console/src/**/*.tsx',

// coverage.exclude 追加（当前只有 '**/*.test.ts'）
'**/*.test.tsx',
```

- 不补 `**/*.test.tsx` 就会重演本轮虚高（403 行测试代码进分母）；补上后预期全局 **93.02%/84.05%**，仍过 90/75。
- 默认 `environment: node`，DOM 用例靠文件头 `// @vitest-environment jsdom`，纳入后无需额外配置。
- 纳入后验收基线应变为 **52 文件 / 519 例**。

### ② `/admin/*` 契约在 `packages/contracts` 定稿

- 现状：8 个接口仍靠 `request<T>` 泛型，无逐字段 schema 校验（第一轮 I-04 遗留）。
- 定稿范围至少含 `members/entitlements/matrix/plugins/skills/templates/audit/export`，以及三个审计动作名 `admin.export`、`auth.guard`、`entitlement.decision`。
- 必须补契约测试（正/负样例），否则后台切 HTTP 适配器时字段漂移无法在 CI 暴露。

### ③ `tests.lock.json` 统一重签 + 门禁复跑

- 合并 `15d8f20` 后，锁需一次签入 **main 既有 45 条 + admin 新增 9 条**（以合并后 `tests-lock --verify` 实测为准，预计 drift≈54）。
- 重签后必须重跑 `g0 / g1 / test:coverage / gate:scope`，并留存日志到本轮证据目录，作为合并 PR 的门禁附件。
- 顺带复核 `pnpm-lock.yaml`（本分支 +980/-11）与 `15d8f20` 的 `package.json` 改动合并后是否仍 `--frozen-lockfile` 通过。

---

## 8. 实现方需更正（不阻塞合入，但必须在报告里改）

| 项 | 现写 | 应写 |
|---|---|---|
| admin 主口径 | 93.16%（4983/5349） | **92.60%（4580/4946）**，或注明"含 403 行 test.tsx" |
| 保守口径 | 91.68%（4034/4400） | **90.84%（3631/3997）** |
| 全局 | 93.24% / 84.18% | **93.02%（11497/12359）/ 84.05%**（单次运行） |
| 覆盖率分母规则 | 仅提"剔除 `*.test.*`" | 明确当前根 exclude 只有 `*.test.ts`，`*.test.tsx` 需补 |

另建议（P2）：`containers.test.tsx` 的 `getByText('李慧')` 改 `findByText`，消除并发下的时序敏感；截图采集脚本入库并输出逐路由时间戳/退出码。

---

## 9. 证据索引

| 文件 | 内容 |
|---|---|
| `logs/01-n02-failclosed.txt` | 干净重建、6 标识 grep、两处 `Mock 数据` 上下文、非 DEV+mock exit 1、无回退路径 |
| `logs/02-n03-shots.txt` | 12 图 sha256、shots-log 比对、3 张画面抽查、8 路由断言、形式瑕疵 |
| `logs/03-n01-coverage.txt` | 六种口径分子分母、403 行 test.tsx 构成、质量扫描、低覆盖 Top、并发稳定性 |
| `logs/04-gates.txt` | g0 逐项退出码、tests-lock（含 main 对照）、g1、test:coverage、secrets、scope |
| `logs/05-merge-scope.txt` | 拓扑、越界、merge-tree、main 侧 51 文件、合并顺序 |

*验收人：独立验收方 · 2026-11-03 · 工作树 `/tmp/adm-r3`（验毕移除）*
