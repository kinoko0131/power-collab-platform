# 独立复核报告：§13.3 仿真实现从发布产物剥离（simulation-exclusion 机制）

> 复核方：独立验收代理（非实现方） ｜ 日期：2026-11-05 ｜ 工作目录：`/Users/samqiu/Downloads/LocalAgent`
> 被复核改动：接缝/替身/构建插件/门禁内核 4 个新文件 + 6 个修改文件（`git status` 实测全部处于**未提交**工作树状态，当前分支为 `chore/v1-baseline-integ-s3`，与任务书所述 `feat/m1-verifiable` 不符）。
> 复核纪律：只读源码与产物，未执行 `pack`/`dist:*`/`build:desktop`/electron-builder，未触碰 `apps/desktop/dist`；构建实验全部在 `/tmp/sim-review`（已清理）。

---

## 判定

**有条件通过**。
条件：下述 H-1 与 M-1…M-4 须在 **E0 取证完成之前**（V1-β 出口）落实整改并复跑本报告对应命令；整改前本模块不得对外宣称"发布产物不含仿真"已机器化闭环。

通过部分（均有本复核的独立复跑证据，不采信实现方声明）：
- 机制四步（单接缝 / fail-closed 替身 / 构建期替换 / 六向门禁内核）在当前树上**逐条实测成立**；
- 现存安装包 `apps/desktop/release/mac-arm64/电力协作平台.app` 的 app.asar sha256 = `18a6cf9173411c257ab26a3f7b86c0e5bbd1652d3c885d92544991e1f...`（完整值 `18a6cf9173411c257ab26a3f7b86c0e5bbd1652d3c885d92544991e1a0f19825`）与 `evidence.json` 登记一致；对其独立复跑 release 模式判定 **PASS**（标记 1 次、5 类载荷 0 命中），并另行用 latin1 原始字节 grep 交叉验证：`mock-auth-code/synthetic-/cassette miss/simulated upstream timeout` 均 0 次，`simulation-excluded-from-release` 1 次，`createMockBrowserOpener` 在场但函数体即替身 `blocked("createMockBrowserOpener")`；
- 包内 `Contents/Resources/config/external-deps.manifest.json` 两处 `production` 均为 `real`（复核命令 `grep -n production <路径>` 实测）。

---

## A. 复跑结果（真实输出摘录）

| 命令 | 结果 |
|---|---|
| `node scripts/gates/simulation-exclusion-guard.mjs --self-test` | `EXIT=0`，11 条判定全过；其中"发布产物：仿真载荷在场"反例用的夹具 `marker=true`（默认），即**"标记在场且载荷在场"确实判 FAIL**（`reasons:["simulation-payload-in-package"]`）——任务书要求验证的组合已被 self-test 覆盖 |
| `node scripts/gates/simulation-exclusion-guard.mjs --expect-simulation-present` | `EXIT=0`，对 `dist/main/index.js`（开发态）判 PASS：5 类载荷全部在场、标记 0 次 → 证明规则有判红能力 |
| `node scripts/gates/package-hygiene.mjs --self-test` | `EXIT=0`，7 条，含"仿真剥离产物判定内核 → PASS" |
| `node scripts/gates/package-hygiene.mjs --require-simulation-exclusion --expect-simulation-present` | `EXIT=0`，编排路径透传正常 |
| `npx prettier --check <9 个改动文件>` | `All matched files use Prettier code style!` EXIT=0 |
| `npx eslint <9 个改动文件>` | EXIT=0（无输出即无告警） |
| `pnpm typecheck` | EXIT=0 |
| `pnpm gate:gates-manifest` | EXIT=0，`"ok": true, "gates": 14, missingScripts: 0, missingCiSteps: 0` |
| `npx vitest run dependency-registry/auth-service/real-mode.test.ts` | 3 文件 53 用例全过 |
| 替身运行期复现：`node --experimental-strip-types --import ./scripts/ts-resolve.mjs` 逐个调用 5 个导出 | 4 个抛 `DependencyError(code: ASTER-DEP-MODE-ILLEGAL, cause 含 simulation-excluded-from-release)`；`createSimulationTransport` 传畸形入参时抛 TypeError（见 L-4） |

---

## B. 绕过狩猎（每条附实验）

实验环境：`/tmp/sim-review/app`，复刻真实文件名（`simulation-provider.ts`/`.release-stub.ts`），直接 import 仓库内 `esbuild-simulation-exclusion.mjs` 的 `simulationExclusionPlugin` 跑 esbuild 0.24（与 apps/desktop 同版）。

| # | 攻击形态 | 实测结果 | 判定链 |
|---|---|---|---|
| A | `import './simulation-provider.js'`（现行写法） | `marker:1 payloads[全部0]` | 替换生效 ✓ |
| B | `import './simulation-provider'`（无扩展名） | `marker:0 payload mock-auth-code=1` → **插件漏网，仿真体进包** | 双兜底：`tsc` NodeNext 直接报错 + 门禁 `simulation-exclusion-marker-missing`（无别处 stub 时）→ 可判红（L-1） |
| C | tsconfig `paths` 别名指向接缝（`'authsim'`） | `marker:0 payload mock-auth-code=1` → **onResolve filter 完全不触发** | 规则 5 源码对账看不见 `'authsim'`（basename 不匹配）；只剩 marker+载荷兜底（M-3） |
| D | 业务代码 `await import('./mock-transport.js')` | esbuild 照常打进仿真体（`cassette miss=1`）；`findDirectSimulationImports` 对该行 **hits=0** | 规则 5 失明，仅载荷硬下限能抓（M-2） |
| E | 正确接缝 + 别名并存（两个实例都进包） | `marker:1 payload mock-auth-code=1` → 门禁按载荷判 FAIL | 载荷下限对未改名字面量有效 ✓ |
| F | `require('./fixture-profile.js')` | `findDirectSimulationImports` hits=0 | 同 D（M-2） |
| G | `ASTER_EXCLUDE_SIMULATION` 取值 | `undefined`/`''`→false；`'0'/'true'/' '`→**抛错中止构建**（实测输出） | 拼错取值 fail-closed ✓；**空串静默不剥离**（L-3） |
| H | pnpm 脚本 `VAR=1 cmd` 前缀 | `/tmp` 最小包 `pnpm run show` 实测 `process.env.FOO === "1"` | macOS/sh 下生效 ✓；Windows cmd/PowerShell 语法不成立 → `dist:win` 在真 Windows 机会**构建即失败**（失败是 fail-closed，但见"无法证明的部分"） |
| I | 全仓值导入扫描 | `mock-transport|fixture-profile` 的价值 `from` 导入仅存在于接缝 + `*.test.ts`（测试不进 bundle）；`createMockTransport/loadIdentityProfile/createScriptedLoopback` 已从 barrel `index.ts` 移除（复核 index.ts:52-59 只剩 `export type`）；全仓 `.mjs/.cjs/.mts` 业务文件数 = 0（`find apps/desktop/src -type f \( -name '*.mjs' -o -name '*.cjs' -o -name '*.mts' \) | wc -l` → 0） | 当前"唯一接缝"声明成立 ✓ |
| J | 签名对账盲区 | `export { createMockTransport } from './mock-transport.js'` 型透传：`exportedValueNames` 不识别 → 实测对真实接缝+真实替身注入该一行后 `judgeSimulationExclusion → ok:true` | 规则 6 失明；实际兜底是发布构建时消费方会因替身缺导出而 esbuild 报错（L-2） |
| K | 载荷字面量"分段拼串" | **现场实证**：现存 .app 的 asar 原文里有 2 处 `"fixtures", "mock", "dingtalk-oidc"` 分段形态（源自 `apps/desktop/src/main/index.ts:242-243`，esbuild 输出为 `path.resolve(process.cwd(), "fixtures", "mock", "dingtalk-oidc")`），而门禁字面量 `fixtures/mock/` 命中为 0 仍判 PASS。该处运行期被 `packaged ? undefined` 守卫、无仿真体，**今日无害**，但它证明字面量硬下限可被"分段/改名"静默降级 | 唯一补偿是规则 3/5/6 的源码漏斗不变量（M-1） |

---

## C. 发现清单（按严重级）

### High
- **H-1 剥离机制没有任何自动化强制点。**
  证据：`apps/desktop/package.json:13-15` 的 pack 链 = `build.mjs && renderer-assets.mjs && electron-builder`，**不含**任何 simulation 判定步骤；`.github/workflows/ci.yml` 只在 `pnpm build`（开发 profile）后跑 `egress-bundle-guard` 真跑（ci.yml:176-177），对 `simulation-exclusion` 只有经由 `gate:package-hygiene`（--self-test，ci.yml:127-128）的**夹具级**内核自测——内核夹具不经过真实 build.mjs 接线，若未来有人把 `plugins: nodePlugins` 从 `nodeBuildOptions` 删掉（apps/desktop/scripts/build.mjs:45），CI 全绿照旧。"直接调 electron-builder 把当前开发态 dist（含全部仿真载荷，实测 `--expect-simulation-present` PASS）装进 .app" 与 "跑 pack 但忘跑 guard" 两条路径都只有**发布负责人手工执行** `package-hygiene.mjs --require-simulation-exclusion <.app>` 才能拦（config/gates.manifest.json:45 的 note 也**未登记**这条新判据，而 2026-11-05 追加 egress 判据时的仓库惯例是登记进同一 note）。
  整改建议：在 pack/dist 脚本末尾追加判定步骤，或 CI 增加"以 `ASTER_EXCLUDE_SIMULATION=1` 构建到 /tmp + guard 真跑"的一步（build.mjs 目前会 `rm -rf` 自身 dist，直接复用不可行，需支持 outfile 覆写或副本）。

### Medium
- **M-1 载荷硬下限可被"分段拼串/改名"静默降级，且现场已有分段形态样本。** 见 B-K。`SIMULATION_PAYLOAD_LITERALS` 声明为"不从源码推导"（simulation-exclusion-guard.mjs:66-76）方向正确，但 esbuild 逐字保留源码字面量形态，`'fixtures','mock'` 这类多参 `path.join` 天然绕过任何整串字面量判定。补偿控制目前只有源码漏斗三规则（3/4/5）。建议：把"包内 `mock`/`dingtalk-oidc` 分段序列"作为补充反模式，或在 `main/index.ts:239-244` 将 dev 路径探测一并收进接缝模块（它是包内仅存的仿真装配选择逻辑）。
- **M-2 规则 5（直连导入对账）对 `await import(...)` 与 `require(...)` 失明。** 实测 `findDirectSimulationImports("const mod = await import('./mock-transport.js')") => 0 hits`（B-D/F）；实现只匹配 `from ['"]`（simulation-exclusion-guard.mjs:116）。当前业务代码无此类写法（grep 证实），但"以后有人新开一条直连路径"的防护声明（脚本头注 24-25 行）只对静态 `from` 成立。
- **M-3 tsconfig `paths` 别名可整体绕过构建期替换。** 实验 B-C：filter `/simulation-provider\.js$/` 作用在**原始 specifier** 上，别名不命中，esbuild 默认解析直达接缝 .ts。当前 `build.mjs` 的 esbuild 调用未配置 tsconfig/paths，且全仓无指向接缝的别名（grep 证实），故为潜在风险而非现行缺陷；但机制文档（插件头注 47-49 行）未如实登记"仅覆盖相对 `.js` 后缀写法"这一边界。
- **M-4 文档/登记未随机制更新（规则文案一致性）。** `docs/spec/30-*.md:237` 仍写"构建脚本按 `fixtures/mock`、`mock-gateway` 路径排除，并在 SBOM 中标记 dev-only"——与实现的"模块替换 + 正向标记 + 载荷下限"不符；AGENTS.md §13.3 的"仿真代码标记 `dev-only`"在 `mock-transport.ts`/`fixture-profile.ts` 源文件中**并不存在**（`grep -rn dev-only apps` 无命中，判定改由 marker 承担，但红线条文与代码字面不符）；`config/gates.manifest.json` package-hygiene 条目未追加 `--require-simulation-exclusion` 判据（见 H-1）。判定逻辑本身确系"只存一份"，未发现规则文本重复。

### Low
- **L-1** 无扩展名 import 绕过 filter（B-B），由 typecheck + marker 缺失双重兜底，非现行缺陷。
- **L-2** 签名对账只认声明式导出；`export {x} from './mock-transport.js'` 透传实测 `ok:true`（B-J）。发布构建会因替身缺导出而失败，属构建兜底而非门禁兜底；与头注"逐字相等"表述不完全对称（simulation-exclusion-guard.mjs:130-147）。
- **L-3** `ASTER_EXCLUDE_SIMULATION=''` 静默视为未启用（isExclusionRequested 对 `''` 返回 false，esbuild-simulation-exclusion.mjs:25），与"不猜取值"的 fail-closed 口径在空值上不一致；pack 脚本内联 `=1` 无法被外部环境覆盖（shell 语义实测），实际暴露面小。
- **L-4** 替身 `createSimulationTransport` 在入参畸形时（`profile.manifest` 缺失）先于 `blocked()` 求值模板串，实测抛 `TypeError`（`code: undefined`）而非 `ASTER-DEP-MODE-ILLEGAL`（simulation-provider.release-stub.ts:52-54）。仍阻断执行，但"每个入口一律抛 DependencyError"的声明在该入口不完全成立；调用点在生产解析链中位于 `loadSimulationProfile` 之后（必先在替身抛错），不可达。
- **L-5** `readBundleText` 的 `.asar` 枚举分支实为死代码：`statSync(target).isFile()` 先行返回原始字节 utf8 文本（egress-bundle-guard.mjs:211-221；实测直传 app.asar 得 `files:['app.asar']` 而非 5 个 JS 成员，guard 输出 `bundleFiles:1` 亦源于此）。对纯 ASCII 标记/载荷的判定结果 today 等价甚至更宽（连 JSON 资产一起扫），但"四形态分别正确解析"的文档口径不实，且 `app.asar.unpacked`（当前不存在）与二进制损坏区段的处理未经验证。
- **L-6** 过程与证据规范：(a) 任务书分支 `feat/m1-verifiable` ≠ 实测分支 `chore/v1-baseline-integ-s3`；10 个改动文件未提交，证据包只锚定工作树、无 commit 哈希，无法事后复现同指纹。(b) `release-stub-runtime-fail-closed.json` 的 `message` 字段装的是 `error.cause` 文本（DependencyError 的 message 实为错误码，实测），字段命名与实现语义不符，易误导复验者。
- **L-7** 扫描边界：`collectBusinessSources` 仅扫 `apps/desktop/src` 的 `.ts`（跳 `.test.ts`/`.d.ts`），未来出现 `.mts/.mjs` 业务文件或 `packages/*` 代码被并入 main bundle 且直连仿真模块时规则 5 不可见（当前均为 0 实例，grep/find 实测）。默认 `--bundle` 仅 `dist/main/index.js`，不含 preload/agent-worker 产物（对 .app 模式则全 asar 文本覆盖）。

---

## 无法证明的部分

1. **剥离包的真实来源**：未重跑 `pack`/`dist:mac`（复核纪律禁止）。现存 .app 与证据哈希一致、判定 PASS，但"该 .app 确由 `ASTER_EXCLUDE_SIMULATION=1` 的 pack 脚本产出而非手工拼装"只能用间接证据（builder-debug.yml 存在、asar 内替身函数体在场）支持。
2. **Windows 出包**：cmd/PowerShell 下 `VAR=1 node` 前缀语法不成立，预期 `dist:win` 在真 Windows 机会构建即败（fail-closed 而非 fail-open），无 Windows 实机，未实测；登记为待实测。
3. **运行期全链路**：替身 5 入口的抛错已由直接调用复现，但"打包态 Electron 真实登录失败路径错误码逐条正确映射到 UI"未验（属 E0/E1 取证范畴，非本脚本冒充）。
4. **文本扫描无法穷尽的动态加载**：运行期反射、字符串拼接 specifier（`import('mock-'+'transport.js')`）在 bundle 层无法证明不存在（门禁头注 31-32 行已如实登记）。
5. `pnpm install` 后 `corepack` 固定 pnpm 9.12 环境下 `VAR=1` 前缀语义与本次 pnpm 11.1.1 实验的一致性（sh 语义层面应一致，未在 9.12 下重跑）。

---

## 结论对实现方四条声明的逐条裁定

1. 单接缝：**成立**（B-I 穷举复跑，仅接缝与替身 `import type`、测试文件在场；barrel 已收口）。
2. fail-closed 替身：**成立**（运行期复现 4/5 入口按声明抛码；L-4 为措辞级偏差）。
3. 构建期替换：**当前写法下成立**（实验 A；但存在 B-C/B-B 两类 specifier 形态盲区与 H-1 无强制点问题）。
4. 六向门禁内核：**成立且能判红**（self-test 11 条含"标记+载荷同在→FAIL"组合、反证模式实跑 PASS、编排透传正常；盲区见 L-2/M-2）。

作者：Sam（@sam）
