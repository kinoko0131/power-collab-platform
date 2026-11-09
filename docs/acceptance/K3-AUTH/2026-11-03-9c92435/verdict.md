# K3-AUTH 验收结论

**结论：PENDING-FIX。** 代码与安全行为（必验 1–4）全部通过，未发现可被利用的登录/密钥缺陷；阻塞项只有两处**交付物事实性错误**，各为一行级修正，**不需要改代码**：

- **B1｜证据包记录的基线是假祖先**：`report.json` / `report.md` 写 `base=11dd004`，但 `11dd004` 不是 `9c92435` 的祖先（真实合并基点 `a1b7ca2`）。证据实际按 `a1b7ca2..27267be` 采（51 个文件），字段却记成 `11dd004`；按记录值复核会得到 125 个文件并混入 admin-console 删除项，审计链不自洽。
- **B2｜`contract-requests.md` 的 manifest 条目自相矛盾**：建议条目写 `"mode": "mock"`，同一文档下一条又写「`production` 环境禁止 `mock`」。按 mode 优先级，清单值高于内置默认；一旦集成方照抄到 `config/external-deps.manifest.json`，生产解析将得到 `mock` 并抛 `ASTER-DEP-MODE-ILLEGAL`，等于生产登录整体不可用。

| 项 | 值 |
|---|---|
| 里程碑 | K3 / AUTH（钉钉登录与密钥加密） |
| 分支 / PR | `feat/auth-identity` / #11（未合并） |
| 复核 HEAD | `9c92435`（证据提交；代码 HEAD `27267be`；合并 main 的 merge commit `02ff956`） |
| 证据包 | `reports/K3-auth/20261103T013500Z-27267be/`（`evidence-verify` exit 0） |
| 真实合并基点 | `a1b7ca2`（PR #6 / M3 合入 main 的 merge commit） |
| 当前 `origin/main` | **`9b862b9`**（验收期间由 `11dd004` 前进到 `9b862b9`，新增 PR #13 / CR-09 快照入锁） |
| 复核方式 | 只读 worktree `/private/tmp/auth-identity`（`9c92435`），全部命令自跑；临时独立用例跑完即删，worktree 收尾 `git status` 干净 |
| 环境 | macOS / Node v22.23.2 / Vitest 2.1.9 |

## 一、必验项结论

| # | 必验项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 登录安全（PKCE/state/HTML/端口） | **通过** | S256 公式自算一致；授权 URL 无 verifier；`stateMatches` 用 `timingSafeEqual`；成功/失败/错误路径 HTML 均 0 反射；超时 → `AUTH-2004` 且端口在 `finally` 关闭（TCP 复连被拒） |
| 2 | mock/real 零改码 | **通过** | 同一 `createDingTalkAdapter`，仅探针不同；real 缺 `appSecret` → `ASTER-DEP-CREDENTIAL-MISSING`；production+mock → `ASTER-DEP-MODE-ILLEGAL`；自建 HTTP 回放服务逐字段相等 |
| 3 | 密钥与重启 | **通过** | 文件 `0600` / 目录 `0700` / 原子 `rename` / 无 `.tmp` 残留；密文文件 0 明文；重启仅凭 refreshToken 换新；三出口 0 命中 |
| 4 | 脱敏单一实现 | **通过（限定 desktop services）** | `auth/redaction.ts`、`model-gateway/redaction.ts` 导出与 `shared/redaction.ts` **同一函数引用**；全仓另见 `packages/model-provider/src/errors.ts` 既有副本（非本轮引入，见观察项 O3） |
| 5 | 证据与门禁 | **部分通过（B1）** | `evidence-verify` exit 0；80/718、93.8/84.08 自算一致；tests-lock drift 130；scope 68/68/0；但证据 `baseSha` 为假祖先 |
| 6 | 边界与合并 | **通过（含口径说明）** | 相对合并基点 contracts/preload/ipc 零差异；相对当前 main 契约差异仅 3 个 admin-api 删除（main 前进所致，非 K3 改动）；与 `9b862b9` `merge-tree` exit 0、0 冲突 |
| 7 | 契约请求 | **部分通过（B2）** | AUTH-2001…2012 / ORG-3001…3004 与代码映射 16/16 自动比对一致，且与 `spec/27 §9` 逐字段一致；manifest 条目 `mode:"mock"` 与「生产禁 mock」矛盾 |

## 二、详证

### 1. 登录安全（自跑，不采信自述）

- **PKCE 确为 S256**：`pkce.ts` 由 `randomBytes(48)` 生成 verifier，`challenge = base64url(sha256(verifier))`。独立用例自算期望值后断言：`code_challenge` 等于期望值、`code_challenge_method=S256`、URL 内无 `code_verifier`、URL 字符串不含 verifier。
- **state 恒定时间**：`stateMatches` 先做等长判断，再用 `crypto.timingSafeEqual`；缺失/长度不等返回 `false` 且不抛。
- **HTML 不反射**：`loopback.ts` 只有两个**常量** HTML（成功/失败），404 返回 `not found`。独立构造三条路径：
  - `?code=SECRET-CODE-123&state=SECRET-STATE-456` → 200，正文含「登录完成」但 0 命中两个秘密值；
  - `?error=access_denied&state=SECRET-STATE-789&error_description=SECRET-DESC` → 200，正文含「登录未完成」但 0 命中；
  - 路径不匹配 `?code=SECRET-CODE-XYZ8` → 404，正文 0 命中。
- **回环只绑 `127.0.0.1` 随机端口**（`loopback.ts` `listen(0, '127.0.0.1')`）。
- **超时确会释放端口**：以 50ms 超时的真实回环跑 `AuthService.login`（`openExternal` 不回调），抛 `AUTH-2004`；随后对该端口发起 TCP 连接**被拒绝**，证明 `finally { receiver.close() }` 真执行。
- **附加检查**：成功回调后 60ms 内 0 未处理 Promise 拒绝（计时器失败分支被 `Promise.race` 吸收，不会在真实登录成功路径留 unhandled rejection）。
- 登录失败日志字段仅 `{code, mode}`；`DomainError` 只把细节放 `cause`，不进用户文案与诊断包。

### 2. mock/real 零改码（同一适配器，配置切换）

- `dependency-registry.ts`：`resolveMock` 使用 `createMockTransport(fixtureProfile)`；`resolveReal` 使用 `options.transport ?? createFetchTransport()`；两者**只差探针**，适配器构造代码同一处。
- 模式解析（`dependency-registry.ts`，spec/31 §2.2）：显式 mode > 环境变量 > 策略 > 设置 > 配置清单 > 默认；`production` 无显式配置 → **real**；`production` + mock → `ASTER-DEP-MODE-ILLEGAL`；real 缺 `appSecret` → `ASTER-DEP-CREDENTIAL-MISSING`，**不回落 mock**（独立用例直接断言异常码）。
- **独立回放比对**（不复用仓库测试）：自行读取 `cassette.jsonl`，用 `node:http` 起本地服务按 `method+path+bodyMatch` 匹配并回放，`date` 头对齐注入时钟；把 real 端点的 host 全部指向本地服务。比对：
  - `tokens`（access/refresh/expireIn/corpId）、`me`、`user`（含 `status`、`deptIds`）、`departments`、`members` **完全相等**；
  - 全量组织快照（fullSync）**完全相等**。

### 3. 密钥与重启

- `secret-store.ts`：`mkdir(dir, {recursive:true, mode:0o700})`；写临时文件 `{mode:0o600}` → `rename` 原子替换；读失败返回 `ASTER-SECRET-DECRYPT`，后端不可用返回 `ASTER-SECRET-UNAVAILABLE`。
- 独立实测：写入 `REFRESH-PLAINTEXT-9f8e7d6c5b4a3210` 后，`encrypted-secrets.json` 文件模式 **0600**、目录 **0700**、正文 0 命中明文、目录内无 `.tmp`、回读明文一致。
- 全仓 `find` 未发现提交的 `encrypted-secrets.json`；`packages/contracts`/`shared` 无令牌落盘路径。
- 重启恢复：新 `SessionManager` 的 `currentSession()===null`；`restoreRefresh` 只从加密库取 refreshToken 调 `adapter.refreshToken`，返回全新 accessToken；新实例序列化结果 0 命中旧 accessToken。
- 吊销路径：refresh 抛 `AUTH-2008` 时删除本地密文并清空 `current`（`session-manager.ts:169-172`）；并发刷新 `AUTH-2007`。
- 三出口：`buildAuthDiagnostics` / `serializeAuthError` / 日志事件对已知密钥均 0 命中（独立用例断言）。

### 4. 脱敏单一实现

- `shared/redaction.ts` 是规则实现；`auth/redaction.ts` 仅重导出 + auth 事件类型适配；`model-gateway/redaction.ts` 本轮把原 88 行规则删除，改为引用 `shared`（`git diff` 可见 -69 行规则代码）。
- 恒等断言：`authRedactText === sharedRedactText === gatewayRedactText`（同一函数引用，不是两份同逻辑副本）。
- M3 原用例全量复跑仍在 718 例内通过。

### 5. 门禁与数字（自跑）

| 门禁 | 命令 | exit | 实测 |
|---|---|---|---|
| G0 | `pnpm g0` | **1** | 仅 `tests-lock` 失败；prettier/lint/typecheck/no-skip/secrets/hook-audit 全 0 |
| G1 | `pnpm g1` | 0 | **80 文件 / 718 用例** |
| G2 | `pnpm test:coverage` | 0 | lines **12007/12800 = 93.8%**；branches **3085/3669 = 84.08%**；functions 95.32% |
| TESTS-LOCK | `tests-lock.mjs --verify` | 1 | `locked=23 checked=149 drift=130`（**126 new + 4 changed**：`e2e/m0-smoke`、`ipc/handlers`、`preload/api`、`contracts/test/contracts`） |
| SCOPE | `scope.mjs --claim ... --diff a1b7ca2..9c92435` | 0 | **68 变更 / 68 范围内 / 0 越界** |
| SECRETS / NO-SKIP / IPC / HOOK / DOCTOR | 各自脚本 | 0 | 0 命中 / 扫描 391 文件 0 跳过 / 通过 / 通过 / 通过 |
| EVIDENCE | `evidence-verify.mjs ... --allow-empty-reqs` | 0 | 通过（`acceptance=null` 警告） |

### 6. 边界与合并

- 相对**合并基点** `a1b7ca2..9c92435`：`packages/contracts`、`apps/desktop/src/preload`、`apps/desktop/src/main/ipc` **零差异**。
- 相对**当前** `origin/main..9c92435`：preload/ipc 零差异；contracts 仅 3 处删除（`admin-api.ts`、`index.ts` 一行导出、`admin-api.test.ts`），来源是 main 已合入 admin-console（PR #12），**不是 K3 越界改写**。任务书要求「为空」在当前 main 下不可能成立，需按合并基点判定。
- `merge-tree --write-tree origin/main 9c92435` **exit 0、无冲突消息**（同时对齐 `11dd004` 也是 0 冲突）。
- `services/settings/**`：K3 **新增** `api-key-settings.ts` 等文件，**未覆盖** M3 的 `settings-service.ts`；无文本冲突。但同目录存在两个同名导出：`api-key-settings.ts` 的同步 `createSettingsService` + `SettingsService` 与 `settings-service.ts` 的异步 `createSettingsService` + `SettingsService`——组合根若从目录桶文件一次性导入会产生歧义（见 O4）。

### 7. 契约请求

- **AUTH-2001…2012 / ORG-3001…3004**：自动解析 `contract-requests.md` 16 行与 `auth-errors.ts` 映射表逐字段比对，**16/16 一致**（HTTP、retryable、恢复动作）；`auth-errors.ts` 又与 `spec/27 §9` 的表逐字段一致（含 2006/2010 `retryable=false`、ORG-3003 422、ORG-3004 403）。
- 每条均有触发条件/HTTP/retryable/恢复动作，四要素齐全；代码中每个码都有真实抛出点（`AUTH-2010` 由 5 次/10 分钟窗口触发，`ORG-3002` 由增量无游标触发等）。
- `spec/14 §7.5` 是模型网关 `errorClass` 决策表（network/timeout/…），与 AUTH/ORG 不同域，不能逐码对齐；K3 契约表保留了 `retryable` 与恢复动作两列，结构上与该决策表的可重试语义兼容，且与其所属域 `spec/27 §9` 完全一致。
- **manifest 条目**：`profile=dingtalk-v1`、`contractVersion=2026-11-03.1` 与 `fixtures/mock/dingtalk-oidc/dingtalk-v1/manifest.json` 一致；`requiredEnv` 两项与代码读取的 `ASTER_DEP_IDP_DINGTALK_APP_ID/APP_SECRET` 一致；**唯一不自洽处是 `"mode": "mock"`（B2）**。

## 三、观察项（非阻塞）

- **O1｜证据元数据两处偏差**：`baseSha`（B1）；`amendments` 写 `checked=64`，本分支实测 `checked=149`（应为「基线 main 的 64」，表述需限定）。`hashes.json` 不覆盖 `report.json`，改字段不影响哈希。
- **O2｜覆盖率阈值口径偏高**：`report.json` 写 `branches 80 / diffLines 80`，实际 `vitest.config.ts` 只有 `lines 90 / branches 75`（无 `diffLines`）。数值本身达标，但记录与配置不符。
- **O3｜「全仓唯一规则源」只在 desktop services 成立**：`packages/model-provider/src/errors.ts` 仍保留一份 `sk-` 规则（M3 既有，K3 未触碰）。若目标确为「全仓唯一」，需后续单独收敛。
- **O4｜设置服务同名导出**：见 6；建议集成时把 K3 工厂改名为 `createApiKeySettingsService` / `ApiKeySettingsService`，或由组合根显式按文件路径导入。
- **O5｜清单读取尚未接线**：`configManifestPath` 只有调用方可传，当前无组合根传入，`config/external-deps.manifest.json` 也不存在——清单条目目前是声明态，不生效；需集成时接线。
- **O6｜claim 未随证据入包**：`report.json.claim.claimPath=/tmp/k3-claim.json`，包内无该文件，`leaseUntil=2026-11-03T09:00:00Z` 已过期；scope 需用 `report.json` 内 `pathsWrite` 复现（本次即如此，结果 0 越界）。

## 四、修复后转 GREEN 的前置

### 实现方（B1/B2，1 行级）

1. `report.json`/`report.md` 的 `baseSha` 改为 `a1b7ca2`（或改为「diff 基点」字段并注明 `merge-base`），`amendments` 的 `checked` 限定为「基线 main」；提交新的证据修订 commit。
2. `contract-requests.md` manifest 示例删除 `"mode": "mock"`（推荐不写 `mode`，由内置默认按环境判定；或写 `"real"`），并注明「本地调试用 `ASTER_DEP_IDP_DINGTALK_MODE=mock` 覆盖，禁止写入清单」。

### 集成方（合入前必须落地）

1. **契约登记**：将 `AUTH-2001…2012`、`ORG-3001…3004` 登记进 `packages/contracts/src/errors.ts`（当前 main `9b862b9` 未登记，`git grep AUTH-2001` 为空），随后把 `auth-errors.ts` 改为从 contracts 导入。
2. **manifest 条目**：创建 `config/external-deps.manifest.json`（`idp.dingtalk` 的 `profile/contractVersion/requiredEnv` 照抄，`mode` 不写或写 `real`），并把 `configManifestPath` 传入组合根——否则清单永不生效。
3. **统一重签**：`tests.lock.json` 在 main 仍是 `locked=23`（含 CR-09 新增的 `__snapshots__` 集合），K3 合并后将出现 130 条漂移；由发布工程一次性纳入 K3 + admin-console + 既有测试资产并重签。
4. **合并顺序建议**：
   1. 先在 #11 上修 B1/B2 并重采证据；
   2. main 侧完成契约登记 + manifest 文件 + 组合根接线；
   3. 统一重签 tests.lock；
   4. 最后合并 #11（`merge-tree` 对 `9b862b9` 已 0 冲突），合并后顺手整改 O4 的同名导出；
   5. 注意合并后覆盖率分母再变（`services/**`、`packages/settings` 全量计入），需重跑 G2 确认仍 ≥ lines 90 / branches 75。

## 五、证据索引

- `logs/g0.log`：G0 全量（exit 1 仅 tests-lock）
- `logs/g1-unit.log`：80 文件 / 718 用例
- `logs/coverage-total.txt`：12007/12800、3085/3669
- `logs/tests-lock.json`：`locked=23 checked=149 drift=130`
- `logs/scope.log`：68/68/0
- `logs/evidence-verify.log`：exit 0
- `logs/independent-audit.log` + `logs/independent-audit.test.ts.txt`：**自建 14 条独立用例**（PKCE/state/HTML 反射/端口释放/超时关闭/模式错误/自建 HTTP 回放逐字段比对/0600+原子写+明文 grep/重启恢复/三出口/单例恒等），14/14 通过
- `logs/git-integrity.log`：HEAD、`origin/main`、merge-base、`merge-tree`、契约/preload/ipc 差异、02ff956 父提交、settings 文件与同名导出
- `logs/no-skip.log` / `secrets.log` / `ipc-ledger.log` / `hook-audit.log` / `doctor.log`

作者：Sam（@sam）
