# NEEDS DECISION：自动化宿主的身份依赖模式判定（`me.mode === 'mock'`）

> 作者：Sam（@sam）
> 日期：2026-11-05
> 状态：**`NEEDS DECISION`（登记决策请求，未改动任何代码、测试、配置或门禁）**
> 取证基线：分支 `chore/v1-baseline-integ-s3`，HEAD `514f201`，工作区 `/Users/samqiu/Downloads/LocalAgent`
> 标注约定：**【事实】** = 有本报告中实际执行的命令输出或亲自读取的 `file:line`；**【推断】** = 基于上述事实的判断；**`未验证`** = 本次未能取证，禁止当作结论引用。
> 判据出处优先级：AGENTS.md §13 规则 3/9 → docs/spec/30 §2.3、§2.3.1、§8 → docs/spec/52（自动化模块）→ 现有实现与测试。

---

## 1. 为什么要走 `NEEDS DECISION`（而不是直接改）

AGENTS.md §9.2 规定：实现方在无法自行裁决时，必须登记 `NEEDS DECISION`，列出 2–3 个选项、各自的代价与不可逆性，交技术负责人；**不得自行猜测后大面积实现**。本项正好落在这条上，理由有三条硬约束（均为【事实】）：

1. **规范文本互有张力**：AGENTS.md §13.3（业务代码禁止 `if (mode === 'mock')` 形态分支）与 docs/spec/52 §5「规则 4」（明确把 `mode==='mock'` 写成 dev 分支显式例外，见 `docs/spec/52-自动化模块.md:238`、`docs/spec/52-自动化模块.md:87`）指向不同处置方式；按 AGENTS.md §9.5，与需求/架构冲突时不得擅自取舍。
2. **改动受签名锁文件约束**：该行为被已入锁的验收用例钉住（§3.4 本节给出哈希对账），改语义必须重建 `tests.lock.json`，而 `tests-lock.mjs --update` **强制要求 verifier 工单号**（`scripts/gates/tests-lock.mjs:53`）。实现方无签发权。
3. **涉及安全边界语义**：AGENTS.md §9.3 把"安全边界"列为必须走 ADR/升级裁决的主题，不得口头决定。

---

## 2. 判据与规范原文（逐条对齐）

| 来源 | 位置 | 与本项的关系 |
|---|---|---|
| AGENTS.md §13.3 | 本仓 `AGENTS.md`（§13 规则 3；正文第 3 条即"禁止在业务代码里写 mock 分支……不得出现 `if (mode === 'mock')`"） | 本项被质疑的正是这个字面形态 |
| AGENTS.md §13.9 | 同上（§13 规则 9 末句："生产环境解析出 `mock` 即 `ASTER-DEP-MODE-ILLEGAL`，直接阻断"） | 要求的是**解析层**的 fail-closed；宿主是否为第二道闸未规定 |
| AGENTS.md §7.3 / §12 | 禁止硬编码 `approved: true` 类放行；禁止改测试以通过 | 约束任何"放宽许可闸"的处置 |
| docs/spec/30 §2.3 硬性规则 1 与 5 | `docs/spec/30-外部依赖仿真与真实切换规范.md:167`、`:171` | 生产解析出 mock → `ASTER-DEP-MODE-ILLEGAL`，**与来源无关**，环境变量/策略/设置均不豁免 |
| docs/spec/30 §2.3.1 | `docs/spec/30-外部依赖仿真与真实切换规范.md:178-192` | 权威解释："mock 只在非生产可解析"；"开发回落 mock 与打包缺清单 fail-closed 是**环境差异**，不构成 fail-open"；并给出三种运行形态的允许矩阵（`:184-186`） |
| docs/spec/30 §8（红线复述） | `docs/spec/30-外部依赖仿真与真实切换规范.md:572` | 再次禁止业务代码 mock 分支 |
| docs/spec/52 §5 规则 4 | `docs/spec/52-自动化模块.md:238` | **本分支的规范正面依据**：`account.get` 抛 `ASTER-ACCOUNT-UNCONFIGURED` 时，`mode==='mock'` → `allowed=true`，`mode==='real'` → `allowed=false, reason='license'`；并注明"与 `model-host` 内置端点只对 dev 可见同构" |
| docs/spec/52 F-10 | `docs/spec/52-自动化模块.md:87` | `auth.me` 契约返回 `{authenticated, mode}`，"`mock` 模式是 dev 分支，可用于许可不可判定时的显式例外" |
| docs/spec/52 AC-52-10 | `docs/spec/52-自动化模块.md:481` | 验收标准把该例外写成必须成立的行为 |

【事实】即：**同一份规范体系里，spec/30 把它当"依赖解析层的终局守卫"，spec/52 把它当"许可闸的 dev 显式例外"**。两者并不矛盾（作用对象不同：前者是"能不能用 mock 身份源"，后者是"后台许可不可判定时是否放行自动化"），但**是否允许例外判定读 `mode` 这个派生量、还是必须读"运行形态"这个原始事实**，规范没有写死——这就是本决策要定的那一格。

---

## 3. 现状事实（全部为本次亲自读取 / 实跑）

### 3.1 被质疑的那一行

`apps/desktop/src/main/host/automation-host.ts:125-133`：

```ts
      // 后台地址未配置时 mock/dev 例外放行；其余一律 fail-closed 按许可拒绝
      const code = (error as { code?: unknown }).code;
      const value: AutomationGate =
        code === 'ASTER-ACCOUNT-UNCONFIGURED' && me.mode === 'mock'   // ← :128
          ? { allowed: true, reason: null }
          : { allowed: false, reason: 'license' };
```

- `me` 来自同一 `resolveGate` 内 `await deps.gate.me(signal)`（`apps/desktop/src/main/host/automation-host.ts:114`）。
- `gate` 依赖的签名（`apps/desktop/src/main/host/automation-host.ts:50-60`）只暴露 `{ authenticated, mode }` 与 `account()`，**没有 `isPackaged` / 构建档位注入点**；注释（`:52`）自述"抛 ASTER-ACCOUNT-UNCONFIGURED 时由宿主判断 dev/mock 例外"。
- 该许可闸同时驱动定时任务与手动运行：`gate.reason` 为 `'license'` 时写 `skipped(license)`（`apps/desktop/src/main/host/automation-host.ts:138-141` 之后的许可判定），手动 `ports.run` 抛 `ASTER-AUTOMATION-DENIED`；缓存 60s（`GATE_CACHE_MS`，`:42`）。

### 3.2 全仓 `'mock'` 字面量出现位置与守卫覆盖对账

命令：`npx --no-install rg --glob "**/src/**/*.ts" -n "=== 'mock'" apps/desktop` 等价实现（本次实际使用 Grep 工具，模式 `=== 'mock'`，根 `apps/desktop`，命中 9 处，逐条读取上下文）：

| # | `file:line` | 形态 | 是否有 `ASTER-DEP-MODE-ILLEGAL` 终局守卫在同语句窗口 | 归类（对齐 `scripts/gates/package-hygiene.mjs:192-207`） |
|---|---|---|---|---|
| 1 | `apps/desktop/src/main/services/auth/dependency-registry.ts:398` | `envName === 'production' && mode === 'mock'` → `throw DependencyError('ASTER-DEP-MODE-ILLEGAL', …)`（`:399`） | **是**（这就是解析层守卫本体） | guard |
| 2 | `apps/desktop/src/main/services/auth/dependency-registry.ts:401-403` | `mode === 'deferred'` 同码抛出 | 是 | guard |
| 3 | `apps/desktop/src/main/services/auth/dependency-registry.ts:404` | `mode === 'mock' ? resolveMock(...) : resolveReal(...)` | 上游 :398 已守卫 | transport（传输层选择三元） |
| 4 | `apps/desktop/src/main/services/auth/dependency-registry.ts:127` | `parseMode` 枚举校验 | — | validation |
| 5 | `apps/desktop/src/main/services/auth/dependency-registry.ts:181` | 清单 `production`/`default` 声明为 mock 即解析期 fail-closed | 是 | guard |
| 6 | `apps/desktop/src/main/ipc/auth-host.ts:116` | `dependency.mode === 'mock' ? 'mock' : 'real'`（仅投影 `mode` 给 `login`/`me` 返回） | 依赖 #1 保证来源 | transport/validation |
| 7 | `apps/desktop/src/main/ipc/auth-host.ts:334` | `openExternal: resolved.mode === 'mock' ? createMockBrowserOpener() : options.openBrowser` | 依赖 #1 | transport |
| 8 | `apps/desktop/src/main/services/updater/config-loader.ts:127`、`:134` | 更新源的 `production`/`default` 为 mock 即拒（同族守卫） | 是 | guard |
| 9 | **`apps/desktop/src/main/host/automation-host.ts:128`** | **许可闸放行分支，`&&` 的另一侧直接放行，不抛任何码** | **否** | 按 `:204`（同行含 `?` → `transport`）会被判为 transport；若拆行/改写成 `if` 则落入 `:200` 默认 `executable` → 该类目命中即 FAIL（`scripts/gates/package-hygiene.mjs:263` 收集 `executable`，`:268-271` 记 `executable-mock-branch` 违规；该脚本正被另一代理并行修改，行号以取证时为准） |

【事实】**#9 是 `apps/desktop/src/main` 业务代码里唯一一处"读到 mock 即放行、且自身不伴随 `ASTER-DEP-MODE-ILLEGAL` 抛出"的比较**。其余 8 处要么是守卫本体、要么是守卫之后的传输层选择。

### 3.3 打包态可达性：既有守卫链是否已经让它不可达

按数据流逐跳核对（每跳均为本次读到的 `file:line`）：

1. `apps/desktop/src/main/index.ts:231` `const packaged = isPackagedRun(app, process.defaultApp)`；`apps/desktop/src/main/services/runtime-mode.ts:15-17` 要求 `isPackaged===true && defaultApp!==true`。AGENTS.md 与 runtime-mode 头注均写明"身份、更新、模型档位三处共用此值"。
2. `apps/desktop/src/main/index.ts:250-258` 调 `assembleAuth({ isPackaged: packaged, … })`；`apps/desktop/src/main/ipc/auth-host.ts:320-323` 把同一 `isPackaged` 交给 `DependencyRegistry`（写后复核：该文件与 `dependency-registry.ts` 正被另一代理并行修改，终局守卫仍在 `dependency-registry.ts:398`、`modeOf` 取值仍在 `auth-host.ts:236`、mock 三元仍在 `auth-host.ts:334`）。
3. `apps/desktop/src/main/services/auth/dependency-registry.ts:365-382`：`isPackaged` 未注入时走检测，**不可判定即按 `production` 处理**（`:371-379`，并记 `ASTER-DEP-PACKAGED-UNKNOWN`）。
4. `apps/desktop/src/main/services/auth/dependency-registry.ts:204-206` `resolveEnvName`：`isPackaged ? 'production' : (ASTER_ENV ?? 'development')`；`:386-394` 打包态显式 `ASTER_ENV≠production` 被忽略并记 `ASTER-DEP-ENV-IGNORED`。
5. `apps/desktop/src/main/services/auth/dependency-registry.ts:398-400` **终局守卫**：`envName==='production' && mode==='mock'` → 抛 `ASTER-DEP-MODE-ILLEGAL`。因此**打包态不可能返回一个 `mode==='mock'` 的已解析依赖**；`config/external-deps.manifest.json` 对 `idp.dingtalk` 也声明 `modes.production='real'`、`modes.default='real'`（本次以 `python3 -c "import json;print(json.load(open('config/external-deps.manifest.json')))"` 读到）。
6. `mode` 只从这条已解析对象投影：`apps/desktop/src/main/ipc/auth-host.ts:236`（`const mode = modeOf(options.dependency)`）、`:115-116`（`modeOf`）、`:276-283`（`me()` 返回 `{authenticated, mode}`）。
7. 组合根注入给宿主的 `gate.me`：`apps/desktop/src/main/index.ts:505-512`，且 **`authRuntime` 缺失时返回 `{ authenticated: false, mode: 'real' }`**（`:507`）；而 `authRuntime` 只在 `assembleAuth` 成功后赋值（`:247-260`，失败仅记 `deps.idp.dingtalk_failed` 日志 `:263-268`）。

**结论（判定）：既有守卫链在打包态使 `me.mode === 'mock'` 不可达，本项是 defense-in-depth 问题，不是可利用漏洞。** 支撑路径有两条独立通路：
- 通路 A（解析成功）：打包 → `production` → mock 解析必抛 `ASTER-DEP-MODE-ILLEGAL`（第 5 跳），故 `authRuntime` 内 `mode` 恒为 `'real'` → `:128` 左侧成立也无法命中放行分支。
- 通路 B（解析失败）：抛错被 `index.ts:263` 捕获 → `authRuntime` 为 `undefined` → `gate.me` 硬编码返回 `mode:'real'`（`index.ts:507`），并且 `authenticated:false` 使闸在 `automation-host.ts:115-119` 就以 `'unauthenticated'` 关闭，**根本走不到 `:128`**。

**残留面（如实登记，不夸大为漏洞）**：
- 【事实】通路 A 的成立依赖"`mode` 一定来自被守卫的解析器"这一**调用图支配性**。`scripts/gates/package-hygiene.mjs:26-28` 自己声明该点无法机器证明（"c 类分支读取的 mode 值是否必然来自被守卫的解析器，本脚本不做数据流分析……由整包三要件 + 发布负责人签核补偿"）。也就是说，**规范把这一环的兜底交给了人工签核，而不是代码**。
- 【事实】`package-hygiene` 对源码行的分类依赖"同行是否含 `?`"（`:204`）。当前源码把 `=== 'mock'` 与 `?` 拆在两行（`:128` / `:129`），而 esbuild 折叠后在产物里合并为同一行：`apps/desktop/dist/main/index.js:9284` 为 `const value2 = code === "ASTER-ACCOUNT-UNCONFIGURED" && me.mode === "mock" ? { allowed: true, reason: null } : { allowed: false, reason: "license" };`（本次以 `grep -n "ASTER-ACCOUNT-UNCONFIGURED" apps/desktop/dist/main/index.js` 命中）。**故产物文本上会被判 transport 而放行；反之若把源码改成 `if` 形态而不附守卫，同一行将落入 `executable` 类目直接判红。**
- 【事实】产物 `apps/desktop/dist/main/index.js` 本次仍包含 `createMockBrowserOpener` 等仿真本体，这是 `scripts/gates/simulation-exclusion-guard.mjs:8-14` 头注登记的在建问题（对应任务 #26「消除发布产物中的 mock 分支」，状态 `in_progress`）。**该问题与本项相邻但不是本项，本报告不重复处置、不得据此声称已解决。**
- `未验证`：本次**未**在真实打包 Electron 进程内实跑"打包态 + 后台未配置 → 自动化被拒"的端到端反例（约束禁止打包/重建 `apps/desktop/dist`）。可达性结论来自第 3.3 节的静态调用链与源码行号，属**文本级+数据流级推断**，不是运行级证据。

### 3.4 把它钉住的是哪条锁、锁在哪一行

- 测试：`apps/desktop/src/main/host/automation-host.test.ts:286-302`，用例名 `'AC-52-10: mock 模式下后台未配置属开发例外，正常产生 succeeded'`；`:289` 注入 `me: async () => ({ authenticated: true, mode: 'mock' as const })`，`:290-294` 注入 `account` 抛 `ASTER-ACCOUNT-UNCONFIGURED`，`:301` 断言 `status === 'succeeded'`。
- 夹具：`apps/desktop/src/main/host/automation-host.test.ts:61-95` 的 `harness()` 只接受 `gate | model | dir` 三个注入位（`:63-65`），**没有任何运行形态/构建档位入口**——这就是"选项 1 要动 DI 面"的具体位置。
- 锁：`tests.lock.json:22` 记 `apps/desktop/src/main/host/automation-host.test.ts = b270ce5d569430e9858b04b7fbb61502b2366ee7f5c1e2ae289672b515091f11`。
- 本次实跑对账：
  - `shasum -a 256 apps/desktop/src/main/host/automation-host.test.ts` → `b270ce5d…15091f11`，**与锁逐字相等**（该文件当前未漂移，属 verifier 已签内容）。
  - `node scripts/gates/tests-lock.mjs --verify` → **退出码 1**，`[tests-lock] locked=359 checked=413 drift=99`；逐条比对 99 项漂移清单中**不含** `automation-host.test.ts`（`grep -c "automation-host" /tmp/tl.json` → `0`）。
  - 含义【事实】：**工作区已存在与本项无关的 99 项锁漂移**（g0 在 tests-lock 上本来就是红的）。因此"重建锁"不是本项独占成本，但任何新增漂移都必须在已签工单里显式覆盖到该文件。

### 3.5 本项实跑过的命令与结果摘要

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npx vitest run --config vitest.config.ts apps/desktop/src/main/host/automation-host.test.ts` | 0 | `Test Files 1 passed (1)`；`Tests 13 passed (13)`；`RUN v2.1.9` |
| `node scripts/gates/tests-lock.mjs --verify` | 1 | `locked=359 checked=413 drift=99`；漂移列表不含 automation-host.test.ts |
| `shasum -a 256 apps/desktop/src/main/host/automation-host.test.ts` | 0 | `b270ce5d…15091f11`，与 `tests.lock.json:22` 相等 |
| `node scripts/gates/package-hygiene.mjs apps/desktop/dist` | 2 | `{"ok":false,"error":"BAD_TARGET"}`——该门禁只接受 `.app`/`.asar`；**本项禁止打包，故产物级 scan 为 `未验证`**（分类规则本身按源码逐行读取，见 §3.3） |
| `node scripts/gates/repo-hygiene.mjs`（写入本报告前） | 0 | `结果：错误 0 项，告警 13 项 —— 通过（含告警）`；孤立文档 2 项均在 `docs/design/` |
| `grep -n "ASTER-ACCOUNT-UNCONFIGURED" apps/desktop/dist/main/index.js` | 0 | 命中 `:9284`（折叠后的单行三元），作为 §3.3 文本级证据 |
| `python3 -c "import json,…config/external-deps.manifest.json"` | 0 | `idp.dingtalk.modes = {development:'mock',test:'mock',production:'real',default:'real'}` |

**关于仓库体检的明确回复**：`scripts/gates/repo-hygiene.mjs:199-204` 的孤立文档判定只遍历 `docs/**.md`（且 `:184` 把 `reports/` 从"引用语料"中排除），目录索引要求只作用于 `docs/`（`:125-132`、`:148-153`）。因此 **`reports/risk/` 下新增文件不会被体检标为孤儿，也不会要求 `reports/risk/README.md`**；本次未因此改动 `reports/README.md`（该文件由另一代理持有）。**写完本报告后复跑 `node scripts/gates/repo-hygiene.mjs`：退出码 0，`结果：错误 0 项，告警 13 项 —— 通过（含告警）`，告警集合与写入前逐字相同（11 项超长文档 + 2 项 `docs/design/` 孤立文档），本文件未被列入任何告警。**

---

## 4. 选项对照（含本次新识别的选项 4）

| 选项 | 做什么 | 代码影响面 | 测试/锁影响 | 门禁影响 | 代价 | 不可逆性 | 与 §13.3/§13.9 精神契合度 |
|---|---|---|---|---|---|---|---|
| **1. 把"打包事实"变成宿主的显式注入依赖** | `AutomationHostDeps` 增 `runProfile?: 'development' \| 'packaged'`（或 `allowMockLicenseExemption?: boolean`）；`:128` 条件叠加该事实 | 仅 `automation-host.ts`（deps 接口 + `resolveGate` 一处）与 `index.ts:493-516` 装配（值可由 `index.ts:231` 的 `packaged` 直接给出，复用"运行形态单点口径"） | **必改锁**：`harness()`（`:61-95`）无该注入位；AC-52-10 需显式声明开发态，否则默认取保守 `'packaged'` 会让 `:301` 的 `succeeded` 断言失败 → 需 verifier 工单重建锁 | `package-hygiene` 分类结果不变（行内含 `?` 仍为 transport）；`gates-manifest` 不受影响 | 动 DI 面与契约注释；`index.ts` 是多人高频文件 | **低**（纯代码 + 一次锁重建，可 `git revert`） | 高：例外判定改读**原始运行事实**，不再读派生量；业务代码不再"以 mock 为准许可条件" |
| **2. 默认 fail-closed**：许可闸遇 mock 一律抛 `ASTER-DEP-MODE-ILLEGAL`（或返回 `allowed=false, reason='license'`） | 直接删掉 `:128` 右侧的 `&& me.mode === 'mock'` 放行分支 | `automation-host.ts` 一处 + 错误码使用（`ASTER-DEP-MODE-ILLEGAL` 已登记于 `packages/contracts/src/errors.ts:165`，**不需要新增错误码**，不触契约破坏性变更） | **必改锁且是改断言语义**：AC-52-10（`:286-302`）期望 `succeeded` 会被推翻，等于修订 spec/52:238 规则 4 与 `docs/spec/52-自动化模块.md:481` 的验收标准 → 需 spec/52 修订 + verifier 工单 + 可能补录 fixture（AGENTS.md §6 Agent 行为改动条款） | 分类转为 guard（同窗口抛已登记码），文本级体检最干净 | 需要**同时修订规范正文**（spec/52 与 spec/30 之外还要核对 `docs/spec/15` 通道表），流程最长；dev 期体验退化（本地无后台时自动化不可用） | **中**（进程级：改的是对外验收标准与 AC 编号语义，不是代码） | 最高：字面满足 §13.3（业务代码不留 mock 分支）与 §13.9（解析出 mock 即阻断） |
| **3. 收紧谓词**：要求"实际解析出的依赖对象就是 mock 依赖" **且** "构建档位为 development" | 把 `me.mode === 'mock'` 换成由装配根提供的 `isMockDependency && isDevelopmentProfile` 双条件（值仍来自 `index.ts:231` 与 `runtime.resolved.mode`） | `automation-host.ts` 一处 + `index.ts` 装配；改动行数最小 | **仍必改锁**：`harness()` 需要注入这两个事实，AC-52-10 的前置条件要重写；且新增事实仍需 verifier 签 | `package-hygiene` 结果取决于改写后的行形态，存在被判 `executable` 的风险（`:200` 默认类目），须实跑确认（`未验证`，因不能打包） | **业务代码里仍留有许可性 mock 分支**，正是 §13.3/§13.9 精神所反对的；只是"分支条件更严" | 低 | 中低：治标；把"宽"改成"窄"，红线仍在原地 |
| **4.（本次新识别，供裁决）例外上移到装配根，宿主只消费一个许可决定** | 宿主不再看 `mode`：`AutomationHostDeps.gate` 增一个由装配根计算的 `licenseDevExemption: boolean`（`index.ts` 里按 `!packaged && adminBaseUrl 未配置` 求值），`:128` 改为 `code === 'ASTER-ACCOUNT-UNCONFIGURED' && deps.licenseDevExemption` | `automation-host.ts` 一处 + `index.ts` 一处（判定逻辑集中到"组合根本就知道运行形态"的地方，与 §2.3.1"环境差异只允许出现在解析/装配层"完全同构） | **必改锁**：同选项 1（`harness()` 增注入位、AC-52-10 改前置）；但**断言语义（dev 例外放行 → succeeded）保持不变**，属"加法式"锁重建，verifier 更易签 | `package-hygiene`：宿主侧不再出现 `=== 'mock'` 字面量，该文件对 mock 扫描**零命中**，无需依赖 transport 归类的解释空间 | 需要一处装配层判定，注意别把 `adminBaseUrl` 读取散开（当前由 `apps/desktop/src/main/ipc/account-host.ts:37-40` 抛出） | **低**（同样可 `git revert`） | 高，且比选项 1 更彻底：红线字面（业务代码无 mock 分支）与精神（例外只在装配层）同时满足 |

【推断】四个选项都绕不开 verifier 工单，差别不在"是否需要签锁"，而在**签进去的是哪一种语义**：选项 2 是"修订验收标准"（减法式），选项 1/4 是"保持验收语义、换事实来源"（加法式），选项 3 是"保持位置、收紧条件"（不变式最弱）。

---

## 5. 推荐选项与理由

**推荐：选项 4（次选：选项 1）；不推荐选项 3；选项 2 只有在技术负责人同时愿意修订 spec/52 规则 4 / AC-52-10 时才成立。**

理由（每条都能回指 §3 的事实）：

1. **可达性已经被守卫链覆盖，风险等级是纵深防御而非漏洞**（§3.3 通路 A/B 与 `dependency-registry.ts:398` 的终局守卫）。所以**不必用选项 2 的"改验收标准"代价**去换一份纸面安全感；选项 2 会连带触发 spec/52 修订、AC 编号语义变更与 fixture 重录，流程成本最高且不可逆性居中。
2. **真正缺的是"运行事实"进入许可判定这一跳**，而 `index.ts:231` 已经算出了唯一的 `packaged` 口径（`runtime-mode.ts` 头注明确"身份、更新、模型档位三处共用此值，禁止各自再读 `app.isPackaged`"）。把例外决定放在装配层，正是这条既有纪律的延伸；放在宿主里让宿主自读 `app.isPackaged` 反而是第 4 处口径分裂，必须禁止。
3. **选项 4 让业务代码里 `=== 'mock'` 归零**（§3.2 表 #9 消失），同时对 `package-hygiene` 不再依赖"同行含 `?` 即算 transport"这种脆弱分类（§3.3 关于 `:9284` 折叠行的观察说明该分类对格式敏感）。选项 1 也接近，但保留 `mode` 作为判定输入之一，红线字面未彻底清。
4. **AC-52-10 的行为期望不变**（仍是"开发态、后台未配置 → 自动化可跑"），因此锁重建属加法式，verifier 复核面小。
5. 选项 3 明确不推荐：它同时改动锁、又保留许可性 mock 分支，得到的是最弱不变式，代价与收益不匹配。

---

## 6. 待决问题清单（需要谁来签、要什么票据）

| # | 待决问题 | 决策人 / 签字 | 需要产出的票据或动作 | 若搁置的后果 |
|---|---|---|---|---|
| Q1 | 本项是否构成 §13.3 违规（还是"依赖层已守卫，属可接受纵深缺口"）？ | 技术负责人 Sam（@sam） | 在 ADR 记录（`docs/spec/17-ADR记录.md`）新增一条或引用 spec/30 §2.3.1 追加裁决；spec/30 §8 有 v0.2 裁定表格式可循（`docs/spec/30-外部依赖仿真与真实切换规范.md:602`） | 后续任何"许可闸宽严"改动都会重复争这同一格 |
| Q2 | dev 例外的判定输入是否必须改为**运行形态事实**（选项 1/4），还是继续允许派生的 `mode`？ | 技术负责人 + 发布负责人（E0 判据签字方，`docs/spec/51` §4.3） | 若改：PR 附 `AGENTS.md §8` 自检清单第"权限/审批"项与安全测试 | 保持现状则 `package-hygiene` 的 transport 归类仍靠文本巧合，重构一次就可能变 FAIL（§3.3） |
| Q3 | 是否接受选项 2（改 fail-closed）带来的 **AC-52-10 / spec/52 规则 4 修订**？ | 规范负责人（spec/52 作者域）+ 技术负责人 | spec/52 §5 规则 4、AC-52-10 文本修订 + 该模块验收记录更新（`docs/acceptance/<模块>/`） | 不改规范就直接改代码 = 实现与已归档验收标准冲突（AGENTS.md §9.5） |
| Q4 | **锁文件重建票据**（四个选项都需要） | verifier（任务 #3「verifier 签锁票据重建 tests.lock」已在跟踪，状态 pending） | `node scripts/gates/tests-lock.mjs --update --ticket <verifier工单号>`（`scripts/gates/tests-lock.mjs:53`；无工单号即拒绝写入）。工单需在描述中显式覆盖 `apps/desktop/src/main/host/automation-host.test.ts`（现锁哈希 `b270ce5d…`） | 改动后 `tests-lock --verify` 新增漂移，g0 更红；AGENTS.md §12 禁止"改测试以通过"，无票据即流程偏差 |
| Q5 | 当前 99 项既有锁漂移与本项漂移如何区分？ | verifier + 集成负责人 | 重建锁时按文件分组登记（漂移清单可从 `node scripts/gates/tests-lock.mjs --verify` 输出取得） | 本项改动被淹没在无关漂移里，失去审计链 |
| Q6 | 是否要求补一条"打包态不可达"的集成反例测试？ | 技术负责人 | 建议：`G-INTEGRATION`/`G-SEC` 增一例（`isPackaged:true` + `account` 抛 `ASTER-ACCOUNT-UNCONFIGURED` + `me.mode:'mock'` 注入 → 断言闸关闭/`skipped(license)`）。同样需并入 Q4 票据 | `package-hygiene.mjs:26-28` 已声明"调用图支配性"机器不可证；不补反例就永远只靠人工签核兜底 |
| Q7 | 产物级验证（`package-hygiene --self-test` 之外对真实 `.app`/`.asar` 的 scan、以及 `simulation-exclusion-guard`）由谁、在哪个阶段跑？ | 发布负责人（AGENTS.md §12：打包只在 RC 阶段由发布负责人执行一次） | RC 阶段一次性执行；**功能验收阶段不得写入打包判据** | 若在本项验收里要求打包，违反 §12；若永远不要求，`未验证` 项无人销账 |
| Q8 | `reports/risk/` 是否需要目录索引（`README.md`）？本次 `reports/README.md` 未提及 `risk` 子目录 | 文档索引负责人（该文件另有代理持有，本次未改动） | 若引入索引要求：由索引负责人登记；`repo-hygiene` 现不检查 `reports/`（§3.5），故非阻塞 | 仅影响人finder，不影响门禁 |

---

## 7. 本次改动声明与边界

- **本文档只登记决策请求，未改动任何代码、测试、配置或门禁文件。** 本次全部写操作只有本文件本身：`reports/risk/2026-11-05-NEEDS-DECISION-身份依赖模式判定.md`。
- 未运行、也未允许运行：`pnpm run pack` / `dist:mac` / electron-builder / 重建 `apps/desktop/dist`（任务约束）。因此 §3.3 的产物级判据一律标注为文本级证据或 `未验证`。
- 未执行任何改动型 git 命令（无 add / commit / push / checkout / stash / reset / clean）；`git status --short` 与 `git branch --show-current` 仅为只读查询。工作区在本次取证前已存在他人未提交改动（`apps/desktop/package.json`、`apps/desktop/scripts/build.mjs`、`apps/desktop/src/main/ipc/auth-host.ts`、`apps/desktop/src/main/services/auth/*`、`scripts/gates/package-hygiene.mjs` 及若干新建 gate 脚本），**本报告的行号证据取自当前工作区文本，合并/变基后需按 §3.1–§3.3 的 `file:line` 复核一次**。
- 临时文件仅落在 `/tmp/tl.json`、`/tmp/ph.json`、`/tmp/ph.err`、`/tmp/rh_before.json`，写完本报告后清理。
- 本报告不宣称任何模块"已支持 / 已接入真实服务 / 已解决 E0"；引用 `docs/delivery/2026-11-04-E0-能安装-交付说明.md`、`scripts/gates/simulation-exclusion-guard.mjs:8-14` 仅作为既有登记的现状对照。

作者：Sam（@sam） ｜ 日期：2026-11-05
