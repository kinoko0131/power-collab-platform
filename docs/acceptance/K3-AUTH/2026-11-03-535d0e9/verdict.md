# K3-AUTH 第五轮独立复核（head `535d0e9`）

- 复核对象：`origin/feat/auth-identity` @ `535d0e9`（单亲 `585458d`，PR #11）
- 隔离 worktree：`/private/tmp/auth-identity`（只读使用；本轮自造用例与反例均已删除/还原，`git status --porcelain` 为空）
- 权威证据包：`reports/K3-auth/20261103T034421Z-d329876/report.json`（本轮未重采，仅 `claims/K3-AUTH.json` 随代码更新）
- 复核人：Sam（@sam）　日期：2026-11-03

## 0. 结论

**三态判定：`GREEN`（装配与契约层面可合入）。**

> **GREEN = 代码可合入 ≠ 登录可用。** 本轮只证明「dev 用 mock 身份源可端到端跑通、packaged 仍 fail-closed」；
> 真实钉钉登录仍缺：①打包态实机证据（`app.getAppPath()/config` 在 asar 内未验证）；②生产 `APP_ID`/`APP_SECRET`；③spec 裁决。

上一轮唯一代码级阻塞（manifest 路径在打包产物不可解析）已由 [main/index.ts:127-139](file:///private/tmp/auth-identity/apps/desktop/src/main/index.ts#L127-L139) 的分支化路径 + [build.mjs:68-69](file:///private/tmp/auth-identity/apps/desktop/scripts/build.mjs#L68-L69) 的 `config/` 复制修复；`AuthService` 零装配已由 [auth-host.ts](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/auth-host.ts) 组合根修复。

另发现 **1 项应报的残留缺口**（不阻塞合入，但需一条用例补齐）：仓库清单 `config/external-deps.manifest.json` 的**内容本身没有任何测试断言**（把 `production` 改成 `mock` 后实现方 26 条用例全绿，见 §4）。

---

## V1 dev 装配是否真跑通 —— ✅ 通过

| 检查 | 实测 | 判定 |
|---|---|---|
| 自己重跑实现方 5 例 | `npx vitest run apps/desktop/src/main/ipc/auth-host.test.ts` → **5 passed**（1.03s） | ✓ |
| `mode=mock` | `login` 返回 `mode='mock'`（由 [auth-host.ts:92-93](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/auth-host.ts#L92-L93) `modeOf()` 取自已解析依赖） | ✓ |
| `userId=mock-user-1001` | 我的独立用例断言 `session.userId === 'mock-user-1001'`，与 cassette 回放一致 | ✓ |
| 响应/日志无 `accessToken`/`refreshToken` | 对 `login`/`me` 响应做递归键名扫描（含 `JSON.stringify` 全文匹配）0 命中；`logger` 捕获的 stderr JSON 全文 0 命中 | ✓ |
| `logout` 后 `me` | `me` 返回 `{authenticated:false, mode:'mock', session:null}`；`sessions.currentSession() === null` | ✓ |

**换一种手法证明「mock 不打开真实浏览器」**（不采信实现方「让 `openBrowser` 抛错」）：

- 注入的 `openBrowser` 计数桩：`browserCalls === 0`（mock 路径下从未调用）。
- **回环真实收码**：我在用例内用 `http.get` 拦截 `createMockBrowserOpener()` 的真实请求，实采到
  `http://127.0.0.1:62519/auth/callback?code=mock-auth-code&state=A7UZe9V6G4wAeadjnext_xYq_MtpnYE6Lir6znyKvt4`
  ——即“自模拟”确实经由**真实回环监听**完成授权，而不是绕过回环直接注入会话。
- 实现见 [auth-host.ts:170-199](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/auth-host.ts#L170-L199)：从授权地址取 `redirect_uri`/`state`，补 `code=mock-auth-code` 后 `http.get` 回调。

**「自模拟回环回调」是否只在 dev 生效（后门判定）—— 判定：不是后门，但属间接保证。**

代码层依据（逐条可核）：

1. [auth-host.ts:239](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/auth-host.ts#L239)：`openExternal: resolved.mode === 'mock' ? createMockBrowserOpener() : options.openBrowser` —— 切换依据是**运行解析出的 mode**，不是 `isPackaged`。**故仅凭这一行不能推出「dev 专属」**。
2. 但 packaged 下 `envName` 恒为 `production`：`resolveEnvName` = `isPackaged ? 'production' : ...`（[dependency-registry.ts:182-184](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L182-L184)）。
3. 于是 packaged 若解析出 `mock`，在**到达 opener 之前**即被终局守卫抛错：[dependency-registry.ts:339](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L339) `ASTER-DEP-MODE-ILLEGAL`。
4. `assembleAuth` 抛错被 [main/index.ts:141-156](file:///private/tmp/auth-identity/apps/desktop/src/main/index.ts#L141-L156) 的 `try/catch` 吞成 `deps.idp.dingtalk_failed` 日志，`authHost` 保持 `undefined`，[main/index.ts:184](file:///private/tmp/auth-identity/apps/desktop/src/main/index.ts#L184) 不传 `host.auth`。
5. 此时 `auth.login/logout/me` 仍注册但返回 `unbound(...)`（[handlers.ts:104-117](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/handlers.ts#L104-L117)），**不会**落回 mock。

→ packaged + mock 组合不可达，**自模拟 opener 在打包态不可执行**。判定成立，但**该保证依赖注册表抛错这一间接机制**（`isPackaged` 与 `mode` 两条独立事实通过 envName 耦合）。建议实现方在 `assembleAuth` 里加一条显式断言（`isPackaged && mode==='mock'` 直接拒绝），把间接依赖变成直接防御——列为观察项，不阻塞。

---

## V2 packaged fail-closed 是否被放松 —— ✅ 未放松

自造反例（直接调 `resolveIdentityDependency` / `assembleAuth`，注入临时清单）：

| # | 构造 | 实测 | 判定 |
|---|---|---|---|
| ① | `isPackaged:true` + app root 无 manifest（文件不存在） | `ASTER-DEP-CONTRACT-MISMATCH` | ✓ fail-closed |
| ② | `isPackaged:true` + manifest 无 `$schema`、无 `schemaVersion` | 按 `deps[]` 正常解析 → `real` | ✓ 不构成 fail-open（`$schema` 非必填，不校验不等于放松） |
| ③ | `isPackaged:true` + `deps[]` 存在但缺 `idp.dingtalk` 条目 | `ASTER-DEP-CONTRACT-MISMATCH`（`缺少 idp.dingtalk`） | ✓ |
| ④ | `isPackaged:true` + `deps[]` 里 `production:'mock'` | `ASTER-DEP-MODE-ILLEGAL` | ✓ |
| ⑤ | `isPackaged:true` + `ASTER_ENV=development` | 仍解析 `real`，且 stderr 恰 1 条 `ASTER-DEP-ENV-IGNORED` warn | ✓ dev 宽容未渗透 |

代码层：`readManifestMode(..., required = isPackaged)`（[dependency-registry.ts:121-175](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L121-L175)），**仅 `required=false`（未打包）才允许静默返回 `undefined`**；`missing()` 在 `required=true` 时一律抛 `ASTER-DEP-CONTRACT-MISMATCH`。dev 的宽容逻辑物理上位于 `if (!required) return undefined` 这一行，packaged 分支不可达。✓

---

## V3 六个预留码的到期条件 —— ⚠️ 形式齐备，但 2 条应立刻删

[contract-alignment.test.ts:79-104](file:///private/tmp/auth-identity/packages/model-provider/test/contract-alignment.test.ts#L79-L104) 共 6 条；每条均有「派生不到的原因 / 归属 / 到期条件」，且 [第 77 行](file:///private/tmp/auth-identity/packages/model-provider/test/contract-alignment.test.ts#L77) 明写「**本清单只允许缩短，不允许无条件新增**」。✓ 形式合规。

我的逐条裁定：

| 码 | 应否保留 | 理由 |
|---|---|---|
| `ASTER-WORKSPACE-STORE-CORRUPT` | **立刻删** | 设计上「损坏即返回空数组降级、不阻塞启动」，即**永不抛出**；留着只会掩盖「降级是否该上报」的真实决策 |
| `ASTER-SETTINGS-INVALID` | **立刻删** | 设置域实际走字段级 `SETTINGS-*`（NON_CONTRACT，表单内联提示），该码无任何抛出路径，属死登记 |
| `ASTER-WORKSPACE-EXISTS` | 保留待补 | M1 `create` 冲突分支即将落抛出点，有明确里程碑 |
| `ASTER-INTERNAL-EVENT-SCHEMA` | 保留待补 | 事件总线 schema 校验尚未落地，代码有明确的接入点（M0/M2） |
| `ASTER-WORKSPACE-UNTRUSTED` | 保留待补 | 现复用 `ASTER-FS-READ-ONLY + details.reason='trust_required'`；UI 若要按码引导「信任工作区」则需要独立码，需求真实存在 |
| `ASTER-FS-NOT-DIRECTORY` | **不属 K3**（见下） | — |

**`ASTER-FS-NOT-DIRECTORY` 归属判定：归 K1 / INT-01 契约收口，K3 不背。**

同一件事的两面，实测证据：
- 声明侧：[packages/contracts/src/ipc/host.ts:73](file:///private/tmp/auth-identity/packages/contracts/src/ipc/host.ts#L73) 仍声明旧码 `'ASTER-FS-NOT-DIRECTORY'`。
- 实现侧两处均抛新码：[workspace-fs/src/workspace.ts:82](file:///private/tmp/auth-identity/packages/workspace-fs/src/workspace.ts#L82) `err('ASTER-FS-NOT-A-DIRECTORY')`、[agent-runtime/src/fs/paths.ts:68](file:///private/tmp/auth-identity/packages/agent-runtime/src/fs/paths.ts#L68) `new AgentRuntimeError('ASTER-FS-NOT-A-DIRECTORY',{path})`。
- 该预留条目**自述归属就是 INT-01**，只是被借放进 K3 的 `contract-alignment` 表。K3 本轮未改 `workspace.open`，不应承担此债；但**预留表留在 K3 的文件里，就要写清“转交 INT-01 后删除本行”的到期时间**（当前只写「最迟下一次契约冻结」，无具体里程碑）。

---

## V4 「假通过」是否真修好 —— ✅ 已修好（附 1 项残留缺口）

**我自己造的反例（原始输出）**

A. 把实现方用例内的 fragment `production` 改为 `mock`（临时改一行后立即 `git checkout --` 还原）：

```
 × config manifest modes 映射 > production 解析为 real，development 解析为 mock
   → ASTER-DEP-MODE-ILLEGAL
 DependencyError: ASTER-DEP-MODE-ILLEGAL
   339|    throw new DependencyError('ASTER-DEP-MODE-ILLEGAL', '生产环境禁止…
 Test Files  1 failed (1)
      Tests  1 failed | 1 passed | 19 skipped (21)
```

→ 说明该用例**真的读取 `deps[]` 并真的校验 `modes`**：`production` 被写成 `mock` 时断言会红，不再靠兜底假通过。✓

B. 我自建的对照用例（`__k3_r5_v4.test.ts`，跑后已删除）：

```
[R5-V4a] deps[] production=mock → ASTER-DEP-MODE-ILLEGAL（清单确实被读取）
[R5-V4b] 旧结构 + 清单声明 real → dev.mode=mock（=兜底 mock，清单未被读取）
  ✓ apps/desktop/src/main/services/auth/__k3_r5_v4.test.ts (2 tests)
```

→ 同时复现了旧结构的失败机理：旧的 `dependencies: {...}` 结构读不到，清单声明 `real` 也照样返回兜底 `mock`；新结构下则真正生效。**假通过链已切断。** ✓

**残留缺口（应补一条用例，不阻塞合入）**

把**仓库清单本身** `config/external-deps.manifest.json` 的 `production` 改为 `mock` 后，跑实现方 `dependency-registry.test.ts` + `auth-host.test.ts`：

```
 Test Files  2 passed (2)
      Tests  26 passed (26)
```

即：**shipped manifest 的内容没有任何断言**（两个用例都用 temp fragment，不读仓库文件）。合体时若有人误改清单为 `production:"mock"`，本地测试不会红（虽然运行期仍被 `ASTER-DEP-MODE-ILLEGAL` 拦住，属 fail-closed）。建议补 1 条「加载 shipped manifest → 断言 `idp.dingtalk.modes.production === 'real'`」。

---

## V5 spec/30 §2.3 `mode` vs `modes` —— ⚠️ 待裁记录不如实/不完整；我的意见：**合并前修订，不要挂账**

**spec 原文（`535d0e9` 实测）**

- §2.3 优先级表第 4 行（[spec/30:108](file:///private/tmp/auth-identity/docs/spec/30-外部依赖仿真与真实切换规范.md#L108)）：「仓库清单 `config/external-deps.manifest.json` 的 **`mode` 字段**」。
- §2.3 硬性规则 2（[:114](file:///private/tmp/auth-identity/docs/spec/30-外部依赖仿真与真实切换规范.md#L114)）：「单依赖内只允许一个 `mode`」。
- §2.2 `ExternalDependencyDescriptor`（[:78-90](file:///private/tmp/auth-identity/docs/spec/30-外部依赖仿真与真实切换规范.md#L78-L90)）**根本没有 mode/modes 字段**（只有 `depId/adapterRef/credentialKeys/...` + `resolve(): {mode}`）。

→ **spec 自身不自洽**：§2.2 没有该字段，§2.3 却规定它是“仓库清单的 `mode` 字段”。实现按 `modes: Record<envName, DepMode>`（[dependency-registry.ts:141-175](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L141-L175)）是**在补 spec 的空洞**，不是偏离设计。

**「待裁」记录实况**

- 唯一的书面记录是一句：[claims/K3-AUTH.json:30](file:///private/tmp/auth-identity/reports/K3-auth/claims/K3-AUTH.json#L30) 「实现按 manifest 的 `modes`（按环境映射），spec/30 §2.3 仍写单值 mode：冲突列为待裁，未单方修改 spec」。
- 代码注释 3 行（[dependency-registry.ts:2-6](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.ts#L2-L6)），含“不得单方改回单值”“冲突已提交集成方裁决”。
- **缺**：spec 原文引用（未给行号/未贴原文）、**建议方案**、**影响面**（会影响 K1/K8 各自的清单写法与门禁脚本）。

→ 记录**不完整**：只有“差异 + 上交”，没有“建议 + 影响面”，读记录的人无法裁决。

**我的意见（不只是复述）**

应当**由他们现在就补 spec 修订**，而不是以“待裁”状态过 PR：

1. 程序上只能由项目负责人落笔（[spec/35:217](file:///private/tmp/auth-identity/docs/spec/35-并行开发与文件所有权.md#L217) 明确 `docs/spec/**` 唯一写者），**但“谁落笔”不等于“可以挂账合并”**——正确的做法是：K3 提交一份**可直接粘贴的修订 diff**（含 §2.2 补字段、§2.3 改表第 4 行与硬性规则 2），由项目负责人在**本次合并的同一批次**批准。
2. 挂账的真实代价已可见：`config/external-deps.manifest.json` 是全仓唯一的外部依赖清单，**K1（model）与 K8（updater）都要往里写条目**。若 spec 仍写单值 `mode`，他们会各自再写一遍单值结构，合体时必然出现“两个结构并存 + 静默兜底”（正是本轮 V4 修掉的那类 bug）在同一文件复发。
3. 建议的具体修订口径：`modes: Record<'development'|'test'|'production'|'default', DepMode>`；注明「环境名由运行形态决定（已打包恒 `production`，见 §3.x），未命中回退 `default`，`default` 缺失且 required 时 fail-closed」；§2.3 表第 4 行改为「仓库清单的 `modes` 字段」；硬性规则 2 改为「同一依赖同一环境内只允许一个 mode」。

---

## V6 回归与数字 —— ✅ 全部独立复跑通过

| 项 | 实测（本轮现场重跑） | 判定 |
|---|---|---|
| `g1` 全量 | `npx vitest run` → **91 files / 831 tests passed**（4.02s） | ✓ 与要求一致 |
| 7 包 `evidence-verify` | `27267be / cbf7e3c / adedead / c83839e / 2ae575e / 4ed0bc4 / d329876` 逐个 **exit 0**、`errors: []` | ✓ |
| `tests.lock` 相对 main | `git diff 46a46d1 535d0e9 -- tests.lock.json` → **0 行（零差异、未签）** | ✓ |
| `tests-lock --verify` | `ok=false locked=23 checked=161 testFiles=100 drift=142`（141→142，新增 `auth-host.test.ts`） | ✓ 如实记账，未伪造 |
| F1 双向抽查 | 裸开发（`isPackaged:false`、无 `ASTER_ENV`）→ `mock`；`undefined/null/'true'/1` → `real` + **恰好 1 条 warn**（5/5） | ✓ |
| 16 码无僵尸 | 非测试源码逐码手核，引用各 9–21 处，**零僵尸** | ✓ |
| 证据包 amendments | 相对 `d329876` 仅 `claims/K3-AUTH.json`（+13/−3，notes 追加）；`report.md`/`hashes.json`/各 logs **零改动**；新增 `K3-AMD-07` 只追加 | ✓ 只追加未改写 |
| `ipc-ledger` | `contract=19 / preload=19 / mainOnly=0 / preloadOnly=0 / contractMissing=0`，rc=0 | ✓ **19/19/19** |
| `scope` | `46a46d1..535d0e9` rc=0；claim 已扩至 `apps/desktop/src/main/ipc/`、`preload/`、`build.mjs`、`packages/contracts/src/ipc/`，备注记「16→19」 | ✓ |

**`ipc-ledger` 数字（供集成方使用，务必照抄）**

- 本分支三面 **19 / 19 / 19**（K3 新增 `aster.v1.auth.login` / `auth.logout` / `auth.me`）。
- **合体后已登记应为 34；权威目标 38（含 4 条缺失通道）。**
- ⚠️ 本分支**无法核实 34/38 两个数字的出处**：`docs/spec/15-数据模型与接口清单.md` §7（[:775](file:///private/tmp/auth-identity/docs/spec/15-数据模型与接口清单.md#L775)）仅列 **18** 条通道（且未含 auth），全仓检索无「38 条通道」原文。**请集成方给出行号或权威清单**；同时 `spec/15 §7` 已落后至少 3 条（auth），需同步更新。

---

## 7. 仍待集成方项（GREEN 之下不阻塞合入，但不得对外宣称“登录可用”）

1. **打包态实机证据（必补）**：`app.getAppPath()/config/external-deps.manifest.json` 在 asar/electron-builder 产物内是否可解析，只有 `build.mjs` 复制到 `dist` 的静态证据，**无实机启动日志**。需一次真实打包 + 进程内 `deps.idp.dingtalk` 日志。
2. **spec 裁决（必补，见 V5）**：`mode` → `modes` 的 §2.2/§2.3 修订由项目负责人在**本批次**落笔；建议直接采用 K3 提交的 diff 文本。
3. **K8 `kind:"update-feed"` 补 spec**：`depKind` 闭集（[spec/30:67](file:///private/tmp/auth-identity/docs/spec/30-外部依赖仿真与真实切换规范.md#L67)）现为 7 类，无 `update-feed`；K8 落条目前必须先扩闭集，否则清单校验会拒。
4. **`tests.lock` 签字**：`drift=142`（新增 `auth-host.test.ts`），本分支按纪律**未签**，需集成方在合体后统一签。
5. **V3 两条死码清理**：`ASTER-WORKSPACE-STORE-CORRUPT`、`ASTER-SETTINGS-INVALID` 建议立刻从登记与预留表移除（归 M1 / M3）。
6. **`ASTER-FS-NOT-DIRECTORY` 契约收口**：归 **K1 / INT-01**（[host.ts:73](file:///private/tmp/auth-identity/packages/contracts/src/ipc/host.ts#L73) 声明旧码 vs [workspace.ts:82](file:///private/tmp/auth-identity/packages/workspace-fs/src/workspace.ts#L82) / [paths.ts:68](file:///private/tmp/auth-identity/packages/agent-runtime/src/fs/paths.ts#L68) 抛新码）；K3 不背，但需有人在预留表写明具体到期里程碑。
7. **V4 残留缺口**：补一条「加载 shipped `config/external-deps.manifest.json` 并断言 `production==='real'`」的用例（实现方 5 分钟可加）。
8. **34 / 38 通道口径来源**：见 V6，请给出行号/清单。

## 8. 复核纪律声明

- 本轮所有自造用例（`__k3_r5_*`）已删除，临时修改的 `dependency-registry.test.ts` 与 `config/external-deps.manifest.json` 已 `git checkout --` 还原；`git status --porcelain` 为空。
- **未提交、未推送、未合并、未签 `tests.lock.json`。**

## 附：本轮实测命令（可直接复跑）

```bash
cd /private/tmp/auth-identity
npx vitest run                                        # 91 files / 831 tests
npx vitest run apps/desktop/src/main/ipc/auth-host.test.ts        # 5 passed
node scripts/gates/ipc-ledger.mjs                     # 19 / 19 / 19, rc=0
node scripts/gates/evidence-verify.mjs reports/K3-auth/<pkg>/report.json --allow-empty-reqs  # 7 包 exit 0
node scripts/gates/tests-lock.mjs --verify            # locked=23 checked=161 testFiles=100 drift=142
git diff 46a46d1 535d0e9 -- tests.lock.json           # 空
```
