# 真实合体记录（integration/real-merge-20261103）

> 作者：Sam（@sam）｜日期：2026-11-03
> 基线：`origin/main@46a46d1`｜当前 head：`950482e`
> 门禁原始输出：`reports/merge/logs/`｜证据包：`reports/merge/evidence-package/`（`evidence-verify` ok，仅剩枚举/验收签名警告）

## 1. 合并链（逐节点）

| # | 节点 | 来源 head | 合入 commit | 冲突 | 解法 |
|---|---|---|---|---|---|
| 1 | docs 规格裁定 | `docs/spec30-modes-and-channel-ledger` `bd9b720` | `708c48a` | 无 | 快进式 merge |
| 2 | docs 另三份 | `docs/local-runbook` `da1bca4`、`docs/adm01` `e7a7f82`、`docs/adm-capability` `e7ea2b0` | `92d6083` / `175e4c8` / `821679e` | 无 | 逐份 merge，不阻塞主线 |
| 3 | K3 钉钉登录 | `feat/auth-identity` `7819f5c` | `377174a` | 无 | 直接合入；错误码 97/97、通道 19/19/19 |
| 4 | K1 宿主装配 | `feat/host-assembly` `c7bc039` | `012de5f` | 12 个文件 | 见 §2；通道 34/34/34 |
| 5 | K8 版本更新 | `feat/updater-M4-T14` `cf30b42` | `42504c9` | 多文件 | 见 §2；通道 38/38/38 |
| 6 | K2 产品界面 | `feat/product-ui` `1aa51c6` | `0355598` | 3 个文件 | `icon.icns`/`icon.png`/`renderer/index.ts` 均取 K2 |
| 7 | K3 设置宿主接线 | 本线（K3 端口 + M3 网关） | `79637ab` | — | 主进程注入 settings/model，内置 DeepSeek 双模型 |
| 8 | K3 新 head | `feat/auth-identity` `d4ade1f` | `ed4fd9c` | 无（自动并集） | 新增 `AUTH-2013`、固定回调端口 |
| 9 | 口径收敛 | 本线 | `ca00b3e` | — | spec/27 §9 补码、派生态断言、双模型断言 |
| 10 | M1 出网策略 | 本线 | `950482e` | — | 生产 fail-closed、ADR-028、证据 |

> 远端 fetch 在最后两轮遇到 GitHub HTTP/2 报错；已核对本地 `origin/feat/auth-identity` 与 `feat/auth-identity` 均指向 `d4ade1f`，其余分支头沿用了最近一次成功 fetch 的值。若远端已继续前进，需要再跑一次本记录的门禁。

## 2. 冲突文件与解法

| 文件 | 冲突来源 | 解法 |
|---|---|---|
| `packages/contracts/src/errors.ts` | K3/K1 共享 `ASTER-SETTINGS-UNAVAILABLE`；K8 追加 UPD 段 | 保留单条注释+meta，UPD 段追加在三段之后，`ERROR_CODES`/`ERROR_META` 取并集 |
| `packages/contracts/src/ipc/registry.ts` | K3 auth 3 + K1 product/agent 15 + K8 update 4 | 并集，手工保持分组顺序 |
| `packages/contracts/src/ipc/channel.ts` | 权限声明两侧都改 | 权限并集（auth/model/project/session/agent/update） |
| `packages/contracts/src/ipc/host.ts` | `SETTINGS_ERRORS` 两侧不同 | 取 K1（含 `ASTER-SETTINGS-UNAVAILABLE`） |
| `packages/contracts/src/ipc/public-api.ts`、`src/index.ts` | 导出列表 | 并集 |
| `apps/desktop/src/main/ipc/handlers.ts` | `HostServiceAdapters` 形状 | auth+project+update 并集；model 默认码取 K1 `ASTER-MODEL-UNAVAILABLE` |
| `apps/desktop/src/preload/api.ts` | `settings.set` 请求形状 | 取 K1 `buildRequest(...)`（`{traceId,input}`） |
| `apps/desktop/src/preload/index.ts` | K8 第二桥 `asterUpdates` | **删除**，只保留 `exposeInMainWorld('aster', bridge)`；更新事件收敛为待办（§7） |
| `apps/desktop/src/main/index.ts` | auth/host/update 三段装配 | 三段并集；update 端口移入 `host`；`status: async () => updater.getStatus()` |
| `apps/desktop/src/preload/api.test.ts` | NAMESPACES | 10 个（含 update） |
| `packages/contracts/test/contracts.test.ts` | 通道数 34 | 改为 **38** |
| `packages/model-provider/test/contract-alignment.test.ts` | 闭集字面量 | 全部改派生态；RESERVED 追加 K8 两码 |
| `apps/desktop/src/renderer/features/workbench/settings-client.ts` | 桥名/方法名 | `window.aster.v1`、`settings.set`、`{input:{...}}`、`record?.keyRef` |
| `config/external-deps.manifest.json` | 结构双写 | 单一 `deps[]`（`idp.dingtalk` + `updater`），删 `$schema`，production/default=real |

## 3. 错误码派生（源码派生 → 登记双向比对）

命令（可复现）：

```bash
npx vitest run --config reports/merge/evidence/vitest.evidence.config.ts error-code-derivation
```

结果（`reports/merge/logs/error-code-derivation.log`）：

- `ERROR_CODES` = **120**，`ERROR_META` 行数 = **120**，`ERROR_REGISTRY` 键数 = **120**
- 重名：`[]`；`missingInRegistry`（派生有、登记无）= `[]`；`zombieRegistered`（登记有、派生无）= `[]`
- 逐域（派生 == 登记，全 `equal=true`）：`ASTER-*` 81、`AUTH-*` 13、`ORG-*` 4、`SETTINGS-*` 5、`UPD-*` 17

口径变化与差异来源（逐条）：

| 阶段 | 总数 | 差异来源 |
|---|---|---|
| main 基线 | 80 | 实测 80（此前有人按 85 计，差 5 条为未登记/重复计入） |
| + K3 `7819f5c` | 97 | +17（含与 K1 共享的 `ASTER-SETTINGS-UNAVAILABLE`） |
| + K1 `c7bc039` | 101 | +5（同类码只记 1 次） |
| + K8 `cf30b42` | 118 | +17 |
| + K3 `d4ade1f` | **119** | +`AUTH-2013`（登录回调地址不可用） |
| + M1（本线） | **120** | +`ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED`（生产缺私有端点） |

> 118 与旧报告“85+16+17”数值巧合一致但构成不同：真实并集是 80 + 5 + 17 + 17 − 1（共享码）= 118。

保留字面量的说明：

- `packages/model-provider/test/contract-alignment.test.ts`：**已无** `toHaveLength(<数字>)`；模型域数量改为“登记集合 − 宿主自有码（`TOKEN-DRIFT`/`UNAVAILABLE`/`PRIVATE-ENDPOINT-REQUIRED`）”派生。
- `packages/contracts/test/contracts.test.ts:176` 仍保留 `toHaveLength(38)`：它是**通道登记册的冻结断言**（防止有人误删通道），与错误码闭集无关；三面一致性由 `gate:ipc-ledger` 负责。

## 4. 台账 / 清单 / 桥形状

- `gate:ipc-ledger` 三面 **38 / 38 / 38**，`preloadOnly`、`mainOnly`、`contractMissing` 均空（`reports/merge/logs/final-ipc-ledger.log`）。
- `settings.save` 已退役：全仓运行时 TS 中无调用点（仅 i18n key、UI 本地属性与 fixtures 文本残留），统一为 `settings.set`。
- `config/external-deps.manifest.json`：单一 `deps[]`，含 `idp.dingtalk`、`updater`；无 `$schema`；`production/default` 均 `real`。
- 桥形状：全仓仅 `exposeInMainWorld('aster', bridge)`；`gate:bridge-shape` 38 条全绿，`bridge.test.ts`、`channel-contract.test.ts` 绿。
- `tests.lock.json` 未改动、未重签（`git status` 无该文件变更）。

## 5. Key 三份证据（合成 Key，不触真实凭证）

证据脚本：`reports/merge/evidence/model-chain-evidence.test.ts`
日志：`reports/merge/logs/model-chain-evidence.log`

1. **不填 Key**：`model.chat` → `ASTER-SECRET-UNAVAILABLE`（`elapsedMs` 0，不是 `UNIMPLEMENTED`/`INTERNAL`）。
2. **填 Key**：`settings.set` 写入 `sk-evidence-synthetic-…`（38 字符）→ `encrypted-secrets.json` 320 字节，`secretFileHasPlaintext=false`；实际内容仅 `ciphertext`/`fingerprint`/`bytes`：

   ```json
   {"version":1,"backend":"aes-256-gcm-evidence","entries":{"api-key.deepseek":{"algorithm":"aes-256-gcm-safeStorage","backend":"aes-256-gcm-evidence","ciphertext":"oRm+AyizJi2bDmx0MohGN6gRDlkufDntyLxoHfZbz/eKNUypwyBppK144BlL69VrvmniLSv+Uc9KH3QhNDBej9D8","fingerprint":"e8ea936cc1b1","updatedAt":1793689924422,"bytes":66}}}
   ```

   重启（重新打开目录+SecretStore）后 `settings.get` → `keyRef = safeStorage://powercollab/api-key.deepseek`，主进程内解密 `matchesOriginal=true`。
3. **真发请求**（本机假 OpenAI 兼容 SSE 端点，baseUrl `http://127.0.0.1:<port>/v1`）：
   - 请求路径 `/v1/chat/completions`（provider 只拼 `/chat/completions`）
   - `model=deepseek-chat`、`stream=true`
   - `Authorization`：存在，长度 **45**（未打印原文）
   - 首字节 **7ms**，整体 53ms，返回 `你好，这是假端点。` / `finish_reason=stop` / `modelId=deepseek`

> 预设口径：内置 `baseUrl=https://api.deepseek.com`（dev 可见）。因拼接规则是 `baseUrl + '/chat/completions'`，官方预设的实际路径是 `/chat/completions`；若要固定出现 `/v1/chat/completions`，把预设改成 `https://api.deepseek.com/v1` 即可（DeepSeek 官方两种写法均可用）。生产不注入云端，见 §6。

## 6. M1 生产出网策略（fail-closed）

策略模块：`apps/desktop/src/main/host/model-egress.ts`；profile 由 `app.isPackaged` 判定（可 `ASTER_MODEL_PROFILE` 覆盖排障）。

证据（`reports/merge/logs/model-egress-evidence.log`）：

| 场景 | 结果 |
|---|---|
| 生产 + `https://api.deepseek.com` | `ASTER-MODEL-EGRESS-DENIED`，`details.host=api.deepseek.com`，**`transportCalls=0`**（一次网络都不发） |
| 生产 + 无任何端点 | `ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED`，`model.list=[]`（不回落云端） |
| 生产 + `127.0.0.1` 假端点 | 通过，`text=ok`，列表只含私有端点 |
| dev + `https://api.deepseek.com` | 校验通过（`isHostAllowed=true`），仅做断言，**未真正连官方** |
| 地址段 | `127/8`、`10/8`、`172.16/12`、`192.168/16` 放行；公网 IPv4、`api.deepseek.com`、其伪造子域拒绝；管理员白名单域名放行 |

UI：设置页 `baseUrl` 改为**只读**，只展示开发态云端预设或部署注入的私有端点，禁止手填公网地址；主进程策略是真正的强制点。

ADR：`docs/spec/17-ADR记录.md` 新增 **ADR-028**（决策/理由/影响面/反例/回滚/关联），版本表升至 v0.5。

## 7. 错误映射（实测）

| 上游现象 | 映射错误码 | 用例/证据 |
|---|---|---|
| 401 / 403 | `ASTER-MODEL-AUTH` | 假端点返回 401/403（`/logs/model-chain-evidence.log`） |
| 429 | `ASTER-MODEL-RATE-LIMIT` | 假端点返回 429 |
| 5xx | `ASTER-MODEL-SERVER` | 假端点返回 500 |
| 首字节超时（默认 30s） | `ASTER-MODEL-TIMEOUT` | 计时器压到 200ms，`partial=false` |
| 流空闲中断（默认 60s） | `ASTER-MODEL-STREAM-STALLED` | 首包后停流，`partial=true`（已收到 delta），`receivedDeltas` 一并透出 |
| 生产公网主机 | `ASTER-MODEL-EGRESS-DENIED` | 见 §6 |
| 生产缺私有端点 | `ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED` | 见 §6 |

计时器口径仍为 **首字节 30s / 流空闲 60s**（`DEFAULT_STREAM_TIMERS`，gateway.ts），未放宽。`deepseek-reasoner` 长思考是否可能超 30s：本地无法实测（禁止连公网），按 30s 保留并把该风险登记为待确认项，等你确认后再调。

## 8. 诚实清单：合上了但功能仍缺（技术债）

| 项 | 现状 | 权威侧 | 后续收敛 |
|---|---|---|---|
| `agent-worker` | 只有 `ping` | K1 交付的 `apps/desktop/src/main/agent/agent-worker.ts` | M2 补齐工具执行；本线按约定未改 |
| `packages/storage` 空壳 | 无实现；K1 另建 `agent-state-store.ts` | **K1 的 `agent-state-store.ts` 为实际权威** | 二选一：把实现迁入 `packages/storage` 或删除空壳；建议前者，避免两套状态层 |
| K8 `ASTER-UPD-INSTALL-READONLY`、`ASTER-UPD-REVOKED` | 已登记、无抛出点（RESERVED，带到期注释） | K8 | 安装/吊销路径落地后移除 RESERVED |
| K8 更新事件 | 第二桥 `asterUpdates` 已删除 | 本线收敛决定 | 改走 `agent.subscribeEvents`，目前尚未推送更新事件 |
| K8 测试签名密钥 | 上游漏提交（`.pem` 被 ignore） | 本线补 `fixtures/mock/updater/keys/*.pem` | `gate:secrets` 排除 `fixtures/mock/`（合成夹具，非真实凭证） |
| 模型选择 UI | `model` 为文本输入 + 两个 datalist 建议 | K2 | 若要强约束，改为下拉并只允许 `model.list` 项 |
| 生产端点下发 | 目前靠部署预置 `model-endpoints.json` + `ASTER_MODEL_ALLOWED_HOSTS` | 本线 | 管理端下发通道待 admin-console 线提供（本线未动） |
| 回调 env 命名 | `ASTER_IDP_DINGTALK_REDIRECT_URI` 与清单 `ASTER_DEP_IDP_*` 前缀不一致 | K3 | 清单未列该变量（可选、有默认值，不构成 requiredEnv 冲突）；建议清单增 `optionalEnv` 字段后再统一命名 |

## 9. 仍未通的部分

- 未跑 `electron-builder` / `dist:mac`（按要求）。
- 未真正连 `api.deepseek.com`，也未使用真实 Key；`deepseek-reasoner` 的首字节实测值缺失。
- `apps/admin-console` 未改（服务端线另有人）。
- 桌面端只做了构建验证（`pnpm --filter @aster/desktop build` 通过），未在 GUI 会话里人工点选。

## 10. 一句话结论

在 `integration/real-merge-20261103@950482e` 上，`pnpm install --frozen-lockfile` + `pnpm --filter @aster/desktop dev` 可启动桌面端；用户可填一次 DeepSeek Key（开发态云端 / 生产私有端点），未填时得到 `ASTER-SECRET-UNAVAILABLE`，填了即经 safeStorage 密文落盘、重启可读回并解密出网——但生产打包态若未注入私有模型端点，`model.chat` 会以 `ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED` 明确拒绝，不会外流。
