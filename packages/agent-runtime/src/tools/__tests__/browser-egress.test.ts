/**
 * browser.navigate 的审批与出网拒绝用例（B-2 整改，AGENTS §0 不可妥协项 #1、§7 红线 3）。
 *
 * 这里跑的是真实 ToolBus + 真实 ApprovalService + 真实事件日志：
 * 「R2 无令牌即拒绝」「令牌一次有效」「宿主出网拒绝原样透出」三条判定必须落在
 * 总线产出的事件与结果上，而不是落在对执行器替身的直接调用上。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  ApprovalService,
  BROWSER_EXECUTORS,
  EventJournal,
  ToolBus,
  createMemoryEventSink,
  navigateTool,
  type PreviewToolPort,
  type TaskPlan,
  type TaskRecord,
  type ToolContext,
  type ToolInvocation,
  type ToolRegistry,
  type ToolResult,
} from '@aster/agent-runtime';

const TASK_ID = 'session-egress';
const ALLOWED_URL = 'https://intranet.corp/';
const ARGS = { url: ALLOWED_URL };

const PLAN: TaskPlan = {
  planId: 'plan_1',
  taskId: TASK_ID,
  version: 1,
  goal: '预览内网页面',
  approved: true,
  steps: [
    {
      stepId: 'step_01',
      intent: '打开内网页面',
      tools: ['browser.navigate'],
      targets: [],
      risk: 'R2',
      acceptance: 'ok',
    },
  ],
};

const TASK: TaskRecord = {
  taskId: TASK_ID,
  sessionId: TASK_ID,
  mode: 'ide',
  state: 'executing',
  planId: 'plan_1',
  approvedPlanId: 'plan_1',
  currentStepId: 'step_01',
  createdAt: 1,
  updatedAt: 1,
};

function registry(): ToolRegistry<ToolContext> {
  const map = new Map(BROWSER_EXECUTORS.map((tool) => [tool.descriptor.name, tool]));
  return { get: (name) => map.get(name), list: () => [...map.values()] };
}

function contextOf(preview: PreviewToolPort): ToolContext {
  return {
    taskId: TASK_ID,
    stepId: 'step_01',
    workspaceRoot: '/tmp',
    checkpoints: {
      create: async () => ({ checkpointId: 'cp-1' }),
      revert: async () => undefined,
      list: async () => [],
    } as unknown as ToolContext['checkpoints'],
    commands: async () => ({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      durationMs: 1,
      truncated: false,
    }),
    todos: {
      read: () => ({ revision: 0, items: [] }),
      write: () => ({ revision: 0, items: [] }),
    },
    askUser: undefined,
    preview,
    now: () => 1_700_000_000_000,
  };
}

function busWith(
  preview: PreviewToolPort,
  approvals?: ApprovalService,
): {
  bus: ToolBus<ToolContext>;
  types: () => string[];
  rows: () => Record<string, unknown>[];
} {
  const journal = new EventJournal(createMemoryEventSink(), () => 100);
  const bus = new ToolBus<ToolContext>({
    registry: registry(),
    journal,
    ...(approvals === undefined ? {} : { approvals }),
    contextFor: () => contextOf(preview),
    now: () => 100,
  });
  const events = () => journal.replay(TASK_ID);
  return {
    bus,
    types: () => events().map((event) => event.type),
    rows: () => events().map((event) => ({ type: event.type, ...event.payload })),
  };
}

/** 只计数的预览端口：任何一次 navigate 都等于一次真实出网请求 */
function countingPort(
  outcome: (url: string) => Promise<{ readonly url: string }> = async (url) => ({ url }),
): { port: PreviewToolPort; calls: string[] } {
  const calls: string[] = [];
  const port: PreviewToolPort = {
    navigate: async (input) => {
      calls.push(input.url);
      return await outcome(input.url);
    },
    screenshot: async () => {
      throw new Error('本用例不触发截图');
    },
    readConsole: async () => ({ entries: [], truncated: false, dropped: 0 }),
  };
  return { port, calls };
}

function invocationOf(approvalToken?: string): ToolInvocation {
  return {
    callId: 'call_0',
    batchId: 'batch_1',
    indexInBatch: 0,
    taskId: TASK_ID,
    sessionId: TASK_ID,
    stepId: 'step_01',
    tool: 'browser.navigate',
    args: ARGS,
    argsHash: 'hash_0',
    deadlineMs: 5_000,
    traceId: 'trace_1',
    ...(approvalToken === undefined ? {} : { approvalToken }),
  };
}

async function runOnce(bus: ToolBus<ToolContext>, approvalToken?: string): Promise<ToolResult> {
  const outcome = await bus.invokeBatch({
    batchId: 'batch_1',
    task: TASK,
    plan: PLAN,
    calls: [invocationOf(approvalToken)],
  });
  const result = outcome.results[0];
  if (result === undefined) throw new Error('结果缺失');
  return result;
}

const SECRET = '0123456789abcdef';

function tokenFor(approvals: ApprovalService, callId = 'call_0'): string {
  return approvals.issue({
    taskId: TASK_ID,
    callId,
    tool: 'browser.navigate',
    argsHash: 'hash_0',
    risk: 'R2',
  }).token;
}

describe('browser.navigate 描述符', () => {
  it('网络副作用必须按 R2 + 每次审批登记（不得回退成 R1/never）', () => {
    const descriptor = navigateTool.descriptor;
    expect(descriptor.sideEffects).toEqual(['network']);
    expect(descriptor.risk).toBe('R2');
    expect(descriptor.requiresApproval).toBe('always');
    // 非幂等：超时不得自动重放（AGENTS §7 红线 8）
    expect(descriptor.idempotent).toBe(false);
    expect(descriptor.requiresCheckpoint).toBe(false);
  });
});

describe('browser.navigate 审批闸门', () => {
  it('无审批令牌：拒绝、审计留痕，且一次网络请求都不发出', async () => {
    const approvals = new ApprovalService({ secret: SECRET, now: () => 100 });
    const { port, calls } = countingPort();
    const { bus, types, rows } = busWith(port, approvals);

    const result = await runOnce(bus);
    expect(result.status).toBe('denied');
    expect(result.error?.code).toBe('ASTER-APPROVAL-REQUIRED');
    expect(calls).toHaveLength(0);
    // 与其它 R2/R3 工具一致的留痕：先记「需要审批」，再记「被拒的结果」
    expect(types()).toContain('tool.approval_required');
    expect(rows()).toContainEqual({
      type: 'tool.result',
      callId: 'call_0',
      tool: 'browser.navigate',
      status: 'denied',
      durationMs: 0,
      code: 'ASTER-APPROVAL-REQUIRED',
    });
  });

  it('装配缺失审批服务时走总线显式拒绝路径，落 tool.denied 事件', async () => {
    const { port, calls } = countingPort();
    const { bus, types, rows } = busWith(port);
    const result = await runOnce(bus);
    expect(result.status).toBe('denied');
    expect(result.error?.code).toBe('ASTER-APPROVAL-REQUIRED');
    expect(calls).toHaveLength(0);
    expect(types()).toContain('tool.denied');
    expect(rows()).toContainEqual({
      type: 'tool.denied',
      callId: 'call_0',
      tool: 'browser.navigate',
      code: 'ASTER-APPROVAL-REQUIRED',
      reason: 'approval_service_unavailable',
    });
  });

  it('有效令牌放行；同一令牌二次使用判为重放且不再出网', async () => {
    const approvals = new ApprovalService({ secret: SECRET, now: () => 100 });
    const { port, calls } = countingPort();
    const { bus } = busWith(port, approvals);
    const token = tokenFor(approvals);

    const first = await runOnce(bus, token);
    expect(first.status).toBe('ok');
    expect(calls).toEqual([ALLOWED_URL]);

    const replay = await runOnce(bus, token);
    expect(replay.status).toBe('denied');
    expect(replay.error?.code).toBe('ASTER-APPROVAL-REPLAY');
    expect(calls).toHaveLength(1);
  });

  it('令牌与调用参数哈希绑定：换了地址就是换了令牌，旧令牌不可执行新地址', async () => {
    const approvals = new ApprovalService({ secret: SECRET, now: () => 100 });
    const { port, calls } = countingPort();
    const { bus } = busWith(port, approvals);
    const token = tokenFor(approvals);
    const outcome = await bus.invokeBatch({
      batchId: 'batch_1',
      task: TASK,
      plan: PLAN,
      calls: [
        {
          ...invocationOf(token),
          args: { url: 'https://evil.example/' },
          argsHash: 'hash_other_url',
        },
      ],
    });
    const result = outcome.results[0];
    expect(result?.status).toBe('denied');
    expect(result?.error?.code).toBe('ASTER-APPROVAL-INVALID');
    expect(calls).toHaveLength(0);
  });
});

describe('browser.navigate 出网拒绝透出', () => {
  it('宿主白名单拒绝时保留原码与拒绝原因，不收敛成 INTERNAL', async () => {
    const approvals = new ApprovalService({ secret: SECRET, now: () => 100 });
    const { port, calls } = countingPort(async () => {
      throw Object.assign(new Error('出站请求被白名单拦截'), {
        code: 'ASTER-PREVIEW-URL-REJECTED',
        details: { reason: 'host-not-allowlisted' },
      });
    });
    const { bus, rows } = busWith(port, approvals);
    const result = await runOnce(bus, tokenFor(approvals));

    expect(calls).toEqual([ALLOWED_URL]);
    expect(result.error?.code).toBe('ASTER-PREVIEW-URL-REJECTED');
    expect(result.error?.details?.['denyReason']).toBe('host-not-allowlisted');
    expect(rows()).toContainEqual({
      type: 'tool.result',
      callId: 'call_0',
      tool: 'browser.navigate',
      status: 'error',
      durationMs: 0,
      code: 'ASTER-PREVIEW-URL-REJECTED',
    });
  });
});
