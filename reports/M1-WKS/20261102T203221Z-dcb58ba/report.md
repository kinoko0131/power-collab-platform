# M1-WKS 修复证据包（**待验收**）

> 作者：Sam（@sam）
> runId：`20261102T203221Z-dcb58ba`（HEAD `dcb58ba`）
> 日期：2026-11-03
> 回应：验收结论 `PENDING-FIX`（`docs/acceptance/M1-WKS/2026-11-03-m1/verdict.md`）
> 姿态：**待验收**。本报告只陈述本轮复跑结果，不构成验收结论。

> 与上一包的关系：`20261103T043000Z-08626e9` 是 HEAD `08626e9`（P0-2 未修）时的快照，保留作历史；
> 完成 S1 修复后 HEAD 变化，按 spec/33 的 `runId = 时间戳-提交短哈希` 约定另生成本包。

## 1. 结论

| 验收项 | 本轮结果 | 证据 |
|---|---|---|
| P0-1 路径守卫 5 类绕过 | 15 条回归用例全部通过；读（`readTextFile`）与写（`saveTextFile`）两条入口均覆盖 | §3、`logs/g1-unit.log` |
| P0-2 renderer 类型检查 | **已修至 0 错误**（`exit 0`）；renderer 目录仍参与检查，注入类型探针可复现 `TS2322` | §4、`logs/g4-tsc-renderer.log`、`logs/g5-renderer-probe.log` |
| P0-3 证据包 | `report.json` + `hashes.json` + 9 份日志 + 5 张截图 + `claim.json`；`gate:evidence-verify` → `ok=true` | `logs/g9-evidence-verify.log` |
| contract-requests 最终版 | 10 个 IPC 通道 + 1 个事件，逐通道给出请求/响应 schema、错误码、权限、超时 | [contract-requests.md](../contract-requests.md) |

## 2. 本轮改动

| 提交 | 文件 | 改动 |
|---|---|---|
| `1e90054` | `packages/workspace-fs/src/path-guard.ts` | `.git` 段名按平台大小写折叠比较；根路径先规范化再判定；`realRootPath` 缺失 fail-closed |
| `1e90054` | `packages/workspace-fs/src/path-guard.acceptance.test.ts` | 新增 15 条回归用例，原样覆盖验收方 5 类场景 |
| `375bd7a`、`08626e9` | `packages/workspace-fs/src/**`、`packages/editor-host/src/**` | 仅 Prettier 格式化（19 文件，对齐验收方 S2），无逻辑改动 |
| `92f8d3c` | `tsconfig.renderer.json` | 加 `"skipLibCheck": true`（S1 最小修复，1 行） |
| `dcb58ba` | `reports/M1-WKS/contract-requests.md` | 契约申请最终版 |

> `tsconfig.renderer.json` 属**根配置**，超出本任务声明的写路径。本轮按验收方 S1
> 「归实现方修」执行该 1 行最小修复，并已写入 `claim.json` 的 `paths.write` 与 `note`；
> 若配置所有者否决，可回落为等价方案「把 `**/*.test.ts` 从 renderer include 排除」。

## 3. P0-1：验收方 5 类场景的回归结果

| 场景 | 用例 | 期望 | 实测 |
|---|---|---|---|
| 工作区内 `link -> outside`，读 `link/secret.txt` | 读取经符号链接指向工作区外 | 拒绝 | `ASTER-FS-OUTSIDE-WORKSPACE` |
| 同一符号链接下写 `link/created-by-editor.txt` | 写入经符号链接父目录 | 拒绝 | `ASTER-FS-OUTSIDE-WORKSPACE` |
| `/tmp/ws` 与 `/tmp/ws-evil` | 兄弟目录前缀不被误认 | 拒绝 | `ASTER-FS-OUTSIDE-WORKSPACE` |
| `resolveInWorkspaceRoots(['/a'], '/a/../../etc/passwd')` | 多根穿越 | `ok=false` | `ok=false` |
| `.git` 读写 | 读 `.git/config` 放行、写拒绝；`src/.git/index` 写拒绝 | 读放行/写阻断 | 读 `ok=true`；写 `ASTER-FS-READ-ONLY` |
| 大小写折叠 | `WS/File.txt` 与 `ws/file.txt` 判定一致 | 一致 | 均按 `realpath` 结果比较，折叠后相对路径相同 |

判定机制：先 `realpath` 解析目标（含中间目录），再用 `path.relative(realRoot, realTarget)`
判断不以 `..` 开头且非绝对路径；写入额外做 `.git` 段名检查（按平台大小写折叠）。
不使用字符串前缀比较。用例文件：[path-guard.acceptance.test.ts](file:///tmp/m1-workspace/packages/workspace-fs/src/path-guard.acceptance.test.ts)。

## 4. P0-2：renderer 类型检查（修复前 → 修复后）

修复前（HEAD `08626e9`，原文）：

```
$ npx tsc -p tsconfig.renderer.json --noEmit
node_modules/.pnpm/vite@5.4.21_@types+node@22.10.2/node_modules/vite/dist/node/index.d.ts(3069,11):
error TS2430: Interface 'Plugin<A>' incorrectly extends interface 'Plugin<A>'.
  ...
                      Type 'boolean | undefined' is not assignable to type 'boolean'
                        with 'exactOptionalPropertyTypes: true'
exit=2    // 错误总数 1 条
```

修复后（HEAD `dcb58ba`）：`logs/g4-tsc-renderer.log` 为空输出、`exit 0`。

- 触发源：renderer 工程 `include` 收录了 3 个 `*.test.ts`，其 `import 'vitest'` 拉入 `vite` 类型；
  `tsconfig.base.json` 的 `skipLibCheck: false` 使 `vite@5.4.21` 与 `rollup@4.67.4` 的
  `Plugin.load` 在 `exactOptionalPropertyTypes` 下不兼容。基线 `fd61e12` 无测试文件故为绿。
- 与本轮复跑的一致性：本分支 renderer 目录**不含** `.tsx`/React 源码
  （`git log --all -- 'apps/desktop/src/renderer/**/*.tsx'` 为空），因此**未出现**
  `Cannot find name 'React'`；本轮唯一错误即上述 1 条 `TS2430`，见上引原文。
- 未把 renderer 目录排除出验证：`logs/g5-renderer-probe.log` 显示在
  `apps/desktop/src/renderer/` 注入 `const probe: string = 123` 后仍报 `TS2322`（`probe_exit=2`），
  删除后 `probe_exit=0`。

## 5. 门禁与测试结果

| 门禁 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| G1 单元 | `npx vitest run` | 0 | 28 files / 242 tests passed |
| G2 覆盖率 | 见 `report.json` 的 `gates[1].command` | 0 | lines 92.20%（1562/1694）、branches 85.52%（508/594）、functions 95.28%（101/106） |
| G3 主进程类型 | `npx tsc -p tsconfig.node.json --noEmit` | 0 | pass（空输出） |
| G4 渲染类型 | `npx tsc -p tsconfig.renderer.json --noEmit` | 0 | pass（空输出） |
| G5 renderer 未豁免探针 | 注入类型错误 → tsc → 删除 → tsc | 0 | 探针 `exit 2`、清理后 `exit 0` |
| G6 静态检查 | `npx eslint . && npx prettier --check .` | 0 | eslint 0；prettier 全仓库通过 |
| G7 tests-lock | `node scripts/gates/tests-lock.mjs` | 1 | fail：`locked=23 checked=47 drift=24`（见 §7，归 verifier/集成方） |
| G8 scope | `node scripts/gates/scope.mjs --claim reports/M1-WKS/<run>/claim.json --diff fd61e12..HEAD` | 0 | 0 越界（含 `tsconfig.renderer.json` 例外，见 §2） |
| G9 证据包自校验 | `node scripts/gates/evidence-verify.mjs <bundle>/report.json` | 0 | `ok=true`，0 errors，1 warning（acceptance=null） |

G1 包级明细：`packages/workspace-fs` 9 files / 94 tests（含新增 15 条路径守卫回归）；
`packages/editor-host` 4 files / 27 tests；`apps/desktop/src/renderer` 3 files / 24 tests；其余为 M0 既有用例。

## 6. P0-3：证据包结构与可复算性

- `report.json`：`spec/33` §5.1 的 17 个必填顶层字段齐全；`status=PENDING-ACCEPTANCE`；
  `signoff.acceptance=null`（未验收，不伪造签名）。
- `hashes.json`：全部 artifact 的 sha256；`report.json.hashes.bundleSelfSha256` 指向该文件自身。
- `logs/`：G1–G9 原始输出，`gates[].logSha256` 与磁盘一致。
- `claim.json`：随包交付（`scope --claim` 可直接复现 G8），来源 `spec/33` B-08 约定。
- 截图：`01-workbench.png`…`05-readonly.png`（UI 本轮未改动，沿用上一包内容）。
- 已知仓库约定冲突：根 `.gitignore` 同时忽略 `logs/` 与 `*.log`，与 §5.3 的
  `logs/<commandId>.log` 目录结构冲突；本轮按 spec 要求以 `git add -f` 入库，未改根配置。

## 7. G7 tests-lock 漂移构成（24 项）

- M1 新增测试文件 **16** 项（本轮 1 + 上一轮 15）；
- 基线 `fd61e12` 已存在且未锁的 **8** 项（`docs/acceptance/M0-scaffold/**/cases/*.test.ts`，与本分支无关）。

按 `spec/33` §6.2.3，实现方不得在同一 PR 内改 `src/**` 与 `tests.lock.json`，故本轮不更新锁文件；
请 verifier 以独立分支或 `report.json.testsLockWaivers[]` 处理，M0 遗留 8 项归集成方。

## 8. 未完成（按验收方要求暂不做）

Monaco 真实接入、8 个 IPC 通道接线、preload 暴露、ui-kit token 替换、覆盖率分母调整——
均在等集成方合并契约。契约申请已更新为最终版，集成方按 [contract-requests.md](../contract-requests.md) 落地。

## 9. 待验收声明

本分支状态为 **待验收**。以上为修复方复跑证据，是否通过以验收方独立签核为准。
