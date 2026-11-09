# services Node 22.15 启动修复独立验收

- 结论：**不通过**。启动修复的独立功能复验符合预期；适用的测试哈希锁门禁失败，不能签署 GREEN、合并或宣布整个 services 完成。
- 单元：services / M4-T07 / services-node22-startup；关联 M1-T07、F-ACC-01、F-ACC-04。
- 验收代理：`/root/services_acceptance`，新独立上下文；未参与实现，未读取实现方会话。实现方证据只用于哈希核查与复现线索，结论来自本次实跑。
- 基线：`514f201cfcc161df5f03cbf25cb31409a62a59a0`；候选：`62915af48fe4e7be4a6c89849001792af488efeb`。
- 实际验收工作树：`/Users/samqiu/Downloads/powercollab-services-node22-acceptance`，detached HEAD；项目主路径仍为 `/Users/samqiu/Downloads/LocalAgent`。
- 环境：macOS arm64，Node `v22.15.0`，pnpm `9.12.3`；依赖由集成代理在本工作树独立离线冻结安装。验收未安装或升级依赖。
- 实跑时间：2026-11-06 22:03–22:10（Asia/Shanghai）；记录依据 spec/28、33、35、10 及 PRD/02 对应需求。
- 写授权：集成代理建立的 `ops/claims/services-node22-independent.json`；仅本记录与 `reports/M4-T07/services-node22-independent/**`。未改实现、测试、锁、Git 配置或历史。

## 验收范围

本次只验收两个现有服务在锁定 Node 版本下的 TypeScript 启动兼容性：两个 package 的九条真实脚本、嵌套演示子进程，以及已有生产登录拒绝和 CSP 安全断言的保留。它是 F-ACC-01/04 的启动前提修复；没有将扫码 5 秒指标、桌面登录页、真实钉钉、全量服务能力或发布能力判定为通过。

候选相对基线共 10 文件：7 个源码/脚本/测试文件、2 个集成代理锁记录文件、1 个实现证据包。没有依赖、契约、DB 迁移、安全边界或进程协议变更；两个 resolver 均与基线字节一致。本次验收没有打包、提交、推送或合并。

## 实跑结果

下表证据均位于 `/Users/samqiu/Downloads/powercollab-services-node22-acceptance/reports/M4-T07/services-node22-independent/`；JSON 保留命令、退出码与原始 stdout/stderr，专属连接串已替换为环境变量引用。

| 检查与命令 | 判定 | 证据 |
| --- | --- | --- |
| `pnpm typecheck`、`pnpm lint`、`pnpm format:check` | PASS，均退出 0 | `typecheck.json`、`lint.json`、`format.json` |
| 两 app 各自 `pnpm --filter … typecheck` | PASS，均退出 0 | `admin-typecheck.json`、`identity-typecheck.json` |
| `pnpm test:unit --reporter=json --outputFile=…` | PASS，2132/2132，失败/跳过 0 | `unit.json`、`unit-tests.json` |
| `pnpm exec vitest run --config vitest.config.ts apps/admin-server --reporter=json --outputFile=…` | PASS，70/70，失败/跳过 0 | `admin-full.json`、`admin-tests.json` |
| `pnpm --filter @powercollab/identity-gateway exec vitest run --config vitest.config.ts --reporter=json --outputFile=…` | PASS，52/52，失败/跳过 0 | `identity-full.json`、`identity-tests.json` |
| `pnpm test:contract` | PASS，150/150 | `contract.json` |
| `pnpm test:security` | PASS，160/160 | `security.json` |
| `pnpm gate:no-skip`、`pnpm gate:secrets` | PASS，禁用标记 0、敏感命中 0 | `no-skip.json`、`secrets.json` |
| `pnpm gate:gates-manifest`、`pnpm gate:ipc-ledger` | PASS，14 门禁纳管、68 通道差集 0 | `manifest.json`、`ipc-ledger.json` |
| `pnpm gate:tests-lock --verify` | **FAIL，退出 1，102 项漂移** | `tests-lock.json`、`tests-lock-baseline-comparison.json` |
| 两服务真实迁移、种子与启动，共六入口 | PASS，迁移/种子退出 0；后台 HTTP 401、网关健康 HTTP 200；两 start 收到 SIGTERM 后退出 0 | `entrypoints-retry.json` |
| 后台 `verify:concurrency` | PASS，20/20 HTTP 200，无重号/空洞；重启留存有效；篡改检出 | `entrypoints-retry.json` |
| 网关 `fake-dingtalk`、`demo` | PASS，假身份健康 HTTP 200；演示 29 项 PASS、退出 0，覆盖设备码、刷新轮换、重放撤销、登出失效 | `entrypoints-retry.json` |

根单测命令包含真实 Postgres 集成用例；仓库未提供 `test:integration` 脚本，本次没有伪造该命令通过。没有新增迁移，因此未把 DB dry-run 当作本次迁移验收。

覆盖率边界：根覆盖率配置没有纳入这两个 app，且黑盒子进程未被当前配置统计；以上通过数不等于新增/改动行覆盖率达标。本次没有修改覆盖率配置，也未声明 A-02 数值覆盖率已通过。

## 逐条检查与反例

1. **真实入口参数（PASS）**：从候选两个 package 读取脚本运行，未由测试额外塞入类型剥离参数。四条后台脚本、五条网关脚本都成功加载 TS 并进入相应业务。独立读取基线 package 的同九脚本，以 Node 22.15、清空配置运行，9/9 均复现 `ERR_UNKNOWN_FILE_EXTENSION`，见 `base-red-reproduction.json`。复现只替换命令参数，未 checkout 或修改文件。
2. **嵌套子进程（PASS）**：静态 diff 确认仅显式增加必要类型剥离参数，不展开父进程 `execArgv`；真实 demo 完成两个身份的设备码与会话链。实现方嵌套子进程失败日志哈希核查一致，未以该日志代替本次成功实跑。
3. **生产开发登录拒绝（PASS）**：既有 hardening 测试改为读取实际 start 脚本，原拒绝断言保留。独立额外构造 production 与未声明部署态两例，即使提供不可达数据库也在连库前拒绝开发登录，退出 1，无 `ECONNREFUSED`。
4. **其他独立反例（PASS）**：生产态仿真身份源、带路径的回调基址均在连库前拒绝，退出 1、错误信息匹配且没有 TS 加载错误。四条自构反例的完整输出见 `independent-negatives.json`。
5. **CSP 与测试完整性（PASS）**：原同源目标集合非空、所有目标必须以 `/` 开始、禁止外部 action 的断言均保留；新增 `typeof` 守卫使 undefined 同样判负。diff 没有删用例、跳过、缩小参数化集合、改快照、放宽配置或覆盖率阈值。no-skip 实跑命中 0。
6. **证据绑定（PASS）**：实现包的 7 个源码哈希、8 份原始内嵌 artifact 哈希和自哈希全部一致；见 `hash-audit.json`。这些是完整性证据，不证明实现方历史环境本身可信。本次日志单独归档。
7. **资源与退出（PASS）**：专属容器使用随机端口 49580 和 `admin_qa_test` / `identity_qa_test`，连接值仅通过 `ops/resources/services-qa.env` 引用；未用共享 55440。两 start 正常退出，独立假身份脚本按 SIGTERM 退出为 -15；观测端口均关闭、无本树嵌套假身份进程。集成代理确认其他客户端 0 后销毁容器，见 `process-cleanup.json`、`resource-cleanup-binding.json`。

验收驱动自身曾错误预设演示至少 30 项 PASS，导致首次驱动退出 1；产品 demo 实际 29 项全部 PASS、退出 0。首次脚本、原始运行结果与修正原因保留在 `entrypoints-driver-initial.py`、`entrypoints-initial.json`、`entrypoints-driver-correction.json`。按未改源码中的实际 29 项检查修正驱动后重跑，见 `entrypoints.py`、`entrypoints-retry.json`；没有修改产品测试或业务代码。

## 阻断与后续责任

- **B-01：测试资产锁未闭环。** 候选 102 项漂移，基线只读重算已有 99 项；新增为 hardening 测试 changed、两个运行入口测试 new，共 3 项，removed 为 0。必须由有权限的 verifier 按治理工单审查并更新锁，再由独立验收复跑；负责人为主代理协调的 verifier/集成代理，截止本候选进入合并前。验收代理未生成工单、更新锁或将漂移豁免为通过。
- **B-02：数值覆盖率没有可复算结果。** 当前配置不统计两个 app 及其黑盒子进程；若按完整模块 DoD 收口，须由有权限的 verifier 给出适用覆盖率证据或明确的规范裁决，截止重新验收前。不得通过删减统计范围或放宽阈值处理。
- 真实外部身份凭证、F-ACC-01 的真实扫码时限及 F-ACC-04 的桌面行为均未验收，未记为 PASS，也未借本次局部成功改写旧模块或主线结论。本单元没有触发 mock→real 切换。

回滚：由获授权集成者反向撤销本候选的入口参数及对应回归测试增量；本次无 DB schema 变化。验收代理未执行 Git 写操作。重新验收须保留本记录，并按规范追加新记录，不覆盖本次不通过结论。

独立验收签署：`/root/services_acceptance`，2026-11-06。项目负责人尚未签署；没有授权合并或发布。

## 2026-11-07 归档复核

集成代理于 2026-11-07 14:26:49（Asia/Shanghai）续签原精确证据写路径租约。本次只读复核候选 HEAD、7 个源码哈希、已归档测试结果、原始驱动误判与修正依据、专属数据库销毁证据；均与上文绑定一致。没有重建数据库或重复同源码测试。归档结论维持**不通过**，不得将局部启动链路成功解释为整个 services、F-ACC-01/04 或主线准入通过。最终文件哈希与机器可读结论见同证据目录 `final-manifest.json`。
