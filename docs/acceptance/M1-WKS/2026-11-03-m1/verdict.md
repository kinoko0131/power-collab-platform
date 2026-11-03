# M1-WKS 模块验收报告（2026-11-03）

- **验收对象**：PR #5，分支 `feat/m1-workspace`，基线 `fd61e12`，HEAD `2d93396`（34 个提交）
- **隔离环境**：`git worktree add --detach /tmp/m1-accept origin/feat/m1-workspace`；基线对照 `/tmp/m1-base` @ `fd61e12`
- **未触碰**：`/tmp/m1-workspace`（实现方工作树）
- **验收方式**：全部结论基于验收方自跑与自写对抗用例，不采信实现方报告
- **结论**：**PENDING-FIX**（不可合并；库层质量高，但门禁与用户级验收未闭环）

> 严格按 `spec/33` §4.4 的九项判据读，`AG-1`（证据包可机读复算）与 `AG-5`（tests-lock 无漂移）均不满足，已达「不通过 / RED」的硬条件。本报告按用户指定的二态口径记为 **PENDING-FIX**，语义等价于「不通过、需修复后再验」。

---

## 0. 事实基线（我自己跑的）

| 项目 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 测试 | `vitest run` | **0** | **27 文件 / 227 用例全通过**（15 个 M1 新测试文件 / 130 用例 + 12 个既有文件 / 97 用例） |
| tsc(node) | `tsc -p tsconfig.node.json --noEmit` | **0** | 无错误 |
| tsc(renderer) | `tsc -p tsconfig.renderer.json --noEmit` | **2** | 1 条 `TS2430`（详见 §5.1） |
| prettier | `prettier --check`（52 个变更文件） | **1** | **19 个 M1 文件未格式化** |
| eslint | `eslint .` | **0** | 无错误 |
| tests-lock | `tests-lock --verify` | **1** | `locked=23 checked=46 drift=23`（其中 **15 个属 M1**，8 个为基线已存在） |
| 覆盖率（全局口径） | `vitest run --coverage` | **0** | 全量 **92.97 / 82.73**；`coverage-core` **exit 0**，5 个核心文件全过（最低 `router.ts` 分支 97.72%） |
| 覆盖率（M1 口径） | 报告 §4.3 的 CLI include 参数 | **0** | **91.83 / 85.1**（复算成功；报告写 85.12 属舍入差异） |
| 变更面 | `git diff --stat fd61e12..HEAD` | — | **52 文件 / +6780 / −0** |
| frozen 安装 | `pnpm install --frozen-lockfile` | **0** | 但工作树内 `pnpm-lock.yaml` 被规范化，补入两个新包的空 importer（见 §5.3） |

证据：[02-vitest.txt](logs/02-vitest.txt)、[03-tsc-node.txt](logs/03-tsc-node.txt)、[04-tsc-renderer.txt](logs/04-tsc-renderer.txt)、[05-prettier.txt](logs/05-prettier.txt)、[06-eslint.txt](logs/06-eslint.txt)、[07-tests-lock.txt](logs/07-tests-lock.txt)、[08-gates.txt](logs/08-gates.txt)、[10-coverage-global.txt](logs/10-coverage-global.txt)、[11-coverage-m1.txt](logs/11-coverage-m1.txt)

**更正实现方两处事实**：
1. 报告 §4.5 称「`tsc` renderer `TS2430` 在基线 `fd61e12` 上同样存在」——**不成立**。我在 `/tmp/m1-base` 实跑同一命令 **exit 0**；把 M1 新增的 3 个 renderer `*.test.ts` 临时移出后，分支同命令也 **exit 0**。该错误由 M1 引入（见 §5.1）。
2. 「27 文件」是 vitest 测试文件数，不是 PR 变更文件数；变更面为 **52 文件**。

---

## 1. 路径防护对抗（M1 核心安全面）

自写 4 个对抗文件、**63 条用例全部通过**（其中路径守卫 33 条，远超要求的 15 条）。运行方式为独立配置 `.accept/vitest.accept.config.ts`，不污染仓库既有测试。证据：[09-accept-adversarial.txt](logs/09-accept-adversarial.txt)。

| 组 | 用例 | 结果 |
|---|---|---|
| A 词法围栏 | `..` 单/多层、绝对路径、兄弟前缀 `/ws` vs `/ws-evil`、根自身、`%2e%2e`/`%2e%2e%2f`、`..%5c..`、反斜杠 `..\..`、`//server/share`（UNC）、`\\server\share`、`C:\Windows`、`file:///etc/passwd`、NUL、非字符串、尾随空格、空串 | **14/14 fail-closed** |
| B 符号链接 | 指向外部目录/文件、经符号链接父目录写入新文件、环状链接、指向根自身、指向 `.git` 的写操作 | **7/7 拒绝或安全归一** |
| C `.git` 写保护 | `.git/config`、`src/.git/index`、**APFS 大小写折叠 `.Git`**、`.gitignore`/`.github` 不误伤、读操作不误伤 | **5/5 符合预期** |
| D 多根 | 第二根命中且 `rootIndex` 正确、跨根 `..` 穿越、空根、不属于任何根 | **4/4 fail-closed** |
| E 大小写折叠 | 根路径大小写变体、越界路径大小写变体 | **2/2** |
| F 事实核查 | `lstat` 可识别符号链接 | 1/1 |

**判定：真正 fail-closed。** 关键机制均经得起对抗：
- 包含判定用 `path.relative` 而非字符串前缀，`/ws` 与 `/ws-evil` 不会被误认同；
- `realpath` 消解符号链接，`realTarget` 参与二次包含判定，逃逸链接无法穿透；
- `.git` 保护基于 **realTarget** 的相对路径，因此 macOS APFS 上 `.Git/config` 会被归一为 `.git/config` 并拦截；
- NUL 在入口直接拒绝；编码穿越不做解码，按字面量落盘为「找不到」，不产生越界。

**非阻塞观察**（不影响 fail-closed，但应记录）：
- `allowMissing` 只对「直接父目录已存在」生效；多级尚不存在的目录（如 `.github/workflows/`）返回 `NOT-FOUND`。安全但功能受限。
- `.git` 写保护在 `realpath` 之后判定：当 `.git` 目录不存在时，写 `.git/config` 得到 `NOT-FOUND` 而非 `READ-ONLY`，属错误码语义不一致，安全无碍。
- 读操作不阻断 `.git` 路径（仅写保护），与 `spec/12 §7.4` 的「写保护」措辞一致。

---

## 2. 原子保存故障注入

自写 14 条用例，**全部通过**。用 `vi.mock('node:fs/promises')` 在临时文件写入 / `fsync` / `rename` 三处注入故障，另用真实只读目录制造 `EACCES`。

| 场景 | 期望 | 实测 |
|---|---|---|
| 写入临时文件时 `ENOSPC` | 原文件字节不变、无半写、临时文件清理、错误可判定 | `ASTER-FS-DISK-FULL`，sha256 不变，`.aster-tmp-*` 残留 0 |
| `fsync` 时 `ENOSPC` | 同上 | 同上 |
| `rename` 失败 | 同上 | `ASTER-FS-PERMISSION`，sha256 不变，残留 0 |
| 只读目录（`chmod 0555`） | 拒绝写入、原文件不变 | `ASTER-FS-PERMISSION`，残留 0 |
| 基线 sha256 不匹配（外部改动） | `CHANGED` 且不覆盖，回传磁盘 sha | 通过（`details.disk` 正确） |
| 基线一致 | 成功，返回新 sha256，`created=false` | 通过 |
| 打开后文件被删除 | 按冲突处理，不静默重建 | `ASTER-FS-CHANGED` |
| `overwrite=true` | 跳过基线校验 | 通过 |
| 写入 `.git/config` | 拒绝且无临时文件 | `ASTER-FS-READ-ONLY` |
| 非 utf-8 编码 | 拒绝 | `ASTER-FS-ENCODING` |
| 目标是目录 | 拒绝 | `ASTER-FS-INVALID-ARGS` |
| 新建 / 覆盖权限 | 新建可写；覆盖保留原 `0600` | 通过 |

**判定：原子性与回滚路径完整。** 三处注入失败后原文件 sha256 均不变、临时文件零残留，`saveTextFile` 的 `unlink` 回滚在所有失败分支都执行。

**非阻塞观察**：`sha256` 校验与 `rename` 之间没有文件锁，存在理论 TOCTOU 窗口（单用户桌面场景风险低）。

---

## 3. 编码探测

自写 9 条用例全部通过：

- **GBK**（`D6D0 CEC4 B2E2 CAD4`）→ `encoding=gbk`，内容正确解码为「中文测试」，`readOnly=true`，原因 `save-unsupported-encoding`，告警 `encoding-detected-gbk`；
- **UTF-8 BOM** → 正确识别、内容剥离 BOM、可写；
- **UTF-16LE / UTF-16BE BOM** → 正确解码且只读；
- **非法字节序列**（`80 81 FF FE`）→ `encoding=unknown`、`readOnly=true`、原因 `encoding-unknown`、告警 `encoding-detection-failed`，**不会静默变成可写**；
- **二进制（含 NUL）** → `binary`，不返回正文，告警 `binary-preview-skipped`；
- **>5MB** → `too-large` + `truncated`，预览 ≤64KB；
- **sha256 为原始字节哈希**（含 BOM）；
- **目录 / 不存在路径** → `INVALID-ARGS` / `NOT-FOUND`。

**判定：降级路径给出明确状态，不是乱码直出。** 唯一数据形状变化：UTF-8 BOM 文件经「读→改→存」会丢失 BOM（内容语义不变，但 sha256 会变），属低危行为差异，建议在 UI 提示或保存时保留 BOM。

---

## 4. 忽略规则（与 `git check-ignore` 对照）

在临时 git 仓库中同一份 `.gitignore` 上逐条对照，7 条断言 + 23 路径对照表。证据见 [09-accept-adversarial.txt](logs/09-accept-adversarial.txt)。

一致项：否定规则 `!keep.log`（含子目录）、锚定 `/root-only.txt`、`docs/*.md` 不跨层、`**` 零层/多层、转义 `\#` / `\!`、目录限定 `build/out/`、末条覆盖 `!nested/keep.ts`、内置规则不可被 `!` 反选（`.git` / `node_modules`）。

差异仅 3 处，且全部同一类：
```
DIFF ours=false git=true  dist/a.txt
DIFF ours=false git=true  build/out/z.txt
DIFF ours=false git=true  temp/x
```
即「父目录被忽略时，git 会连带忽略其子路径，而匹配器只判定路径自身」。`directory.ts` 在遍历时对被忽略目录做剪枝（[directory.ts](file:///tmp/m1-accept/packages/workspace-fs/src/directory.ts#L144-L161)），因此当前文件树不会泄漏这些子项。**结论：不构成漏洞，但匹配器不可用于「对任意深子路径直接判定」的场景；未来接搜索/索引入口时必须补祖先判定。**

---

## 5. 门禁与工程缺口

### 5.1 实现方必须修（P0）

**S1 — renderer `tsc` 回归（唯一真实类型错误）**
`tsconfig.renderer.json` 的 `include: apps/desktop/src/renderer/**/*.ts` 把 M1 新增的 3 个 `*.test.ts` 收录进来，其 `import 'vitest'` 拉入 `vite` 类型；renderer 工程继承 `skipLibCheck: false`，触发 `vite@5.4.21` 与 `rollup@4.67.4` 的 `Plugin.load` 不兼容（`TS2430`，`exactOptionalPropertyTypes` 相关）。基线为 0，移除这 3 个测试文件后分支也为 0 → **由 M1 引入**。
最小修复：`apps` 侧 `tsconfig.renderer.json` 增加 `"skipLibCheck": true`（与 node 工程一致），或把 `**/*.test.ts` 从 renderer include 排除。**归实现方修**（属实现方工程配置）。

**S2 — prettier 19 个文件不合规**（[05-prettier.txt](logs/05-prettier.txt)）
全部位于 `packages/workspace-fs/**`（15）与 `packages/editor-host/**`（4）。`g0` 的第一步即 `prettier --check`，因此 **g0 必红**。实现方报告只检查了 `features` 子目录，漏检新包。
最小修复：`pnpm prettier --write packages/workspace-fs packages/editor-host`。**归实现方修**。

### 5.2 验收/集成侧待办（P1）

**I1 — tests-lock 漂移**（[07-tests-lock.txt](logs/07-tests-lock.txt)）
`locked=23 checked=46 drift=23`：**15 个为 M1 新增测试文件**，**8 个为基线 `fd61e12` 已存在的 `docs/acceptance/M0-scaffold/**/cases/*.test.ts`**（在 `/tmp/m1-base` 上 `--verify` 同样 exit 1，drift=8）。
按 `spec/33` §6.2.3，实现方**禁止**在同一 PR 同时改 `src/**` 与 `tests.lock.json`（违者记 `tests.lock.tampered`，任务 RED）。因此：
- **M1 的 15 项不是实现缺陷**，应由 verifier 以独立分支 `test/M1-WKS-acceptance` 更新锁文件，或在 `report.json.testsLockWaivers[]` 记录豁免；
- 8 项属 M0 归档遗留，**归集成方修**（补锁或补豁免）；
- 另需指出：`g0` 包含 `tests-lock --verify`，与 §6.2.3 的职责划分存在制度性冲突，建议在 `ops/gates/thresholds.yaml` 里把「任务分支的 drift」改为 waiver 驱动。

**I2 — 覆盖率分母未覆盖新包**
`vitest.config.ts` 的 `coverage.include` 未包含 `packages/workspace-fs/**` 与 `packages/editor-host/**`，所以 **M1 的 3300+ 行实现不进入全局分母**；报告的 91.83/85.12 是临时 CLI 参数口径（我已复算成功），并非仓库配置口径。属**集成/配置待办**（根 `vitest.config.ts` 受锁保护，需带 ticket 变更），**归集成方修**。实现方在报告中已如实披露，不记为实现缺陷。

**I3 — 证据包缺 `report.json`**
`reports/M1-WKS/20261103T040000Z-29cddaa/` 只有 `report.md`、`contract-requests.md`、5 张截图，**无 `report.json`**；`gate:evidence-verify` 裸调用 exit 2、无法机读复算（D1/D3/D6/D7 全部无法取证）。按 `spec/33` §4.5，`report.json` 是证据包的唯一真相，由验收侧 `evidence:collect` 生成。**归集成方/验收侧修**，不记为实现缺陷。

### 5.3 其它观察（不计入阻塞）

- `pnpm-lock.yaml` 未包含两个新包的空 importer：`--frozen-lockfile` exit 0，但会在工作树内规范化锁文件。属仓库卫生问题，建议在实现方 PR 内重生成锁文件。
- `scope` 门禁 exit 1 是**验收方自身产物**（`.accept/*` 与 pnpm-lock）被默认 claim（M0-T04）判越界；M1 无 `claim.json`，因此该门禁对 M1 实际不可用，同 I3 一并由集成侧补。

---

## 6. 断言缺口三条是否属实 + PBC-WKS 判据

### 6.1 三条件事实核查（均已核实为真，证据 [12-facts.txt](logs/12-facts.txt)）

| 断言 | 核实结果 |
|---|---|
| 「Monaco 未接入」 | **属实**。`packages/editor-host/package.json` 无任何依赖（含 `monaco-editor`），`pnpm-lock.yaml` 中 `monaco` 出现 0 次；`monaco-adapter.ts` 仅定义抽象接口，未 import 任何编辑器实现。 |
| 「无 IPC 通道、渲染层用 mock 数据源」 | **属实**。`packages/contracts/src/ipc/registry.ts` 只注册 `appGetVersion`/`appHealth`/`agentPing`；`preload/api.ts` 只有 `app`、`agent` 两个命名空间，**无 workspace / fs 通道**；`renderer/features/demo/workspace-demo.ts` 用内存 mock 数据驱动 DOM 视图。 |
| 「ui-kit token 未落地」 | **属实**。`packages/ui-kit/` 只有 `src/`，**无 `package.json`、无导出入口**；renderer 的 `workbench.css` 自行声明同名 token，未从 ui-kit 引用。 |

### 6.2 我的判据

**用户验收判据（A 级）**：必须能在真实桌面应用壳中完成可观察操作，且边界条件（无权限、断网、无模型、超时）可现场演示；「库 + demo 页 + 单测」不构成通过。设计验收（H 级）另需设计签核。

| 契约 | 库层状态 | 用户级判定 | 阻塞原因 |
|---|---|---|---|
| **PBC-WKS-01** 工作台首页 | 卡片模型 + DOM 视图 + 最近项目可用 | **不通过** | 无 IPC，卡片点击无法进入真实项目；模板 / AI 入口 / 通知 / 帮助四入口缺失 |
| **PBC-WKS-02** 打开本地项目 | 路径防护对抗 33/33 全绿，符号链接/越界/只读目录均正确拒绝 | **不通过（库层通过）** | 无 IPC 无法从 UI 打开；「10 万文件 10s 内出提示」未验证 |
| **PBC-WKS-03** 信任 | `trustState` 默认弃权 + 写操作 fail-closed | **不通过** | 无信任决策 UI、无审计事件、无撤销路径 |
| **PBC-WKS-04** 忽略规则 | 匹配器与 git 语义一致（仅祖先传播差异），内置规则不可反选 | **不通过（库层通过）** | 无规则设置持久化、无「1 次确认重建」、未接搜索/上下文 |

**结论：三条缺口属实；它们使 PBC-WKS-01..04 均无法通过用户验收，但根因是「集成未接线」而非「库实现错误」。** 责任划分：IPC 契约 + preload + renderer 接线 = **集成方**；Monaco 依赖与 editor 接线 = **集成方**（需新增依赖，属根 `package.json` 所有权）；ui-kit 包化 = **集成方**（影响 H 级设计签核，不阻塞 A 级）。库层实现本身未发现功能缺陷。

---

## 7. 阻塞项与最小修复路径（按优先级）

### P0 — 实现方修（不修则不可能 GREEN）

| # | 阻塞项 | 最小修复 | 验证方式 |
|---|---|---|---|
| S1 | renderer `tsc` `TS2430` 回归 | `tsconfig.renderer.json` 加 `"skipLibCheck": true`，或排除 `**/*.test.ts` | `tsc -p tsconfig.renderer.json --noEmit` exit 0 |
| S2 | 19 个文件 prettier 不合规 | `prettier --write packages/workspace-fs packages/editor-host` | `prettier --check .` exit 0 |
| S3 | 无证据包 `report.json`（若按实现方职责交付） | 由 `evidence:collect` 生成并补齐 artifacts/hashes/testsLockWaivers | `gate:evidence-verify <bundle>/report.json` exit 0 |

### P1 — 集成方修（决定能否出 GREEN）

| # | 阻塞项 | 最小修复 | 责任 |
|---|---|---|---|
| I1 | tests-lock drift 15（M1）+ 8（M0 遗留） | verifier 独立 PR `test/M1-WKS-acceptance` 更新锁；或在 `testsLockWaivers[]` 记录豁免 | 集成/验收方 |
| I2 | 覆盖率分母不含 `workspace-fs` / `editor-host` | 带 ticket 修改根 `vitest.config.ts` 的 `coverage.include`，并重设全局阈值 | 集成方 |
| I3 | 证据链（`report.json` + `claim.json`）缺失 | 在 `docs/acceptance/M1-WKS/2026-11-03-m1/` 生成机读包并跑 `evidence-verify` | 集成/验收方 |

### P2 — 集成方修（决定 PBC 用户验收，不阻塞 M1 库出口）

| # | 项 | 最小修复 |
|---|---|---|
| I4 | workspace IPC 通道与 preload 接线 | 在 `packages/contracts` 新增 `fs.*`/`workspace.*` 通道（走契约申请），preload 暴露，renderer 替换 mock 数据源 |
| I5 | Monaco 接入 | 新增 `monaco-editor` 依赖 + `monaco-adapter` 实现与 renderer 挂载 |
| I6 | ui-kit 包化 | 补 `package.json` + token 导出，renderer 改为引用 |

### P3 — 低优先观察
- UTF-8 BOM 读→存丢失 BOM（建议保留或提示）；
- `allowMissing` 多级新目录不支持（安全但功能受限）；
- `.git` 不存在时写 `.git/*` 的错误码为 `NOT-FOUND` 而非 `READ-ONLY`（语义一致性）；
- 原子保存 sha 校验与 rename 之间无锁（TOCTOU，低危）；
- `pnpm-lock.yaml` 缺两个新包 importer（仓库卫生）。

---

## 8. 结论

**PENDING-FIX。**

M1 的库层实现质量可靠：路径防护经 33 条对抗用例证明 fail-closed，原子保存在 3 类注入故障与只读目录下无半写、零残留，编码探测给出明确降级状态，忽略规则与 git 语义一致。测试（27/227）与 node 工程 `tsc`、`eslint` 全绿。

但以下三类使其**不满足出口条件**：
1. **门禁红**：renderer `tsc` 回归（M1 引入，基线为绿）、prettier 19 文件、tests-lock drift 15；
2. **证据链断**：无 `report.json`，`evidence-verify` 无法复算；
3. **用户级验收不可达**：无 IPC、无 Monaco、无 ui-kit 包化，PBC-WKS-01..04 均无法演示。

不需要改设计，也不需要重构。按 §7 先做 S1/S2（实现方，半小时级），再由集成方补 I1–I3，即可重新送验；PBC 级通过需 I4–I6 另行排期。

**未执行动作**：未提交、未推送、未合并。
