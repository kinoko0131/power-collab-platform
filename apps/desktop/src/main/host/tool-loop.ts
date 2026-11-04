/**
 * 回合工具选择循环（spec/57 §3）。
 *
 * 真实链路：
 * 1. 把本回合装配的工具清单（name/description/parameters）放进模型请求体 `tools`；
 * 2. 模型流式产出 tool_call 后，按调用顺序逐个执行（R2 先走审批停点）；
 * 3. 每条调用都以 role=tool 的结构化结果回灌，模型据此决定下一轮；
 * 4. 无 tool_call 即收敛，返回最后一轮文本；轮数耗尽则如实返回 finishReason=tool_calls。
 *
 * 审批语义（spec/57 §4）：未批准不执行，回灌 ASTER-APPROVAL-REQUIRED 结构错误，
 * 让模型可以换方案或请求用户批准；绝不静默跳过。
 *
 * 作者：Sam（@sam）
 */
import type { ApprovalScope, ModelChatResult } from '@aster/contracts';
import { randomUUID } from 'node:crypto';
import {
  toModelToolSpec,
  type ModelToolSpec,
  type ToolDescriptor,
  type ToolResult,
} from '@aster/agent-runtime';
import type { ModelChatRequest } from './model-host.js';
import type { ApprovalGateway, ApprovalRisk } from '../agent/approval-service.js';
import type { TaskToolRuntime, ToolPlanView } from './agent-tools.js';

/** 单轮回灌给模型的最大字节数：超出按显式截断标记处理，避免撑爆上下文 */
const MAX_TOOL_FEED_BYTES = 16_384;
/** 缺省最大轮数；达到上限仍有 tool_call 时如实返回，不丢弃调用 */
const DEFAULT_MAX_ROUNDS = 6;

export interface ToolLoopCallTrace {
  readonly round: number;
  readonly callId: string;
  readonly tool: string;
  readonly risk: string;
  readonly requiresApproval: string;
  readonly approved: boolean;
  readonly approvalReason: string | null;
  readonly status: string;
  readonly errorCode: string | null;
  /** 工具真实输出（回灌前的结构化结果），仅执行成功的调用带值 */
  readonly output?: unknown;
}

/** 逐轮取证：请求体（含 tools 数组）与回灌记录，供测试与排障直接断言 */
export interface ToolLoopTrace {
  readonly round: number;
  readonly request: {
    readonly messages: readonly unknown[];
    readonly tools: readonly ModelToolSpec[];
  };
  readonly response: {
    readonly text: string;
    readonly finishReason: string;
    readonly toolCalls: readonly {
      readonly id: string;
      readonly name: string;
      readonly arguments: Record<string, unknown>;
    }[];
  };
  readonly calls: ToolLoopCallTrace[];
}

/** 单个文件提议：before/after 全文只用于本地构造 hunk，回灌前会被剥离 */
export interface ToolLoopDiffFile {
  readonly path: string;
  readonly baselineSha256: string;
  readonly afterSha256: string;
  readonly before: string;
  readonly after: string;
  readonly unified: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface ToolLoopDiffProposal {
  readonly traceId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly goal: string;
  readonly diffId: string;
  readonly checkpointId: string;
  readonly files: readonly ToolLoopDiffFile[];
}

export interface ToolLoopOptions {
  /** 真实模型调用（宿主 model-host）；工具清单由本循环注入 */
  readonly chat: (request: ModelChatRequest, signal: AbortSignal) => Promise<ModelChatResult>;
  /** 本回合的任务级工具运行时（含市场端口时的 7 件套） */
  readonly runtime: TaskToolRuntime;
  /** 审批网关；缺省时所有需审批调用按拒绝回灌（fail-closed） */
  readonly approvals?: ApprovalGateway;
  readonly maxRounds?: number;
  readonly now?: () => number;
  readonly approvalIdFactory?: () => string;
  /** 每轮结束回调（测试取证用；生产可接事件中心） */
  readonly onRound?: (trace: ToolLoopTrace) => void;
  /** fs.propose_patch 成功后的真实提案回调：登记 + 推送 diff 卡片事件（不落盘） */
  readonly onDiffProposed?: (proposal: ToolLoopDiffProposal) => void;
}

export interface ToolLoopResult {
  readonly result: ModelChatResult;
  readonly rounds: number;
  readonly traces: readonly ToolLoopTrace[];
}

/**
 * createToolLoop 的装配产物。返回类型必须显式声明：`specs`/`now` 是只读视图，
 * 一旦靠推导暴露成可变数组，调用方便可在回合之间改写注入模型的工具清单。
 */
export interface ToolLoop {
  run(input: ModelChatRequest, signal: AbortSignal): Promise<ToolLoopResult>;
  readonly specs: readonly ModelToolSpec[];
  readonly now: () => number;
}

function planForTurn(turnId: string, goal: string): ToolPlanView {
  return {
    planId: `plan_turn_${turnId}`,
    goal: goal.length === 0 ? '工具调用回合' : goal.slice(0, 200),
    steps: [
      {
        stepId: 'step_01',
        title: '模型自主工具调用',
        summary: '按模型输出的 tool_call 顺序执行并回灌结果',
        target: '',
        // 计划风险取最保守值：真实审批强度由各工具描述符决定
        risk: 'R2',
        acceptance: '每条 tool_call 都有对应结构化结果回灌模型',
        gate: 'none',
      },
    ],
  };
}

function userGoalOf(messages: ModelChatRequest['messages']): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message.role !== 'user') continue;
    const text = message.content
      .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
      .trim();
    if (text.length > 0) return text;
  }
  return '';
}

/** 回灌前剥离 afterContent（只在主进程内存里用于用户 apply，不进模型上下文） */
function sanitizeProposeFeed(tool: string, result: ToolResult): ToolResult {
  if (tool !== 'fs.propose_patch' || result.status !== 'ok') return result;
  const output = result.output;
  if (output === null || typeof output !== 'object') return result;
  // 复制后删除：解构出的占位变量会被 no-unused-vars 判为死代码，且删除意图更易核对
  const rest = { ...(output as Record<string, unknown>) };
  // 全文与前后快照都不进模型上下文：回灌只需要路径/哈希/diff/统计
  delete rest['afterContent'];
  delete rest['before'];
  delete rest['after'];
  // 多文件提议：逐条剥离，否则批量提案把 N 份全文塞进上下文
  const files = rest['files'];
  if (Array.isArray(files)) {
    rest['files'] = files.map((item) => {
      if (item === null || typeof item !== 'object') return item;
      const copy = { ...(item as Record<string, unknown>) };
      delete copy['afterContent'];
      delete copy['before'];
      delete copy['after'];
      return copy;
    });
  }
  return { ...result, output: rest };
}

function capFeed(value: unknown): string {
  const serialized = JSON.stringify(value) ?? 'null';
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes <= MAX_TOOL_FEED_BYTES) return serialized;
  return JSON.stringify({
    truncated: true,
    reason: 'max_feed_bytes',
    originalBytes: bytes,
    preview: serialized.slice(0, MAX_TOOL_FEED_BYTES),
  });
}

function deniedFeed(input: {
  readonly call: { id: string; name: string };
  readonly reason: string;
}): string {
  return JSON.stringify({
    callId: input.call.id,
    tool: input.call.name,
    status: 'denied',
    settledBy: 'synthesized',
    error: {
      code: 'ASTER-APPROVAL-REQUIRED',
      message: '用户未批准该工具调用，本次未执行',
      retryable: true,
      details: { reason: input.reason },
    },
  });
}

function errorCodeOf(result: ToolResult): string | null {
  return result.error === undefined ? null : String(result.error.code);
}

export function createToolLoop(options: ToolLoopOptions): ToolLoop {
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const now = options.now ?? Date.now;
  const approvalIdFactory = options.approvalIdFactory ?? (() => `apr_${randomUUID()}`);
  const descriptors = new Map<string, ToolDescriptor>(
    options.runtime.listTools().map((descriptor) => [descriptor.name, descriptor] as const),
  );
  const specs = [...descriptors.values()]
    .map((descriptor) => toModelToolSpec(descriptor))
    .filter((spec): spec is ModelToolSpec => spec !== null);

  /**
   * 执行单条 tool_call：需审批的先问审批，未批准直接回灌结构化拒绝；
   * 批准后由 ToolBus 签发一次性令牌（绑定 callId + argsHash + risk）再执行。
   */
  async function runCall(input: {
    readonly round: number;
    readonly call: {
      readonly id: string;
      readonly name: string;
      readonly arguments: Record<string, unknown>;
    };
    readonly plan: ToolPlanView;
    readonly request: ModelChatRequest;
    readonly signal: AbortSignal;
  }): Promise<{ feed: string; trace: ToolLoopCallTrace }> {
    const descriptor = descriptors.get(input.call.name);
    if (descriptor === undefined) {
      // 模型幻觉出未装配工具：显式失败回灌，不静默忽略
      return {
        feed: JSON.stringify({
          callId: input.call.id,
          tool: input.call.name,
          status: 'error',
          error: {
            code: 'ASTER-INTERNAL',
            message: '该工具未在本回合注册',
            retryable: false,
            details: { reason: 'unknown_tool' },
          },
        }),
        trace: {
          round: input.round,
          callId: input.call.id,
          tool: input.call.name,
          risk: 'unknown',
          requiresApproval: 'unknown',
          approved: false,
          approvalReason: 'unknown_tool',
          status: 'error',
          errorCode: 'ASTER-INTERNAL',
        },
      };
    }

    let approved = descriptor.requiresApproval === 'never';
    let approvalReason: string | null = null;
    if (!approved) {
      if (options.approvals === undefined) {
        approvalReason = 'approval_service_unavailable';
      } else {
        const outcome = await options.approvals.ask({
          approvalId: approvalIdFactory(),
          sessionId: input.request.sessionId ?? '',
          turnId: input.request.turnId ?? '',
          traceId: input.request.traceId,
          callId: input.call.id,
          risk: descriptor.risk as ApprovalRisk,
          // 'policy' 是描述符的业务口径，落到审批服务统一按单次审批处理
          policy: descriptor.requiresApproval === 'policy' ? 'once' : descriptor.requiresApproval,
          scopes: ['once', 'task'] as readonly ApprovalScope[],
          preview: `${descriptor.name} ${JSON.stringify(input.call.arguments).slice(0, 400)}`,
        });
        approved = outcome.decision === 'allowed';
        approvalReason = outcome.reason;
      }
    }

    if (!approved) {
      const reason = approvalReason ?? 'user-denied';
      return {
        feed: deniedFeed({ call: input.call, reason }),
        trace: {
          round: input.round,
          callId: input.call.id,
          tool: descriptor.name,
          risk: descriptor.risk,
          requiresApproval: descriptor.requiresApproval,
          approved: false,
          approvalReason: reason,
          status: 'denied',
          errorCode: 'ASTER-APPROVAL-REQUIRED',
        },
      };
    }

    const result = await options.runtime.call({
      tool: descriptor.name,
      args: input.call.arguments,
      plan: input.plan,
      stepId: 'step_01',
      traceId: input.request.traceId,
      approved: true,
      signal: input.signal,
    });

    // 提议只在循环内登记 + 推送卡片事件；绝不在此落盘（落盘只由用户 applyDiff 触发）
    if (
      descriptor.name === 'fs.propose_patch' &&
      result.status === 'ok' &&
      input.request.sessionId !== undefined &&
      input.request.turnId !== undefined
    ) {
      const output = result.output as Record<string, unknown> | null;
      if (output !== null && typeof output === 'object') {
        const rawFiles = Array.isArray(output['files']) ? output['files'] : null;
        // 单文件旧形态兼容：没有 files[] 时按顶层字段折叠成一份文件提议
        const files: ToolLoopDiffFile[] =
          rawFiles === null
            ? [
                {
                  path: String(output['path'] ?? ''),
                  baselineSha256: String(output['baselineSha256'] ?? ''),
                  afterSha256: String(output['afterSha256'] ?? ''),
                  before: String(output['before'] ?? ''),
                  after: String(output['afterContent'] ?? ''),
                  unified: String(output['diff'] ?? ''),
                  additions: Number(output['added'] ?? 0),
                  deletions: Number(output['removed'] ?? 0),
                },
              ]
            : rawFiles.flatMap((item) => {
                if (item === null || typeof item !== 'object') return [];
                const file = item as Record<string, unknown>;
                return [
                  {
                    path: String(file['path'] ?? ''),
                    baselineSha256: String(file['baselineSha256'] ?? ''),
                    afterSha256: String(file['afterSha256'] ?? ''),
                    before: String(file['before'] ?? ''),
                    after: String(file['after'] ?? ''),
                    unified: String(file['diff'] ?? ''),
                    additions: Number(file['added'] ?? 0),
                    deletions: Number(file['removed'] ?? 0),
                  },
                ];
              });
        options.onDiffProposed?.({
          traceId: input.request.traceId,
          sessionId: input.request.sessionId,
          turnId: input.request.turnId,
          goal: userGoalOf(input.request.messages),
          diffId: String(output['diffId'] ?? ''),
          checkpointId: String(output['checkpointId'] ?? ''),
          files,
        });
      }
    }

    return {
      feed: capFeed(sanitizeProposeFeed(descriptor.name, result)),
      trace: {
        round: input.round,
        callId: input.call.id,
        tool: descriptor.name,
        risk: descriptor.risk,
        requiresApproval: descriptor.requiresApproval,
        approved: true,
        approvalReason,
        status: result.status,
        errorCode: errorCodeOf(result),
        output: result.output,
      },
    };
  }

  async function run(input: ModelChatRequest, signal: AbortSignal): Promise<ToolLoopResult> {
    // 无 tools 或无会话上下文时退化为纯文本回合：不注入工具，避免半截循环
    if (specs.length === 0 || input.sessionId === undefined || input.turnId === undefined) {
      return { result: await options.chat(input, signal), rounds: 0, traces: [] };
    }

    const plan = planForTurn(input.turnId, userGoalOf(input.messages));
    const messages: ModelChatRequest['messages'] = [...input.messages];
    const traces: ToolLoopTrace[] = [];
    let last: ModelChatResult = {
      text: '',
      finishReason: 'stop',
      usage: { promptTokens: 0, completionTokens: 0 },
      modelId: 'unknown',
    };

    for (let round = 1; round <= maxRounds; round += 1) {
      const response = await options.chat({ ...input, messages, tools: [...specs] }, signal);
      last = response;
      const calls = response.toolCalls ?? [];
      const trace: ToolLoopTrace = {
        round,
        request: { messages: [...messages], tools: specs },
        response: {
          text: response.text,
          finishReason: response.finishReason,
          toolCalls: calls.map((call) => ({
            id: call.id,
            name: call.name,
            arguments: call.arguments,
          })),
        },
        calls: [],
      };

      if (calls.length === 0) {
        traces.push(trace);
        options.onRound?.(trace);
        return { result: response, rounds: round, traces };
      }

      // 先回灌 assistant 的 tool_calls，再按顺序追加每条执行结果
      messages.push({
        role: 'assistant',
        content: response.text.length === 0 ? [] : [{ type: 'text', text: response.text }],
        toolCalls: calls.map((call) => ({
          id: call.id,
          name: call.name,
          arguments: call.arguments,
        })),
      });

      const callTraces: ToolLoopCallTrace[] = [];
      for (const call of calls) {
        if (signal.aborted) {
          callTraces.push({
            round,
            callId: call.id,
            tool: call.name,
            risk: 'unknown',
            requiresApproval: 'unknown',
            approved: false,
            approvalReason: 'aborted',
            status: 'not_executed',
            errorCode: 'ASTER-NOT-EXECUTED',
          });
          messages.push({
            role: 'tool',
            content: [{ type: 'text', text: deniedFeed({ call, reason: 'aborted' }) }],
            toolCallId: call.id,
            name: call.name,
          });
          continue;
        }
        const executed = await runCall({
          round,
          call,
          plan,
          request: input,
          signal,
        });
        callTraces.push(executed.trace);
        messages.push({
          role: 'tool',
          content: [{ type: 'text', text: executed.feed }],
          toolCallId: call.id,
          name: call.name,
        });
      }
      trace.calls.push(...callTraces);
      traces.push(trace);
      options.onRound?.(trace);
      if (signal.aborted) break;
    }

    // 轮数耗尽仍有 tool_call：如实返回最后一轮（finishReason 通常是 tool_calls）
    return { result: last, rounds: traces.length, traces };
  }

  return { run, specs, now };
}
