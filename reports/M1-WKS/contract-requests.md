# M1-WKS 契约申请（最终版 · 待契约所有者落地）

> 作者：Sam（@sam）
> 日期：2026-11-03
> 状态：**待评审/待落地**。本分支未修改 `packages/contracts/**` 与 `apps/desktop/src/preload/**`。
> 依据：`docs/spec/12` §7.4、`docs/spec/15` §7、`docs/spec/35`、`docs/p0-behavior-contract.md` 的 `PBC-WKS-*`

## 0. 通用约定

| 项 | 约定 |
|---|---|
| 通道命名 | `aster.v1.<域>.<动作>` / `aster.v1.<域>.<事件>` |
| 请求/响应 | 顶层对象；所有字段显式类型；不返回主机绝对路径（除 `workspace.open/create` 的必要回执） |
| 会话标识 | `workspaceId` 由 main 生成（realpath 的 sha256 前 32 位），渲染进程只持有它 |
| 路径参数 | 工作区内**相对路径**，使用 `/` 分隔；不接受 `..`、绝对路径、NUL |
| 错误返回 | `{ ok: false, error: { code: ErrorCode, message: string, details?: object } }` |
| 超时 | main 侧 `withTimeout` 包裹；超时返回 `ASTER-FS-INTERNAL` 且 `details.reason='timeout'` |
| 取消 | 请求可带 `requestId`，渲染进程可用 `aster.v1.cancel` 取消读目录/打开大仓库 |
| 权限 | 渲染进程无 `fs`/`path` 句柄；所有判定在 main 侧重做，不信任 renderer 传入的“已校验”标记 |

## 1. 通道：`aster.v1.workspace.open`

- 方向：R→M；超时 **30000ms**（含大仓库扫描）
- 请求：
```ts
{ path: string; /* 绝对路径，必需 */ trust?: 'trusted' | 'untrusted' }
```
- 响应：
```ts
{
  workspaceId: string;
  rootPath: string;          // 规范化后的绝对路径，仅用于展示
  displayName: string;
  trustState: 'trusted' | 'untrusted' | 'unknown';
  readOnly: boolean;
  indexStatus: 'idle' | 'indexing' | 'ready' | 'partial';
  largeRepo: boolean;        // 条目/深度超阈值
  roots: Array<{ workspaceId: string; rootPath: string; readOnly: boolean }>; // 多根最小支持
}
```
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-NOT-A-DIRECTORY`、`ASTER-FS-INVALID-ARGS`、`ASTER-FS-INTERNAL`
- 权限：仅接受绝对路径；`realpath` 后必须是目录；不跟随符号链接逃逸；只读目录允许打开但 `readOnly=true`
- 备注：`trustState='untrusted'` 时打开成功、写入一律拒绝（fail-closed，`PBC-WKS-03`）

## 2. 通道：`aster.v1.workspace.create`

- 方向：R→M；超时 **5000ms**
- 请求：
```ts
{
  parentPath: string; // 绝对路径，必需，必须存在且可写
  name: string;       // 单段目录名，长度 1–128，不含 / \ : NUL，不得为 . 或 ..
  initGit?: boolean;  // 可选，默认 false；仅创建空目录，不执行 git init
}
```
- 响应：`{ workspaceId: string; rootPath: string; displayName: string; created: true }`
- 错误码：`ASTER-FS-INVALID-ARGS`、`ASTER-FS-PERMISSION`、`ASTER-WORKSPACE-EXISTS`、`ASTER-FS-NOT-FOUND`、`ASTER-FS-READ-ONLY`
- 权限：`mkdir` 使用 `recursive:false`；已存在即失败，不静默复用；父目录越界或只读直接拒绝

## 3. 通道：`aster.v1.workspace.listRecent`

- 方向：R→M；超时 **2000ms**
- 请求：`{ limit?: number }`（默认 10，范围 1–10）
- 响应：
```ts
{
  items: Array<{
    path: string;
    name: string;
    lastOpenedAt: number; // epoch ms
    indexStatus: 'idle' | 'indexing' | 'ready' | 'partial';
    available: boolean;   // main 侧探测，渲染进程不得自行访问文件系统
  }>;
}
```
- 错误码：`ASTER-WORKSPACE-STORE-CORRUPT`（最近列表损坏时返回空数组并降级，不阻塞启动）
- 权限：只读；`limit` 超范围按上限截断而不是报错

## 4. 通道：`aster.v1.workspace.removeRecent`

- 方向：R→M；超时 **2000ms**
- 请求：`{ path: string }`（绝对路径，按规范化解匹配）
- 响应：`{ ok: true; removed: boolean }`
- 错误码：`ASTER-FS-INVALID-ARGS`
- 权限：只移除最近列表项，**不得删除磁盘目录**；不存在的项返回 `removed:false`

## 5. 通道：`aster.v1.workspace.setTrust`

- 方向：R→M；超时 **3000ms**（信任弹窗确认后调用）
- 请求：`{ workspaceId: string; trust: 'trusted' | 'untrusted' }`
- 响应：`{ workspaceId: string; trustState: 'trusted' | 'untrusted' }`
- 错误码：`ASTER-FS-INVALID-ARGS`、`ASTER-WORKSPACE-UNTRUSTED`、`ASTER-FS-INTERNAL`
- 权限：仅主进程弹窗确认后可由 UI 调用；`untrusted` 立即撤销写权限并关闭监听中的写入订阅

## 6. 通道：`aster.v1.fs.readDir`

- 方向：R→M；超时 **5000ms**
- 请求：
```ts
{
  workspaceId: string;
  path: string;        // 相对路径，'' 表示根
  cursor?: string;     // 不透明分页游标（base64url 编码的排序键）
  pageSize?: number;   // 默认 200，范围 1–1000
  showHidden?: boolean;// 默认 false；内置忽略规则始终生效
}
```
- 响应：
```ts
{
  entries: Array<{ path: string; name: string; kind: 'file' | 'dir' | 'symlink'; size?: number; mtimeMs?: number }>;
  total: number;          // 过滤后的总条目数（分页前）
  nextCursor: string | null;
  ignoredCount: number;
  virtualized: boolean;   // 目录条目数 > 1000
  truncated: boolean;     // 达到扫描上限
}
```
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-NOT-A-DIRECTORY`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-INTERNAL`
- 权限：路径必须经 `resolveInsideRoot`；`.git/` 目录不列出；符号链接只作叶子返回，不递归

## 7. 通道：`aster.v1.fs.readFile`

- 方向：R→M；超时 **10000ms**
- 请求：`{ workspaceId: string; path: string; maxBytes?: number }`
- 响应：
```ts
{
  path: string;
  content: string;        // 文本；二进制/未知编码时为空串
  encoding: 'utf-8' | 'gbk' | 'utf-16le' | 'utf-16be' | 'unknown';
  size: number;
  sha256: string;         // 全文件哈希（大文件流式计算）
  readOnly: boolean;
  readOnlyReason: 'binary' | 'too-large' | 'encoding-unsupported' | 'encoding-unknown' | null;
  truncated: boolean;     // >5MB 时仅返回 64KB 预览
  languageId?: string;    // 由扩展名映射，main 侧给出以保持两侧一致
}
```
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-PERMISSION`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-ENCODING`、`ASTER-FS-INTERNAL`
- 权限：二进制返回空内容 + `readOnlyReason='binary'`（不报错，让 UI 走降级）；编码探测顺序 BOM → 严格 UTF-8 → GBK（无 U+FFFD 且含 CJK）→ unknown
- 备注：`maxBytes` 只影响预览长度，不改变 `sha256`

## 8. 通道：`aster.v1.fs.save`

- 方向：R→M；超时 **15000ms**
- 请求：
```ts
{
  workspaceId: string;
  path: string;              // 相对路径
  content: string;           // 仅 utf-8 文本
  expectedSha256?: string;   // 打开时的基线；缺省表示新建
  overwrite?: boolean;       // 默认 false；冲突时用户选择“保留我的修改”才为 true
  forceEncoding?: 'utf-8';   // 预留，当前只允许 utf-8
}
```
- 响应：`{ path: string; sha256: string; savedAt: number; size: number; preservedMode: boolean }`
- 错误码：`ASTER-FS-CHANGED`（外部改动冲突）、`ASTER-FS-READ-ONLY`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-DISK-FULL`、`ASTER-FS-PERMISSION`、`ASTER-FS-INVALID-ARGS`、`ASTER-FS-INTERNAL`
- 权限：工作区未信任/只读、路径越界、`.git/**`、非 utf-8 一律拒绝
- 原子性：同目录临时文件（`.*.aster-tmp-*`）→ `fsync` → `rename` → 目录 `fsync`；失败清理临时文件并保留原文件权限位

## 9. 通道：`aster.v1.fs.watch`（订阅）

- 方向：R→M；超时 **5000ms**
- 请求：`{ workspaceId: string; paths?: string[] }`（`paths` 缺省订阅工作区根）
- 响应：`{ subscriptionId: string }`
- 错误码：`ASTER-FS-NOT-FOUND`、`ASTER-FS-OUTSIDE-WORKSPACE`、`ASTER-FS-INTERNAL`
- 权限：只订阅工作区内路径；订阅后 main 侧统一套用内置忽略规则与 `.gitignore` 子集

## 10. 事件：`aster.v1.fs.changed`

- 方向：M→R；推送节流 **40ms** 去抖，单批上限 **200 条**
- 负载：
```ts
{
  subscriptionId: string;
  events: Array<{ kind: 'add' | 'change' | 'unlink'; path: string; isDirectory: boolean }>;
}
```
- 语义：`rename` 归一化为同一批内的 `unlink` + `add`；同路径多次事件合并为最后一次；临时文件（`.*.aster-tmp-*`）不下发
- 错误处理：订阅失效时 main 推送 `{ subscriptionId, events: [], closed: true }`，渲染进程需重建订阅

## 11. 通道：`aster.v1.fs.unwatch`

- 方向：R→M；超时 **2000ms**
- 请求：`{ subscriptionId: string }`
- 响应：`{ ok: true }`
- 错误码：`ASTER-FS-INVALID-ARGS`

## 12. 需要新增的 `ErrorCode`

`packages/contracts/src/errors.ts` 现有枚举不含 FS/Workspace 段，建议新增（与
`packages/workspace-fs/src/errors.ts` 一一对应）：

```
ASTER-FS-NOT-FOUND        ASTER-FS-PERMISSION      ASTER-FS-NOT-A-DIRECTORY
ASTER-FS-OUTSIDE-WORKSPACE ASTER-FS-READ-ONLY      ASTER-FS-TOO-LARGE
ASTER-FS-BINARY           ASTER-FS-ENCODING        ASTER-FS-CHANGED
ASTER-FS-DISK-FULL        ASTER-FS-INVALID-ARGS    ASTER-FS-INTERNAL
ASTER-WORKSPACE-UNTRUSTED ASTER-WORKSPACE-EXISTS    ASTER-WORKSPACE-STORE-CORRUPT
```

## 13. 权限与安全要求（落地时逐条实现）

1. 所有路径参数经 `resolveInsideRoot`：词法包含 → `realpath`（含中间目录）→ 真实路径包含，两级校验缺一不可。
2. 写路径额外校验 `.git` 段名（按平台大小写折叠），拒绝 `.git`、`.Git`、`.GIT` 及其子路径。
3. 只读/未信任工作区一律拒绝写，错误原因区分 `read_only_workspace` 与 `trust_required`。
4. 大小写不敏感平台按 `realpath` 结果比对，禁止字符串前缀判定。
5. 渲染进程不得获得绝对路径以外的文件系统能力；`workspaceId + 相对路径` 是唯一寻址方式。
6. 监听事件先过滤再下发，避免 `node_modules` 事件风暴。
7. 所有通道加入 `gate:ipc-ledger` 台账后再在 preload 暴露；本分支不预置任何通道。

## 14. 集成方落地顺序建议

1. `contracts`：补通道常量、请求/响应类型与 16 个 `ErrorCode`，更新 `gate:ipc-ledger`。
2. `preload`：暴露 `workspace.*`（5 个）与 `fs.*`（5 个 + 1 事件订阅）。
3. main handler：直接桥接本分支的 `workspace-fs` 实现，禁止在 handler 里另写路径判定。
4. 联调顺序：`open → readDir → readFile → save → watch`，每步先用只读工作区跑通再开写。
