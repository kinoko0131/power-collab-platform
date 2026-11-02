# M1-WKS 证据包（**待验收**）

> 作者：Sam（@sam）
> runId：`20261103T040000Z-29cddaa`
> 日期：2026-11-03
> 姿态：**待验收**。本报告只陈述自测结果，不构成验收结论，不转绿。

## 1. 结论

- M1「工作区与编辑器」的**库内核**（路径安全、工作区生命周期、最近项目、忽略规则、文件树分页、
  编码探测、原子保存、外部改动冲突、增量监听）与**编辑器宿主**（会话状态机、只读策略、保存编排、
  Monaco 结构化适配）已完成，并具备包内行为测试。
- **渲染层**已完成文件树 / 标签页 / 面包屑 / 编辑区（空态·加载态·错误态·只读态）/ 最近项目卡片，
  全部使用 `docs/spec/21` 的 token 取值，浅色默认、白色为主、蓝色点缀。
- **未完成**：Monaco 真实依赖未接入（根与应用 `package.json` 不在本任务所有权内）、
  workspace/FS 的 IPC 通道不存在（`packages/contracts`、`preload` 禁止修改）、
  DOM 视图缺单元测试（仓库无 jsdom/happy-dom，新增依赖需改根 `package.json`）。
  以上均在 §9 如实登记，并已提交契约申请 `reports/M1-WKS/contract-requests.md`。

## 2. 分支与隔离

| 项 | 值 |
|---|---|
| 主检出 | `/Users/samqiu/Downloads/LocalAgent`（未被改动） |
| worktree | `/tmp/m1-workspace` |
| 基线 | `origin/main` = `fd61e12`（对应 green tag `green/M0-T04/2026-11-03-415087b`） |
| 分支 | `feat/m1-workspace` |
| HEAD | `29cddaa` |
| 变更规模 | 45 files changed, 6394 insertions(+) |
| 单提交规模 | 全部 ≤400 行、≤10 文件（逐提交核对见 §4） |

## 3. 范围完成度

| 要求 | 状态 | 实现位置 | 说明 |
|---|---|---|---|
| 工作区打开/创建 | 完成（库） | `packages/workspace-fs/src/workspace.ts` | 目录校验、权限、只读、`mkdir recursive:false`、已存在不静默复用 |
| 最近项目列表 | 完成（库+UI） | `recent-projects.ts`（两处） | 去重、按最近时间排序、上限 10、失效标记、移除入口 |
| 路径校验与越界防护 | 完成 | `packages/workspace-fs/src/path-guard.ts` | 词法包含 → realpath → 真实路径包含；兄弟前缀、`..`、大小写折叠 |
| 符号链接防护 | 完成 | 同上 | 符号链接逃逸根目录拒绝；树内符号链接只作叶子展示 |
| 多根工作区最小支持 | 完成（最小） | `resolveInWorkspaceRoots` | 逐个根校验，命中任一即可；未做跨根聚合视图 |
| 文件树读取 | 完成 | `directory.ts` | 分页游标（默认 200/上限 1000）、目录优先、`.git` 拒绝、`virtualized` 标记 |
| 忽略规则（`.gitignore` 优先） | 完成 | `ignore.ts` | 内置规则最高优先级；支持 `*`/`**`/`?`/`[]`、否定、目录限定、锚定、`\#`/`\!` 转义 |
| 增量事件 | 完成 | `watcher.ts` | 40ms 去抖、同路径合并、`rename` → `unlink`+`add`、临时文件过滤 |
| 大目录阈值 | 完成 | `directory.ts` | `LARGE_DIRECTORY_THRESHOLD=1000`；`scanWorkspaceSummary` 上限/超时保护 |
| 虚拟滚动数据接口 | 完成 | `file-tree-model.ts` + `file-tree-view.ts` | 固定行高 24px（spec/21 §6.10）、overscan=4、只创建窗口内 DOM |
| Monaco 集成 | **部分** | `editor-host/src/monaco-adapter.ts` | 结构化适配层（不依赖 `monaco-editor` 包）；真实 Monaco 未安装 |
| 语法高亮 | **部分** | `editor-host/src/language.ts` | 扩展名/特殊文件名 → language id 映射完成；高亮渲染依赖真实 Monaco |
| 只读守卫 | 完成 | `editor-session.ts` + `editor-view.ts` | 只读原因合并（文件级 + 工作区级 + 信任级），编辑事件被忽略 |
| 编码检测与降级 | 完成 | `file-read.ts` | BOM → 严格 UTF-8 → GBK（无 U+FFFD 且含 CJK）→ unknown；非 UTF-8 只读并带原因 |
| 超大文件降级 | 完成 | `file-read.ts` | `>5MB` 只读 + 64KB 预览 + `truncated`，保存链路拒绝 |
| 原子保存 | 完成 | `atomic-save.ts` | 临时文件 → `fsync` → `rename` → 目录 `fsync`；失败清理临时文件、保留原权限 |
| 保存失败回滚 | 完成 | `save-flow.ts` | `saveFailed` 回退 dirty；临时文件清理；`saving` 期间拒绝新编辑 |
| 外部改动冲突 | 完成 | `atomic-save.ts` + `save-flow.ts` | sha256 基线比对，`ASTER-FS-CHANGED` → conflict；提供「重新加载 / 保留我的修改」 |
| UI：文件树/标签/面包屑/空态/加载态 | 完成 | `renderer/features/**` | 见 §7 截图 |
| UI 严格使用 ui-kit token | **部分** | `features/shared/*.css` | `packages/ui-kit` 仅有 `.gitkeep`；token 值逐项照抄 spec/21 并在 `.pn-workspace-ui` 作用域声明 |

### PBC-WKS 对应

| 条目 | 覆盖情况 |
|---|---|
| `PBC-WKS-01` 工作台首页 | 最近项目卡片（含失效「移除/重新定位」入口）完成；「打开文件夹」主按钮、模板入口、模型状态、通知摘要未做（不在本次范围） |
| `PBC-WKS-02` 打开本地项目 | 权限/不存在/非目录/只读/符号链接逃逸均有错误码；超大仓库有扫描阈值与 `largeRepo` 标记，但「10s 内出提示」的 UI 时序未验证 |
| `PBC-WKS-03` 项目信任 | `setWorkspaceTrust` + 写入侧 `trust_required` 拒绝（fail-closed）完成；阻塞式信任弹窗未做 |
| `PBC-WKS-04` 忽略规则 | 内置 + `.gitignore` 子集 + 自定义规则解析完成；设置页与「重建索引」未做 |

> 注：`spec/15` §7 与 `PBC-WKS-02` 已明确「工作区 IPC/事件未登记」，本分支按所有权要求只提申请、不改契约。

## 4. 测试证据

### 4.1 全量单测

```
$ npx vitest run --config vitest.config.ts
 Test Files  27 passed (27)
      Tests  227 passed (227)
exit 0
```

### 4.2 M1 模块单测

```
$ npx vitest run packages/workspace-fs packages/editor-host apps/desktop/src/renderer
 Test Files  15 passed (15)
      Tests  130 passed (130)
exit 0
```

### 4.3 覆盖率（M1 模块，含全局阈值）

```
$ npx vitest run packages/workspace-fs packages/editor-host apps/desktop/src/renderer \
    --coverage \
    --coverage.include='packages/workspace-fs/src/**/*.ts' \
    --coverage.include='packages/editor-host/src/**/*.ts' \
    --coverage.include='apps/desktop/src/renderer/features/**/*-model.ts' \
    --coverage.include='apps/desktop/src/renderer/features/files/recent-projects.ts' \
    --coverage.thresholds.lines=90 --coverage.thresholds.branches=75
All files | Stmts 91.83 | Branch 85.12 | Funcs 95.28 | Lines 91.83
exit 0
```

分文件要点：`editor-host` 行 98.89 / 分支 85.5；`workspace-fs` 行 89.68 / 分支 84.95；
渲染层纯函数 `file-tree-model` 93.7、`editor-view-model` 94.2、`recent-projects` 100。

> 说明：本命令只统计**纯函数层**（模型 + 包内实现）。DOM 视图三个文件（`file-tree-view.ts`、
> `editor-view.ts`、`recent-projects-view.ts`）与演示入口未计入分母，原因见 §9-3。
> 若把它们计入，行覆盖会降到 63.05%，因此本报告不宣称「DOM 视图已覆盖」。

### 4.4 全局覆盖率（仓库既有口径，未改配置）

```
$ npx vitest run --coverage
All files | Stmts 92.97 | Branch 82.73 | Funcs 93.05 | Lines 92.97
exit 0

$ node scripts/gates/coverage-core.mjs
{"ok":true,"global":{"lines":92.97,"branches":82.73},...}
exit 0
```

> 已知口径缺陷：`vitest.config.ts` 的 `coverage.include` 只列 M0 模块，新增的
> `packages/workspace-fs`、`packages/editor-host` **不在全局分母内**；修改该配置越权，
> 已在 §11 列为待处理项。

### 4.5 类型检查与静态检查

```
$ npx tsc -p tsconfig.node.json --noEmit
exit 0

$ npx tsc -p tsconfig.renderer.json --noEmit
exit 2   # 1 个错误，全部来自 node_modules（vite 5.4.21 与 rollup 4.67.4 的
         # exactOptionalPropertyTypes 不兼容），features/ 下 0 错误
         # 复核：grep -c 'features/' 输出 0

$ npx eslint .
exit 0

$ npx prettier --check apps/desktop/src/renderer/features
All matched files use Prettier code style!
exit 0
```

### 4.6 门禁现状

```
$ node scripts/gates/scope.mjs        → exit 0（changed/inScope/outOfScope 均为空）
$ node scripts/gates/tests-lock.mjs   → exit 1
   locked=23 checked=46 testFiles=36 drift=23（全部为 new）
```

`tests.lock.json` 漂移构成：

- **本分支新增 15 个测试文件**（`workspace-fs` 8、`editor-host` 4、`renderer` 3）；
- **8 个既有未锁文件**（`docs/acceptance/M0-scaffold/**/cases/*.test.ts`），与本次改动无关。

未执行 `--update`：`tests.lock.json` 属验收方资产，本分支不自行改写。请验收方以工单执行：

```
node scripts/gates/tests-lock.mjs --update --ticket <verifier工单号>
node scripts/gates/tests-lock.mjs --verify
```

## 5. 性能基线

测量环境：headless Chromium（`chromium_headless_shell-1223`），视口 1440×1000，
文件树可视高度 492px，同一状态连续 20 次 `update()` 取中位数（首次含预热）。

| 指标 | 数值 |
|---|---|
| 10k 节点目录树一次完整更新（建行 + 虚拟窗口 + DOM 重建） | **0.40 ms**（20 次采样中位数） |
| 10k 节点时实际 DOM 行数 | **29 行**（视口 492px / 行高 24px + overscan 4） |
| mock 目录（11 行）时的 DOM 行数 | 11 行 |
| 页面 JS 控制台错误 | 0 |

结论：渲染耗时与总条目数解耦，10k 与 11 条时 DOM 规模只取决于视口；未测 100k 与真实磁盘 I/O 场景（§9-5）。

## 6. 提交粒度

逐提交行数核对（`git log --oneline` → `git show --numstat`）：最大单提交 346 行 / 2 文件
（`e6ef609` 文件树视图模型），其余均低于 300 行；无单提交超过 400 行或 10 文件。
提交信息全部为 Conventional Commits + scope（`feat|test|style|chore(workspace-fs|editor-host|renderer)`）。
全程未使用 `--no-verify`、未 force push、未 `git add -A`（均按路径显式 `git add`）。

## 7. UI 视觉证据

演示页：`apps/desktop/src/renderer/features/demo/workspace-demo.html`（mock 数据，非产品入口）。

| 截图 | sha256 |
|---|---|
| [01-workbench.png](./01-workbench.png) | `7e989b5a4639c5bcdbdd987ecb487fc18305446c6f21c58775d5db47215c9e94` |
| [02-loading.png](./02-loading.png) | `68fed970810a9202f17858b26b33d9312ccbdbd527c8cd5336d339c672aeb47e` |
| [03-error.png](./03-error.png) | `7261f9a672a004a7dde29d210305bccbd60ce58226e109dd59a12f5ce229bbcd` |
| [04-empty.png](./04-empty.png) | `25072f3668f15dda64919a52ac578afba60bafc7d35f21e6ce9ee0fb157a98e6` |
| [05-readonly.png](./05-readonly.png) | `ba0458ad2af764d036a51efa396233d50a3a3a2c1ce40f875513c14acc5ab2cf` |

Playwright 断言结果（同一次运行）：

```json
{
  "perf": "10k 节点目录树一次更新中位数：0.40 ms（20 次采样）；实际 DOM 行数 29（视口 492px / 行高 24px + overscan）",
  "treeHeight": 492,
  "scrollHeight": 492,
  "rowCount": 11,
  "tabCount": 3,
  "loadingVisible": true,
  "errorText": "打开失败（ASTER-FS-PERMISSION）",
  "emptyVisible": true,
  "banner": 1,
  "errors": []
}
```

复现：

```
cd apps/desktop
npx esbuild src/renderer/features/demo/workspace-demo.ts --bundle --format=iife \
  --platform=browser --target=es2022 --outfile=<out>/features/demo/workspace-demo.js
cp src/renderer/features/demo/workspace-demo.html <out>/features/demo/index.html
mkdir -p <out>/features/shared && cp src/renderer/features/shared/*.css <out>/features/shared/
cd <out> && python3 -m http.server 8899
# 浏览器打开 http://localhost:8899/features/demo/index.html
```

## 8. 契约申请

见 [contract-requests.md](../contract-requests.md)：8 个建议通道
（`workspace.open/create/listRecent/removeRecent`、`fs.readDir/readFile/save/watch` + `fs.changed` 事件）、
15 个待新增 `ErrorCode`、7 条安全与权限要求。本分支未修改 `packages/contracts/**` 与 `preload/**`。

## 9. 已知限制与未完成项

1. **Monaco 未真实接入**：仓库未声明 `monaco-editor` 依赖，且根/应用 `package.json` 非本任务所有权。
   当前只提供 `MonacoEditor` 结构化接口 + `bindMonacoEditor`/`applyEditorPolicy`/`setEditorContent`，
   演示页以 `<pre>` 占位。因此「语法高亮」只到语言 id 映射层，未渲染真实 token 着色。
2. **无 IPC 通道**：渲染层无法从真实文件系统取数；所有数据源均为注入式接口，演示用 mock。
   端到端（真实目录 → 文件树 → 打开 → 保存）尚不可运行。
3. **DOM 视图无单元测试**：Vitest 环境为 `node`，仓库无 `jsdom`/`happy-dom`，新增依赖需改根
   `package.json`（越权）。三个 DOM 视图改用 Playwright 行为验证（§7），未纳入覆盖率分母。
4. **ui-kit 未落地**：`packages/ui-kit` 在 `origin/main` 只有 `.gitkeep`；token 现以
   `.pn-workspace-ui` 作用域声明并逐项照抄 spec/21，组件规则零裸色值。ui-kit 发布后需替换来源。
5. **性能基线覆盖面有限**：只测渲染耗时的中位数，未测 100k 条目、真实磁盘 I/O、滚动帧率；
   也未验证 `PBC-WKS-02` 的「超大仓库 10s 内出提示」时序。
6. **磁盘满/权限错误路径**：库内有错误码与分支，但真实 `ENOSPC` 场景未构造用例。
7. **多根工作区**只做路径校验，未做跨根文件树合并与 UI 聚合。
8. **`tests.lock` 漂移**：见 §4.6，需验收方以工单更新。
9. **renderer 类型检查 exit 2**：唯一错误来自 `node_modules`（vite/rollup 类型不兼容），
   在基线 `fd61e12` 上同样存在；`features/` 下 0 错误。

## 10. 待验收声明

本分支状态为 **待验收**。上述自测均为实现方自测证据，不代表验收通过；
是否通过以验收方按 `docs/spec/33`、`PBC-WKS-*` 与 `docs/spec/21` §9 的独立签核为准。
