# K3-AUTH 第六轮复核（head `738fec4`，范围收窄）

- 复核对象：`origin/feat/auth-identity` @ `738fec4`（单亲 `535d0e9`，PR #11）
- 隔离 worktree：`/private/tmp/auth-identity`；复核后 `git status --porcelain` 为空
- 本轮改动面：仅 3 个文件（`shipped-manifest.test.ts` 新增 57 行；`auth-host.test.ts` +102/-2；`auth-host.ts` +3）
- 复核人：Sam（@sam）　日期：2026-11-03

## 0. 结论

**三态判定：`GREEN`（可合入）。**

> **可合入 ≠ 生产登录可用。** 生产登录仍差：①打包态实机证据（asar 内 `config/` 可解析、`deps.idp.dingtalk` 启动日志）；②生产 `APP_ID`/`APP_SECRET`；③spec/30 §2.2/§2.3 `mode→modes` 裁决（上一轮遗留，本轮未动 spec）。

两项整改均**真修好**（非换句话说的重复断言）：M7 确实读盘上文件、三种改法各自变红；M8 三条断言分别落在不同代码路径（`MODE-ILLEGAL` / `CREDENTIAL-MISSING` / `IPC-UNIMPLEMENTED`），`openBrowser` 0 次是计数器真实观测。

---

## W1 shipped manifest 断言（M7）—— ✅ 通过

**基线**：`npx vitest run apps/desktop/src/main/services/auth/shipped-manifest.test.ts` → **3 passed**。

**我自造的三组反例（原生输出）**

① `production:"mock"`

```
 FAIL … > idp.dingtalk：production/default 必须是 real，仅 development/test 可为 mock
 AssertionError: expected 'mock' to be 'real' // Object.is equality
 Expected: "real"   Received: "mock"
  50|    expect(modes['production']).toBe('real');
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
```

② 删掉整个 `idp.dingtalk` 条目

```
 FAIL … > deps[] 必须包含 idp.dingtalk
 FAIL … > idp.dingtalk：production/default 必须是 real，仅 development/test 可为 mock
 AssertionError: expected undefined to be defined
  47|    expect(entry).toBeDefined();
      Tests  2 failed | 1 passed (3)
```

③ `schemaVersion: 2`

```
 FAIL … > schemaVersion 存在且为 1
  35|    expect(manifest.schemaVersion).toBe(1);
      Tests  1 failed | 2 passed (3)
```

每种改完均 `git checkout --` 还原，`git diff --stat config/` 为 **0 行**。

**关键判断：它读的是盘上文件，不是构造对象 —— 已证。**

把 `config/external-deps.manifest.json` 临时移走：

```
 → ENOENT: no such file or directory, open '/private/tmp/auth-identity/config/external-deps.manifest.json'
 Failed Tests 3
```

报 ENOENT 而非仍绿 ⇒ 路径真实解析到**仓库根**、文件真实 `readFile`（[shipped-manifest.test.ts:15-30](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/shipped-manifest.test.ts#L15-L30)）。✓

小观察（不阻塞）：[:54-55](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/shipped-manifest.test.ts#L54-L55) 允许 `development/test` 为 `undefined`。语义上可接受（缺省回退 `default=real`），但建议收紧为 `'mock'|'real'`，避免“dev 悄悄用真实身份源”被登记为合法。

---

## W2 packaged 三链条（M8）—— ✅ 三条独立成立

`npx vitest run apps/desktop/src/main/ipc/auth-host.test.ts` → **7 passed**（5 旧 + 2 新）。

| # | 断言 | 实测 | 是否“换说法” |
|---|---|---|---|
| ① | `isPackaged=true` + 清单 `production=mock` → `ASTER-DEP-MODE-ILLEGAL`，`openBrowser` 0 次 | 独立 `it`（[auth-host.test.ts:295-329](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/auth-host.test.ts#L295-L329)）：`rejects.toMatchObject({code:'ASTER-DEP-MODE-ILLEGAL'})` + `expect(openBrowser).not.toHaveBeenCalled()` | 否：走终局守卫，与 ②③ 不同路径 |
| ② | `isPackaged=true, env={}` → `real` → 缺凭证 `ASTER-DEP-CREDENTIAL-MISSING` | 同文件 [:249-292](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/auth-host.test.ts#L249-L292)：先断言有凭证时 `resolved.mode==='real'`，再断言 `assembleAuth` 抛 `CREDENTIAL-MISSING` | 否：`CREDENTIAL-MISSING` 只可能出现在 real 路径，语义上已排除 mock |
| ③ | 不注入适配器 → `auth.login` 抛 `ASTER-IPC-UNIMPLEMENTED` | 同文件 [:282-290](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/auth-host.test.ts#L282-L290)：不传 `host` 构造 `createIpcHandlers` | **半独立**：这是 `authHost===undefined` 的**等价仿真**，并非由 ② 的真实失败状态派生。代码层等价性成立（[handlers.ts:104-117](file:///private/tmp/auth-identity/apps/desktop/src/main/ipc/handlers.ts#L104-L117) `pick()` 返回 `undefined` → `unbound`），可接受；若追求端到端，可改成“捕获 `assembleAuth` 失败 → 用该状态构造 handlers”。 |

**`openBrowser` 0 次是真观测**：两处均为 `vi.fn()` 计数器 + `expect(...).not.toHaveBeenCalled()`，非“没调用就当 0”的推断。✓

**我自补的情形（他们未覆盖）**

- `isPackaged=true` + 清单 `{production:'real', default:'mock'}` → 实测 **`mode=real`**（`production` 键先命中，`default` 不参与）。
- `isPackaged=true` + 清单仅 `{default:'mock'}`（无 `production` 键）→ 实测 **`ASTER-DEP-MODE-ILLEGAL`**（回退 `default` 后仍被终局守卫拒）。

```
[R6-W2a] production=real/default=mock → mode=real
[R6-W2b] 仅 default=mock → ASTER-DEP-MODE-ILLEGAL（fail-closed）
  ✓ __k3_r6_w2.test.ts (2 tests)
```

**我的意见**：运行时行为**合理**——`envName` 在打包态恒为 `production`（`resolveEnvName`），`default` 只是未命中回退；`real` 命中优先，不构成 fail-open。但 `default:"mock"` 本身是**危险信号**（一旦未来出现新 envName 即回落 mock，虽仍会被终局守卫拦住）。M7 已把交付清单钉成 `default:'real'`，够了；若要更严，可在 `readManifestMode` 里对 `required=true` 额外拒绝 `modes.default==='mock'`（低优先级，非阻塞）。

---

## W3 回归（抽样）—— ✅ 全部与声明一致

| 项 | 实测 | 判定 |
|---|---|---|
| 全量 `g1` | **92 files / 836 tests passed**（3.64s；含我临时用例时为 93/838，删除后复跑得 92/836） | ✓ |
| 7 包 `evidence-verify` | `27267be / cbf7e3c / adedead / c83839e / 2ae575e / 4ed0bc4 / d329876` 逐个 exit 0、`"ok": true` | ✓ |
| `tests.lock` 相对 `46a46d1` | `git diff … -- tests.lock.json` → **0 行（零差异、未签）** | ✓ |
| `tests-lock --verify` | `ok=false locked=23 checked=162 testFiles=101 drift=143`（142→143，新增 `shipped-manifest.test.ts`） | ✓ 如实记账 |
| 抽查①：dev `login→me→logout` 无 token | 7 例全过，M5 端到端用例仍绿（响应/日志扫 `accessToken`/`refreshToken`） | ✓ |
| 抽查②：F1 非布尔变体 | [dependency-registry.test.ts:424-447](file:///private/tmp/auth-identity/apps/desktop/src/main/services/auth/dependency-registry.test.ts#L424-L447)：`null/'true'/1` → `real` + 恰好 1 条 `ASTER-DEP-PACKAGED-UNKNOWN` warn，用例通过 | ✓ |
| 抽查③：`ipc-ledger` | `contract=19 / preload=19 / mainOnly=0 / preloadOnly=0 / contractMissing=0` | ✓ 19/19/19 |
| 未触碰 `docs/spec/**` | `git diff 46a46d1 738fec4 -- docs/spec/` → 空 | ✓ |
| 未改 `.gitignore` / `tests.lock.json` / `package.json` | 同上 diff 空 | ✓ |
| 未跑 electron-builder | 全仓 `package.json` 无 `electron-builder` 依赖/脚本；本轮无 `dist`/安装产物变更 | ✓ |

---

## 集成方遗留项（与上一轮一致，本轮未消化）

1. **打包态实机证据（必补）**：asar 内 `app.getAppPath()/config/external-deps.manifest.json` 是否可解析 + 启动日志 `deps.idp.dingtalk`。
2. **spec/30 §2.2/§2.3 裁决（必补）**：`mode` → `modes: Record<envName, DepMode>`，建议合并前由项目负责人一次落笔，勿再挂账。
3. **K8 `kind:"update-feed"`**：需先扩 `depKind` 闭集（[spec/30:67](file:///private/tmp/auth-identity/docs/spec/30-外部依赖仿真与真实切换规范.md#L67)），否则 K8 条目会被清单校验拒。
4. **`tests.lock` 签字**：`drift=143`，本分支按纪律未签，合体后统一签。
5. 上一轮已列项仍在：删 2 条死码（`ASTER-WORKSPACE-STORE-CORRUPT`、`ASTER-SETTINGS-INVALID`）；`ASTER-FS-NOT-DIRECTORY` 归 K1/INT-01 收口；34/38 通道口径出处待集成方给行号。

**新增小项（不阻塞）**：M7 收紧 `development/test` 断言（去掉 `undefined`）；M8 第 ③ 条改为由 ② 的真实失败状态派生（端到端化）。

## 复核纪律声明

- 自造用例 `__k3_r6_w2.test.ts` 已删除；`config/external-deps.manifest.json` 三次改坏均已还原（`git diff` = 0）；`git status --porcelain` 为空。
- **未提交、未推送、未合并、未签 `tests.lock.json`。**
