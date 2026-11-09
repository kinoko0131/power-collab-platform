# 许可审批契约预检（M4-T22 / F-ENT-10、F-ACC-11）

作者：Sam（@sam）｜记录时间：2026-11-09 01:00 UTC｜执行者：implementer:entitlement-contract-preflight

仅提交研究结果，待独立复核；没有实现修复，没有产品验收结论。候选整体仍红，不构成 GREEN 依赖。

## 基线与授权

- 唯一工作目录：`/Users/samqiu/Downloads/LocalAgent`；分支 `chore/endpoint-denial-proof-M2-T01`；HEAD `1d1011d12017a06ba2155592f03d6c20fc0092b1`；本地 main 引用 `fd61e12fa158b3ca0bfef664bd552fde4964a441`（未拉取远端）。
- claim：`/Users/samqiu/Downloads/LocalAgent/ops/claims/M4-T22-entitlement-contract-preflight-20261109T005517Z.json`；serial 同 owner；租约 00:55:17–02:55:17 UTC，心跳间隔 15 分钟。services 源写锁未授予；唯一仓库写路径为本报告，metadata 只读。
- 冻结快照：`/Users/samqiu/Downloads/LocalAgent/ops/claims/M4-T22-entitlement-contract-preflight-state-20261109T005517Z.json`，SHA-256 `c136dc001ce0278403237fc29711e5a3531210a4a4e4a690ee6ee8db33f47acd`；2209 文件、162 个相关源记录、71 条原 dirty；探针前及相关测试后 2209 文件内容未变，无增删。
- 工具实核：Node `v22.15.0`（`/Users/samqiu/.cache/powercollab-toolchains/node-v22.15.0-darwin-arm64/bin/node`）；pnpm `9.12.3`（`/Users/samqiu/.local/bin/pnpm`），命令均 exit 0。没有安装、构建、打包、提交、推送、改锁或访问真实数据库。

## 来源与已确认缺陷

以下定位均在上述绝对工作目录内。读取了根 AGENTS、spec35 顶部/§8.2、spec59 §4、spec33 §1–2，按既有红候选返工预检执行。

| 来源 | 原有要求与实际证据 |
| --- | --- |
| [02:383](/Users/samqiu/Downloads/LocalAgent/docs/prd/02-功能需求清单.md:383)、[02:358](/Users/samqiu/Downloads/LocalAgent/docs/prd/02-功能需求清单.md:358)、[05:285](/Users/samqiu/Downloads/LocalAgent/docs/prd/05-实施计划与任务分解.md:285) | F-ENT-10：单级申请→审批→生效 ≤5min，自审 403；F-ACC-11：可用/不可用/范围及原因；M4-T22：审批页、生效回执。不是新增产品能力。 |
| [spec45 §1.5](/Users/samqiu/Downloads/LocalAgent/docs/spec/45-企业运营后台与账户体系.md:88)、§4.8、AC-45-33 | P0 最小闭环、单一后端/同一契约；自审拦截与审计要求。§4.8 仍标 P1，两级高危审批不是本次单级 DTO 修复的授权。 |
| [grant schema:96](/Users/samqiu/Downloads/LocalAgent/packages/contracts/src/admin-api.ts:96)、[response:124](/Users/samqiu/Downloads/LocalAgent/packages/contracts/src/admin-api.ts:124)、端点登记:359 | grant 已声明 effect=allow、scope、expiresAt 必需；注释声明允许返回 grant、拒绝为 null，但 schema 把所有申请状态与 nullable grant 独立组合。 |
| [现有测试:217](/Users/samqiu/Downloads/LocalAgent/packages/contracts/test/admin-api.test.ts:217) | 以 approved+null=true 为正例；无 denied+grant 反例。当前 161 测试全绿不能证明这条业务不变量。 |
| [实际路由:115](/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/http/routes/entitlement-routes.ts:115)、:163 | 把数据库写入 DTO（顶层 orgId/deptIds，无 effect/scope）直接作为 HTTP body.grant。实际函数探针返回 200，真实 Zod 拒绝 grant.effect、grant.scope。 |
| [列表转换:110](/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/db/entitlement-repository.ts:110)、[序列化:16](/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/http/response.ts:16)、[发送边界:82](/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/http/server.ts:82) | listGrants 经 toGrant 生成声明形状；sendJson 直接 JSON.stringify；路由登记仅核 method/path，不校验响应。 |

**确认两项既有缺陷**：批准响应不满足已登记的 grant schema；schema/测试未表达自身声明的“批准有 grant、拒绝无 grant”。后者由现有注释、mock 与实际路由的决策分支共同支持，不能冒称来自“spec25 定稿”。[spec25 顶部](/Users/samqiu/Downloads/LocalAgent/docs/spec/25-市场服务端API.md:1) 实际为市场 API v0.1 待评审，未检出本审批响应定义，现有注释引用失实。

pending/expired 是否允许成为“审批操作成功回执”尚无精确规范，不把探针接受这两项直接判成已定需求缺陷。未在 spec34 检出 F-ENT-10/F-ACC-11 的追踪行，后续修复开工前须由文档权责方补映射；本轮不修改账本。R10 仅沿用任务提供的缺陷标签，不把未找到的历史验收记录当证据。

源 SHA-256（全部与冻结快照一致）：

| 文件 | SHA-256 |
| --- | --- |
| `/Users/samqiu/Downloads/LocalAgent/packages/contracts/src/admin-api.ts` | `c275f82210e461d587e2bec2f606cb27cf94fa6317368f801fe69055c776c3f4` |
| `/Users/samqiu/Downloads/LocalAgent/packages/contracts/test/admin-api.test.ts` | `f5192d90a4af591c74c18071f91d0499ae4a4b25c1678fc62b7ebc6df70be9c4` |
| `/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/http/routes/entitlement-routes.ts` | `73ab9b5efc1ce358ddb20e9e346d8be8465adc229c70bf2a9958f61864895f3b` |
| `/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/db/entitlement-repository.ts` | `fbdf8dc15ee4fe6e3d182660cc439a608dbdeeb6c7963a62c666fbfcd97b8bc1` |

## 实跑命令与状态

所有命令 cwd 均为 `/Users/samqiu/Downloads/LocalAgent`，未调用默认真库测试。Node 类型剥离仅有实验性提示。

| 样本/路径 | 真实 schema 观察 | 判读 |
| --- | --- | --- |
| approved + 完整 grant；denied + null | 均接受 | 合法正例 |
| approved + null；denied + 完整 grant | 均接受 | 已声明关联约束漏检 |
| pending + null；expired + 完整 grant | 均接受 | 语义待裁决 |
| approved + 缺 effect / 缺 scope / 缺 expiresAt；grant.effect=deny | 四项均拒绝 | 必填及 allow 约束仍有效，禁止放宽 |
| 实际 allow handler → 实际 sendJson → JSON → schema | 200；拒绝：grant.effect、grant.scope | 已确认服务响应违约；不是外部 HTTP 实测 |
| 同夹具实际 listGrants handler → toGrant | 1 项，schema 接受 | 两条实际路径形状不一致 |
| 实际 deny handler → sendJson | 200；grant=null，schema 接受；列表 0 项 | 拒绝回执正例 |

上述探针为 exit 0：assert 锁定了所观察的缺陷，退出 0 不等于功能通过。执行的是原始 handler、guard、repository、audit-writer、sendJson；仅 Pool 接口由严格列举 SQL 的内存脚本响应，不创建 Pool、不连网、不执行 SQL，不证明 Postgres 语义、鉴权部署或真实生效。

现有相关测试 exit 0：**12 文件 / 161 用例通过**，包括 admin-api 17、HttpAdminApi 8、endpoints 3；契约与 preload 清单 68/68，差集 0。为避免在仓库写临时配置/缓存，直接在内存加载原配置并用 Vitest 原生 API 执行，未改 include、测试、阈值或签锁；缓存仅使用授权系统临时目录，finally 已清理。这是相关测试复跑，不代表全量门禁通过。

```sh
/Users/samqiu/.cache/powercollab-toolchains/node-v22.15.0-darwin-arm64/bin/node --experimental-strip-types --input-type=module <<'NODE'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import {startVitest} from 'vitest/node'; import config from './vitest.config.ts';
const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'powercollab-entitlement-preflight-'));
try {
  await startVitest('test',['packages/contracts/test','apps/admin-console/src/api/http/httpApi.test.ts','apps/admin-console/src/api/http/endpoints.test.ts'],{config:false,watch:false,run:true,cache:false,minWorkers:1,maxWorkers:1},{...config,configFile:false,cacheDir});
} finally {fs.rmSync(cacheDir,{recursive:true,force:true});console.log('temporary fixture cache cleaned');}
NODE
```

## 消费者、兼容与最小修复单元

- [HttpAdminApi:97](/Users/samqiu/Downloads/LocalAgent/apps/admin-console/src/api/http/httpApi.ts:97) 用 JSON as T，不进行运行期验证；[本地重复类型:192](/Users/samqiu/Downloads/LocalAgent/apps/admin-console/src/api/types.ts:192) 声明 effect/scope，未与唯一 contracts 推导源绑定。原测试只确认请求序列化，预置成功体甚至是 `{ok:true}`，不能识别响应违约。
- [MockAdminApi:221](/Users/samqiu/Downloads/LocalAgent/apps/admin-console/src/api/mock/mockApi.ts:221) 返回 effect/scope；mock 形状正确不能证明真实路径正确。
- [审批页:451](/Users/samqiu/Downloads/LocalAgent/apps/admin-console/src/pages/EntitlementsPage.tsx:451) 读取 decided.grant，但允许分支随后重新 listGrants，选第一项作回执（:457），因此当前 UI 可能掩盖本缺陷；不能断言已经崩溃。列表按时间升序，第一项是否是本次申请需单独验证，不混入 DTO 修复。

**ADR：修复前需由权责方新增决策记录。** AGENTS §9.3 明确数据格式/安全边界变更须 ADR；本轮未找到覆盖审批响应关联约束及兼容策略的现成决定。服务 DTO 对齐已有 schema 不要求新增权限、进程、IPC 或 DB 格式；但实际线上形状与声明形状不同，需明确哪一版是受支持契约、批准/拒绝关联约束与 pending/expired 的合法性。只恢复已声明的合法域可在 ADR 说明无需升版的依据；若变更合法响应集合或移除被支持字段，必须升版并同步消费者。不能直接把市场草案的版本保留时长当成已定后台政策，也不能以“bugfix”替代兼容性判断。

建议依赖顺序如下，均为后续提案，尚未授予写权；每个模块独立 claim、≤400 有效行/≤10 文件、先失败回归、独立子代理验收。规范/ADR 与映射由文档权责方另行协调，不混入业务实现。

| 单元 | 最小范围与断言 | 后续验证 |
| --- | --- | --- |
| contracts | 限现有 admin-api schema 与包内测试；表达 approved/grant、denied/null 关联；保留完整正例、缺 effect/scope/expiry 与 deny effect 反例；pending/expired 依 ADR。不得松 schema 或删旧负例。 | typecheck、lint、format:check、test:contract；旧版合法响应兼容；审批/安全覆盖率门槛保持。 |
| services | 限审批路由/已有 repository 边界及相关模块测试：显式区分 NewGrant 入库 DTO 与响应 DTO，对齐已定契约；deny 不产生 grant；在业务提交前验证将返回的确定性 DTO。只经 contracts 包入口，保持依赖方向。 | 回执全量 schema 校验、allow/deny、自审/越级/范围拒绝回归；隔离授权真库复验 grant/license/审计及回执；不触共享 DB。 |
| 前端适配（services 所属后台子目录） | 限现有 HTTP 适配、类型与其相关测试；消费唯一契约、在已授权层校验响应，非法成功体进入明确失败状态；不把非法响应当审批成功，不自动重放写操作。运行期 schema 与前端产物体积取舍由既有层次规则/ADR明确。 | 传输夹具覆盖完整允许、拒绝、坏体与网络错误；无自动写重试；对齐服务的合法 DTO 后，再独立 UI 复验。 |

任何单元若超限、涉及新边界或无法独立验收，先拆任务，不通过扩大 claim 或改测试阈值解决。

## 同路径相邻风险与未证项

1. **事务/审计分裂（独立风险）**：[路由:145/147](/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/http/routes/entitlement-routes.ts:145) 先 applyDecision 再 recordAudit；[仓储:188](/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/db/entitlement-repository.ts:188) 与 [appendAuditOnce:89](/Users/samqiu/Downloads/LocalAgent/apps/admin-server/src/db/audit-repository.ts:89) 各自 withTransaction。内存控制流故障注入在 audit 锁查询抛错，观察 `BEGIN → UPDATE request → INSERT grant → INSERT license → COMMIT → BEGIN → ROLLBACK`。这是实际函数调用顺序证据，不能证明实际持久化事故。对照 AC-45-15，后续在授权隔离真库注入审计故障，断言业务、grant、license、审计同成同败；单独评估 ADR/任务，不顺手扩大本修复。
2. **并发审批（仅源码风险）**：pending 检查在事务外读取；UPDATE 无 pending 条件/受影响行断言。未执行并发或真库验证，不声称重复授予已发生。后续两并发决策，断言单一有效决定、许可与审计一致，不删安全负例。
3. **not-run**：真实 HTTP socket/会话登录、真实 Postgres/任何共享数据库、钉钉、申请创建链路、桌面 /me 的实际许可生效与 ≤5min、自审部署路径、全量集成/安全/E2E/性能及独立验收。本轮不宣称 F-ENT-10/F-ACC-11 达标。默认服务测试会创建/删除 schema，未直接运行；不得据此把缺资源写成 PASS 或 G-REAL 通过。

## 可复算的原函数探针

以下为本轮实际执行脚本（略去独立 schema 矩阵循环，只保留原函数与故障路径）；不需要新文件、依赖或数据库。执行前须持有效串行租约。输出 exit 0；allow 的 schemaAccepted=false、deny=true、列表 true；审计故障前业务已出现 COMMIT。

```sh
/Users/samqiu/.cache/powercollab-toolchains/node-v22.15.0-darwin-arm64/bin/node --experimental-strip-types --import ./apps/admin-server/src/ts-resolve.mjs --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import {EntitlementGrantSchema as G,EntitlementDecisionResponseSchema as S} from './packages/contracts/src/admin-api.ts';
import {entitlementRoutes} from './apps/admin-server/src/http/routes/entitlement-routes.ts';
import {sendJson} from './apps/admin-server/src/http/response.ts';
const at='2026-11-09T00:00:00.000Z';
const row={requestId:'req',applicantUserId:'applicant',applicantName:'Applicant',applicantDeptId:'d',applicantDeptName:'Dept',resourceType:'plugin',resourceId:'r',resourceLabel:'R',reason:'request reason',submittedAt:at,slaDueAt:at,status:'pending',requiredRole:'ADM-DEPT',blockReason:null,simulateFirstFailure:0};
const session={sid:'s',user:{userId:'reviewer',name:'Reviewer',roles:['ADM-SUPER'],primaryDeptId:'d'},org:{orgId:'o'},licenses:[],loginAt:at};
const route=entitlementRoutes.find(x=>x.id==='decideEntitlement');
const list=entitlementRoutes.find(x=>x.id==='entitlementGrants'); assert.ok(route&&list);
function fixture(failAudit=false){const trace=[];let grantRow=null,audit=null;
const db={connect:async()=>db,release(){},async query(sql,p=[]){const q=sql.replace(/\s+/g,' ').trim();trace.push(q.startsWith('INSERT INTO audit_event')?'INSERT audit':q.startsWith('INSERT INTO entitlement_grant')?'INSERT grant':q.startsWith('UPDATE entitlement_request')?'UPDATE request':q.startsWith('INSERT INTO license')?'INSERT license':q.startsWith('DELETE FROM license')?'DELETE allow license':q);
let rows=[];
if(/^SELECT .* FROM entitlement_request WHERE/.test(q)) rows=[{...row}];
else if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK'){}
else if(q.startsWith('UPDATE entitlement_request')){}
else if(q.startsWith('INSERT INTO entitlement_grant')) grantRow={grantId:p[0],requestId:p[1],userId:p[2],userName:p[3],resourceType:p[4],resourceId:p[5],resourceLabel:p[6],effect:'allow',orgId:p[7],deptIdsJson:p[8],grantedAt:p[9],expiresAt:p[10],grantedBy:p[11]};
else if(q.startsWith('DELETE FROM license')||q.startsWith('INSERT INTO license')){}
else if(q.startsWith('SELECT pg_advisory_xact_lock')) {if(failAudit)throw new Error('fixture audit failure');}
else if(q.startsWith('SELECT seq, hash FROM audit_event')){}
else if(q.startsWith('INSERT INTO audit_event')) audit={eventId:p[1]};
else if(/^SELECT .* FROM audit_event WHERE event_id/.test(q)) rows=audit?[audit]:[];
else if(/^SELECT .* FROM entitlement_grant ORDER/.test(q))rows=grantRow?[grantRow]:[];
else throw new Error('unexpected fixture SQL');
return {rows,rowCount:rows.length||1};}};return {db,trace};}
function context(db,decision){return {db,session,traceId:'probe',url:new URL('http://fixture.invalid/api/v1/admin/entitlements/req/decision'),params:{requestId:'req'},body:{requestId:'req',decision,reason:'approved reason',actorId:'reviewer',actorName:'Reviewer'}};}
for(const decision of ['allow','deny']){const f=fixture();const result=await route.handler(context(f.db,decision));let payload,status;
sendJson({writeHead(s){status=s;},end(p){payload=p;}},result.status,result.body,'probe');const wire=JSON.parse(payload);const parsed=S.safeParse(wire);const listed=await list.handler(context(f.db,decision));const listValid=listed.body.every(x=>G.safeParse(x).success);
assert.equal(status,200);assert.equal(parsed.success,decision==='deny');assert.equal(listValid,true);
console.log(JSON.stringify({decision,status,schemaAccepted:parsed.success,issues:parsed.success?[]:parsed.error.issues.map(x=>x.path.join('.')),listLength:listed.body.length,listSchemaAccepted:listValid}));}
const f=fixture(true);await assert.rejects(route.handler(context(f.db,'allow')),/fixture audit failure/);assert.equal(f.trace.filter(x=>x==='COMMIT').length,1);console.log(f.trace.filter(x=>['BEGIN','COMMIT','ROLLBACK','UPDATE request','INSERT grant','INSERT license','INSERT audit'].includes(x)));
NODE
```

最终基线复核及本报告摘要由交接消息提供；报告自身不自签、不改验收记录。
