/**
 * 验收用例 TC-AGT-11-A ｜ F-AGT-11 子任务与并行工具调用（spec/34 §3.2，AGT 模块强制 1 条）
 * 判据：同一文件并行写次数 0（串行化断言）；子任务失败可独立重试
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-AGT-11-A/TC-AGT-11-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签，票据由验收方落 docs/acceptance/tickets/）
 * 范围标记：IN-V1
 * 归档来源：docs/acceptance/M2-AGT/2026-11-03-m2-r5/verdict.md（Tool Bus 批次调度复核）
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  AgentRuntimeError,
  EventJournal,
  ToolBus,
  createMemoryEventSink,
  type TaskPlan,
  type TaskRecord,
  type ToolDescriptor,
  type ToolInvocation,
  type ToolExecutor,
  type ToolRegistry,
} from '@aster/agent-runtime';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

const PLAN: TaskPlan = {
  planId: 'plan_1',
  taskId: 'task_1',
  version: 1,
  goal: '跨文件写入并验证串行化',
  approved: true,
  steps: [
    {
      stepId: 'step_01',
      intent: '写入两个文件',
      tools: ['fs.write_file'],
      targets: ['a.ts', 'b.ts'],
      risk: 'R0',
      acceptance: '同文件写不重叠',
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

function writeDescriptor(): ToolDescriptor {
  return {
    name: 'fs.write_file',
    domain: 'fs',
    version: '1.0.0',
    description: '写入工作区文件',
    sideEffects: ['fs.write'],
    risk: 'R0',
    requiresApproval: 'never',
    requiresCheckpoint: false,
    timeoutMs: 5_000,
    maxOutputBytes: 65_536,
    pathExposure: 'workspace',
    // per_file 是同文件串行的唯一来源，缺这个声明就退化成全局并发
    concurrency: 'per_file',
    idempotent: false,
    dryRunSupported: false,
  };
}

function call(index: number, path: string): ToolInvocation {
  return {
    callId: `call_${index}`,
    batchId: 'batch_1',
    indexInBatch: index,
    taskId: 'task_1',
    sessionId: 'sess_1',
    stepId: 'step_01',
    tool: 'fs.write_file',
    args: { path },
    argsHash: `hash_${index}`,
    deadlineMs: 5_000,
    traceId: 'trace_1',
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 观测点：每个路径的在写数量与历史峰值，用来直接判定"并行写次数" */
function makeProbe(): {
  inflightByPath: Map<string, number>;
  peakByPath: Map<string, number>;
  peakOverall: () => number;
} {
  const inflightByPath = new Map<string, number>();
  const peakByPath = new Map<string, number>();
  let overall = 0;
  return {
    inflightByPath,
    peakByPath,
    peakOverall: () => overall,
  };
}

describe('TC-AGT-11-A 同文件写串行化与子任务独立重试', () => {
  it('同一文件的并行写次数为 0，不同文件仍可并行，失败子任务可独立重试', async () => {
    const probe = makeProbe();
    const peakByPath = probe.peakByPath;
    const inflightByPath = probe.inflightByPath;
    let attemptB = 0;
    let peakOverall = 0;

    const executor: ToolExecutor<Record<string, never>> = {
      descriptor: writeDescriptor(),
      async execute(_context, args): Promise<{ result: unknown }> {
        const path = String(args['path']);
        const next = (inflightByPath.get(path) ?? 0) + 1;
        inflightByPath.set(path, next);
        peakByPath.set(path, Math.max(peakByPath.get(path) ?? 0, next));
        const total = [...inflightByPath.values()].reduce((sum, value) => sum + value, 0);
        peakOverall = Math.max(peakOverall, total);
        try {
          await sleep(5);
          // b.ts 首次失败：验证"单个子任务失败不污染同批其他调用"且可独立重试
          if (path === 'b.ts' && attemptB === 0) {
            throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'injected_failure' });
          }
          return { result: { path, applied: true } };
        } finally {
          inflightByPath.set(path, (inflightByPath.get(path) ?? 1) - 1);
        }
      },
    };

    const registry: ToolRegistry<Record<string, never>> = {
      get: () => executor,
      list: () => [executor],
    };
    const journal = new EventJournal(createMemoryEventSink(), () => 100);
    const bus = new ToolBus<Record<string, never>>({
      registry,
      journal,
      contextFor: () => ({}),
      maxParallel: 4,
      now: () => 100,
    });

    // a.ts 两次 + b.ts 一次：同文件两次必须串行，不同文件允许重叠
    const first = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'a.ts'), call(1, 'a.ts'), call(2, 'b.ts')],
    });

    attemptB += 1;
    const retry = await bus.invokeBatch({
      batchId: 'batch_2',
      task: TASK,
      plan: PLAN,
      calls: [{ ...call(0, 'b.ts'), batchId: 'batch_2', callId: 'call_retry_b' }],
    });

    const sameFilePeak = peakByPath.get('a.ts') ?? 0;
    const artifact = writeArtifact('TC-AGT-11-A', {
      firstBatchCounts: first.counts,
      peakByPath: Object.fromEntries(peakByPath),
      crossFilePeak: peakOverall,
      retriedCallId: 'call_retry_b',
    });

    expect(artifact.file, '产物必须真实落盘').toMatch(/TC-AGT-11-A\.artifact\.json$/u);
    // 核心判据：同一文件在写数量峰值不得超过 1（峰值 >1 即"并行写"）
    expect(sameFilePeak, `同文件并行写次数应为 0，实测 a.ts 峰值并发 ${sameFilePeak}`).toBeLessThanOrEqual(
      1,
    );
    // 反例防线：若实现退化为全局串行，跨文件峰值只会是 1，这条断言会红
    expect(peakOverall, `不同文件应可并行，实测批次峰值 ${peakOverall}`).toBeGreaterThanOrEqual(2);
    expect(first.results).toHaveLength(3);
    const bResult = first.results.find((result) => result.callId === 'call_2');
    expect(bResult?.status, 'b.ts 首次调用必须有确定结果而不是缺失').toBe('error');
    expect(
      first.results.filter((result) => result.status === 'ok').map((result) => result.callId),
    ).toEqual(['call_0', 'call_1']);
    expect(retry.counts.ok, '失败子任务必须能独立重试成功').toBe(1);
  });
});
