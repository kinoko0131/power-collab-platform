# K3-AUTH 第三轮复核记录

- 复核对象：PR #11 `feat/auth-identity`，最终 head `6e878d2`（未合并）；已合 main `46a46d1`
- 权威证据包：`reports/K3-auth/20261103T024858Z-2ae575e/`（base `46a46d1` / head `2ae575e` / changedFiles 120）
- 前两轮：B1 通过、B2 判红（fail-open：未设 `ASTER_ENV` → mock）
- 复核方式：隔离 worktree `/private/tmp/auth-identity`（@ `6e878d2`），只读；未提交、未推送、未合并
- 复核日期：2026-11-03

## 结论

**PENDING-FIX**

- 本轮核心目标——**运行形态不可判定（unknown）时 fail-closed**——**已验证通过**：`undefined` / `null` / `'true'` 字符串 / 数字 / `import('electron')` 抛错，全部得到 `real` + 1 条 `ASTER-DEP-PACKAGED-UNKNOWN`，且 `mode=mock` 的终局守卫不可绕过。
- **全仓已无"未显式配置即得 mock"的生产路径**；`?? 'mock'` / `|| 'mock'` / `= 'mock'` 默认值 0 处。production → mock 仅在两种"显式声明"下可能，且均被 `ASTER-DEP-MODE-ILLEGAL` 拦截。
- **唯一阻塞项：开发默认路径被过度纠正**。`isPackaged:false` 显式注入、且未落 manifest 时，解析结果为 `real`（并抛 `ASTER-DEP-CREDENTIAL-MISSING`），**不是** `development → mock`，与验收项"别把开发路径也堵死"不符。manifest 存在时（`modes.development=mock`）才回到 `mock`。
- 合并与数字健康：两次合并双亲正确、冲突 0、未改 `tests.lock.json`；90 文件 / 820 用例；drift 141 = 137 + 4；五个包 `evidence-verify` 全 0；新包 120 项路径与 sha256 逐条相等。覆盖率存在可测的采集抖动（观察项，未触发 >5 判据）。

> 即便本轮修复转为 GREEN，"**GREEN = 代码可合入，≠ 登录可用**"依然成立：登录可用还差第五节三件硬前置。

---

## 一、三态检测是否真的 fail-closed（核心）

### 1.1 实现

[dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L153-L163)：

```ts
async function detectPackagedState(): Promise<{ known: boolean; packaged: boolean }> {
  try {
    const electron = (await import('electron')) as unknown as { app?: { isPackaged?: unknown } };
    const value = electron.app?.isPackaged;
    return typeof value === 'boolean'
      ? { known: true, packaged: value }
      : { known: false, packaged: false };
  } catch {
    return { known: false, packaged: false };
  }
}
```

- 仅接受 `typeof === 'boolean'`；`undefined` / `null` / `'true'` / 数字一律 `known:false`。
- `import('electron')` 抛错 → `catch` → `known:false`。

消费侧 [dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L277-L294)：`options.isPackaged === undefined` 时走检测；`!known` → `isPackaged = true` 并 warn 一次。`resolveEnvName` 对已打包恒返回 `production`（L148-150）。终局守卫 L309-315：`envName === 'production' && mode === 'mock'` → 抛 `ASTER-DEP-MODE-ILLEGAL`。

### 1.2 自造反例实测（不使用仓库已有用例）

临时测试（已删除）用 `vi.resetModules()` + `vi.doMock('electron', factory)` 逐例替换 Electron，结果：

| # | 电子替身 | 期望 | 实测 | 结论 |
|---|---|---|---|---|
| R3-1 | `{ app: { isPackaged: undefined } }` | real + 1 warn | `real`，1 条 `PACKAGED-UNKNOWN`（`envName: production`） | ✅ |
| R3-2 | `{ app: { isPackaged: 'true' } }`（字符串） | real + 1 warn | `real`，1 条 warn | ✅ |
| R3-3 | `{ app: { isPackaged: 123 } }` / `null` | real + 1 warn | 两种均 `real`，各 1 条 warn | ✅ |
| R3-4 | 模块工厂直接 `throw` | real + 1 warn | `real`，1 条 `PACKAGED-UNKNOWN` | ✅ |
| R3-5 | unknown + `mode:'mock'` | 抛 `ILLEGAL` | `ASTER-DEP-MODE-ILLEGAL` | ✅ |
| R3-6 | unknown 连续调用 3 次 | 每次恰好 1 条 | 每次 `[1,1,1]`，无刷屏 | ✅ |
| R3-7B | `isPackaged:false` + manifest(`development:mock`) | mock | `mock` | ✅ |
| R3-8 | 带 `appSecret` 触发 warn | 无明文 | 见第三节 | ✅ |

实测原始行（`logs/packaged-state.log`）：

```
[R3-1] undefined -> real [{"code":"ASTER-DEP-PACKAGED-UNKNOWN","message":"无法判定 app.isPackaged，按已打包（production）处理","envName":"production"}]
[R3-4] import throw -> real [{"code":"ASTER-DEP-PACKAGED-UNKNOWN",...}]
[R3-5] unknown + mode=mock -> ASTER-DEP-MODE-ILLEGAL
[R3-6] 每次调用 PACKAGED-UNKNOWN 条数 = [1,1,1]
```

**核心结论：unknown 已被堵死。** 三种自造替身 + 导入抛错均 fail-closed 到 `production → real`，且生产守卫仍在。

### 1.3 反向确认（开发路径）——**未通过**

`isPackaged:false` 显式注入 + 未落 manifest：

```
[R3-7A] isPackaged=false + 无 manifest -> real  （测试期望 mock，实际 real）
× 反向 A：isPackaged=false + 无 manifest → 期望 development→mock
  → ASTER-DEP-CREDENTIAL-MISSING（resolveReal:242）
```

根因 [dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L169-L179)：末端兜底已从"非 production 即 mock"改为**无条件 `'real'`**：

```ts
// fail-closed：整条链末端兜底 real，永不落到 mock
return ( options.mode ?? envMode ?? options.policyMode ?? options.settingsMode
       ?? configMode ?? options.manifestMode ?? options.defaultMode ?? 'real' );
```

`envName` 只影响 manifest 查表与终局守卫，不再影响兜底值。因此：

- `isPackaged:false` + `manifest(modes.development=mock)` → **mock**（R3-7B 通过，也是包内现有用例的口径）；
- `isPackaged:false` + 无 manifest + 未设 `ASTER_DEP_IDP_DINGTALK_MODE` → **real** → 缺凭证直接抛错。

代码注释的理由（"生产误判成 mock 会静默走假身份源"）本身成立，但既然 unknown 已统一归为 `production`，兜底完全可以写成 `envName === 'production' ? 'real' : 'mock'`，既保住 unknown 的 fail-closed，又保住显式开发环境的 mock。这是唯一阻塞项，属**一行修正 + 一条裸开发回归用例**。

---

## 二、全仓 mock 兜底搜索清单（重点）

搜索范围：全仓 `*.ts`（排除 `node_modules` 与测试文件）、`*.json` / `*.yaml` 配置与夹具。

### 2.1 字面兜底

`grep -rn "\?\?\s*'mock'|\|\|\s*'mock'|=\s*'mock'"` → **0 命中**。

### 2.2 所有与 mode 相关的兜底/默认点

| # | 文件:行 | 代码 | 是否"未显式配置 → mock" | 已打包环境可达性 |
|---|---|---|---|---|
| 1 | `dependency-registry.ts:178` | `?? 'real'` | 否（fail-closed 到 real） | 可达，结果 real |
| 2 | `dependency-registry.ts:134` | `parseMode(...) ?? 'real'` | 否 | 可达，结果 real |
| 3 | `dependency-registry.ts:149` | `explicitEnv ?? 'development'` | 否（只定 envName，不定 mode） | 已打包恒 production，不受影响 |
| 4 | `dependency-registry.ts:216` | `mode: 'mock'`（`resolveMock` 返回值） | 否（分支结果，非默认） | 被 L310 守卫拦截 |
| 5 | `dependency-registry.ts:111` | `parseMode` 只认 `mock/real/deferred`，其它抛 `CONTRACT-MISMATCH` | 否 | fail-closed |
| 6 | `apps/admin-console/src/api/index.ts:39` | 空/`http` → `mode:'http'` | 否 | admin-console 非打包 Electron |
| 7 | `apps/admin-console/src/api/index.ts:47` | `mode:'mock'` 仅在显式 `VITE_ADMIN_API_MODE=mock` **且** `env.DEV` | 否（必须显式 flag） | 生产构建在 `vite.config.ts:13` 直接抛错 |
| 8 | `apps/admin-console/vite.config.ts:13` | `mode==='production' && VITE_ADMIN_API_MODE==='mock'` → throw | — | 构建期 fail-closed |
| 9 | `apps/admin-console/src/pages/AuditPage.tsx:394` | `DEV_MOCK_MODE` 仅控制 demo 审计注入 | 否 | 非身份依赖解析 |
| 10 | `fixtures/mock/dingtalk-oidc/**` | 合成 profile 数据 | 否（数据，不是默认值） | 仅 `resolveMock` 读取 |
| 11 | `packages/model-provider/test/mock-server.ts`、`services/identity/src/mock-service.ts` | 测试/回放 mock 服务 | 否 | 测试与本地服务，不进产品包 |
| 12 | `packages/contracts/src/errors.ts:355,369` | 错误文案含 "mock" | 否 | 文案 |

### 2.3 结论

- **不存在"未显式配置时得到 mock"的生产路径**。所有生产兜底均为 `real`，生产出现 `mock` 必须来自显式输入（`mode` / `MODE` 环境变量 / `policyMode` / `settingsMode` / `manifestMode` / `defaultMode` / manifest `production:mock`），且一律被 `ASTER-DEP-MODE-ILLEGAL` 拦截。
- 唯一"默认 mock"语义残留在 **admin-console 的 DEV 模式**，需显式 `VITE_ADMIN_API_MODE=mock`，且生产构建期直接报错，不构成 Electron 打包环境的 fail-open。
- 残余 API 脚枪（观察项）：`resolveIdentityDependency` 是导出函数，若未来生产装配显式传 `isPackaged:false`（或 JS 调用传 `null`），会被当成开发环境。当前无任何生产调用点（见第六节），暂不可达。

---

## 三、warn 与日志卫生

默认出口 [dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L268-L275)：`process.stderr.write(JSON.stringify(event) + '\n')`，事件只含 `code / message / envName / explicitEnv`。

构造 `ASTER_DEP_IDP_DINGTALK_APP_ID=r3-app-id`、`ASTER_DEP_IDP_DINGTALK_APP_SECRET=SUPER_SECRET_R3_ABC123` 并触发 unknown，实采 stderr：

```
{"code":"ASTER-DEP-PACKAGED-UNKNOWN","message":"无法判定 app.isPackaged，按已打包（production）处理","envName":"production"}
{"code":"ASTER-DEP-ENV-IGNORED","message":"已打包应用忽略 ASTER_ENV=development，按 production 解析","envName":"production","explicitEnv":"development"}
```

断言：输出**不含** `SUPER_SECRET_R3_ABC123`，也**不含** `r3-app-id`；无 URL、无绝对路径。**通过**。

> 说明：unknown + `ASTER_ENV=development` 会同时产生 2 条 warn（`PACKAGED-UNKNOWN` + `ENV-IGNORED`），各 1 条、不重复；纯 `env={}` 场景只有 1 条 `PACKAGED-UNKNOWN`。

---

## 四、合并与数字

### 4.1 两次合并

| 合并 | 双亲 | 对应 main | merge-tree | 冲突 | `tests.lock.json` |
|---|---|---|---|---|---|
| `c83839e` | `abdb618` + `01c62f9` | `01c62f9`（其后仅 `46a46d1` 推进 `docs/PROGRESS.md`） | tree `cfae517`，rc=0 | **0** | 未改（0 差异） |
| `2ae575e` | `a948c14` + `46a46d1` | `46a46d1` | tree `53f05b5`，rc=0 | **0** | 未改（0 差异） |

`6e878d2` = `2ae575e` + 新包 17 个文件（`git diff --name-only 2ae575e..6e878d2` = 17）。**通过**。

### 4.2 用例与漂移

```
Test Files  90 passed (90)
     Tests  820 passed (820)
tests-lock: locked=23 checked=160 drift=141（137 new + 4 changed）
```

与声明完全一致。**通过**。

### 4.3 覆盖率双跑（同一 HEAD `6e878d2`）

| 指标 | 包内声明 | 本次 run1 | 本次 run2 |
|---|---|---|---|
| lines | 16913/18076 = 93.56%（按 16913/18076 应为 93.57%） | 16917/18076 = **93.59%** | 16913/18076 = **93.57%** |
| branches | 3752/4491 = 83.54% | 3751/4489 = **83.56%** | 3751/4490 = **83.54%** |
| functions | 922/1005 = 91.74% | 922/1005 = 91.74% | 922/1005 = 91.74% |

- 同一 HEAD 两跑：lines 覆盖数差 **4**、branch 总数差 **1**、branch 覆盖数差 **0**。
- 结合包内历史：`c83839e` 包为 branches `3755/4494`、`2ae575e` 包为 `3752/4491`、本次两跑为 `3751/4489`、`3751/4490`。branch 覆盖数极差 **4**、branch 总数极差 **5**（4489–4494）。
- 用户判据"同 HEAD 两跑差异 **>5 个分支**"：**未触发**（本次同 HEAD 仅差 1 个 branch 总数）。但需明确记录为**观察项**：覆盖率采集**不是逐字节可复现**，包内精确整数（16913/3752）不能当作门禁基准值；实际应看百分比阈值（lines 90 / branches 75 全局、80 核心，均达标）。
- 包内 "83.55→83.54 只是 docs 变更、属采集波动" 的解释**不成立**：`01c62f9..46a46d1` 确实只改 `docs/PROGRESS.md`，但同一代码下 branch 总数会从 4494 漂到 4489，说明是 **v8 分支统计抖动**，不是 docs 引起。

### 4.4 五个证据包与 120 项

```
27267be exit=0 / cbf7e3c exit=0 / adedead exit=0 / c83839e exit=0 / 2ae575e exit=0
base=46a46d1706a288eb795ee88c1e2665b23a0cdc4e
head=2ae575efb139fd52a02b0f43474c4880b619824e
changedFiles=120  actual=120  sha256Mismatch=0  adminConsole=0
```

新包 120 条路径与 `git diff --name-only 46a46d1..2ae575e` **逐条相等**，120 条 sha256 **全部相等**，无 `admin-console`、无他支文件；`scope` 120/120、越界 0。**通过**。

---

## 五、问题与偏差清单

| # | 级别 | 项 | 事实 |
|---|---|---|---|
| **F1** | **阻塞** | 开发默认被堵死 | `isPackaged:false` + 无 manifest → `real` + `ASTER-DEP-CREDENTIAL-MISSING`，非 `mock`；仅 manifest(`development:mock`) 或 `ASTER_DEP_IDP_DINGTALK_MODE=mock` 才 mock。修正建议：末端兜底 `envName === 'production' ? 'real' : 'mock'`，并补"裸开发"回归用例。 |
| O1 | 观察 | 覆盖率抖动 | 同 HEAD 两跑 lines 差 4、branch 总数差 1；跨包 branch 总数 4489–4494（极差 5）。未触发 >5 判据，但精确整数不可复现。 |
| O2 | 观察 | 旧证据包被原位改写 | `a948c14` 对 `27267be` / `cbf7e3c` / `adedead` 三个旧包各改 4 个文件（`contract-requests.md`、`report.md`、`report.json`、`hashes.json`），其中已签名的 `K3-AMD-04.at` 由 `02:36:45.227Z` 改为 `02:45:26.862Z`，`bundleSelfSha256` 重算。旧包不再是上一轮交付时的字节，外部归档哈希将无法复核。属流程问题，不影响本轮新包可用性。 |
| O3 | 观察 | 包内百分比截断 | `16913/18076` 实为 **93.57%**，包内写 `93.56%`（向下截断）。 |
| O4 | 观察 | `isPackaged` API 脚枪 | 导出的 `resolveIdentityDependency` 若被生产装配显式传 `false`（或 JS 传 `null`）会被当开发环境；当前无生产调用点，暂不可达。 |
| O5 | 观察 | claim 未随仓交付 | 新包 `claim.claimPath = "/tmp/k3-claim.json"`，干净克隆无法直接复现 `scope`；需从 `report.json.claim` 重建后才能跑（本次已重建并通过）。 |

无路径级越界：120 项全部落在 claim 写路径内。

---

## 六、合入硬前置（实测仍未做）

| 前置 | 要求 | 实测 @ `6e878d2` |
|---|---|---|
| ① 契约登记 | `packages/contracts/src/errors.ts` 登记 `AUTH-2001…2012` + `ORG-3001…3004`（16 个，含 retryable） | `grep -c "AUTH-20\|ORG-30"` = **0**，未登记 |
| ② manifest 落盘 | 创建 `config/external-deps.manifest.json`（`modes` 分环境 + `requiredEnv` 两项 + `contractVersion 2026-11-03.1`） | `git cat-file -e 6e878d2:config/external-deps.manifest.json` → **ABSENT** |
| ③ `configManifestPath` 接线 | 生产装配时传入清单路径 | 仅 `dependency-registry.ts:93`（定义）与 `:168`（内部读取）；`new DependencyRegistry(` / `resolveIdentityDependency(` 的调用**全部在 `*.test.ts`**，无生产调用点 |

补充：生产进程必须显式设 `ASTER_ENV=production` 与 `ASTER_DEP_IDP_DINGTALK_APP_ID/APP_SECRET`；K3 只提交契约**请求**，未提交契约实现与配置。

**三件未做就合 #11，登录在生产是死的**；本轮 F1 未修时，**开发环境的登录同样是死的**（缺 manifest 即走 real 并缺凭证）。

---

## 七、GREEN 口径

本轮结论为 **PENDING-FIX**（阻塞项 F1）。修复 F1 并复跑三态 + 裸开发用例后，若判 GREEN：

> **GREEN = K3 代码可合入，≠ 登录可用。**
> 登录可用 = K3 代码 + 第六节 ①/②/③ + 生产环境变量；缺任一，生产登录不可用。

---

## 八、复现命令与证据

- 三态 + 反例 + 卫生：`logs/packaged-state.log`
- mock 兜底全量搜索：`logs/mock-search.log`
- 全量单测：`logs/g1-unit.log`（90/820）
- 覆盖率双跑：`logs/g2-coverage-run1.log`、`logs/g2-coverage-run2.log`、`coverage-summary-1.json`、`coverage-summary-2.json`
- 漂移：`logs/tests-lock.json`（141 = 137 + 4，locked 23）
- 范围：`logs/scope.log`（120/120/0）
- 五包校验：`logs/evidence-verify.log`（全 0）
- 120 项核对：`logs/changedfiles-120.log`
- 合并：`logs/merge.log`
- 其他门禁：`logs/no-skip.log`、`logs/secrets.log`

> 临时 mock 替身测试文件已删除；worktree 保持干净（`docs/acceptance/**` 属 gitignored 交付目录）。
> 注：`g1` / `g2` 本次为全量复跑，日志中如出现 jsdom 导航栈属测试期 stderr 噪声，非失败。

作者：Sam（@sam）
