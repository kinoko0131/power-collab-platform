/**
 * Tool Bus 用例：屏障、并发、结果顺序、配对闭合、审批与 checkpoint 闸门。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { EventJournal, createMemoryEventSink } from '../events/journal.js';
import type { TaskPlan, ToolInvocation, ToolResult, TaskRecord } from '../types.js';
import { ApprovalService } from './approval.js';
import { ToolBus } from './bus.js';
import { assertPaired, completePairing, statusForError } from './pairing.js';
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
    timeoutMs: 1000,
    maxOutputBytes: 262144,
    pathExposure: 'workspace',
    concurrency: 'parallel',
    idempotent: true,
    dryRunSupported: true,
    ...overrides,
  };
}

const PLAN: TaskPlan = {
  planId: 'plan_1',
  taskId: 'task_1',
  version: 1,
  goal: '测试',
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

function call(index: number, tool: string, args: Record<string, unknown>): ToolInvocation {
  return {
    callId: `call_${index}`,
    batchId: 'batch_1',
    indexInBatch: index,
    taskId: 'task_1',
    sessionId: 'sess_1',
    stepId: 'step_01',
    tool,
    args,
    argsHash: `hash_${index}`,
    deadlineMs: 5000,
    traceId: 'trace_1',
  };
}

function registryOf(
  tools: readonly {
    name: string;
    descriptor?: Partial<ToolDescriptor>;
    run: (args: Record<string, unknown>) => Promise<unknown>;
  }[],
): ToolRegistry<Record<string, never>> {
  const map = new Map<string, ToolExecutor<Record<string, never>>>();
  for (const tool of tools) {
    map.set(tool.name, {
      descriptor: { ...descriptor(tool.descriptor), name: tool.name },
      execute: async (_context, args) => ({ result: await tool.run(args) }),
    });
  }
  return { get: (name) => map.get(name), list: () => [...map.values()] };
}

function busWith(
  tools: Parameters<typeof registryOf>[0],
  extras: {
    approvals?: ApprovalService;
    verifyCheckpoint?: (id: string, taskId: string) => boolean | Promise<boolean>;
    journal?: EventJournal;
  } = {},
): { bus: ToolBus<Record<string, never>>; journal: EventJournal; events: () => string[] } {
  const journal = extras.journal ?? new EventJournal(createMemoryEventSink(), () => 100);
  const bus = new ToolBus<Record<string, never>>({
    registry: registryOf(tools),
    journal,
    contextFor: () => ({}) as Record<string, never>,
    ...(extras.approvals === undefined ? {} : { approvals: extras.approvals }),
    ...(extras.verifyCheckpoint === undefined ? {} : { verifyCheckpoint: extras.verifyCheckpoint }),
    now: () => 100,
  });
  return { bus, journal, events: () => journal.replay('task_1').map((event) => event.type) };
}

describe('Tool Bus 批次调度', () => {
  it('结果按模型调用顺序返回，并逐条产出 tool.result', async () => {
    const { bus, events } = busWith([
      { name: 'fs.read_file', run: async (args) => ({ file: args['path'] }) },
    ]);
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'fs.read_file', { path: 'a.ts' }), call(1, 'fs.read_file', { path: 'b.ts' })],
    });
    expect(outcome.results.map((result) => result.callId)).toEqual(['call_0', 'call_1']);
    expect(outcome.counts.ok).toBe(2);
    expect(events()).toContain('tool.batch_started');
    expect(events()).toContain('tool.batch_settled');
    expect(events().filter((type) => type === 'tool.result')).toHaveLength(2);
  });

  it('P0-5 maxOutputBytes 在执行层截断并显式标记 truncated', async () => {
    const { bus } = busWith([
      {
        name: 'fs.read_file',
        descriptor: { maxOutputBytes: 64 },
        run: async () => ({ content: 'y'.repeat(1_024) }),
      },
    ]);
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'fs.read_file', { path: 'a.txt' })],
    });
    const result = outcome.results[0];
    if (result === undefined) throw new Error('结果缺失');
    expect(result.truncated).toBe(true);
    expect(result.metrics.bytesOut).toBe(64);
    const output = result.output as {
      truncated: boolean;
      reason: string;
      originalBytes: number;
      preview: string;
    };
    expect(output.truncated).toBe(true);
    expect(output.reason).toBe('max_output_bytes');
    expect(output.originalBytes).toBeGreaterThan(64);
    expect(output.preview.length).toBeLessThanOrEqual(64);
  });

  it('P0-5 未超 maxOutputBytes 的输出保持原样且不标记', async () => {
    const { bus } = busWith([
      {
        name: 'fs.read_file',
        descriptor: { maxOutputBytes: 1_024 },
        run: async () => ({ content: 'ok' }),
      },
    ]);
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'fs.read_file', { path: 'a.txt' })],
    });
    const result = outcome.results[0];
    if (result === undefined) throw new Error('结果缺失');
    expect(result.truncated).toBeUndefined();
    expect(result.output).toEqual({ content: 'ok' });
  });

  it('exclusive 是全局屏障：之前调用全部完成，之后调用不得提前开始', async () => {
    const order: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const { bus } = busWith([
      {
        name: 'fs.read_file',
        descriptor: { concurrency: 'exclusive' },
        run: async (args) => {
          order.push(`start:${String(args['path'])}`);
          await firstDone;
          order.push(`end:${String(args['path'])}`);
          return true;
        },
      },
      {
        name: 'fs.apply_patch',
        descriptor: { concurrency: 'parallel', sideEffects: ['fs.write'] },
        run: async () => {
          order.push('after');
          return true;
        },
      },
    ]);
    const pending = bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [
        call(0, 'fs.read_file', { path: 'a.ts' }),
        call(1, 'fs.apply_patch', { path: 'a.ts', checkpointId: 'ck' }),
      ],
    });
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(order).toEqual(['start:a.ts']);
    releaseFirst?.();
    await pending;
    expect(order).toEqual(['start:a.ts', 'end:a.ts', 'after']);
  });

  it('同文件并行调用被 per_file 屏障串行，不同文件可并行', async () => {
    const running = new Set<string>();
    let overlap = false;
    const record = (path: string): void => {
      if (running.has(path)) {
        overlap = true;
      }
      running.add(path);
    };
    const { bus } = busWith([
      {
        name: 'fs.apply_patch',
        descriptor: { sideEffects: ['fs.write'] },
        run: async (args) => {
          record(String(args['path']));
          await new Promise((resolve) => setTimeout(resolve, 10));
          running.delete(String(args['path']));
          return true;
        },
      },
    ]);
    await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [
        call(0, 'fs.apply_patch', { path: 'a.ts', checkpointId: 'ck1' }),
        call(1, 'fs.apply_patch', { path: 'a.ts', checkpointId: 'ck2' }),
        call(2, 'fs.apply_patch', { path: 'b.ts', checkpointId: 'ck3' }),
      ],
    });
    expect(overlap).toBe(false);
  });

  it('单个工具失败不影响同批其他调用', async () => {
    const { bus } = busWith([
      { name: 'fs.read_file', run: async () => Promise.reject(new Error('boom')) },
      { name: 'fs.list_dir', run: async () => ['ok'] },
    ]);
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'fs.read_file', { path: 'x' }), call(1, 'fs.list_dir', { path: 'y' })],
    });
    expect(outcome.results[0]?.status).toBe('error');
    expect(outcome.results[1]?.status).toBe('ok');
  });

  it('中断：已开始的按取消收敛，未开始的合成 not_executed', async () => {
    const controller = new AbortController();
    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { bus } = busWith([
      {
        name: 'fs.read_file',
        descriptor: { concurrency: 'exclusive' },
        run: async () => {
          markStarted?.();
          await gate;
          return 'done';
        },
      },
    ]);
    const pending = bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'fs.read_file', { path: 'a' }), call(1, 'fs.read_file', { path: 'b' })],
      signal: controller.signal,
    });
    await started;
    controller.abort();
    release?.();
    const outcome = await pending;
    expect(outcome.results.map((result) => result.status)).toEqual(['ok', 'not_executed']);
    expect(outcome.results[1]?.settledBy).toBe('synthesized');
    expect(outcome.results[1]?.error?.code).toBe('ASTER-NOT-EXECUTED');
  });

  it('未知工具、越权步骤、taskId 不一致都产出占位结果', async () => {
    const { bus } = busWith([{ name: 'fs.read_file', run: async () => null }]);
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [
        call(0, 'fs.unknown', { path: 'a' }),
        { ...call(1, 'fs.read_file', { path: 'b' }), stepId: 'step_99' },
        { ...call(2, 'fs.read_file', { path: 'c' }), taskId: 'task_2' },
      ],
    });
    expect(outcome.results.map((result) => result.status)).toEqual(['error', 'denied', 'denied']);
    expect(outcome.results[0]?.error?.details?.['reason']).toBe('unknown_tool');
  });

  it('不同文件的 read_file 真并行（BI-04 回归）', async () => {
    let active = 0;
    let peak = 0;
    let started = 0;
    const gate: { release?: () => void } = {};
    const allStarted = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const { bus } = busWith([
      {
        name: 'fs.read_file',
        run: async () => {
          active += 1;
          peak = Math.max(peak, active);
          started += 1;
          if (started === 3) {
            gate.release?.();
          }
          // 若被串行化，第一个调用会等满 25ms 才返回，peak 只能为 1
          await Promise.race([allStarted, new Promise((resolve) => setTimeout(resolve, 25))]);
          active -= 1;
          return 'ok';
        },
      },
    ]);
    const startedAt = Date.now();
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [
        call(0, 'fs.read_file', { path: 'a.ts' }),
        call(1, 'fs.read_file', { path: 'b.ts' }),
        call(2, 'fs.read_file', { path: 'c.ts' }),
      ],
    });
    const elapsed = Date.now() - startedAt;
    expect(outcome.counts.ok).toBe(3);
    expect(peak).toBe(3); // 三文件同时进行，而非串行
    expect(elapsed).toBeLessThan(60);
  });

  it('verifyCheckpoint 为 async 假值时拒绝放行（BI-03 回归）', async () => {
    const { bus } = busWith(
      [
        {
          name: 'fs.apply_patch',
          descriptor: { requiresCheckpoint: true, sideEffects: ['fs.write'] },
          run: async () => 'written',
        },
      ],
      { verifyCheckpoint: async () => false },
    );
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'fs.apply_patch', { path: 'a.ts', checkpointId: 'ck' })],
    });
    expect(outcome.results[0]?.status).toBe('denied');
    expect(outcome.results[0]?.error?.code).toBe('ASTER-CKPT-NOT-FOUND');
  });

  it('verifyCheckpoint 回调抛异常只影响该次调用，整批不 reject', async () => {
    const { bus } = busWith(
      [
        {
          name: 'fs.apply_patch',
          descriptor: { requiresCheckpoint: true, sideEffects: ['fs.write'] },
          run: async () => 'written',
        },
        { name: 'fs.read_file', run: async () => 'content' },
      ],
      {
        verifyCheckpoint: async () => {
          throw new Error('store offline');
        },
      },
    );
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [
        call(0, 'fs.apply_patch', { path: 'a.ts', checkpointId: 'ck' }),
        call(1, 'fs.read_file', { path: 'b.ts' }),
      ],
    });
    expect(outcome.results).toHaveLength(2);
    expect(outcome.results[0]?.status).toBe('error');
    expect(outcome.results[1]?.status).toBe('ok');
  });

  it('apply_patch 缺少 checkpointId 必失败（写路径不可绕过）', async () => {
    const { bus } = busWith([
      {
        name: 'fs.apply_patch',
        descriptor: { requiresCheckpoint: true, sideEffects: ['fs.write'] },
        run: async () => 'written',
      },
    ]);
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [call(0, 'fs.apply_patch', { path: 'a.ts' })],
    });
    expect(outcome.results[0]?.status).toBe('denied');
    expect(outcome.results[0]?.error?.code).toBe('ASTER-CKPT-NOT-FOUND');
  });

  it('审批：缺失/绑定不符/过期/重放全部拒绝，有效令牌放行', async () => {
    const approvals = new ApprovalService({ secret: '0123456789abcdef', ttlMs: 1000 });
    const { bus } = busWith(
      [
        {
          name: 'term.run',
          descriptor: { requiresApproval: 'policy', risk: 'R2', sideEffects: ['process'] },
          run: async () => 'ran',
        },
      ],
      { approvals },
    );
    const task = { ...TASK };
    const batch = async (token?: string): Promise<ToolResult> => {
      const outcome = await bus.invokeBatch({
        batchId: 'batch_1',
        task,
        plan: PLAN,
        calls: [
          {
            ...call(0, 'term.run', { command: 'pnpm test' }),
            ...(token === undefined ? {} : { approvalToken: token }),
          },
        ],
      });
      return outcome.results[0] as ToolResult;
    };
    expect((await batch()).status).toBe('denied');
    expect((await batch('bad.token')).error?.code).toBe('ASTER-APPROVAL-INVALID');
    const goodToken = approvals.issue({
      taskId: 'task_1',
      callId: 'call_0',
      tool: 'term.run',
      argsHash: 'hash_0',
      risk: 'R2',
    }).token;
    expect((await batch(goodToken)).status).toBe('ok');
    expect((await batch(goodToken)).error?.code).toBe('ASTER-APPROVAL-REPLAY');

    const expired = new ApprovalService({
      secret: '0123456789abcdef',
      now: () => 2000,
      ttlMs: 1000,
    }).issue({
      taskId: 'task_1',
      callId: 'call_0',
      tool: 'term.run',
      argsHash: 'hash_0',
      risk: 'R2',
    });
    expect(() =>
      approvals.verify(expired.token, {
        taskId: 'task_1',
        callId: 'call_0',
        tool: 'term.run',
        argsHash: 'hash_0',
        risk: 'R2',
      }),
    ).toThrow(/审批已过期/);
  });
});

describe('配对闭合与崩溃残留', () => {
  const calls = [call(0, 'fs.read_file', { path: 'a' }), call(1, 'fs.read_file', { path: 'b' })];

  /** 取消：已开始的调用收敛为 cancelled，未开始的必须补 not_executed */
  it('取消场景：cancelled 结果保留，缺失调用合成 not_executed', () => {
    const partial: ToolResult[] = [
      {
        callId: 'call_0',
        status: 'cancelled',
        settledBy: 'executed',
        indexInBatch: 0,
        error: { code: 'ASTER-CANCELLED', message: 'cancelled', retryable: false },
        metrics: { durationMs: 1, bytesIn: 0, bytesOut: 0, queueMs: 0 },
      },
    ];
    const closed = completePairing(calls, partial);
    expect(closed.map((result) => result.callId)).toEqual(['call_0', 'call_1']);
    expect(closed[0]?.status).toBe('cancelled');
    expect(closed[1]?.status).toBe('not_executed');
    expect(closed[1]?.settledBy).toBe('synthesized');
    expect(() => assertPaired(calls, closed)).not.toThrow();
    expect(() => assertPaired(calls, [closed[0] as ToolResult, closed[0] as ToolResult])).toThrow();
  });

  /** 崩溃：进程在批中段被杀，事件里只有 tool_call 没有 tool_result */
  it('崩溃场景：零结果时全部合成 not_executed，绝不当作成功', () => {
    const closed = completePairing(calls, []);
    expect(closed).toHaveLength(2);
    expect(closed.every((result) => result.status === 'not_executed')).toBe(true);
    expect(closed.every((result) => result.settledBy === 'synthesized')).toBe(true);
    expect(closed.map((result) => result.indexInBatch)).toEqual([0, 1]);
    expect(() => assertPaired(calls, closed)).not.toThrow();
  });

  /** 中断：只完成一半就断开，交替出现 ok / 残留 */
  it('中断场景：部分成功 + 残留缺失仍保持模型调用顺序', () => {
    const ok: ToolResult = {
      callId: 'call_0',
      status: 'ok',
      settledBy: 'executed',
      indexInBatch: 0,
      output: 'partial',
      metrics: { durationMs: 2, bytesIn: 0, bytesOut: 0, queueMs: 0 },
    };
    const closed = completePairing(calls, [ok]);
    expect(closed.map((result) => [result.callId, result.status])).toEqual([
      ['call_0', 'ok'],
      ['call_1', 'not_executed'],
    ]);
    expect(() => assertPaired(calls, closed)).not.toThrow();
  });

  it('错误码映射到规范状态', () => {
    expect(statusForError('ASTER-NOT-EXECUTED')).toBe('not_executed');
    expect(statusForError('ASTER-TERM-TIMEOUT')).toBe('timeout');
    expect(statusForError('ASTER-APPROVAL-REQUIRED')).toBe('denied');
    expect(statusForError('ASTER-CANCELLED')).toBe('cancelled');
    expect(statusForError('ASTER-INTERNAL')).toBe('error');
  });
});
