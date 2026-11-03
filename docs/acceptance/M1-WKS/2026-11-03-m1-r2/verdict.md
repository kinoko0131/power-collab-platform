# M1-WKS 模块验收报告 · 第二轮复验（2026-11-03）

- **验收对象**：PR #5，分支 `feat/m1-workspace`，基线 `fd61e12`，**HEAD `5b4bf47`**（`gh pr view 5` 与 `git rev-parse origin/feat/m1-workspace` 一致，与摘要记录相符）
- **验收角色**：独立验收方（非实现方）。全部结论来自验收方自跑与自写对抗用例，不采信实现方自述
- **隔离环境**：`git worktree add --detach /tmp/m1-accept-r2 5b4bf47`；未触碰共享主工作树 `/Users/samqiu/Downloads/LocalAgent` 的代码文件（仅新增本报告目录）
- **复验范围**：上一轮 `docs/acceptance/M1-WKS/2026-11-03-m1/verdict.md` 的全部阻塞项 + 用户指定的 6 项必复现 + 门禁与覆盖率自算 + P0 拒因抽查
- **结论**：**PENDING-FIX**

> 按 `spec/33` §4.4 九项判据读，`AG-1`（证据包可机读复算）与 `AG-5`（tests-lock 无漂移）仍不满足，已达「不通过 / RED」的硬条件。本报告按用户指定的二态口径记为 **PENDING-FIX**，语义等价于「不通过、需修复后再验」。
>
> 与上一轮相比：**5 类路径绕过全部无法复现**（37 条自建对抗用例全通过），S1/S2 已真正修复；未闭环的是 **S3（证据包）**，以及上一轮已划归集成方的 **I1（tests-lock）**、**I2（覆盖率分母）**、**I3（claim/scope）**。库层未发现新增缺陷。

---

## 0. 事实基线（我自己跑的，命令均在 `/tmp/m1-accept-r2`）

| 项目 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 依赖安装 | `corepack pnpm install --frozen-lockfile` | **0** | 278 包复用；但锁文件被 pnpm 规范化（见 §5 P3-1） |
| 测试（全量） | `vitest run --config vitest.config.ts --coverage --reporter=json --outputFile.json=/tmp/r2-vitest.json` | **0** | **28 文件 / 242 用例，242 通过、0 失败、0 跳过** |
| 测试（M1 两包） | `vitest run --config vitest.config.ts packages/workspace-fs packages/editor-host` | **0** | **13 文件 / 121 用例** |
| 测试（两包 + renderer） | 同上追加 `apps/desktop/src/renderer/features/files apps/desktop/src/renderer/features/editor` | **0** | **16 文件 / 145 用例** |
| tsc(node) | `tsc -p tsconfig.node.json --noEmit` | **0** | 无错误 |
| tsc(renderer) | `tsc -p tsconfig.renderer.json --noEmit` | **0** | 无错误（S1 已修，见 §1.6） |
| prettier | 见 §5 P3-2：先移出验收方产物，再 `prettier --check .` | **0** | `All matched files use Prettier code style!`（S2 已修） |
| eslint | `eslint .` | **0** | 无错误 |
| no-skip | `node scripts/gates/no-skip.mjs` | **0** | 扫描 164 文件，命中 0 |
| secrets | `node scripts/gates/secrets.mjs` | **0** | allowed=0 |
| ipc-ledger | `node scripts/gates/ipc-ledger.mjs` | **0** | contractMissing=[] |
| tests-lock | `node scripts/gates/tests-lock.mjs --verify` | **1** | `locked=23 checked=47 drift=24`（M1 16 / M0 遗留 8） |
| 覆盖率（全局） | `vitest run --coverage` | **0** | 18 文件 / **1138 行**：行 **92.97%**、分支 **82.73%** |
| 覆盖率（M1 两包） | CLI include `packages/workspace-fs/src/**` + `packages/editor-host/src/**`，排除 `*.test.ts`、`index.ts` | **0** | 13 文件 / **1473 行**：行 **91.85%**、分支 **85.46%** |
| 覆盖率（两包+renderer 纯函数） | 同上追加 3 个纯函数模型 | **0** | 16 文件 / **1694 行**：行 **92.20%**、分支 **85.52%**（复现实现方口径） |
| 自建对抗探针 | `vitest run --config .accept-r2/vitest.accept.config.ts` | **0** | **37 条全部通过**（见 §1） |
| 变更面 | `git diff --stat fd61e12..HEAD` | — | **83 文件**（源码/测试 47 + 报告 36；其中 `tsconfig.renderer.json` 是唯一被修改的既有文件）；**未修改任何既有测试**、未改 `tests.lock.json`、未改 `vitest.config.ts` |

---

## 1. 用户指定的六项必复现（验收方自建用例，非实现方自述）

探针文件：`/tmp/m1-accept-r2/.accept-r2/probes.test.ts`（独立配置 `.accept-r2/vitest.accept.config.ts`，不进入仓库测试、不提交）。`vi.mock('node:fs/promises')` 记录所有 `readFile/open/stat` 实参，用于证明**零读取外部内容**；并以「合法读取」对照组证明 spy 生效。

复现命令与退出码（在 `/tmp/m1-accept-r2`）：

```bash
./node_modules/.bin/vitest run --config .accept-r2/vitest.accept.config.ts --reporter=verbose
# EXIT=0；Test Files 1 passed；Tests 37 passed (37)
```

### 1.1 符号链接逃逸 → 拒绝且零读取（通过）

构造 `ws/link -> outside/` 与 `ws/secret-link.txt -> outside/secret.txt`，外部文件内容为 canary `CANARY-OUTSIDE-SECRET`。

| 用例 | 实测 | 结果 |
|---|---|---|
| 读 `link/secret.txt` | `ASTER-FS-OUTSIDE-WORKSPACE`；fs 调用记录中**无任何** `outside` 路径的 `readFile/open/stat`；返回对象序列化后不含 canary | 通过 |
| 读文件级链接 `secret-link.txt` | 同上，零读取 | 通过 |
| 写 `link/pwn.txt` | `OUTSIDE-WORKSPACE`；`outside/` 目录仍只有 `secret.txt`，无新文件 | 通过 |
| 写 `link/existing.txt`（`overwrite`） | `OUTSIDE-WORKSPACE`；外部未生成文件 | 通过 |
| 读目录根 | `link` 作为 `symlink` 叶子呈现，不展开、不泄漏外部文件名 | 通过 |

单组复现：`... -t '符号链接逃逸'` → **EXIT=0**。

### 1.2 `/tmp/ws-evil` 不被当作 `/tmp/ws` 子路径（通过）

```bash
... -t '兄弟前缀'        # EXIT=0
... -t '/tmp 真实路径'   # EXIT=0
```

- `isPathInside('/tmp/ws', '/tmp/ws-evil') === false`；`'/tmp/ws-evil/x.txt'` 亦为 false。
- 真实 `/tmp` 场景（`/tmp` 是 `/private/tmp` 的符号链接）：`openWorkspace('/tmp/<tag>/ws')` 的 `realRootPath` 实测为 **`/private/tmp/<tag>/ws`**，根同时保留展示路径；`resolveInsideRoot(root, '/tmp/<tag>/ws-evil/x.txt')` 返回 `OUTSIDE-WORKSPACE`。
- 从 `ws` 用相对穿越 `../ws-evil/x.txt` 同样拒绝。

### 1.3 `/a/../../etc/passwd` 必须拒绝（通过）

```bash
... -t '词法穿越'   # EXIT=0
```

覆盖 `../../etc/passwd`、`/a/../../etc/passwd`、`/etc/passwd`、`..`、`../ws-evil/x.txt`、`a/../../../etc/passwd`、`..\..\etc\passwd`、`%2e%2e/%2e%2e/etc/passwd`、`link/../../etc/passwd` —— 全部 `OUTSIDE-WORKSPACE` 或 `NOT-FOUND`（fail-closed）。空串解析为根自身且 `relativePath=''`（不越界）；NUL 与非字符串返回 `ASTER-FS-INVALID-ARGS`。

### 1.4 `.git/config` 写入必须阻断（通过）

```bash
... -t '.git 写保护'   # EXIT=0
```

| 用例 | 实测 |
|---|---|
| 写 `.git/config` | `ASTER-FS-READ-ONLY`，原文件内容未变 |
| 写 `src/.git/index`（嵌套） | `ASTER-FS-READ-ONLY` |
| 写 `.GIT/config`（APFS 折叠） | `ASTER-FS-READ-ONLY`（realpath 归一为 `.git` 后按 **realTarget** 判段名） |
| 写 `.gitignore` / 解析 `.github/...` | 不误伤（后者因多级目录不存在返回 `NOT-FOUND`，安全方向） |
| 读目录 `.git` | `ASTER-FS-READ-ONLY`（读单个文件 `.git/config` 放行，与 `spec/12 §7.4` 的「写保护」措辞一致） |

### 1.5 大小写折叠一致性（APFS，行为统一）（通过）

```bash
... -t '大小写折叠'   # EXIT=0
```

- `isPathInside` 在 `darwin` 上恒定按小写折叠：`ws` 与 `WS` 同根判定一致；`ws` 与 `ws-evil`、`WS-EVIL` 均判不包含；反向父/子关系正确判 false（非恒真）。
- `resolveInsideRoot(root,'a.txt')` 与 `'A.TXT'` 返回**同一 `absolutePath`**、`relativePath` 均为磁盘真实大小写 `a.txt`。
- 子目录大小写变体读 `subdir/b.txt` 与 `SUBDIR/B.TXT` 均得同一内容，`path` 均归一为 `SubDir/b.txt`。
- 以 `A.TXT` 覆盖写入后，目录内 `a.txt` 仍**只有 1 个**，无副本。
- 以大小写变体 `WS` 打开工作区，`realRootPath` 实测与磁盘一致（`.../ws`）。

### 1.6 上一轮 P0-1/P0-2/P0-3（即 S1/S2/S3）逐条复现

| 上轮项 | 复现命令 | 退出码 | 本轮判定 |
|---|---|---|---|
| **S1** renderer `tsc` 回归 | `tsc -p tsconfig.renderer.json --noEmit` | **0** | **已修**。修复为 `skipLibCheck: true`（与 node 工程一致），基线严格项 `strict/noUncheckedIndexedAccess/exactOptionalPropertyTypes` 均未放宽（`tsconfig.base.json` 未改，`git diff` 仅 `tsconfig.renderer.json` 1 文件）。反向验证 `tsc -p tsconfig.renderer.json --noEmit --skipLibCheck false` → **1**，唯一错误在 `node_modules/.../vite/dist/node/index.d.ts`（TS2430），**自有源码错误数 = 0**，未掩盖 M1 代码缺陷 |
| **S2** prettier 不合规 | 移出验收方产物后 `prettier --check .` | **0** | **已修** |
| **S3** 证据包无 `report.json` | `node scripts/gates/evidence-verify.mjs reports/M1-WKS/<bundle>/report.json` | 见 §2 | **未闭环**（详见 §2） |

---

## 2. S3 证据包：三个包逐一核验（未通过）

```bash
# 在 /tmp/m1-accept-r2
node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261102T203221Z-dcb58ba/report.json; echo $?
# 0  （但 report.git.headSha=dcb58ba ≠ 交付 HEAD 5b4bf47）

node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261103T040000Z-29cddaa/report.json; echo $?
# 2  （证据包不存在：该目录只有 report.md + 5 张截图，无 report.json）

node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261103T043000Z-08626e9/report.json; echo $?
# 1  （校验失败 6 项：01~05-workbench/loading/...png 与 report.md 均不存在）

node scripts/gates/evidence-verify.mjs --self-test; echo $?
# 0  （门禁自身可工作，排除「门禁坏了」的解释）
```

事实：

1. 唯一通过机读复算的包 `20261102T203221Z-dcb58ba` 的 `git.headSha = dcb58ba`，**不等于交付 HEAD `5b4bf47`**；`dcb58ba..5b4bf47` 仅含 `reports/` 18 个文件（代码零变化），故对代码结论仍有效，但**证据与交付提交未绑定**，不满足 `spec/33` §4.5 的唯一真相要求。
2. 该包自身记录 `G7: fail/1`（tests-lock drift），即证据包如实记录了 g0 红。
3. `...043000Z-08626e9` 是修复后（`skipLibCheck` 之后）的采集，但 **artifacts 引用 6 个未入包的文件**（截图与 `report.md` 只给了 sha，没有实体），且其 `G4: fail/2` 记录的是修复前的 renderer `tsc` 失败；`G5` 才是 skipLibCheck 复测。**修复后的全量证据没有重新采集**。
4. `...040000Z-29cddaa` 只有 `report.md` + 5 张截图，**无 `report.json`**，裸调用 exit 2。

> 结论：S3 仍未闭环。实现方新增的两个包（0400、0430）一缺 `report.json`、一缺 6 个 artifact；合格包未绑定最终提交，且记录了 G7 fail。

---

## 3. 覆盖率自算与分母核对（可信，但仓库口径仍不足）

| 口径 | 文件数 | 行分母 | 行% | 分支分母 | 分支% |
|---|---|---|---|---|---|
| 仓库全局配置（`vitest.config.ts`） | 18 | 1138 | 92.97 | 249 | 82.73 |
| M1 两包（我排除 `*.test.ts` 与 2 个 `index.ts`） | 13 | 1473 | 91.85 | 509 | 85.46 |
| 两包 + renderer 3 个纯函数模型（复现实现方口径） | 16 | 1694 | 92.20 | 594 | 85.52 |

- **用例数我自己数**：全量 28 文件 / 242 用例（上轮 27/227；新增 1 文件 15 用例 = `path-guard.acceptance.test.ts`）。M1 两包 13 文件 / 121 用例。
- **分母是否靠排除凑数**：M1 口径排除的 2 个 `index.ts` 共 23 行，且均为纯 re-export（14 + 9 行），占比 1.5%，**不构成凑数**。真正需要注意的是**范围外的排除**：renderer 新增的非测试源码 **1371 行**（`file-tree-view.ts` 260、`editor-view.ts` 299、`workspace-demo.ts` 298、`file-tree-model.ts` 211、`recent-projects-view.ts` 126、`editor-view-model.ts` 123、`recent-projects.ts` 54）中，仅 388 行纯函数模型进入实现方口径，**983 行视图层从未进入任何覆盖率分母**。实现方在 `report.json.coverage.scope` 中已如实标注「不含 DOM 视图与演示入口」，数字可复算、未造假，但**披露口径 ≠ 仓库口径**。
- **仓库配置仍未纳入 M1**：`vitest.config.ts` 的 `coverage.include` 未包含 `packages/workspace-fs/**` 与 `packages/editor-host/**`（`git diff fd61e12..HEAD -- vitest.config.ts` 为空）。全局 92.97/82.73 与上轮完全相同，正说明 M1 的 1694 行不在分母内。上一轮 I2 未修（见 §6 I2）。

---

## 4. P0 契约拒因与枚举成对抽查（语义一致、字面量不成对）

抽查 `docs/p0-behavior-contract.md` M1 相关条目：PBC-WKS-01/02/03/04、PBC-EDT-01。

```bash
grep -c "ASTER-PATH-DENIED" packages/contracts/src/errors.ts     # 0（EXIT=1）
grep -c "ASTER-TRUST-REQUIRED" packages/contracts/src/errors.ts  # 0（EXIT=1）
grep -n "ASTER-PATH-DENIED" docs/p0-behavior-contract.md         # 2 处（L265 WKS-02、L313 EDT-01）
```

| 契约要求的拒因 | 库层实测（本轮探针） | 成对性 |
|---|---|---|
| `detail=path_escape` | `ASTER-FS-OUTSIDE-WORKSPACE` | 语义一一对应；`detail` 字面量未落地 |
| `detail=read_only` | `ASTER-FS-READ-ONLY` | 同上 |
| `detail=path_not_found` | `ASTER-FS-NOT-FOUND` | 同上 |
| `detail=permission_denied` | `ASTER-FS-PERMISSION`（只读目录写实测） | 同上 |
| `detail=external_modified` | `ASTER-FS-CHANGED` + `details.disk`（实测不覆盖磁盘文件） | 同上 |
| `detail=case_conflict` | **无任何实现**（M1 无写工具层大小写冲突检测） | 不成对 |
| `ASTER-PATH-DENIED` | 实现返回 `ASTER-FS-*` | **码表冲突** |
| `ASTER-TRUST-REQUIRED` | 实现 `ASTER-FS-READ-ONLY` + `details.reason=trust_required` | **码表冲突** |

判定：

- 库层错误码与 `spec/11` §225「工作区/路径用 `ASTER-FS-` 前缀」及 `spec/13` §工具失败语义**一致**，M1 实现未违规；
- P0 契约引用的 `ASTER-PATH-DENIED` / `ASTER-TRUST-REQUIRED` **不在** `packages/contracts/src/errors.ts` 的 `ErrorCode` 联合中，`AppError` 也只有 `details`（`z.record(string, string|number|boolean)`）而**无 `reason` 字段**；P0 的 `reason=system, detail=...` 属 UI/工具层展示契约，M1 未接 IPC 故无落地。
- **定性：契约自身与码表/规范不同步（集成方修），M1 库层不因此记缺陷；PBC 用户验收仍不可达（已在 §6 P2）。**

---

## 5. 非阻塞观察（不改变 PENDING-FIX 结论，但需记录）

- **P3-1** `pnpm-lock.yaml` 缺两个新包的空 importer：`--frozen-lockfile` exit 0，但 pnpm 仍规范化写入 4 行（`packages/editor-host: {}`、`packages/workspace-fs: {}`）。仓库卫生项，上轮已记，未修。
- **P3-2** `prettier --check .` 在含验收方产物时 exit 1，原因是 `.accept-r2/*.test.ts`、`coverage-m1*/coverage-summary.json`；移出后 exit 0。仅提示：`.gitignore` 只忽略 `coverage/`，不匹配 `coverage-m1/`。非仓库缺陷。
- **P3-3** 实现方新增的 `path-guard.acceptance.test.ts` 中「大小写折叠一致性」用例是**恒真断言**：L41–42 在同一目录依次写 `File.txt` 与 `file.txt`，在 APFS 上第二次写入覆盖同一文件（实测目录内只剩 `File.txt`，内容为第二次写入），L165 再用 `toLowerCase()` 比较两个必然相同的值。该用例不能证明大小写折叠正确性；本轮由验收方 §1.5 的真实读/写/单副本用例补足。建议实现方改为「断言 `absolutePath` 相同 + 目录内仅一份」。
- **P3-4** 多级尚不存在的目录（如 `.github/workflows/x.yml`）写解析返回 `NOT-FOUND`，非 `READ-ONLY`/成功；安全方向，功能受限，上轮已记。
- **P3-5** `.git` 目录不存在时写 `.git/config` 返回 `NOT-FOUND` 而非 `READ-ONLY`；安全无碍，错误码语义不一致，上轮已记。
- **P3-6** 绝对路径 target 若已 `realpath` 化（如 `/private/tmp/ws/a.txt`）而展示根仍为 `/tmp/ws`，词法围栏会 fail-closed 拒绝合法路径。本轮新增发现，属功能边界（安全方向）。
- **P3-7** `scope` 门禁对 M1 不可用：`claimPath` 指向 `reports/M0-T04/.../claim.json`（default claim），M1 无自身 claim；在不含验收方产物的干净树上 changed=0，门禁形同空转（上轮已记，本轮状态未变）。

---

## 6. 上一轮阻塞项 × 本轮状态

| 上轮编号 | 内容 | 责任 | 本轮状态 |
|---|---|---|---|
| **S1** | renderer `tsc` TS2430 | 实现方 | **已修**（exit 0；反向验证仅 node_modules 报错） |
| **S2** | prettier 19 文件 | 实现方 | **已修**（exit 0） |
| **S3** | 证据包无 `report.json` | 实现方/集成方 | **未修**（§2：新包缺 artifact/无 report.json；合格包 head 不匹配） |
| **I1** | tests-lock 漂移 | 集成方 | **未修**（`locked=23 checked=47 drift=24`，exit 1） |
| **I2** | 覆盖率分母不含 M1 包 | 集成方 | **未修**（`vitest.config.ts` 未改；全局分母仍 18 文件/1138 行） |
| **I3** | claim.json / scope 证据链 | 集成方 | **未修**（M1 无自身 claim；scope 读 M0-T04 default） |
| **I4–I6**（P2） | IPC 接线 / Monaco / ui-kit 包化 | 集成方 | **未变**（`editor-host` 依赖为空、`monaco-editor` 全仓 0 引用、`packages/ui-kit` 仅 `.gitkeep`+`src/`；PBC-WKS-01..04 用户验收仍不可达） |
| **I7**（新增） | 契约码表与 P0 拒因不同步 | 集成方 | **未修**（`ASTER-PATH-DENIED`/`ASTER-TRUST-REQUIRED` 不在 `ErrorCode`；`AppError` 无 `reason` 字段） |

---

## 7. 本轮阻塞项（每条附可复现命令与退出码）

> 所有命令在隔离工作树 `/tmp/m1-accept-r2` 执行。

### 7.1 实现方修

**F1 — 证据包仍不可机读复算、且未绑定交付 HEAD（S3 延续）**

```bash
node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261103T043000Z-08626e9/report.json
# EXIT=1，缺失 artifacts：01-workbench.png 02-loading.png 03-error.png 04-empty.png 05-readonly.png report.md
node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261103T040000Z-29cddaa/report.json
# EXIT=2，无 report.json
node scripts/gates/evidence-verify.mjs reports/M1-WKS/20261102T203221Z-dcb58ba/report.json
# EXIT=0，但 git.headSha=dcb58ba；git rev-parse HEAD=5b4bf47（不匹配）
```

最小修复：以最终交付 HEAD 重新采集一个完整包（补齐 5 张截图与 `report.md` 实体、`report.json.git.headSha` 必须等于交付 HEAD、`hashes.json` 与 artifact 一一对应）；删除或标注 0400/0430 两个不合规包，避免误导。修复后 `evidence-verify` 必须 exit 0，且 `git rev-parse HEAD` 与包内 `headSha` 相同。

**F2 — 自建回归用例含恒真断言（测试质量，非门禁）**

```bash
sed -n '38,49p;153,167p' packages/workspace-fs/src/path-guard.acceptance.test.ts
rm -rf /tmp/r2-casecheck && mkdir -p /tmp/r2-casecheck \
  && printf 'inside\n' > /tmp/r2-casecheck/File.txt \
  && printf 'lower\n' > /tmp/r2-casecheck/file.txt \
  && ls -1 /tmp/r2-casecheck        # 输出仅 File.txt（APFS 同名折叠覆盖）
```

最小修复：改为「`absolutePath` 相同 + `readdir` 中该文件仅 1 份 + 内容一致」的断言。**不阻塞出口**，但会让该文件在回归中失去证明力。

### 7.2 集成方修

**I1 — tests-lock 漂移（AG-5 不满足，g0 必红）**

```bash
node scripts/gates/tests-lock.mjs --verify; echo $?   # 1
# locked=23 checked=47 drift=24：M1 16（workspace-fs 9，含 1 个 acceptance 测试；editor-host 4；renderer 3）、M0 遗留 8
```

最小修复：按 `spec/33` §6.2.3，由 verifier 在独立分支更新锁文件，或在 `report.json.testsLockWaivers[]` 记录豁免；M0 的 8 项由集成方补锁/补豁免。**实现方不得在本 PR 内改 `tests.lock.json`（本轮已核实未改，无篡改）。**

**I2 — 覆盖率分母不含 M1（AG-2 口径不足）**

```bash
git diff --stat fd61e12..HEAD -- vitest.config.ts    # 无输出（未改）
node -e 'const s=require("./coverage/coverage-summary.json");console.log(Object.keys(s).length-1,s.total.lines.total)'  # 18 1138
```

最小修复：带 ticket 修改根 `vitest.config.ts` 的 `coverage.include`（两包 + renderer 纯函数模型），并重设全局阈值；视图层如需排除，须在配置内显式列出并在 `report.json` 写明，避免「口径在报告里、不在仓库里」。

**I3 — claim.json / scope 证据链**

```bash
node scripts/gates/scope.mjs; echo $?   # 1
# claimPath=reports/M0-T04/20261102T183827Z-415087b/claim.json（default 继承），M1 无自身 claim
```

最小修复：为 M1-WKS 生成 `claim.json` 并与 `report.json.changedFiles` 对齐；或明确登记 M1 豁免，使 `scope` 门禁对 M1 有判定力。

**I7 — 契约码表与 P0 拒因不同步**

```bash
grep -c "ASTER-PATH-DENIED" packages/contracts/src/errors.ts     # 0（EXIT=1）
grep -c "ASTER-TRUST-REQUIRED" packages/contracts/src/errors.ts  # 0（EXIT=1）
```

最小修复：二选一并保持一致 —— ① 在 `ErrorCode` 与 `ERROR_REGISTRY` 增补 `ASTER-PATH-DENIED` / `ASTER-TRUST-REQUIRED`；② 把 `docs/p0-behavior-contract.md` L265/L273/L313 改为 `ASTER-FS-*`（与 `spec/11` §225、`spec/13` 对齐）。同时补 `reason/detail` 的映射表（当前 `AppError` 无 `reason` 字段），供 I4 接线时落地 `path_escape|read_only|path_not_found|permission_denied|external_modified|case_conflict|trust_required`。

**I4–I6（P2，不阻塞 M1 库出口，阻塞 PBC 用户验收）** IPC/preload 接线、Monaco 接入、ui-kit 包化 —— 本轮实测未变化。

---

## 8. 结论

**PENDING-FIX。**

- **库层与安全面：本轮通过。** 符号链接逃逸（含零读取证据）、`/tmp/ws` 与 `/tmp/ws-evil` 兄弟前缀、`/a/../../etc/passwd`、`.git/config`（含 APFS `.GIT` 折叠）、大小写折叠一致性，37 条自建对抗用例全绿；原子保存的拒因抽查（`PERMISSION`/`CHANGED`）与契约语义一一对应。未发现新增功能或安全缺陷。
- **门禁：S1、S2 真正修复**（`tsc` node/renderer 均 0，prettier 0，eslint 0，no-skip 0，secrets 0，ipc-ledger 0，vitest 242/242）。
- **仍不满足出口条件的三项**：① S3 证据包不可机读复算且未绑定 HEAD（实现方）；② tests-lock drift 24（集成方）；③ 覆盖率仓库口径不含 M1 + 契约码表不同步（集成方）。
- 不需要改设计或重构。实现方先补 F1（重新采集并绑定 HEAD），集成方补 I1–I3、I7 后即可第三轮复验；PBC 用户级验收需 I4–I6 另行排期。

**未执行动作**：未在主工作树修改任何代码文件；未提交、未推送、未合并；隔离工作树 `/tmp/m1-accept-r2` 仅含未跟踪的验收探针 `.accept-r2/` 与覆盖率产物。
