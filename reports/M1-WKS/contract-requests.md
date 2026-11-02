# M1-WKS 契约申请（待契约所有者评审）

> 作者：Sam（@sam）
> 日期：2026-11-03
> 状态：**待评审**（本分支未修改 `packages/contracts/**`、`apps/desktop/src/preload/**`）
> 依据：`docs/spec/12` §7.4（路径授权）、`docs/spec/15` §7（本地 IPC 通道清单）、`docs/spec/35` §文件所有权

## 0. 为什么需要申请

M1 的库内核（`packages/workspace-fs`、`packages/editor-host`）与 UI 模型已完成并有行为测试，
但主进程到渲染进程之间**没有任何 workspace/FS 通道**：`packages/contracts/src` 只定义
`app.*` 与 `agent.*`，`apps/desktop/src/preload/api.ts` 也只暴露这两个命名空间。
按文件所有权要求，本分支不自行新增通道，故以本文列出建议契约，供契约所有者评审后落地。

已实现能力与建议通道的映射：

| 能力 | 库内实现 | 需要通道 |
|---|---|---|
| 打开/创建/最近项目 | `workspace.ts`、`recent-projects.ts` | `workspace.open` / `workspace.create` / `workspace.listRecent` / `workspace.removeRecent` |
| 文件树读取 | `directory.ts`（分页 + 忽略 + 虚拟化标记） | `fs.readDir` |
| 文件读取与编码探测 | `file-read.ts` | `fs.readFile` |
| 原子保存与冲突检测 | `atomic-save.ts`、`editor-host/save-flow.ts` | `fs.save` |
| 增量监听 | `watcher.ts` | `fs.watch`（订阅）+ `fs.changed`（事件） |

## 1. 通道清单

通道命名沿用 `aster.v1.<域>.<动作>`；错误码沿用 `ASTER-<DOMAIN>-<DETAIL>`。

### 1.1 `aster.v1.workspace.open`（spec/15 已列，需补字段）

- 方向：R→M
- 请求：`{ path: string }`
- 响应：`{ workspaceId: string, rootPath: string, trustState: 'trusted' | 'untrusted', readOnly: boolean, indexStatus: 'idle' | 'indexing' | 'ready' | 'partial' }`
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-NOT-DIRECTORY`、`ASTER-WORKSPACE-UNTRUSTED`
- 权限：主进程仅接受绝对路径；`realpath` 后必须仍是目录；不跟随符号链接逃逸（已在 `path-guard.ts` 实现）
- 备注：`trustState` 为 `untrusted` 时允许打开但禁止写入（fail-closed），与 `PBC-WKS-*` 一致

### 1.2 `aster.v1.workspace.create`（新增，F-WKS-02）

- 方向：R→M
- 请求：`{ parentPath: string, name: string }`
- 响应：`{ workspaceId: string, rootPath: string }`
- 错误码：`ASTER-FS-INVALID-ARGS`（名称含分隔符/`.`/`..`）、`ASTER-FS-PERMISSION`、`ASTER-WORKSPACE-EXISTS`
- 权限：`parentPath` 必须已存在且可写；`mkdir` 使用 `recursive: false`，已存在不静默复用

### 1.3 `aster.v1.workspace.listRecent`（新增，F-WKS-01）

- 方向：R→M
- 请求：`{ limit?: number }`（默认 10，上限 10）
- 响应：`{ items: Array<{ path, name, lastOpenedAt: number, indexStatus, available: boolean }> }`
- 错误码：`ASTER-WORKSPACE-STORE-CORRUPT`（最近列表文件损坏时返回空列表并降级，不阻塞启动）
- 权限：只读；`available` 由 main 侧探测，渲染进程不得自行访问文件系统

### 1.4 `aster.v1.workspace.removeRecent`（新增）

- 方向：R→M
- 请求：`{ path: string }`
- 响应：`{ ok: true }`
- 错误码：`ASTER-FS-INVALID-ARGS`
- 权限：只允许移除已存在的最近项，不允许借此删除磁盘目录

### 1.5 `aster.v1.fs.readDir`

- 方向：R→M
- 请求：`{ workspaceId: string, path: string, cursor?: string, pageSize?: number }`
- 响应：`{ entries: Array<{ path, name, kind: 'file' | 'dir' | 'symlink' }>, total: number, nextCursor: string | null, ignoredCount: number, virtualized: boolean }`
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-READ-ONLY`
- 权限：`path` 必须是工作区内相对路径；`.git/` 一律拒绝；忽略规则以内置规则 + `.gitignore` 子集为准
- 分页：`pageSize` 默认 200、上限 1000；`virtualized` 表示目录条目数超过 1000 的阈值

### 1.6 `aster.v1.fs.readFile`

- 方向：R→M
- 请求：`{ workspaceId: string, path: string }`
- 响应：`{ path, content: string, encoding: 'utf-8' | 'gbk' | 'utf-16le' | 'utf-16be' | 'unknown', size: number, sha256: string, readOnly: boolean, readOnlyReason: 'binary' | 'too-large' | 'encoding-unsupported' | 'encoding-unknown' | null, truncated: boolean }`
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-BINARY`（仅在显式要求文本时）、`ASTER-FS-ENCODING`、`ASTER-FS-OUTSIDE-WORKSPACE`
- 权限：超过 5MB 的文件只返回前 64KB 预览并置 `readOnly: true`、`readOnlyReason: 'too-large'`；二进制返回空内容 + 只读
- 说明：响应不直接返回绝对路径，避免渲染进程泄露主机目录结构

### 1.7 `aster.v1.fs.save`

- 方向：R→M
- 请求：`{ workspaceId: string, path: string, content: string, expectedSha256?: string, overwrite?: boolean }`
- 响应：`{ path, sha256: string, savedAt: number }`
- 错误码：`ASTER-FS-CHANGED`（外部改动，需渲染进程弹出「重新加载 / 保留我的修改」）、`ASTER-FS-READ-ONLY`、`ASTER-FS-DISK-FULL`、`ASTER-FS-PERMISSION`、`ASTER-FS-OUTSIDE-WORKSPACE`
- 权限：仅 `utf-8` 可写；工作区未信任或只读时拒绝；`.git/` 写保护
- 语义：同目录临时文件 → `fsync` → `rename` → 目录 `fsync`；失败清理临时文件，不留下半写文件

### 1.8 `aster.v1.fs.watch` / `aster.v1.fs.changed`

- 方向：`watch` R→M；`changed` M→R
- 请求：`{ workspaceId: string, paths?: string[] }`
- 响应：`{ subscriptionId: string }`；事件 `{ subscriptionId, events: Array<{ kind: 'add' | 'change' | 'unlink', path: string }> }`
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-OUTSIDE-WORKSPACE`
- 权限：只订阅工作区内路径；事件已按内置忽略规则 + `.gitignore` 过滤
- 说明：main 侧 40ms 去抖并合并同路径事件，`rename` 归一化为 `unlink` + `add`

## 2. 需要新增的 `ErrorCode`

`packages/contracts/src/errors.ts` 现有枚举无 FS/Workspace 段。建议新增（与 `packages/workspace-fs/src/errors.ts` 一一对应）：

```
ASTER-FS-NOT-FOUND
ASTER-FS-PERMISSION
ASTER-FS-NOT-DIRECTORY
ASTER-FS-OUTSIDE-WORKSPACE
ASTER-FS-READ-ONLY
ASTER-FS-TOO-LARGE
ASTER-FS-BINARY
ASTER-FS-ENCODING
ASTER-FS-CHANGED
ASTER-FS-DISK-FULL
ASTER-FS-INVALID-ARGS
ASTER-FS-INTERNAL
ASTER-WORKSPACE-UNTRUSTED
ASTER-WORKSPACE-EXISTS
ASTER-WORKSPACE-STORE-CORRUPT
```

## 3. 安全与权限要求（请评审时逐条确认）

1. 所有路径参数在 main 侧一律经 `resolveInsideRoot`：词法包含 → `realpath` → 真实路径包含，二级校验缺一不可。
2. 写路径额外校验 `.git/` 前缀，拒绝改写仓库元数据。
3. 只读工作区或未信任工作区一律拒绝写，错误原因区分 `read_only_workspace` / `trust_required`。
4. 大小写不敏感平台（macOS/Windows）比对时折叠大小写，避免 `Foo` 与 `foo` 绕过包含判定。
5. 渲染进程不获得绝对路径与 `fs` 句柄，只能通过 `workspaceId + 相对路径` 操作。
6. 监听事件先按忽略规则过滤再下发，避免 `node_modules` 造成事件风暴。
7. 通道加入 `gate:ipc-ledger` 白名单后再实现 preload 暴露；本分支不预置任何通道。

## 4. 验收方后续动作

1. 在 `packages/contracts/src/ipc/` 增补上述通道与 schema，并更新 `gate:ipc-ledger` 台账。
2. 在 `apps/desktop/src/preload/api.ts` 暴露最小命名空间（建议 `workspace.*` 与 `fs.*`）。
3. 由契约所有者指定通道负责人实现 main 侧 handler，本分支的库内实现可直接复用，无需重写路径校验与保存链路。
