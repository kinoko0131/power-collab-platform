# 单目录协议独立验收：M0-T11

结论：**不通过**。本轮两份规范的内容与冻结保存检查通过；仓库 G0 仍有阻断，按 28 §6.1 不得转为 GREEN、不得宣称产品功能已验收。

- 范围：single-directory-protocol；F-AGT-01 仅流程关联，不验收该功能。
- 工作目录：/Users/samqiu/Downloads/LocalAgent
- 实现方：root-project-owner；验收方：verifier:single-directory-protocol（独立实例，只读实现）。
- UTC：2026-11-08T16:05:12.085890Z；分支：chore/v1-baseline-integ-s3；HEAD/基线：`514f201cfcc161df5f03cbf25cb31409a62a59a0`。
- 交付：未提交文档增量；PR/交付提交为空。完整机器记录：`/Users/samqiu/Downloads/LocalAgent/reports/hygiene/2026-11-08-single-directory-protocol-qa.json`。
- 环境：macOS 27.0.1 arm64；实际 Node v22.15.0；声明 pnpm 9.12.3，未复跑 pnpm/Electron。

## 范围与逐条判定

| 项 | 判定 | 证据 |
|---|---|---|
| 唯一目录、无新增目录、全局串行 | PASS | 35 顶部/§6.1/§8.2；现有目录平铺；QA 期间只有本验收执行授权 |
| 既有锁路径与 13 模块边界 | PASS | 35 §8.2(1)；docs-coordination 仅协调，无业务权限 |
| 先锁后写、身份/范围/租约/基点一致 | PASS | 当前 claim 与两锁逐字段一致；QA 写前实核有效；历史时点保存原始源码/锁摘要，不声称重演锁创建 |
| 独立 QA、实现冻结 | PASS | 实现 claim activeExecutor=null、writePaths=[]、codeWritesFrozen=true；冻结树逐文件复算一致 |
| 原 dirty、历史证据与 Git 权限 | PASS | 2193 个原始非本轮源码文件不变；66 个原始非本轮 dirty 保留；HEAD/index/branch 不变 |
| 规范互指、改动规模 | PASS | 当前覆盖明确废止旧路径与传播规则；源文件 2 个，新增12/删除1行，非空新增9/删除1行 |
| 实际只读验证 | FAIL | 下表 tests-lock 与全工作区 scope 为红；没有降低门槛 |

35 的原文 SHA `79d61b075a4e4191080fd59916c86be2caf8c380a5eeca6c7f3bfff438c864d7` → `68bd597c6a1df59e5bd33a8b65d040ddc0c1f228db7c76f0d313df20a0aad180`，增10删1。33 的原文 SHA `bcf914d645b8a47467f3a6a91a664421f77f70f75ee209121ac72eeaed0b8e13` → `273e66eadd0002320618add202cc5826bb3fa5e294570d4d2cdde2c7b2b3378b`，增2删0。原文均与初始快照 SHA 一致；不把 HEAD 上已有差异当成本轮新增。两份规范原已超400行（当前939/1068），本次未开展无关拆分或代码变更。

## 实跑门禁

以下脚本均以 `/Users/samqiu/.cache/powercollab-toolchains/node-v22.15.0-darwin-arm64/bin/node` 运行，cwd 均为唯一项目目录；未运行自测。

| 命令参数 | exit | 实际输出摘要 |
|---|---:|---|
| `scripts/gates/no-skip.mjs` | 0 | 扫描957文件，命中0 |
| `scripts/gates/tests-lock.mjs --verify` | 1 | locked=359 checked=413 drift=99 |
| `scripts/gates/ipc-ledger.mjs` | 0 | 契约68 / preload68，差集0 |
| `scripts/gates/gates-manifest.mjs` | 0 | 清单14，独立配置3个纳管，无缺失 |
| `scripts/gates/scope.mjs --claim ops/claims/M0-T11-single-directory-protocol-qa.json` | 1 | changed=70 / inScope=0 / outOfScope=70 |
| `git --no-optional-locks diff --check` | 0 | 无输出 |

99 项测试锁漂移、70 项完整工作区差异是当前基线事实；本轮源码增量之外内容已核实保留，不把全工作区 scope 失败等同于 QA 写了这些路径。没有刷新锁、删改测试或扩大 claim。未全跑 G0；未安装、构建、启动测试、调试或打包。既有 `.prettierignore` 排除 Markdown，没有把其忽略结果冒充格式实测。

## 反例与能力边界

1. 过期/连续三次未心跳：33 §1.2、35 §8.2 要求拒绝；旧 M0-T04 租约已过期，记录哈希不变。
2. owner/执行者身份不符：35 §8.2(3) 要求拒绝；当前记录实核一致。
3. 缺 serial/模块或协调锁：PAR-06 与 §8.2(2)-(3) 要求拒绝；未删除锁做破坏性试验。
4. 写范围相交/未声明/旧宽范围 claim：33 §1.3 与 35 §8.2 要求拒绝；实际 scope 检查为红。

上述租约、身份、缺锁与冲突负例均为**人工规则审查**；现有 scope 脚本只证明路径检查拒绝，未证明自动执行器会校验实时租约/身份/全局锁。未实现或编造自动拒绝能力。进程 cwd 调查有7个 node_repl 工具工作进程；该观察不能证明其正在写入，当前执行权由交接与锁约束。

## 完整指纹与复算

- 冻结树：`a0f31a6ad489117eb00cf357767d987b5b679544a33064b294a6c77cd49418f8`（2196文件）；QA 输入：`35e4bea14f18be93cd9e71609133104058571d81bd891518081219b2f355c0d5`。
- 冻结清单文件：`3619381c43d2e996ed2094f641b9a99bcc8dbf8fca89c55bcc4540023032b46b`。
- 初始机器快照：`fea22b9057b46194da21efac1736fccabcbc1dd50405d5b3ae2ea218cb1c53ba`；初始报告：`c18797d98dcc5fd29cd9bd33bc5c26057e96163e2dcae98404434650eac428ba`。
- index：`1bbaa08a2d78b6cefb289c3b7242fd14210b69e6a1c1a17ee3c5151f0ea8ca4e`；index entries：`d78500eead69a679cc491e4bc60f91ba8d1903d32937c3011e28785b0c4e8e1f`。
- staged diff：`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`；旧 M0-T04：`edebd5291d60691808d6a7b45dec610f080bfe62ec2ead708680372b5b21aec9`。
- 交接声明 dirty：`6b7a22b3af1cad4df47cd5da2e793425a4f196616ea56fee492c7a2098c388b5`；其串行化算法未注明，未冒称该值独立复算一致。全部69个 dirty 的路径、状态及内容 SHA 已逐项一致；本验收独立 canonical JSON SHA：`91fd3a34117e801a35877bb2edae601c1567db3c36e9d7eb746e572a6756f3a9`。

复算使用 `git --no-optional-locks ls-files --cached --others --exclude-standard -z`，按冻结清单 qaOutputExclusions 排除两份 QA 输出及 handoff；lstat 取得 kind/四位八进制 mode，文件 SHA256，符号链接只哈希目标字符串。按路径排序拼接 `path NUL kind NUL mode NUL contentSha256 LF` 后 SHA256；与冻结 `files` 字典逐项比较。输入 fingerprint 是 inputDescriptor 的 UTF-8 canonical JSON（sort_keys=true、ensure_ascii=false、separators=(',',':')）SHA256。没有扫描 ignored archive/node_modules。

## 阻断与整改

- B01：99项测试锁失败，责任 root/integration 与独立 verifier；下次正式验收或 GREEN 决定前完成归因及合规复验，不能直接刷新锁过门禁。
- B02：完整 dirty 工作区 scope 失败，责任 root/integration；下次正式验收前建立可复现的受控范围基线或经批准的规范判定方法，保留原 dirty，不以切换/清空工作区或放大 claim 解决。
- N01：integration 在下次交接复用前注明 dirty 指纹精确算法；当前稳定性已有全树和逐文件独立证据。

测试篡改检查：冻结清单内测试、夹具、阈值与测试锁内容全部不变。外部依赖：本轮不涉及，未给出 G-MOCK/G-REAL 或产品可用结论。回滚演练不适用：QA未写源码；未来回退须保留原有差异并受控反向应用，不在本轮改 Git。

验收签署：verifier:single-directory-protocol；项目负责人未签。记录后立即停止，等待协调交接；未合并、提交、推送、打标或新增目录。
