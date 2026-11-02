# M0-T04 返工证据报告（r2）

| 项目 | 值 |
| --- | --- |
| 任务 | M0-T04（测试与门禁：G0/G1 + 冒烟 E2E） |
| 证据 runId | `20261102T180532Z-9fa5231` |
| 分支 | `feat/m0-scaffold-r2`（基于 `857dc07`，未向原分支追加） |
| 代码提交 | `6819499`（B-01～B-05、R-01）、`9fa5231`（消除 no-skip 自命中） |
| 基线 | `e151385`（仓库无任何 `green/*` tag，未沿用旧包的虚构 tag） |
| 状态 | **待验收（PENDING-ACCEPTANCE）**；本报告不构成验收结论 |
| 环境 | Node 22.15.1、pnpm 9.12.3、Electron 35.7.5、Vitest 2.1.9、Playwright 1.48.2、macOS arm64（Apple M4） |

> 本包为**重新生成**（新 runId），不修改旧包 `20261102T171823Z-857dc07` 的任何字段；
> 对旧包的更正全部记录在 `report.json` 的 `amendments[]` 中。

## 1. 阻断项逐条修复证据

| 编号 | 修复内容 | 证据（命令 → 退出码 / 产物） |
| --- | --- | --- |
| **B-01** | 新增 `.github/workflows/ci.yml`（单 job 串行：checkout → setup-node `22.15.x` → corepack → `install --frozen-lockfile` → `g0` → `g1` → `test:coverage` → `test:e2e` → `build` → `sbom` → `license:check` → 上传 SBOM/覆盖率产物）；新增 `scripts/sbom.mjs`（CycloneDX 1.5）与 `scripts/license-check.mjs` | `corepack pnpm sbom` → **0**，278 个组件，`sbom/sbom.cdx.json`（sha256 `5935d41f…`）；`corepack pnpm license:check` → **0**，扫描 278 包，违规 0；`ci.yml` 经 YAML 解析与阶段顺序逐条自检，required checks 清单（install/g0/g1/coverage/e2e/build/supply-chain）写入文件头注释，并注明「分支保护只能在仓库 Settings 配置，workflow 无法声明」 |
| **B-02** | `vitest.config.ts` 写入真实 `coverage.thresholds`（`lines: 90`、`branches: 75`），把 `router.ts`/`handlers.ts`/`window.ts`/`security.ts` 纳入 `coverage.include`；安全核心单文件 `行≥90 / 分支≥80` 由 `scripts/gates/coverage-core.mjs` 逐文件判定并接入 `test:coverage` | `corepack pnpm test:coverage` → **0**（全局行 92.4% / 分支 81.3%，四个核心文件 100%/97.72%～100%）；**阈值自证**：`--coverage.thresholds.lines=95` → **1**（`ERROR: Coverage for lines (92.4%) does not meet global threshold (95%)`）；`--coverage.thresholds.branches=85` → **1**（`81.3% < 85%`）；`coverage-core --lines 99 --branches 99` → **1** |
| **B-03** | 新增 7 个门禁脚本并接线到 `package.json`：`gate:doctor`、`gate:no-skip`、`gate:tests-lock`、`gate:ipc-ledger`、`gate:secrets`、`gate:scope`、`gate:evidence-verify`；`g0` 串联 no-skip/tests-lock/secrets；生成 `tests.lock.json` | 全部 **0**（见 §2 门禁表）。正反例自测：`gate:tests-lock --self-test` → 0（正例期望 0/实际 0，负例期望 1/实际 1）；`gate:evidence-verify --self-test` → 0（正例 0，篡改日志哈希后负例 1）；`gate:scope` 对 `857dc07..HEAD` → 0（22 个变更全部在 claim 内），同一 diff 换 docs-only claim → 1（越界 22） |
| **B-04** | 证据包以新 runId 重建：`artifacts[]` 25 条、`cases[]` 13 条、`hashes.testsLockSha256` 与 `bundleSelfSha256` 齐备；旧包的 5 类缺陷以 `amendments[]` 逐条记录，未直改旧字段 | `gate:evidence-verify report.json --allow-empty-reqs` → **0**（errors 为空，2 条 warning 见 §6）；所有 sha256 由实际文件计算（§4 复算） |
| **B-05** | 新增 4 份安全核心行为测试：`router.test.ts`（21 例，含来源伪造 6 类、参数非法、**超时中止**（真实 `timeoutMs`，断言 `signal.aborted===true`）、响应 schema 非法、错误码映射、通道注册面）、`handlers.test.ts`（10 例）、`window.test.ts`（11 例，含导航拦截/弹窗拒绝/webview/沙箱开关）、`security.test.ts`（4 例，CSP 与权限拒绝）；`test:security` 不再只跑静态扫描 | `corepack pnpm g1` → **0**（12 文件 94 用例）；`test:security` → 0（50 用例）；四文件单独运行 21/10/11/4 全通过 |
| **R-01** | `guard.ts` 由 `url.startsWith(prefix)` 改为「解析 URL → 仅允许 `file:` → 解码后精确比较 pathname」；补 2 条回归用例（同前缀伪装 `.bak`、目录穿越 `/../../`，另加百分号编码穿越与 query/hash 正例） | 修复前：3 条伪装地址 `startsWith` 全部 `true`（`logs/22-r01-before.log`）；修复后：`guard.test.ts` → **0**，5/5 通过（含新增 2 条回归） |
| **B-06** | 旧记录更正（写入 `amendments[]`，不篡改旧文件）：G1 用例数 45 → **46**（857dc07 实测）；D-04 提交粒度按实测重列；「测试迁移」更正为「新写」 | 实测：`eb94623` 16 文件/+3456、`4f974a6` 13/+560、`91aec2d` 9/+1021、`20485e0` 13/+990、`46ceeb3` 8/+1322、`96395a3` 3/+7/−4、`857dc07` 2/+30/−2，合计 59 文件/+7380/−6；剔除 `pnpm-lock.yaml` 后 4 个提交超 400 行；r2 实测 G1 94 用例 |

## 2. 门禁结果（真实退出码）

| 步骤 | 命令 | 退出码 | 耗时 ms |
| --- | --- | --- | --- |
| 01-install | `corepack pnpm install --frozen-lockfile` | 0 | 397 |
| 02-g0 | `corepack pnpm g0` | 0 | 3058 |
| 03-g1 | `corepack pnpm g1` | 0 | 890 |
| 04-coverage | `corepack pnpm test:coverage` | 0 | 923 |
| 05-e2e | `corepack pnpm test:e2e` | 0 | 2318 |
| 06-build | `corepack pnpm build`（清空 `.turbo` 缓存后执行，日志为 `0 cached`） | 0 | 1350 |
| 07-gate-doctor | `corepack pnpm gate:doctor` | 0 | 293 |
| 08-gate-no-skip | `corepack pnpm gate:no-skip` | 0 | 162 |
| 09-gate-tests-lock | `corepack pnpm gate:tests-lock --verify` | 0 | 159 |
| 10-gate-tests-lock-selftest | `corepack pnpm gate:tests-lock --self-test` | 0 | 200 |
| 11-gate-ipc-ledger | `corepack pnpm gate:ipc-ledger`（契约 3 / preload 3 / main 3，差集 0） | 0 | 150 |
| 12-gate-secrets | `corepack pnpm gate:secrets`（109 文件，0 命中） | 0 | 164 |
| 13-gate-scope | `corepack pnpm gate:scope --claim ops/claims/M0-T04.json --diff 857dc07..HEAD`（22/22 范围内） | 0 | 159 |
| 14-gate-evidence-verify-selftest | `corepack pnpm gate:evidence-verify --self-test` | 0 | 150 |
| 15-sbom | `corepack pnpm sbom --out <证据目录>/sbom` | 0 | 179 |
| 16-license | `corepack pnpm license:check` | 0 | 158 |
| 20-r01-after | `corepack pnpm exec vitest run ... guard.test.ts` | 0 | 430 |
| 21-cases-json | `... --reporter=json --outputFile=.../cases/g1-vitest.json` | 0 | 716 |
| 22-r01-before | `node /tmp/r01-before.mjs` | 0 | 22 |

**预期失败自证（不计入 gates，记入 `proofs[]`）**

| 自证 | 命令 | 期望 | 实际 |
| --- | --- | --- | --- |
| 行阈值调高 | `vitest run --coverage --coverage.thresholds.lines=95` | 失败 | **1**（92.4% < 95%） |
| 分支阈值调高 | `vitest run --coverage --coverage.thresholds.branches=85` | 失败 | **1**（81.3% < 85%） |
| 安全核心阈值调高 | `node scripts/gates/coverage-core.mjs --lines 99 --branches 99` | 失败 | **1**（router 分支 97.72% < 99%） |

## 3. R-01 修复前后对比

旧实现（`857dc07` 的 `url.startsWith(prefix)`）：

```
file:///…/renderer/index.html.bak                     startsWith -> true
file:///…/renderer/index.html/../../evil.html         startsWith -> true   （URL 规范化后实为 …/dist/evil.html）
file:///…/renderer/index.html%2F..%2Fevil.html        startsWith -> true
```

修复后（`guard.test.ts` 新增回归用例，`logs/20-r01-after.log`）：

```
Test Files  1 passed (1)
     Tests  5 passed (5)   // 含 R-01 伪装/穿越 3 条 + query/hash 正例 + 原有用例
```

## 4. 哈希自证

- `hashes.json` 由生成器对每个文件当场计算：`files` 覆盖 25 个 artifact + `gate-results.json`，`testsLockSha256` 取自仓库根 `tests.lock.json` 的真实哈希。
- `hashes.bundleSelfSha256` = `hashes.json` 自身 sha256；`report.json` 与自身因自引用被排除，已在 `amendments[]` 的 `HASHES-MANIFEST` 说明。
- 复算命令（在仓库根执行，路径相对证据目录解析）：

```bash
node -e 'const fs=require("fs"),c=require("crypto"),p=require("path");const d="reports/M0-T04/20261102T180532Z-9fa5231";const r=JSON.parse(fs.readFileSync(p.join(d,"report.json")));let bad=0;for(const a of r.artifacts){const h=c.createHash("sha256").update(fs.readFileSync(p.join(d,a.path))).digest("hex");if(h!==a.sha256){bad++;console.log("MISMATCH",a.path)}};
const tl=c.createHash("sha256").update(fs.readFileSync("tests.lock.json")).digest("hex");if(tl!==r.hashes.testsLockSha256){bad++;console.log("MISMATCH testsLock")}
const bs=c.createHash("sha256").update(fs.readFileSync(p.join(d,"hashes.json"))).digest("hex");if(bs!==r.hashes.bundleSelfSha256){bad++;console.log("MISMATCH bundle")}
console.log(bad===0?"ALL HASHES OK":"FAILED", bad);'
```

执行结果：`ALL HASHES OK 0`（25/25 artifact、tests.lock.json、bundleSelf 全部一致）。

## 5. 覆盖率

| 范围 | 行 | 分支 | 阈值 |
| --- | --- | --- | --- |
| 全局 | 92.4%（1046/1132） | 81.3%（200/246） | 90 / 75 |
| `router.ts` | 100% | 97.72% | 90 / 80 |
| `handlers.ts` | 100% | 100% | 90 / 80 |
| `window.ts` | 100% | 100% | 90 / 80 |
| `security.ts` | 100% | 100% | 90 / 80 |

统计口径见 `vitest.config.ts` 的 `coverage.include`；摘要产物为 `coverage/coverage-summary.json`。
`diffLines` 阈值本期置 0（无 green 基线、未采集），已在 `amendments[]` 的 `DIFF-COV-NA` 声明，不作为通过依据。

## 6. 用例与证据完整性

- G1：12 文件 / 94 用例全通过（`logs/03-g1.log`）；G3：冒烟 E2E 1/1 通过（`logs/05-e2e.log`）。
- `cases[]` 13 条：按测试文件粒度记录，`durationMs` 取自 Vitest JSON 报告，`assertionCount` 为对应文件静态 `expect(` 计数（与验收方既有统计方法一致）。
- `gate:evidence-verify` 结果：`ok=true, errors=[]`，2 条 warning——
  1. `reqs` 为空：M0 任务无对应 F 编号（`REQ-EXEMPT` 记录 + 显式 `--allow-empty-reqs`）；
  2. `signoff.acceptance` 为 `null`：待验收阶段不得伪造验收签名。
- 证据包内不含任何手填哈希、占位签名或伪造截图。

## 7. 未验证 / 遗留（如实列出）

1. `ci.yml` 未在真实 GitHub 运行（本地无远端凭据），只做 YAML 解析与阶段顺序自检；required checks 无法由 workflow 声明，属平台限制。
2. 工作区存在**前序会话遗留**的未提交 `docs/**` 修改与未跟踪 `packages/ui-kit/src/tokens/*.css`，均未纳入 r2 的两个提交；为让本地 `g0` 的 `prettier --check .` 通过，对 3 个未跟踪 CSS 仅做了格式化（未提交、未删除）。
3. `router.ts:127` 的 `timeoutHandle === undefined` 分支不可达，未覆盖；`guard.ts` 的 `decodeURIComponent` 异常分支无行为用例（静态可读，未构造非法转义输入）。
4. 超时为协作式取消：handler 若不消费 `AbortSignal` 无法强制终止（设计如此，已在测试中断言信号已 aborted）。
5. `no-skip` 排除 `docs/**`、`*.md`、`scripts/git-hooks/**`（引用/检测用字样），代码与配置不排除，排除清单随每次输出打印。

## 8. 复现命令

```bash
export PATH=/tmp/node-dl/node-v22.15.1-darwin-arm64/bin:/tmp/m0-shim:$PATH   # 22.15.1 + corepack pnpm shim（turbo 需要）
corepack pnpm install --frozen-lockfile && corepack pnpm g0 && corepack pnpm g1 \
  && corepack pnpm test:coverage && corepack pnpm test:e2e && corepack pnpm build
corepack pnpm gate:doctor && corepack pnpm gate:no-skip && corepack pnpm gate:tests-lock --verify \
  && corepack pnpm gate:ipc-ledger && corepack pnpm gate:secrets \
  && corepack pnpm gate:scope --claim ops/claims/M0-T04.json --diff 857dc07..HEAD \
  && corepack pnpm gate:evidence-verify --self-test
corepack pnpm gate:evidence-verify reports/M0-T04/20261102T180532Z-9fa5231/report.json --allow-empty-reqs
```

## 9. 合规声明

- 未推送 `main`，未 force push，未使用 `--no-verify`，未使用 `ALLOW_*` 绕过钩子。
- 未修改验收方用例/文档（`docs/acceptance/**`、`docs/spec/**`、`test/**`、`fixtures/**`、`perf/**` 均未改动）。
- 唯一跨边界写入：`ops/claims/M0-T04.json`（本任务 claim，`.gitignore` 排除 `/ops/**`，未入库）；`ops/gates/thresholds.yaml` 属验收方保留路径，**未创建**。

作者：Sam（@sam）
