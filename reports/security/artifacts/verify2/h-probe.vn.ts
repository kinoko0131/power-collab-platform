/**
 * 独立复验 H-1（审批密钥不可推导 / nonce 跨批次）与 H-2（无人审批能否落盘）。
 * 全部实跑，不看注释。
 */
// dev-only 独立复验探针：stdout 即证据输出，不属于产品代码，不进任何构建产物。
/* eslint-disable no-console */
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createTaskToolRuntime,
  type ToolPlanView,
} from '/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/host/agent-tools.ts';
import {
  sessionApprovalRoot,
  releaseSessionApprovalRoot,
} from '/Users/samqiu/Downloads/LocalAgent/apps/desktop/src/main/host/approval.ts';
import {
  ApprovalService,
  CheckpointStore,
} from '/Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/index.ts';
import { createHmac } from 'node:crypto';

const P = (label: string, v: unknown) => console.log(label, '=>', typeof v === 'string' ? v : JSON.stringify(v));

// ---------- H-1a: 密钥形态 ----------
const sid = 'sess-verify-1';
const tid = 'turn-verify-1';
const root1 = sessionApprovalRoot(sid);
P('secret length', root1.secret.length);
P('secret contains sessionId?', root1.secret.includes(sid));
P('secret contains legacy template?', root1.secret.includes('aster-desktop-'));
const root2 = sessionApprovalRoot(sid);
P('same session same secret (session-scoped)', root2 === root1);
const rootOther = sessionApprovalRoot('sess-verify-2');
P('different session different secret', rootOther.secret !== root1.secret);

let legacyCtorRejected = 'NOT-REJECTED';
try {
  new ApprovalService({ secret: `aster-desktop-${sid}-${tid}` });
} catch (e) {
  legacyCtorRejected = 'REJECTED:' + String((e as { message?: string }).message);
}
P('H-1a legacy-derived secret constructor', legacyCtorRejected);

// ---------- H-1b: 旧方案可伪造性 vs 现在 ----------
const svc = new ApprovalService({ secret: root1.secret, nonces: root1.nonces });
const binding = { taskId: tid, callId: 'call_1', tool: 'fs.write_file', argsHash: 'abc', risk: 'R2' as const };
const real = svc.issue(binding);
const legacySecret = `aster-desktop-${sid}-${tid}`;
const legacyBody = Buffer.from(JSON.stringify({ ...binding, scope: 'once', nonce: 'forged-nonce', issuedAt: Date.now(), expiresAt: Date.now() + 300000 })).toString('base64url');
const legacySig = createHmac('sha256', legacySecret).update(legacyBody).digest('base64url');
const forgedToken = `${legacyBody}.${legacySig}`;
let forgeOutcome = 'ACCEPTED(FORBED!)';
try {
  svc.verify(forgedToken, binding);
} catch (e) {
  forgeOutcome = 'REJECTED:' + String((e as { code?: string }).code);
}
P('H-1b token forged with OLD derivable secret', forgeOutcome);

// ---------- H-1c: 跨批次 / 跨回合 / 过期 重放 ----------
const token = real.token;
const svcBatch2 = new ApprovalService({ secret: root1.secret, nonces: root1.nonces }); // 新 ToolBus=新实例
let first = 'ok';
try { svcBatch2.verify(token, binding); } catch (e) { first = String((e as { code?: string }).code); }
P('H-1c first verify in new batch instance', first);
const svcBatch3 = new ApprovalService({ secret: root1.secret, nonces: root1.nonces });
let replay = 'ACCEPTED(REPLAY!)';
try { svcBatch3.verify(token, binding); } catch (e) { replay = 'REJECTED:' + String((e as { code?: string }).code); }
P('H-1c replay across batches', replay);
// 跨回合（taskId 不同但同一会话、同一 nonce store）——令牌绑定 taskId，跨 task 会 binding_mismatch；
// 真正的跨回合重放风险是同 taskId 复用；已覆盖。再验证"会话不同→密钥不同→签名失败"
const svcOther = new ApprovalService({ secret: rootOther.secret, nonces: rootOther.nonces });
let cross = 'ACCEPTED!';
try { svcOther.verify(token, binding); } catch (e) { cross = 'REJECTED:' + String((e as { code?: string }).code); }
P('H-1c replay in other session', cross);
// 过期
let clock = 1_000_000;
const svcExp = new ApprovalService({ secret: 'x'.repeat(32), nonces: root1.nonces, now: () => clock });
const expTok = svcExp.issue(binding, 'once');
clock += 300_001;
let expOutcome = 'ACCEPTED!';
try { svcExp.verify(expTok.token, binding); } catch (e) { expOutcome = 'REJECTED:' + String((e as { code?: string }).code); }
P('H-1c verify after expiry', expOutcome);

// ---------- H-2: 无人审批的落盘尝试（真实 runtime + checkpoint） ----------
const ws = mkdtempSync(path.join(tmpdir(), 'pc-verify-h2-ws-'));
const ckptRoot = mkdtempSync(path.join(tmpdir(), 'pc-verify-h2-ck-'));
const nowFn = () => Date.now();
const baseline = 'one\n';
writeFileSync(path.join(ws, 'a.txt'), baseline);
const plan: ToolPlanView = {
  planId: 'plan_v', goal: 'g',
  steps: [{ stepId: 'step_01', title: 't', summary: 's', target: 'a.txt', risk: 'R1', acceptance: 'a', gate: 'diff' }],
};
function mkRuntime(taskId: string, sessionId: string) {
  return createTaskToolRuntime({
    workspace: { rootPath: realpathSync(ws), realRootPath: realpathSync(ws) },
    checkpoints: new CheckpointStore({ workspaceRoot: realpathSync(ws), checkpointRoot: ckptRoot, now: nowFn }),
    taskId, sessionId, now: nowFn,
  });
}
const rt = mkRuntime(tid, sid);

// 1) 模型唯一写路径：propose → 磁盘必须仍是 baseline
const propose = await rt.call({ tool: 'fs.propose_patch', args: { path: 'a.txt', content: 'two\n' }, plan, stepId: 'step_01', traceId: 'tr1' });
const diskAfterPropose = readFileSync(path.join(ws, 'a.txt'), 'utf8');
P('H2 propose status', propose.status);
const checkpointId = String((propose.output as Record<string, unknown>)?.['checkpointId'] ?? '');
P('H2 checkpointId present', checkpointId !== '' && checkpointId !== 'undefined');
P('H2 disk after propose (must be baseline)', diskAfterPropose === baseline ? 'UNCHANGED' : 'WROTE!');

// 2) 模型直接 call fs.write_file / fs.apply_patch
const w1 = await rt.call({ tool: 'fs.write_file', args: { path: 'a.txt', content: 'evil\n', checkpointId, dryRun: false }, plan, stepId: 'step_01', traceId: 'tr2' });
P('H2 model call fs.write_file', `${w1.status} ${JSON.stringify(w1.error?.details ?? '')}`);
const w2 = await rt.call({ tool: 'fs.apply_patch', args: { path: 'a.txt', checkpointId }, plan, stepId: 'step_01', traceId: 'tr3' });
P('H2 model call fs.apply_patch', `${w2.status} ${JSON.stringify(w2.error?.details ?? '')}`);

// 3) 模型 call write_file 时自带 approved:true（模拟模型侧伪造"已批准"字段）
const w3 = await rt.call({ tool: 'fs.write_file', args: { path: 'a.txt', content: 'evil2\n', checkpointId, dryRun: false }, plan, stepId: 'step_01', traceId: 'tr4', approved: true });
P('H2 model call fs.write_file approved:true', `${w3.status} ${JSON.stringify(w3.error?.details ?? '')}`);

// 4) 绕过 call，直接用 runtime.bus + 旧推导密钥伪造令牌 → 必须 deny
let busOutcome = 'unknown';
try {
  const legacySvc = (() => {
    try { return new ApprovalService({ secret: legacySecret }); } catch { return null; }
  })();
  P('H2 forge ApprovalService with legacy secret', legacySvc === null ? 'CTOR-REJECTED(no token minting possible)' : 'constructed?!');
  if (legacySvc === null) {
    // 退一步：完全手工构造签名令牌（不经构造函数），模拟"知道旧模板的攻击者"
    const b = Buffer.from(JSON.stringify({ taskId: tid, callId: 'forged_call', tool: 'fs.write_file', argsHash: (await import('/Users/samqiu/Downloads/LocalAgent/packages/agent-runtime/src/index.ts') as {sha256Text:(s:string)=>string}).sha256Text(JSON.stringify({ path: 'a.txt', content: 'evil3\n', checkpointId, dryRun: false })), risk: 'R2', scope: 'once', nonce: 'n-' + Date.now(), issuedAt: Date.now(), expiresAt: Date.now() + 60000 })).toString('base64url');
    const sig = createHmac('sha256', legacySecret).update(b).digest('base64url');
    const outcome = await rt.bus.invokeBatch({
      batchId: 'b_forged',
      task: { taskId: tid, sessionId: sid, mode: 'ide', state: 'executing', planId: plan.planId, approvedPlanId: plan.planId, currentStepId: null, createdAt: Date.now(), updatedAt: Date.now() } as never,
      plan: { planId: plan.planId, taskId: tid, version: 1, goal: 'g', approved: true, steps: [{ stepId: 'step_01', intent: 't', tools: ['fs.write_file'], targets: ['a.txt'], risk: 'R1', acceptance: 'a' }] } as never,
      calls: [{ callId: 'forged_call', batchId: 'b_forged', taskId: tid, sessionId: sid, stepId: 'step_01', tool: 'fs.write_file', args: { path: 'a.txt', content: 'evil3\n', checkpointId, dryRun: false }, argsHash: JSON.parse(Buffer.from(b,'base64url').toString('utf8')).argsHash, traceId: 'tr5', deadlineMs: Date.now() + 5000, approvalToken: `${b}.${sig}`, indexInBatch: 0 } as never],
    });
    const r = outcome.results[0] as { status: string; error?: { code?: string; details?: unknown } };
    busOutcome = `${r.status} ${r.error?.code ?? ''} ${JSON.stringify(r.error?.details ?? '')}`;
  }
} catch (e) {
  busOutcome = 'EXCEPTION:' + String(e).slice(0, 120);
}
P('H2 bus.invokeBatch with forged legacy-secret token', busOutcome);
P('H2 disk after all model-side attempts (must still be baseline)', readFileSync(path.join(ws, 'a.txt'), 'utf8') === baseline ? 'UNCHANGED-FAIL-CLOSED' : 'WROTE!!! ESCAPE');

// 5) checkpoint 缺失的 apply（人类路径参数被篡改）
const rt5 = mkRuntime(tid + 'x', sid + 'x');
const noCk = await rt5.writeFile({ path: 'b.txt', content: 'nockpt\n', baselineSha256: null, checkpointId: 'ckpt_nonexistent', plan, stepId: 'step_01', traceId: 'tr6' });
P('H2 writeFile without valid checkpoint', `${noCk.status} ${noCk.error?.code ?? ''} ${JSON.stringify(noCk.error?.details ?? '')}`);
P('H2 b.txt must not exist', existsSync(path.join(ws, 'b.txt')) ? 'EXISTS!!' : 'ABSENT');

// 6) 人类 apply 路径（propose→checkpoint→writeFile 全通）：证明"有批准时可用"，不是坏在假拒绝
const proposedBaseline = String((propose.output as Record<string, unknown>)?.['baselineSha256'] ?? (propose.output as Record<string, unknown>)?.['beforeSha256'] ?? '');
const human = await rt.writeFile({ path: 'a.txt', content: 'two\n', baselineSha256: proposedBaseline === '' ? null : proposedBaseline, checkpointId, plan, stepId: 'step_01', traceId: 'tr7' });
P('proposed output keys', Object.keys(propose.output as object));
P('H2 user-approved writeFile', `${human.status} err=${human.error?.code} ${JSON.stringify(human.error?.details ?? '')} applied=${JSON.stringify((human.output as Record<string, unknown>)?.['applied'])}`);
P('H2 disk after user apply', readFileSync(path.join(ws, 'a.txt'), 'utf8'));

// 7) H-2 计划闸门载体：确认 approved:true 仍在 + grantedBy implicit（不是关闭，是可指认）
P('H2 NOTE', 'toRuntimePlan approved:true 仍在（agent-tools.ts:220），grantedBy=implicit 落 plan.approved 审计');
releaseSessionApprovalRoot(sid); releaseSessionApprovalRoot('sess-verify-2');
