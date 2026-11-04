/**
 * 工具审批拒绝/允许路径回归（spec/57 §4）。
 *
 * 断言三件事：
 * 1. 拒绝后端口调用 0 次，回灌体是结构化 denied，而不是静默跳过；
 * 2. 审计在单一结算点留痕（谁/何时/哪个工具/何种决定）；
 * 3. 允许路径行为不变：端口真实执行且结果原样回灌。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import { createTraceId, type ModelChatResult } from '@aster/contracts';
import { EMPTY_METRICS, type ToolDescriptor, type ToolResult } from '@aster/agent-runtime';
import { ApprovalService, type ApprovalAuditRecord } from '../agent/approval-service.js';
import type { ModelChatRequest } from './model-host.js';
import type { TaskToolRuntime } from './agent-tools.js';
import { createToolLoop } from './tool-loop.js';

const NOW = 1_700_000_000_000;
const TRACE_ID = createTraceId();
const SESSION_ID = 'sess-approval';
const TURN_ID = 'turn-approval';

const DESCRIPTOR: ToolDescriptor = {
  name: 'market.install',
  domain: 'market',
  version: '1.0.0',
  description: '安装市场插件',
  sideEffects: ['network'],
  risk: 'R2',
  requiresApproval: 'always',
  requiresCheckpoint: false,
  timeoutMs: 10_000,
  maxOutputBytes: 4_096,
  pathExposure: 'none',
  concurrency: 'exclusive',
  idempotent: true,
  dryRunSupported: false,
};

/** 首次产出一次 tool_call，第二次收敛为文本：验证拒绝后循环继续改方案 */
function chatScript(
  captured: ModelChatRequest[],
): (request: ModelChatRequest) => Promise<ModelChatResult> {
  return async (request) => {
    captured.push(request);
    const first = captured.length === 1;
    return first
      ? {
          text: '',
          finishReason: 'tool_calls',
          usage: { promptTokens: 1, completionTokens: 1 },
          modelId: 'fake',
          toolCalls: [{ id: 'call_1', name: DESCRIPTOR.name, arguments: { packageId: 'pkg' } }],
        }
      : {
          text: '已调整方案',
          finishReason: 'stop',
          usage: { promptTokens: 1, completionTokens: 1 },
          modelId: 'fake',
        };
  };
}

function makeRuntime(callResult: ToolResult) {
  const call = vi.fn(async () => callResult);
  const runtime = {
    listTools: () => [DESCRIPTOR],
    call,
    writeFile: vi.fn(),
    bus: null,
  } as unknown as TaskToolRuntime;
  return { runtime, call };
}

/** 真实 ApprovalService + 自动应答，确保走同一结算点与审计出口 */
function makeApprovals(
  decision: 'approved' | 'denied',
  audits: ApprovalAuditRecord[],
): ApprovalService {
  const holder: { service: ApprovalService | null } = { service: null };
  const service = new ApprovalService({
    emit: (input) => {
      if (input.type !== 'approval.requested') return;
      const payload = input.payload as { approvalId?: unknown };
      if (typeof payload.approvalId !== 'string') return;
      // 异步一拍，保证 ask 已登记 waiter 再应答
      queueMicrotask(() => {
        holder.service?.decide(
          { traceId: TRACE_ID, approvalId: payload.approvalId as string, decision, scope: 'once' },
          TRACE_ID,
        );
      });
    },
    now: () => NOW,
    hasAnswerer: () => true,
    timeoutMs: 5_000,
    audit: (record) => audits.push(record),
  });
  holder.service = service;
  return service;
}

async function runLoop(decision: 'approved' | 'denied'): Promise<{
  call: ReturnType<typeof vi.fn>;
  captured: ModelChatRequest[];
  audits: ApprovalAuditRecord[];
  rounds: number;
  text: string;
}> {
  const audits: ApprovalAuditRecord[] = [];
  const callResult: ToolResult = {
    callId: 'call_1',
    status: 'ok',
    settledBy: 'executed',
    output: { installed: true },
    metrics: { ...EMPTY_METRICS },
  };
  const { runtime, call } = makeRuntime(callResult);
  const captured: ModelChatRequest[] = [];
  const loop = createToolLoop({
    chat: chatScript(captured),
    runtime,
    approvals: makeApprovals(decision, audits),
    now: () => NOW,
    onRound: () => undefined,
  });
  const result = await loop.run(
    {
      traceId: TRACE_ID,
      sessionId: SESSION_ID,
      turnId: TURN_ID,
      modelId: 'fake',
      messages: [{ role: 'user', content: [{ type: 'text', text: '安装插件' }] }],
    },
    new AbortController().signal,
  );
  return {
    call,
    captured,
    audits,
    rounds: result.rounds,
    text: result.result.text,
  };
}

/** 从消息内容里取纯文本（内容可能是 text/file_ref/image 的联合） */
function textOf(message: { readonly content: readonly { type: string }[] } | undefined): string {
  if (message === undefined) return '';
  return message.content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

describe('工具审批拒绝/允许路径', () => {
  it('拒绝：端口调用 0 次，回灌结构化 denied，审计有记录，循环继续改方案', async () => {
    const run = await runLoop('denied');

    // 1. 未执行：端口一次都没被调用
    expect(run.call).toHaveBeenCalledTimes(0);
    // 2. 循环没有崩溃：第二轮拿到了模型的新文本
    expect(run.rounds).toBe(2);
    expect(run.text).toBe('已调整方案');

    // 3. 回灌体形状：role=tool 的结构化 denied，绝不伪造成功
    const toolMessage = run.captured[1]?.messages.find(
      (message) => message.role === 'tool' && message.toolCallId === 'call_1',
    );
    expect(toolMessage).toBeDefined();
    const feed = JSON.parse(textOf(toolMessage) || 'null');
    expect(feed).toMatchObject({
      callId: 'call_1',
      tool: 'market.install',
      status: 'denied',
      error: {
        code: 'ASTER-APPROVAL-REQUIRED',
        retryable: true,
        details: { reason: 'user-denied' },
      },
    });

    // 4. 审计：谁在何时拒绝了哪个工具调用
    expect(run.audits).toHaveLength(1);
    expect(run.audits[0]).toMatchObject({
      event: 'agent.approval',
      tool: 'market.install',
      callId: 'call_1',
      stepId: 'step_01',
      decision: 'denied',
      scope: 'once',
      reason: 'user-denied',
      decidedBy: 'user',
      decidedAt: NOW,
    });
  });

  it('允许：端口调用 1 次，结果原样回灌，审计记录 allowed', async () => {
    const run = await runLoop('approved');

    expect(run.call).toHaveBeenCalledTimes(1);
    expect(run.captured[1]?.messages.at(-1)).toMatchObject({
      role: 'tool',
      toolCallId: 'call_1',
    });
    expect(JSON.parse(textOf(run.captured[1]?.messages.at(-1)) || 'null')).toMatchObject({
      callId: 'call_1',
      status: 'ok',
      output: { installed: true },
    });

    expect(run.audits[0]).toMatchObject({
      tool: 'market.install',
      decision: 'allowed',
      decidedBy: 'user',
      decidedAt: NOW,
    });
  });
});
