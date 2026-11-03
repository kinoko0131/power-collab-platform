# K8 版本管理与客户端自动更新 — 交付报告

- 任务：K8 / M4-T14
- 分支：`feat/updater-M4-T14`
- 基线：`origin/main = 46a46d1`（原定 `9b862b9`，main 已前进，按"先合 main 后取并集"合并）
- 状态：`PENDING-ACCEPTANCE`（实现方不写 GREEN，`acceptance=null`）
- 本轮口径：**只做功能与边界验证，不跑真实打包**。所有用例走夹具包（各数 KB），
  真实 98MB zip / 249MB app 的体积与耗时留 RC。

## 1. 设计决策

| 决策 | 理由 | 落点 |
|---|---|---|
| v1 只做**整包更新**，不做差分 | 差分需要 bsdiff 基线矩阵与逐版本构建链，维护成本高于收益；98MB 内网分发可接受 | spec/29 §11.0 |
| mac 更新用 `zip`，`dmg` 只给人装 | 只有 zip 能被程序解包替换；dmg 需挂载，不适合自动流程 | spec/29 §11.5 |
| `installMode` 由 `codesign -dv --verbose=4` **实测**判定，不靠配置猜 | 未签名/ad-hoc 包替换后 Gatekeeper 会报"应用已损坏" | spec/29 §11.7 |
| 未签名阶段不调安装器，只做 `handoff` | 现在就是未签名产物；原地替换必然失败并且会毁掉运行中的 app | spec/29 §11.7、§11.15 |
| 签名覆盖**整个规范化清单** | 只签 version 字段时，攻击者可改 `minimumVersion`/`sha256`/`rollout` | spec/29 §11.6 |
| 防重放用单调 `sequence`，不用时间戳 | 时钟偏移会误杀（既有 `AUTH-2011` 真实用例） | spec/29 §11.6 |
| 灰度用 `sha256(deviceId + "\n" + version)` | 同一设备结果必须稳定，否则刷新一次版本号就变 | spec/29 §11.4 |
| `update.status` 如实暴露 `installMode`/`managed`/`pendingPrompt`/`secretCheckOk` | 渲染进程不自行猜测"能不能静默装" | 契约 `UpdateStatusSchema` |
| 检查不阻塞启动：30s ±20% 首查、4h 周期、指数退避 | 启动瞬间抢登录/模型初始化的网络 | spec/29 §11.3 |
| `appId`/签名身份/Keychain 条目名列为发布禁令 | 变更会导致 `safeStorage` 密文全部解不开，等同锁死用户数据 | spec/29 §11.15 |
| `settings.set` 采用 K1 超集形状（偏好或端点二选一） | `settings.save` 窄形状在合体前退役，避免两套写入语义 | 契约 [host.ts](../../../../packages/contracts/src/ipc/host.ts) |
| 2.5× 磁盘预检读**签名清单 `size`**，不设静态包大小 | 真实包大小随版本变化，写死会让"包变大仍判定空间够" | spec/29 §11.8 |
| 生产更新源只认 `ASTER_UPDATE_BASE_URL`，缺失即禁用 | 清单里的本地 mock 地址不得在 real 模式静默生效（fail-open） | spec/29 §11.5 |

### 状态机

```
                 ┌──────────────┐
   start() ─────►│    idle      │
                 └──────┬───────┘
      check()           ▼
                 ┌──────────────┐  304 / 无新版   ┌───────────────┐
                 │  checking    │───────────────►│  up-to-date    │
                 └──────┬───────┘                 └───────────────┘
   验签/防重放/通道/架构/灰度 │
        ┌─────────┴──────────┬──────────────┬───────────────┐
        ▼                     ▼              ▼               ▼
 ┌────────────┐        ┌────────────┐  ┌────────────┐  ┌────────────┐
 │  failed    │        │ available  │  │  required  │  │  managed   │
 └────┬───────┘        └─────┬──────┘  └─────┬──────┘  └────────────┘
      │ 退避重试             │ download()     │ download()
      │                      ▼                ▼
      │               ┌──────────────┐  ┌──────────────┐
      │               │ downloading  │─►│  downloaded  │
      │               └──────┬───────┘  └──────┬───────┘
      │                      │ 取消/失败       │ install()
      │                      ▼                 ▼
      │               ┌──────────────┐  ┌──────────────┐
      │               │  failed      │  │  installing  │
      │               └──────────────┘  └──────┬───────┘
      │                                         ▼
      │                                  ┌──────────────────┐
      └─────────────────────────────────►│ restart-required │
                                         └──────────────────┘
```

`installAction`：`replace`（仅 `signed-managed`）、`handoff`（`unsigned-handoff`）、`blocked`（未确认退出）、`none`。

### 失败路径表

| 场景 | 错误码 | 是否可重试 | 磁盘后果 | UI 行为 |
|---|---|---|---|---|
| 网络不可达 / 超时 | `ASTER-UPD-NETWORK` | 是 | 保留 `.part` | 静默退避，不弹窗 |
| 清单 404/500 | `ASTER-UPD-NETWORK` | 是 | 零写入 | 静默退避 |
| 清单签名被改 | `ASTER-UPD-SIGNATURE-INVALID` | 否 | 零写入 | 显示"更新源异常" |
| 未知 keyId | `ASTER-UPD-KEY-UNKNOWN` | 否 | 零写入 | 同上 |
| 重放旧清单（sequence ≤ last） | `ASTER-UPD-MANIFEST-STALE` | 否 | 零写入 | 同上 |
| 普通降级包 | `ASTER-UPD-DOWNGRADE-BLOCKED` | 否 | 零写入 | 隐藏/提示 |
| 通道不匹配（stable 看到 beta） | `ASTER-UPD-CHANNEL-MISMATCH` | 否 | 零写入 | 不下发 |
| sha256/大小不符 | `ASTER-UPD-INTEGRITY` | 是（重下） | 删除 `.part` | 提示重试 |
| 磁盘不足（< 2.5×） | `ASTER-UPD-DISK-FULL` | 否 | 下载前失败，零写入 | 可读错误 |
| 并发下载 | `ASTER-UPD-BUSY` | 是 | 不动 | 忽略第二次 |
| 安装目录只读 | `ASTER-UPD-INSTALL-READONLY` | 否 | — | 降级 handoff + 原因 |
| MDM 管理设备 | `ASTER-UPD-INSTALL-DENIED` | 否 | — | 只提示联系管理员 |
| 安装器失败 | `ASTER-UPD-INSTALL-FAILED` | 是 | 保留包 | 提示重试 |
| 连续启动失败 ≥3 次 | `ASTER-UPD-ROLLBACK-SUGGESTED` | — | — | 建议回滚上一版本 |
| 更新后密钥自检失败 | `ASTER-UPD-SECRET-CHECK` | 否 | — | 立即告警，不静默重登 |

## 2. 八条行为实测（真跑：真 HTTP + 真文件系统 + 真计时器）

### 成功链路（原始输出）

```
[K8-DEMO] {"phase":"success-chain","checkState":"available","availableVersion":"0.2.0",
"downloadState":"downloaded",
"sha256":"9f7ba9039cb679c01f47bfa27c2fe5586a43a819644626d831f541b2bbc14dd4",
"installAction":"handoff","installState":"restart-required",
"packagePath":"/var/folders/.../k8-success-ymdDGH/PowerCollab-0.2.0-arm64.zip",
"afterRestartState":"up-to-date","afterRestartVersion":"0.2.0"}
```

重启后用 `currentVersion=0.2.0 / build=12` 重新构造服务，检查结果为 `up-to-date`，即版本号"变化"已生效。

### 失败链路（原始输出）

```
[K8-DEMO] {"profile":"stable-bad-signature","state":"failed",
"lastError":{"code":"ASTER-UPD-SIGNATURE-INVALID","message":"清单签名校验失败"},"workDirFiles":[]}
[K8-DEMO] {"profile":"stable-not-found","state":"failed",
"lastError":{"code":"ASTER-UPD-NETWORK","message":"更新源返回 404"},"workDirFiles":[]}
```

`workDirFiles: []` 是"零写入"的直接证据（工作目录内没有任何文件被创建）。

### 用例覆盖矩阵

| # | 行为 | 用例 | 结果 |
|---|---|---|---|
| 1 | 正常链路 | `updater-service.test.ts > K8 行为 1` | pass |
| 2 | 签名错一字节 | `K8 行为 2`（断言零写入 + 错误码） | pass |
| 3 | 降级攻击 | `K8 行为 3`（0.2.0 拒 0.1.0，理由可读） | pass |
| 4 | 灰度内外 | `K8 行为 4` | pass |
| 5 | 强制更新 | `K8 行为 5`（`required`） | pass |
| 6 | 网络失败静默退避 | `K8 行为 6`（真实计时器验首查延迟 30s±20%，`start()` 立即返回） | pass |
| 7 | 崩溃回滚计数 | `K8 行为 7`（第 3 次启动标记 `rollbackAvailable`） | pass |
| 8 | 通道隔离 | `K8 行为 8`（stable 看不到 beta） | pass |

A–I 补充约束对应：`A：两种安装模式`（3 例）、`B：MDM/managed 与只读目录`（2 例）、
`C：密钥可用性自检`（1 例）、`D：sequence 防重放与 ETag`（2 例）、`E：灰度稳定性`
（单元：同 deviceId 10 次一致 + 1000 个哈希 8%–12%）、`F：不打断工作`（2 例）、
`G：磁盘预检/互斥/续传`（4 例）、`H：发布台账四状态与双人复核`（单元）、
`I：退避与隐私请求头`（2 例）。

用例文件：`updater-unit.test.ts`（27）、`updater-service.test.ts`（25，真 HTTP + 真计时器）、
`download.test.ts`（6，真 HTTP + 真文件系统），合计 58 例。

### v0.3 增补（D1–D3，真跑）

| 项 | 结论 | 证据 |
|---|---|---|
| D1 映射 | K8 **不写设置**；更新配置（通道/灰度）来自签名清单，不属于 `preferences` 也不属于端点 `record`，故只做契约退役，不硬塞 | `settings.set` 定义与 `origin/feat/host-assembly`（`d045111`）**逐字节一致**；差异仅剩 settings.get 的 `preferences`/`ASTER-SETTINGS-UNAVAILABLE`（与本通道无关） |
| D2 | 选 **A**：`installSizeBytes` 从依赖清单删除；预检用 `status.update.sizeBytes`（签名清单 `size`） | 新增用例：`size=506` → 2.5×=1265，`free=1264` 拒（`ASTER-UPD-DISK-FULL`、零 `.part`），`free=1265` 放行 |
| D3 | **硬覆盖**：real 模式只认 `ASTER_UPDATE_BASE_URL`，缺失返回 `null` → 更新禁用；不存在"缺省回落清单值"的 fail-open | `config-loader.ts` 的 `resolveBaseUrl()` 与 `main/index.ts` 调用点；3 条单测断言 production 无 env 为 `null`、有 env 用 env、development 才用 mock 地址 |

## 3. mock 更新源用法

```bash
# 启动（默认端口 4319）
node scripts/mock-update-server.mjs --profile=stable-normal --port=4319

# 健康检查 / 状态 / 故障注入（只影响本进程）
curl -s http://127.0.0.1:4319/__mock/health
curl -s http://127.0.0.1:4319/__mock/state
curl -s -X POST http://127.0.0.1:4319/__mock/control/fault -d '{"notFound":true}'
curl -s -X POST http://127.0.0.1:4319/__mock/control/reset

# 回放：manifest（带 ETag/If-None-Match）与 zip 字节流（Accept-Ranges/Range 206）
curl -si http://127.0.0.1:4319/stable/manifest.json
curl -si -H 'If-None-Match: <etag>' http://127.0.0.1:4319/stable/manifest.json   # 期望 304
curl -si -H 'Range: bytes=128-' http://127.0.0.1:4319/stable/PowerCollab-0.2.0-arm64.zip
```

清单里的 `sha256`/`size` 由 mock 按夹具包**实时计算**，不写死；`sequence` 由 profile 模板给出。
签名用 `fixtures/mock/updater/keys/test-ed25519.pem`（**测试密钥，绝不进生产信任链**）。

可用 profile：`stable-normal`、`stable-bad-signature`、`stable-downgrade`、`stable-not-found`、
`stable-slow`、`stable-interrupted`、`stable-disk-full`、`stable-required`、`stable-rollout`、
`stable-rollback`、`beta-normal`。

## 4. 夹具 vs RC 边界

| 本轮夹具验证（已真跑） | 留 RC / 发布前实测 |
|---|---|
| 清单解析、验签、防重放、降级、通道、灰度、退避 | 真实 Developer ID 签名与公证（`codesign` + `spctl`） |
| 下载、Range 续传、sha256、磁盘预检、互斥 | 真实 98MB zip / 249MB app 的体积与耗时 |
| 两种 `installMode` 判定与 `handoff` 行为 | 真机 `signed-managed` 替换 `.app` 与重启 |
| 崩溃计数、空闲门、密钥自检、发布台账字段 | Windows `nsis` 实机安装 |
| 签名错误零写入、404/慢速/中断/磁盘不足 | 企业内网更新源部署与 MDM 策略联动 |

**真实包上线前仍需补的三项检查：**

1. 用 Developer ID 产物实跑 `codesign -dv --verbose=4` + `spctl -a -vv`，确认 `installMode` 真实变为 `signed-managed`；
2. 用真实 zip（~98MB）量一次端到端：下载耗时、2.5× 磁盘峰值、被杀进程后的 Range 续传；
3. 在 `/Applications`（root 属主）与 MDM 纳管两台机器上验证降级与拒绝路径的可读错误。

## 5. 门禁与 drift

见 `report.json` 的 `gates[]` 与 `logs/`。要点：

- 覆盖率：全局行 93.21%（16429/17625）、分支 83.33%（3541/4249），阈值 90/75，`coverage-core` 通过。
- IPC 台账：契约 20 条、preload 20 条、主进程 20 条，三面差集 0（`settings.set` 替代 `settings.save`，非新增）。
- `gate:scope`：变更 132 个（含本证据包），范围内 132，越界 0。
- `no-skip` / `secrets` / `hook-audit` / `tsc node|renderer` / `prettier` / `eslint` 全绿。
- **tests-lock：未签、未改。** `locked=23 checked=223 drift=205`（基线 113 + 本分支增量 92）。
  按纪律保持红并如实上报，由验收方在 `test/K8-acceptance` 分支重签。
- 全仓 `g1`：81 个测试文件、756 例全通过；其中 updater 58 例（单元 27 + 集成 25 + 下载 6）。

## 6. 用户装上这一版之后的更新路径

1. 用户拿到的是未签名产物，首次启动后 30s±20% 后台静默检查内网 `stable` 源，命中新版则按
   `sha256 + Ed25519 + sequence` 校验后**只提醒不替换**（`installMode=unsigned-handoff`）。
2. 用户点"立即更新"后客户端下载 zip、校验通过、在 Finder 中揭示包并提示"退出应用后安装"，
   应用不原地替换自身，也不自动重启；任务执行中或存在未保存 diff 时连提示都会延后到空闲态。
3. 一旦产线换成 Developer ID 签名并公证，`codesign` 检测自动切到 `signed-managed`，
   同一套清单/下载/校验链路不变，只是安装环节改为退出时替换 + 重启生效。
