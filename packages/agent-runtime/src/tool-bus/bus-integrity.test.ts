/**
 * E2 出口判据（根因 2）：输出超预算被裁剪时，完整性元数据不许一起被丢掉。
 *
 * 修复前 capOutput 用「原始 JSON 的前 N 字节」当 preview，
 * 于是 600KB 单行文件的截断结果里 sha256 / totalBytes 全部消失，
 * 调用方与审计都无法再证明"内容哈希 == 源文件哈希"。
 * 现在截断信封显式携带 integrity 子对象，且 tool.result 事件把这些标量原样落审计。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { EventJournal, createMemoryEventSink } from '../events/journal.js';
import type { TaskPlan, TaskRecord, ToolInvocation, ToolResult } from '../types.js';
import { ToolBus } from './bus.js';
import type { ToolDescriptor, ToolExecutor, ToolRegistry } from './descriptor.js';

function descriptor(overrides: Partial<ToolDescriptor> = {}): ToolDescriptor {
  return {
    name: 'fs.read_file',
    domain: 'fs',
    version: '1.0.0',
    description: '读取文件',
    sideEffects: ['fs.read'],
    risk: 'R0',
    requiresApproval: 'never',
    requiresCheckpoint: false,
    timeoutMs: 5000,
    maxOutputBytes: 262_144,
    pathExposure: 'workspace',
    concurrency: 'parallel',
    idempotent: true,
    dryRunSupported: false,
    ...overrides,
  };
}

const PLAN: TaskPlan = {
  planId: 'plan_1',
  taskId: 'task_1',
  version: 1,
  goal: 'E2 完整性',
  approved: true,
  steps: [
    {
      stepId: 'step_01',
      intent: 'a',
      tools: ['fs.read_file'],
      targets: [],
      risk: 'R0',
      acceptance: 'ok',
    },
  ],
};

const TASK: TaskRecord = {
  taskId: 'task_1',
  sessionId: 'sess_1',
  mode: 'ide',
  state: 'executing',
  planId: 'plan_1',
  approvedPlanId: 'plan_1',
  currentStepId: 'step_01',
  createdAt: 1,
  updatedAt: 1,
};

function invocation(tool: string): ToolInvocation {
  return {
    callId: 'call_1',
    batchId: 'batch_1',
    indexInBatch: 0,
    taskId: 'task_1',
    sessionId: 'sess_1',
    stepId: 'step_01',
    tool,
    args: { path: 'big.txt' },
    argsHash: 'hash_1',
    deadlineMs: 5000,
    traceId: 'trace_1',
  };
}

/** 单个工具、单个批次的最小装配：断言只针对截断信封与审计负载 */
function runTool(
  output: Record<string, unknown>,
  overrides: Partial<ToolDescriptor> = {},
): Promise<{ result: ToolResult; journal: EventJournal }> {
  const tool: ToolExecutor<Record<string, never>> = {
    descriptor: descriptor(overrides),
    execute: async () => ({ result: output }),
  };
  const registry: ToolRegistry<Record<string, never>> = {
    get: () => tool,
    list: () => [tool],
  };
  const journal = new EventJournal(createMemoryEventSink(), () => 100);
  const bus = new ToolBus<Record<string, never>>({
    registry,
    journal,
    contextFor: () => ({}) as Record<string, never>,
    now: () => 100,
  });
  return bus
    .invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [invocation('fs.read_file')],
    })
    .then((outcome) => ({ result: outcome.results[0] as ToolResult, journal }));
}

const SOURCE_SHA = 'a'.repeat(64);

function readResult(contentChars: number): Record<string, unknown> {
  return {
    path: 'big.txt',
    content: 'x'.repeat(contentChars),
    startLine: 1,
    endLine: 9002,
    totalLines: 9003,
    totalBytes: contentChars,
    sha256: SOURCE_SHA,
    truncated: true,
    nextOffsetLines: 401,
    coverage: 'partial',
  };
}

describe('capOutput：截断只删正文，不删完整性', () => {
  it('600KB 单行结果被截断后仍带 sha256 与总量元数据', async () => {
    const { result } = await runTool(readResult(600_000));
    expect(result.status).toBe('ok');
    expect(result.truncated).toBe(true);
    const output = result.output as Record<string, unknown>;
    expect(output['truncated']).toBe(true);
    expect(output['reason']).toBe('max_output_bytes');
    expect(output['originalBytes']).toBeGreaterThan(600_000);
    const integrity = output['integrity'] as Record<string, unknown>;
    expect(integrity['sha256']).toBe(SOURCE_SHA);
    expect(integrity['totalBytes']).toBe(600_000);
    expect(integrity['totalLines']).toBe(9003);
    expect(integrity['nextOffsetLines']).toBe(401);
    expect(integrity['coverage']).toBe('partial');
    // 闸门语义不变：截断后的序列化结果仍然不超过 maxOutputBytes
    const serialized = JSON.stringify(output) ?? '';
    expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThanOrEqual(262_144);
    expect(result.metrics.bytesOut).toBe(262_144);
  });

  it('tool.result 审计事件自带全文哈希，导出件可直接对账', async () => {
    const { journal } = await runTool(readResult(600_000));
    const event = journal
      .replay('task_1')
      .find((item) => item.type === 'tool.result' && item.payload['tool'] === 'fs.read_file');
    expect(event).toBeDefined();
    expect(event?.payload['sha256']).toBe(SOURCE_SHA);
    expect(event?.payload['totalBytes']).toBe(600_000);
    expect(event?.payload['truncated']).toBe(true);
    // 正文一律不进审计：只留标量元数据
    expect(JSON.stringify(event?.payload ?? '').includes('xxxxxx')).toBe(false);
  });

  it('预算极小时宁可不出 preview，也要保住哈希字段', async () => {
    const { result } = await runTool(readResult(600_000), { maxOutputBytes: 600 });
    const output = result.output as Record<string, unknown>;
    const integrity = output['integrity'] as Record<string, unknown>;
    expect(integrity['sha256']).toBe(SOURCE_SHA);
    const serialized = JSON.stringify(output) ?? '';
    expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThanOrEqual(600);
    expect((output['preview'] as string).length).toBeLessThan(600);
  });

  it('未超预算时结果原样返回，不被包进截断信封', async () => {
    const payload = readResult(1_000);
    const { result, journal } = await runTool(payload);
    expect(result.truncated).toBeUndefined();
    expect(result.output).toEqual(payload);
    const event = journal.replay('task_1').find((item) => item.type === 'tool.result');
    expect(event?.payload['sha256']).toBe(SOURCE_SHA);
  });

  it('长字符串按正文处理，不当作元数据塞进审计', async () => {
    const long = 'y'.repeat(5_000);
    const { journal } = await runTool(
      { path: 'x.txt', note: long, sha256: SOURCE_SHA },
      {
        maxOutputBytes: 64,
      },
    );
    const event = journal.replay('task_1').find((item) => item.type === 'tool.result');
    expect(event?.payload['sha256']).toBe(SOURCE_SHA);
    expect(event?.payload['note']).toBeUndefined();
  });
});
