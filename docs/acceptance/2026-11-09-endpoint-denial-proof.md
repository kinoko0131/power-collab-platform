# M2-T01 / R03 endpoint-denial-proof 独立验收

作者：Sam（@sam）；验收身份：verifier:endpoint-denial-proof；contextIsolation: true；UTC：2026-11-08T17:06:35Z。
范围：仅修复 F-MDL-10 既有测试假绿漏洞；不验收完整需求、真实服务、生产出网或双平台能力。
结论：**不通过（RED）**。下述断言修复、反例与保全判据符合；全局门禁仍存在阻断，不能合 main、签锁或打 green。
BI-01：tests-lock 退出 1，drift=100（locked359/checked413/testFiles260）；原99项加本次加强测试1项，锁中的原测试哈希与原blob一致。
BI-02：当前 QA claim 的 scope 退出 1，记录写入后 changed74/in1/out73；既有改动须保留，不能据此刷锁或扩大 claim。
原实施 claim 已冻结为空写范围，其 scope 命令当前退出 2（paths.write[] 为空）；实施JSON历史72/in2/out70不作为本次实测结果。
阻断责任：集成/治理负责人按 spec59 §7 恢复信任根并重新独立验收；安全返工历史次数未知，未重置；整改截止为任何集成前。

基线 HEAD：a81b1bac08881cbd8c4e44cc505d048f6a6463f7；分支：chore/endpoint-denial-proof-M2-T01；权威 main：46a46d1706a288eb795ee88c1e2665b23a0cdc4e。
输入白名单：AGENTS、02需求原文、spec14/17/28/33/35/59、目标源码与HEAD差异、实施JSON及已登记claim/冻结/交接证据；未读取实现会话或推理。
判据来自 02:230“未授权端点无法请求；策略优先于用户”；本单元只证明测试能识别指定拒绝断言故障。
测试 SHA256：d1f34fc05251b02a306bedaaf733f5d9e0de8712bfabae7f3a994bbea5b966d1。
完整329行实施JSON SHA256：bc07354626c4fbb66655e3b1cad65379bdf0c135fcc518e02caacc558c4052c8，未改。
生产guard SHA256：87ae246213682d15352e538d097c8ac9514c68f133047c6d3ec6919e65e5ced8，未改。
冻结证据：/Users/samqiu/Downloads/LocalAgent/ops/claims/M2-T01-endpoint-denial-proof-qa-frozen-state.json（SHA256 b6b060a26b0060de3d321aace6b7d1c168e2754903dddc3f590cbe7bbfa81d51）。
执行目录始终为 /Users/samqiu/Downloads/LocalAgent；Node=/Users/samqiu/.cache/powercollab-toolchains/node-v22.15.0-darwin-arm64/bin/node（实核v22.15.0）。
P=/Users/samqiu/.local/bin/pnpm（实核9.12.3）；每条命令 PATH 前置上述Node目录及 /Users/samqiu/.local/bin；Vitest实核2.1.9。
T=/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/services/model-gateway/endpoint-guard.test.ts；C=/Users/samqiu/Downloads/LocalAgent/vitest.config.ts。
R=/Users/samqiu/Downloads/LocalAgent/reports/risk/2026-11-09-endpoint-denial-proof.json；G=/Users/samqiu/Downloads/LocalAgent/scripts/gates。
命令中的 P、Node、T、C、R、G 均替换为上述绝对路径；以下是独立重跑输出摘要，预期红不计正常通过数。
| 命令 | 实测 |
| --- | --- |
| P exec vitest run --config C /Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/services/model-gateway --no-cache --no-file-parallelism --maxWorkers=1 --minWorkers=1 | exit0；4文件32/32，其中目标7/7 |
| P exec tsc -p /Users/samqiu/Downloads/LocalAgent/tsconfig.node.json --noEmit --incremental false | exit0，无诊断 |
| P exec eslint T；P exec prettier --check T R | 分别exit0；All matched files use Prettier code style! |
| Node G/no-skip.mjs；git diff --check | 分别exit0；0命中；无空白错误 |
| Node G/tests-lock.mjs --verify | exit1；100漂移，含目标changed；未更新锁/签名/阈值 |
| Node G/scope.mjs --claim /Users/samqiu/Downloads/LocalAgent/ops/claims/M2-T01-endpoint-denial-proof-qa.json | exit1；74/in1/out73 |
故障复现：复用 R 的 faultMethod.configTemplate 机制，Vite pre-transform 仅在内存替换真实guard导出；不改磁盘、不另写判断算法、不mock导入。
原测试用 git cat-file blob 3200e5ac091516a5b36c462ea599e6dd80383ec8 取得全文（SHA256 acb767d9e75f155da76b2634b3992e88c31e46fe41693a7aae0e81b9c616d6d8），对 T 做内存全文替换。
统一故障命令：P exec vitest run --config <系统临时夹具配置绝对路径> T --no-cache --no-file-parallelism --maxWorkers=1 --minWorkers=1。
原blob + 导出 return：真实6/6、exit0，出现原blob与故障标记；原末尾try/catch在未抛错时零断言，假绿得到复现，非正常通过。
独立新变体导出签名保留 endpoint,policy；D表示 checkEndpointEgress(endpoint,policy)!==null，条件变体仅对被拒绝输入抛错。
| 独立故障替换体/语义 | 真实新测试结果与原因 |
| --- | --- |
| return; | exit1；1失败/6通过；T:75 expected function to throw an error, but it didn't |
| D时抛 Object.assign(new TypeError('qa-fault'),{code:'ASTER-MODEL-EGRESS-DENIED'}) | exit1；1/6；T:75 expected error to be instance of GatewayError |
| D时抛 new GatewayError({code:'ASTER-MODEL-QA-WRONG',errorClass:'unknown',message:'qa-fault'}) | exit1；1/6；T:76 expected error to match asymmetric matcher |
| 无条件抛正确拒绝码的 GatewayError | exit1；1/6；T:65 not.toThrow 正例失败 |
另逐一重跑 R 中原始四替换体：exit均1，失败数1/2/2/1；后两种错误类型/code体无条件抛错，额外击中合法端点正例，解释其与独立条件变体计数差异。
所有故障均已成功加载并执行7条真实测试，失败来自上述断言；无导入/语法/收集错误替代有效负例。
独立追加反例：主机后缀伪装、userinfo伪装主机、FTP回环、custom://端点标识、空白名单、重定向后缀伪装；仅向T内存追加6例，真实13/13、exit0。
AST核对：原6例名称全保留；前5例完整测试体逐字不变；协议/host/凭证URL/endpointId/非法URL/重定向判据未删改；无skip/only/todo；新增直接合法端点正例与类型/code双断言。
规模：目标80行、最大函数45行；目标diff +16/-4，完整实施记录329行，本记录51行；保守总400行/3文件，无依赖/生产/契约变更。
执行前后：排除唯一QA输出后2208文件树SHA256均为27c6d238ee423f6ad31103da9eb3916851094999a6b1743e6e9a5de6bfd3341d，dirty73摘要均为06e9b87250c294f42ad4f9774aa4ffd05eb4d513591e163f544305534bc6e60c。
原2205非目标文件与70项原dirty逐项保留；HEAD/分支/index entries SHA256 10f19501015f604bd022813d2459304bdf6ebef160f3b0b457eff2e7fa6ae016及空暂存diff均保持；72份ops metadata/租约摘要不变。
三处系统临时夹具均finally清理；未新增项目目录/工作树/副本；未安装、构建、打包、提交、推送或签署；输出本身另检单LF/无尾空行/无尾空格。
边界：未跑完整G0、覆盖率、全契约/集成/安全/E2E/性能/真实Provider/打包；不把局部32/32或故障预期红当这些门禁通过。
回滚：仅审查后反向应用此测试差异；生产未变。本次以只读原blob变换演练原行为，未覆盖用户文件或改index。
