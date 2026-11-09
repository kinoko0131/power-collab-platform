/**
 * E2 出口判据（根因 5）：真实回合的工具事件必须落进链式审计，并出现在导出件里。
 *
 * 修复前桌面工具运行时用的是 createMemoryEventSink()：37 条事件全在内存，
 * 导出件里 Agent 侧 0 行，"导出审计含该链事件"无从谈起。
 * 现在默认走落盘 sink：写入即算链，导出只做复核，seq/hash 口径与市场链一致。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CheckpointStore, type ToolResult } from '@aster/agent-runtime';
import type { ToolPlanView } from '../host/agent-tools.js';
import { createTaskToolRuntime } from '../host/agent-tools.js';
import {
  appendChainedJsonl,
  exportAuditBundle,
  verifyAuditFile,
  type ChainedRecord,
} from './local-audit.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const SIGNAL = new AbortController().signal;
const LINE_COUNT = 3200;

const PLAN: ToolPlanView = {
  planId: 'plan_e2',
  goal: '读取 600KB 文本',
  steps: [
    {
      stepId: 'step_01',
      title: '读取文件',
      summary: '按行窗口读取',
      target: 'big.txt',
      risk: 'R0',
      acceptance: '全文可读且哈希一致',
      gate: 'none',
    },
  ],
};

let root: string;
let workspaceDir: string;
let auditFile: string;
let now: () => number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aster-e2-audit-'));
  workspaceDir = join(root, 'workspace');
  auditFile = join(root, 'audit', 'agent-events.jsonl');
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(join(root, 'audit'), { recursive: true });
  now = () => 1_700_000_000_000;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** 链上记录的负载：类型是 unknown 索引签名，取值一律经此收窄 */
function payloadOf(record: ChainedRecord): Record<string, unknown> {
  return record['payload'] as Record<string, unknown>;
}

function runtime() {
  const checkpoints = new CheckpointStore({
    workspaceRoot: workspaceDir,
    checkpointRoot: join(root, 'checkpoints'),
    now,
  });
  return createTaskToolRuntime({
    workspace: { rootPath: workspaceDir, realRootPath: workspaceDir },
    checkpoints,
    taskId: 'task_e2',
    sessionId: 'sess_e2',
    now,
    auditFile,
  });
}

/** 与产品一致的读全方式：按 offsetLines 续读到 coverage=complete */
async function readFully(
  runtime: ReturnType<typeof createTaskToolRuntime>,
): Promise<{ content: string; sha256: string; totalBytes: number }> {
  const chunks: string[] = [];
  let offset = 1;
  let sha256 = '';
  let totalBytes = 0;
  for (let guard = 0; guard < 100; guard += 1) {
    const result: ToolResult = await runtime.call({
      tool: 'fs.read_file',
      args: { path: 'big.txt', offsetLines: offset, maxLines: 400 },
      plan: PLAN,
      stepId: 'step_01',
      traceId: TRACE_ID,
      signal: SIGNAL,
    });
    expect(result.status).toBe('ok');
    const output = result.output as Record<string, unknown>;
    sha256 = output['sha256'] as string;
    totalBytes = output['totalBytes'] as number;
    chunks.push(output['content'] as string);
    const next = output['nextOffsetLines'];
    if (next === null) break;
    offset = next as number;
  }
  return { content: chunks.join('\n'), sha256, totalBytes };
}

describe('Agent 事件落盘审计与导出', () => {
  it('真实回合的 tool.result 事件进入链式审计，且导出件可复核哈希一致', async () => {
    const lines: string[] = [];
    for (let index = 1; index <= LINE_COUNT; index += 1) {
      lines.push(`${index.toString().padStart(5, '0')}-${'内容'.repeat(45)}`);
    }
    const source = `${lines.join('\n')}\n`;
    await writeFile(join(workspaceDir, 'big.txt'), source, 'utf8');
    const sourceBuffer = await readFile(join(workspaceDir, 'big.txt'));
    const sourceSha = createHash('sha256').update(sourceBuffer).digest('hex');
    expect(sourceBuffer.byteLength).toBeGreaterThan(512 * 1024);

    const read = await readFully(runtime());
    // 判据一：全文正文取得到；判据二：内容哈希 == 源文件哈希
    expect(Buffer.from(read.content, 'utf8').equals(sourceBuffer)).toBe(true);
    expect(read.sha256).toBe(sourceSha);
    expect(read.totalBytes).toBe(sourceBuffer.byteLength);

    const before = verifyAuditFile(auditFile);
    expect(before.valid).toBe(true);
    expect(before.error).toBeNull();
    expect(before.total).toBeGreaterThan(0);
    const results = before.records.filter((record) => record['type'] === 'tool.result');
    expect(results.length).toBeGreaterThanOrEqual(8);
    const withHash = results.filter((record) => payloadOf(record)['sha256'] === sourceSha);
    expect(withHash.length).toBe(results.length);
    // 链序号连续且逐行衔接：seq 属于链本身，任务内序号另存 taskSeq
    expect(before.records.map((record) => record.seq)).toEqual(
      before.records.map((_record, index) => index + 1),
    );
    // 审计正文不搬文件内容，只搬完整性元数据
    expect(JSON.stringify(before.records).includes('内容内容内容')).toBe(false);

    const bundle = exportAuditBundle({
      sources: [{ label: 'agent', path: auditFile }],
      outDir: join(root, 'export'),
      exportedAt: new Date(1_700_000_000_000),
      appVersion: 'e2-test',
    });
    expect(bundle.recordCount).toBe(before.total);
    const exported = bundle.files.filter((file) => file.endsWith('.jsonl'));
    expect(exported).toHaveLength(1);
    const exportedFile = exported[0];
    if (exportedFile === undefined) throw new Error('导出件缺少 JSONL 审计文件');
    const exportedText = await readFile(exportedFile, 'utf8');
    expect(exportedText.includes('"fs.read_file"')).toBe(true);
    expect(exportedText.includes(sourceSha)).toBe(true);
    // 导出件自身可复核：与 local-audit 的复核入口同一口径
    expect(verifyAuditFile(exportedFile).valid).toBe(true);
  });

  it('plan.ordered 事件记录结构事实，不含任何人工审批权威声明（ADR-029）', async () => {
    await writeFile(join(workspaceDir, 'big.txt'), '第一行\n', 'utf8');
    await runtime().call({
      tool: 'fs.read_file',
      args: { path: 'big.txt' },
      plan: PLAN,
      stepId: 'step_01',
      traceId: TRACE_ID,
      signal: SIGNAL,
    });
    const verification = verifyAuditFile(auditFile);
    // ADR-029：替换 plan.approved/grantedBy:'implicit' 为 plan.ordered（无权威声明）
    const ordered = verification.records.find((record) => record['type'] === 'plan.ordered');
    if (ordered === undefined) throw new Error('缺少 plan.ordered 审计记录');
    expect(payloadOf(ordered)['planId']).toBe('plan_e2');
    // 验证不包含任何虚假权威字段
    expect(payloadOf(ordered)['grantedBy']).toBeUndefined();
    expect(payloadOf(ordered)['humanDecision']).toBeUndefined();

    // 第二次调用同计划：不同 runtime 实例各自写一条 plan.ordered（去重是实例级的，不跨实例）
    const explicit = runtime();
    await explicit.call({
      tool: 'fs.read_file',
      args: { path: 'big.txt' },
      plan: PLAN,
      stepId: 'step_01',
      traceId: TRACE_ID,
      signal: SIGNAL,
    });
    const orderedRecords = verifyAuditFile(auditFile).records.filter(
      (record) => record['type'] === 'plan.ordered',
    );
    // 两条记录：每个独立 runtime 实例各写一次（实例级去重，不跨实例）
    expect(orderedRecords.length).toBe(2);
    // 确认不存在任何 plan.approved 事件（ADR-029 已停止写入）
    const approvedRecords = verifyAuditFile(auditFile).records.filter(
      (record) => record['type'] === 'plan.approved',
    );
    expect(approvedRecords.length).toBe(0);
  });

  it('与既有市场链并列导出：市场行数不受 Agent 链影响（E4 不回退）', async () => {
    await writeFile(join(workspaceDir, 'big.txt'), '第一行\n', 'utf8');
    await runtime().call({
      tool: 'fs.read_file',
      args: { path: 'big.txt' },
      plan: PLAN,
      stepId: 'step_01',
      traceId: TRACE_ID,
      signal: SIGNAL,
    });
    const marketFile = join(root, 'audit', 'market-events.jsonl');
    for (let index = 0; index < 17; index += 1) {
      appendChainedJsonl(marketFile, { eventId: `mk_${index}`, type: 'market.listed' });
    }
    const bundle = exportAuditBundle({
      sources: [
        { label: 'market', path: marketFile },
        { label: 'agent', path: auditFile },
      ],
      outDir: join(root, 'export'),
      exportedAt: new Date(1_700_000_000_000),
    });
    const marketVerification = verifyAuditFile(marketFile);
    expect(marketVerification.total).toBe(17);
    expect(marketVerification.valid).toBe(true);
    expect(bundle.recordCount).toBe(marketVerification.total + verifyAuditFile(auditFile).total);
    expect(bundle.files.filter((file) => file.endsWith('.jsonl'))).toHaveLength(2);
  });
});
