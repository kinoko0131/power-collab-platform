# K3-AUTH 第四轮复核记录

- 复核对象：PR #11 `feat/auth-identity`，head `585458d`（未合并）；已同步 `origin/main = 46a46d1`
- 权威证据包：`reports/K3-auth/20261103T034421Z-d329876/report.json`（base `46a46d1` / head `d329876` / changedFiles 159）
- 复核方式：隔离 worktree `/private/tmp/auth-identity`（@ `585458d`），只读；未提交、未推送、未合并、未签 `tests.lock.json`
- 前情：R1 判 PENDING-FIX（B1 baseSha 标签错）、R2 判 PENDING-FIX（B2 fail-open）、R3 判 PENDING-FIX（F1 裸开发被堵）
- 复核日期：2026-11-03

## 结论

**三态判定：GREEN** —— F1 双向均修好，且「unknown → fail-closed」没有回退。
**总体判定：PENDING-FIX** —— 唯一代码级阻塞是 manifest 路径在打包产物不可解析（见 §2.2），属 K3 自己的 `main/index.ts` 接线，修一行即可；其余为集成方遗留。

| 判定 | 依据 |
|---|---|
| 三态 GREEN | 显式 `isPackaged:false` + 无 manifest → `development/mock`；`undefined`/`null`/`'true'`/`1`/导入抛错 → `production/real` + 恰好 1 条 warn；`mode=mock` 终局守卫不可绕过 |
| 总体 PENDING-FIX | `configManifestPath` 指向 `app.getAppPath()/config/…`，但仓库 manifest 在 `<repo>/config/`，构建脚本不复制 `config/`，打包后必 ENOENT |

> **GREEN = 代码可合入，≠ 登录可用。** 登录可用还差：①生产 `ASTER_ENV=production` + `APP_ID`/`APP_SECRET`；②`config/` 随包分发（当前结论：**不成立**）；③`AuthService` 装配进 IPC（当前全仓零 `new AuthService`）。

---

## 一、F1 双向 + 非布尔变体（自造用例，14 条全通过）

用例文件 `apps/desktop/src/main/services/auth/__k3_r4_review.test.ts`（复核后已删除，worktree 干净）。全部由复核方自造，未沿用实现方用例。

| # | 组合 | 期望 | 实测 |
|---|---|---|---|
| R4-1 | `isPackaged:false` + 无 manifest + 无 `MODE` | development/mock | `mock`，`profileId=dingtalk-v1` ✅ |
| R4-2 | `isPackaged:false` + `ASTER_ENV=test` | mock | `mock` ✅ |
| R4-3 | `isPackaged:false` + `ASTER_ENV=production` + 无凭证 | 不得降级 | `ASTER-DEP-CREDENTIAL-MISSING` ✅ |
| R4-4a-d | `isPackaged` = `undefined` / `null` / `'true'` / `1` | production/real + 1 warn | 四种均 `real` + 各 1 条 `PACKAGED-UNKNOWN` ✅ |
| R4-5 | `import('electron')` 直接 throw | production/real + 1 warn | `real` + 1 条 warn ✅ |
| R4-6 | unknown 连调 3 次 | 每次恰好 1 条 | `[1,1,1]`，不刷屏 ✅ |
| R4-7 | unknown + `mode:'mock'` | 抛 ILLEGAL | `ASTER-DEP-MODE-ILLEGAL` ✅ |
| R4-8 | **自造交叉 A**：`isPackaged:true` + manifest 缺 `production` 键 + `default:real` + `ASTER_ENV=development` + 凭证 | real，忽略 ASTER_ENV | `real`，`ENV-IGNORED` 恰好 1 条，所有 warn 的 `envName` 均为 `production` ✅ |
| R4-9 | **自造交叉 B**：`isPackaged:true` + manifest 缺 `production` + `default:mock` | 抛 ILLEGAL | `ASTER-DEP-MODE-ILLEGAL` ✅ |
| R4-10 | **自造交叉 C**：`isPackaged:false` + manifest 仅 `production:real`（无 default） | 记录实际值 | `ASTER-DEP-CREDENTIAL-MISSING`（即 real，非 mock）⚠️ 见 O2 |
| R4-11 | 带 `appSecret` 触发 warn | 无明文 | 见 §3 ✅ |

实现位置：

- 兜底按环境区分：[dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L169-L181) `const fallbackMode: DepMode = envName === 'production' ? 'real' : 'mock';`
- 三态检测：[dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L153-L163) 只认 `typeof === 'boolean'`
- 不可判定 fail-closed：[dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L279-L296)
- 终局守卫：[dependency-registry.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L311-L317)

**结论：F1 与 unknown 两条路径同时成立，未互相踩踏。**

---

## 二、三件硬前置是否真接线

### 2.1 16 个错误码 —— 已登记，**无僵尸码**

- [errors.ts](file:///private/tmp/auth-identity/packages/contracts/src/errors.ts#L172-L187) 12 个 `AUTH-2001…2012` + 4 个 `ORG-3001…3004`；实测 `ERROR_CODES.length = 96`、`unique = 96`、其中 K3 = 16 → **无重名键**。
- 元数据表 `ErrorMetaRow = [code, message, retryable, recoverActions, reportTelemetry]` 五字段，[errors.ts](file:///private/tmp/auth-identity/packages/contracts/src/errors.ts#L410-L429) 16 行齐全，每码在文件内恰好出现 2 次（码表 + 元数据），键一一对应。
- 落点检查（排除 `*.test.ts`，含三元/映射写法）：16 码在 `apps/*/src`、`services/*/src`、`packages/*/src` 均有 9–25 处引用，`DomainError` 直接抛出点也存在（如 `auth-errors.ts:176/187` 的 `ORG-3004`）。
- **僵尸声明清单：无（0 个）。** 注：上一版复核脚本用 `grep -v 'errors\.ts'` 会连带滤掉 `auth-errors.ts`，曾误判 `ORG-3004` 零落点，此处已修正。

### 2.2 manifest 落盘与随包分发 —— 落盘 ✓ / 分发 ✗

[config/external-deps.manifest.json](file:///private/tmp/auth-identity/config/external-deps.manifest.json) 内容：

```json
{"dependencies":{"idp.dingtalk":{
  "modes":{"development":"mock","test":"mock","production":"real","default":"real"},
  "profile":"dingtalk-v1","contractVersion":"2026-11-03.1",
  "requiredEnv":["ASTER_DEP_IDP_DINGTALK_APP_ID","ASTER_DEP_IDP_DINGTALK_APP_SECRET"]}}}
```

- `default` 与 `production` 均为 `real`；**任何位置无默认 mock**（`?? 'mock'` / `|| 'mock'` / `= 'mock'` 全仓 0 命中，唯一 `'mock'` 默认在 [dependency-registry.ts:171](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L171)，且仅限非 production）。
- **分发结论：不成立。** ①[main/index.ts:118](file:///private/tmp/auth-identity/apps/desktop/src/main/index.ts#L118) 解析 `path.join(app.getAppPath(), 'config', 'external-deps.manifest.json')`，而 manifest 在仓库根 `config/`；②`apps/desktop/config/` 不存在；③[build.mjs](file:///private/tmp/auth-identity/apps/desktop/scripts/build.mjs#L56-L88) 只清理/生成 `dist/**` 并复制 `src/renderer/{index.html,styles.css}`，**不复制 `config/`**；④全仓无 electron-builder / 打包脚本，`app.getAppPath()` 在 `electron dist/main/index.js` 下即 `apps/desktop`。
  → 打包后该路径必 ENOENT；`readManifestMode` 的 `catch` 吞掉错误返回 `undefined`，最终由 `fallbackMode=real` 兜底。**安全上是 fail-closed，功能上 manifest 是死配置。**

### 2.3 `configManifestPath` 接线 —— 调用点真、生产可达、但开发态留盲区

- 真调用点：[main/index.ts:116-118](file:///private/tmp/auth-identity/apps/desktop/src/main/index.ts#L116-L118) 实例化 `DependencyRegistry` 并传入 `isPackaged: app.isPackaged` 与清单路径；[main/index.ts:120-134](file:///private/tmp/auth-identity/apps/desktop/src/main/index.ts#L120-L134) `if (app.isPackaged)` 内真实 `resolve('idp.dingtalk')` 一次，成功记 `deps.idp.dingtalk`、失败记 `deps.idp.dingtalk_failed`（不阻断启动）。
- 生产是否留未覆盖路径：**不留**。打包态 `app.isPackaged` 恒为 `true`（Electron 保证为布尔），启动自检必执行；`isPackaged` 不可判定时 `app.isPackaged` 为 `undefined`，此时跳过自检，但登录时 `DependencyRegistry` 仍由 `detectPackagedState` 兜到 production+real，语义不丢。
- 盲区：开发态跳过自检，使 §2.2 的路径错配**在开发中永远不暴露**，只在打包后以「静默用 fallback real」形式出现。这正是它被写成「需确认」的原因。
- 另：`AuthService` 仅被 [index.ts:6](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/index.ts#L6) 导出，全仓**零 `new AuthService`**；注册表解析结果目前只写日志，未注入登录链路。

---

## 三、warn 与日志卫生 —— 通过

注入 `ASTER_DEP_IDP_DINGTALK_APP_ID=r4-app-id-9988`、`ASTER_DEP_IDP_DINGTALK_APP_SECRET=R4_SUPER_SECRET_ZZZ` 触发 unknown：

```
{"code":"ASTER-DEP-PACKAGED-UNKNOWN","message":"无法判定 app.isPackaged，按已打包（production）处理","envName":"production"}
```

断言：不含 `R4_SUPER_SECRET_ZZZ`、不含 `r4-app-id-9988`、不含 `https://`、无绝对路径；stderr 仅 1 行。事件字段仍只有 `code/message/envName/explicitEnv`。

---

## 四、证据恢复是否逐字节还原

| 项 | 结论 |
|---|---|
| `27267be` 的 `K3-AMD-04.at` | `2026-11-03T02:36:45.227Z` ✅ 与你给的原值一致 |
| `cbf7e3c` 的 `K3-AMD-04.at` | `2026-11-03T02:36:45.266Z` ✅ |
| `adedead` 的 `K3-AMD-04.at` | `2026-11-03T02:45:26.922Z` ✅ |
| `contract-requests.md` | 三包均与 `2daa7b8` **byte 相同**（sha256 全等）✅ |
| `report.md` | **非逐字节**：三包均为 `2daa7b8` 原文 + 追加 11 行（`git diff --numstat` = `11 0`，零删除），内容是 `K3-AMD-06` 修正记录 ✅（按设计追加，非改写） |
| `report.json` / `hashes.json` 删除行 | 仅 `report.md` 的旧 sha256/bytes 与旧 `bundleSelfSha256` 被换新，即追加记录带来的必然重算，无其它事实被删 ✅ |
| `bundleSelfSha256` 5 处重算 | `27267be`/`cbf7e3c`/`adedead`/`c83839e`/`2ae575e` 各带 `{note:"…非静默替换", originalValue, correctedValue}`；前三个 `originalValue` 与原位改写值一致，`correctedValue` 指向 `hashes.json`，无静默替换 ✅ |
| 7 包 `evidence-verify` | 逐个 exit **0**（27267be / cbf7e3c / adedead / c83839e / 2ae575e / 4ed0bc4 / d329876）✅ |
| claim | `reports/K3-auth/claims/K3-AUTH.json` **已入库**，`claimPath` 可解析；`scope` 实测 `159 变更 / 159 范围内 / 0 越界`，rc=0 ✅ |

新包 `d329876`：`changedFiles=159`，与 `git diff --name-only 46a46d1..d329876` 的 159 条 **逐条相等**（`onlyActual=[]`、`onlyClaim=[]`）；无 `admin-console` 混入。

---

## 五、`contract-alignment.test.ts` 的 `80 → 96`：**硬编码，且派生机制结构性看不见 K3**

- [contract-alignment.test.ts:157-159](file:///private/tmp/auth-identity/packages/model-provider/test/contract-alignment.test.ts#L157-L159)：`expect(ERROR_CODES).toHaveLength(96);` 是**字面量**，与该文件开头「不再使用手写常量，而是从源码派生」的自述矛盾。
- 更关键：[第 144 行](file:///private/tmp/auth-identity/packages/model-provider/test/contract-alignment.test.ts#L144) 的正则 `/['"](ASTER-[A-Z0-9-]+)['"]/g` **只匹配 `ASTER-` 前缀**，`AUTH-2001`、`ORG-3001` 天然匹配不到。所以「派生集合」从头到尾只覆盖模型域与 `ASTER-DEP-*`，K3 的 16 码**只能靠人工改字面量**进来 —— 这就是「每条分支各自改同一个字面量」的系统性根因。

### 唯一正确做法

1. 把闭集断言改成**派生值**而非字面量：
   `expect(ERROR_CODES).toHaveLength(derivedClosure.size)`，且 `derivedClosure` 由「全仓源码抛出码 ∪ 显式豁免清单（如 reserved/外部协议码）」双向求得；
2. 派生正则改为「域前缀枚举」：`/(ASTER|AUTH|ORG|UPD|SETTINGS)-[A-Z0-9-]+/`，并把**身份登录域源码根**（`apps/desktop/src/main/services/auth`、`services/identity/src`）加进 roots；
3. 对每个域各写一条双向断言：`sourceDerived(domain) === registered(domain)`，长度只做 `>=` 兜底，不做精确字面量；
4. 抛出点计数快照（`toMatchSnapshot`）扩展到身份域，任何增删都要人工复核 —— 这一条它已有，只需扩 roots。

### 合体后应有总数（实测并集，非估算）

| 分支 | 当前登记数 | 与 K3 的独有增量 |
|---|---|---|
| K3 `585458d` | 96（80 + 16） | — |
| K8 `21b2c60` | 97（含 17 个 `ASTER-UPD-*`） | +17 |
| K1 `feat/host-assembly` | 85 | +5 |

三方并集 = **118 码**（80 公共基座 + 16 K3 + 17 K8 + 5 K1）。当前字面量 96 在合入任一方后立刻失真（+17 → 113，+5 → 101）。僵尸码取舍：本轮 16 码**零僵尸**，无需扣减；真正该扣的是各分支里 `ERROR_CODES` 有登记而源码零抛出点的码，应由第 1 步的派生集合自动暴露，而不是人工估。

**本项未改任何值**（按要求）。

---

## 六、覆盖率与数字（同 HEAD `585458d` 跑三遍）

| 跑次 | lines | branches |
|---|---|---|
| run1 | 16953/18116 = 93.58% | 3755/4493 = 83.57% |
| run2 | 16953/18116 = 93.58% | 3753/4491 = 83.56% |
| run3 | 16953/18116 = 93.58% | 3758/4496 = 83.58% |
| 包内声明 | 16957/18116 = 93.6% | 3755/4492 = 83.59% |

- 同一 HEAD 三跑：`lines` 稳定（16953），但比包内少 4；`branches.covered` 3753–3758（极差 **5**）、`branches.total` 4491–4496（极差 **5**）。**刚好处在你设的 `>5` 判据边界之下，未触发判红，但已证明采集不可逐字节复现。**
- 口径已改对：[report.md:44](file:///private/tmp/auth-identity/reports/K3-auth/20261103T034421Z-d329876/report.md#L44) 「只报百分比阈值，包内精确整数不得作为门禁基准」；[report.md:47](file:///private/tmp/auth-identity/reports/K3-auth/20261103T034421Z-d329876/report.md#L47) 已明确**否定**「docs 变更导致采集波动」的旧解释。✅
- 用例：**90 文件 / 822 用例**（包内同数；你给的 820 是上一轮口径，本轮新增 2 条）。`pnpm test:unit` 与覆盖率两次全绿。
- `tests.lock.json`：相对 `46a46d1` **零差异**，未改未签 ✅。`tests-lock --verify` → `locked=23 checked=160 drift=141`，与包内一致；包内 G0-TESTS-LOCK 如实记 `fail/rc1`、`failureClass=PRE-EXISTING-DRIFT`，**没有伪造通过** ✅。

合并：`585458d` 单亲 `d329876`（文档包提交），`585458d` = `d329876` + 17 个包文件；`git merge-tree --write-tree 585458d 46a46d1` rc=0、冲突 0；`46a46d1` 是 `585458d` 祖先 ✅。

---

## 七、问题清单

| # | 级别 | 项 | 事实 | 该谁修 |
|---|---|---|---|---|
| **F1** | **阻塞（代码级）** | manifest 路径在打包产物不可解析 | `main/index.ts:118` → `app.getAppPath()/config/…`；manifest 在仓库根；`build.mjs` 不复制 `config/`；无打包脚本 | **实现方**（改路径或在构建期把 `config/` 落到 app root） |
| F2 | 阻塞（集成级） | `AuthService` 未装配 | 全仓零 `new AuthService`；注册表结果只写日志 | 集成方 |
| O1 | 观察 | 覆盖率抖动 | 同 HEAD branches 覆盖数极差 5、总数极差 5；包内与本地 lines 差 4 | 流程 |
| O2 | 观察 | 半配 manifest 会把开发顶成 real | `isPackaged:false` + `modes` 存在但既无本环境键也无 `default` → `readManifestMode` 返回 `real`，绕过新兜底（实测 `CREDENTIAL-MISSING`）。当前发布清单有 `default:real`，仅自定义 `ASTER_ENV`（如 staging）会踩到 | 实现方（可选：`readManifestMode` 与 `resolveMode` 兜底同源） |
| O3 | 观察 | 闭集断言硬编码 96 | 见 §5；合体后应为 118 | 集成方 + 各分支 |
| O4 | 观察 | 开发态自检跳过掩盖路径错配 | `main/index.ts:120` 仅 `app.isPackaged` 时执行 | 实现方（F1 修复后自然暴露） |

---

## 八、集成方遗留项（不是 K3 代码问题）

1. `config/` 随包分发：**未成立**，需在打包链加入 `config/external-deps.manifest.json`（或把路径改为 `process.resourcesPath` 下）。
2. 把 `DependencyRegistry` 的解析结果注入 `AuthService`，并在 IPC 层实例化（当前零装配）。
3. 生产环境必须显式设 `ASTER_ENV=production` + `ASTER_DEP_IDP_DINGTALK_APP_ID/APP_SECRET`。
4. 错误码闭集改为派生式断言（§5）；合体前以 **118** 为基准校验，而不是 96。
5. `tests.lock.json` 仍处 `PRE-EXISTING-DRIFT`（locked=23 / drift=141），K3 不签；需由仓库所有者统一授权后补签。

---

## 九、复现

- 自造 14 条用例：`apps/desktop/src/main/services/auth/__k3_r4_review.test.ts`（运行后已删除，worktree `git status` 干净）
- 覆盖率三跑：`logs/coverage-runs.txt`
- 数字/证据核对：`logs/measurements.txt`

> 声明：本轮未修改任何源码、未改 `96` 字面量、未签 `tests.lock.json`、未提交/推送/合并。

作者：Sam（@sam）
