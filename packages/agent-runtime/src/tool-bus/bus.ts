/**
 * Tool Bus（spec/12 §5、spec/13 §9–§10）。
 *
 * 关键约束：
 * 1) 批次内每个调用必须恰好产出一条 ToolResult，按模型调用顺序返回；
 *    未执行/崩溃遗留统一合成 not_executed，杜绝「只有 tool_call 没有结果」。
 * 2) 写路径不可绕过：requiresCheckpoint 的工具缺少有效 checkpointId 直接 denied。
 * 3) 审批失败即拒绝；单个工具失败不污染同批其他调用。
 * 4) 先写事件再执行，执行结果再写事件；UI 只做投影。
 *
 * 作者：Sam（@sam）
 */
import { ERROR_REGISTRY, type ErrorCode } from '@aster/contracts';
import { AgentRuntimeError, toRuntimeError } from '../errors.js';
import type { EventJournal } from '../events/journal.js';
import {
  EMPTY_METRICS,
  type ToolInvocation,
  type ToolResult,
  type ToolStatus,
  type ToolError,
  type TaskRecord,
  type TaskPlan,
} from '../types.js';
import { assertToolCallable } from '../state/task-machine.js';
import { assertApprovedPlan, assertStepInApprovedPlan } from '../state/plan.js';
import type { ApprovalService } from './approval.js';
import { type ToolRegistry } from './descriptor.js';
import {
  DEFAULT_MAX_PARALLEL,
  groupConcurrency,
  planBatch,
  type BatchEntry,
  type ScheduleGroup,
} from './scheduler.js';
import { countsOf, statusForError, toToolError } from './pairing.js';

export interface ToolBusDependencies<TContext> {
  readonly registry: ToolRegistry<TContext>;
  readonly journal: EventJournal;
  readonly contextFor: (call: ToolInvocation) => TContext;
  readonly approvals?: ApprovalService;
  readonly verifyCheckpoint?: (checkpointId: string, taskId: string) => boolean | Promise<boolean>;
  readonly normalizePath?: (raw: string) => string;
  readonly maxParallel?: number;
  readonly now?: () => number;
}

export interface InvokeBatchInput {
  readonly batchId: string;
  readonly task: TaskRecord;
  readonly plan: TaskPlan;
  readonly calls: readonly ToolInvocation[];
  readonly signal?: AbortSignal;
}

export interface BatchOutcome {
  readonly batchId: string;
  readonly results: readonly ToolResult[];
  readonly counts: Readonly<Record<ToolStatus, number>>;
}

/** 超时只收敛为工具结果，不抛到批次外 */
async function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AgentRuntimeError('ASTER-TERM-TIMEOUT', { callId: label })),
      timeoutMs,
    );
    timer.unref?.();
  });
  try {
    return await Promise.race([task, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** 完整性元数据的取值上限：超过这个长度的字符串视为正文，不属于元数据 */
const INTEGRITY_VALUE_MAX_CHARS = 128;
/** 元数据总预算：给 preview 留出足够空间，同时保证字段不会无限膨胀 */
const INTEGRITY_MAX_BYTES = 4096;

/**
 * 从工具负载里抽出「完整性元数据」：全部标量字段（sha256 / 字节数 / 行数 / 行区间 / 偏移 /
 * 截断标记）。这些字段是调用方校验"内容哈希 == 源文件哈希"的唯一依据，
 * 因此裁剪只能删正文，绝不能删元数据——否则超 600KB 的单行文件会得到一个没有哈希的截断结果。
 */
function integrityOf(value: unknown): Record<string, string | number | boolean> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const source: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  // capOutput 的信封把原始元数据放进 integrity 子对象，审计侧需要展平取回
  const nested = source['integrity'];
  if (nested !== null && typeof nested === 'object' && !Array.isArray(nested)) {
    for (const [key, item] of Object.entries(nested as Record<string, unknown>)) {
      if (source[key] === undefined) source[key] = item;
    }
  }
  const picked: Record<string, string | number | boolean> = {};
  let used = 0;
  for (const [key, item] of Object.entries(source)) {
    if (typeof item === 'string') {
      if (item.length === 0 || item.length > INTEGRITY_VALUE_MAX_CHARS) continue;
    } else if (typeof item !== 'number' && typeof item !== 'boolean') {
      continue;
    }
    const cost = key.length + JSON.stringify(item).length + 4;
    if (used + cost > INTEGRITY_MAX_BYTES) continue;
    picked[key] = item;
    used += cost;
  }
  return picked;
}

/**
 * 输出字节上限的唯一执行点：超过 maxOutputBytes 时替换为显式截断标记，绝不静默放行。
 * 关键约束：截断只作用于 preview 负载本身，integrity 必须原样保留且计入预算，
 * 保证最终 output 的序列化字节数不超过 maxOutputBytes（元数据自身有 4KB 上限；
 * 只有预算小到连元数据都装不下的极端配置下才允许溢出——完整性优先于字节闸门）。
 */
function capOutput(
  value: unknown,
  maxOutputBytes: number,
): { readonly output: unknown; readonly bytesOut: number; readonly truncated: boolean } {
  const serialized = JSON.stringify(value) ?? 'null';
  const bytesOut = Buffer.byteLength(serialized, 'utf8');
  if (bytesOut <= maxOutputBytes) {
    return { output: value, bytesOut, truncated: false };
  }
  const integrity = integrityOf(value);
  const envelopeOf = (preview: string): string =>
    JSON.stringify({
      truncated: true,
      reason: 'max_output_bytes',
      originalBytes: bytesOut,
      preview,
      integrity,
    }) ?? '';
  // 预留信封开销；预算被元数据吃满时宁可不出 preview，也不出没有哈希的截断结果
  let budget = Math.max(0, maxOutputBytes - Buffer.byteLength(envelopeOf(''), 'utf8'));
  let preview = serialized.slice(0, budget);
  let envelope = envelopeOf(preview);
  // 引号转义与多字节字符会让序列化长度大于原文长度，按超出量退让直到落进预算
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const overflow = Buffer.byteLength(envelope, 'utf8') - maxOutputBytes;
    if (overflow <= 0 || budget === 0) break;
    budget = Math.max(0, budget - overflow);
    preview = serialized.slice(0, budget);
    envelope = envelopeOf(preview);
  }
  return {
    output: {
      truncated: true,
      reason: 'max_output_bytes',
      originalBytes: bytesOut,
      preview,
      integrity,
    },
    bytesOut: maxOutputBytes,
    truncated: true,
  };
}

class ConcurrencyLimiter {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waiting.shift();
      if (next !== undefined) {
        next();
      }
    }
  }
}

export class ToolBus<TContext> {
  private readonly deps: ToolBusDependencies<TContext>;
  private readonly now: () => number;

  constructor(deps: ToolBusDependencies<TContext>) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
  }

  async invokeBatch(input: InvokeBatchInput): Promise<BatchOutcome> {
    if (input.calls.length === 0) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'empty_batch',
        batchId: input.batchId,
      });
    }
    assertToolCallable(input.task);
    assertApprovedPlan(input.plan, input.task.approvedPlanId);

    const callIds = new Set(input.calls.map((call) => call.callId));
    if (callIds.size !== input.calls.length) {
      throw new AgentRuntimeError('ASTER-INTERNAL', {
        reason: 'duplicate_call_id',
        batchId: input.batchId,
      });
    }

    this.deps.journal.append({
      taskId: input.task.taskId,
      type: 'tool.batch_started',
      payload: { batchId: input.batchId, callCount: input.calls.length },
    });

    const settled = new Map<string, ToolResult>();
    const prepared: BatchEntry[] = [];

    // 先做同步校验：不合格的调用立即产出一条 denied/error 结果，但仍占位
    input.calls.forEach((call, index) => {
      const base = { call, index, indexInBatch: call.indexInBatch ?? index };
      if (call.taskId !== input.task.taskId) {
        settled.set(
          call.callId,
          this.synthetic(base, 'denied', 'ASTER-PLAN-STEP-NOT-FOUND', 'task_mismatch'),
        );
        return;
      }
      if (call.batchId !== undefined && call.batchId !== input.batchId) {
        settled.set(
          call.callId,
          this.synthetic(base, 'error', 'ASTER-INTERNAL', 'batch_id_mismatch'),
        );
        return;
      }
      try {
        assertStepInApprovedPlan(input.plan, call.stepId);
      } catch (error) {
        settled.set(call.callId, this.fromError(call, base.indexInBatch, error, 0));
        return;
      }
      const executor = this.deps.registry.get(call.tool);
      if (executor === undefined) {
        settled.set(call.callId, this.synthetic(base, 'error', 'ASTER-INTERNAL', 'unknown_tool'));
        return;
      }
      prepared.push({ call, descriptor: executor.descriptor });
    });

    const groups = planBatch(
      prepared,
      this.deps.normalizePath === undefined ? {} : { normalizePath: this.deps.normalizePath },
    );
    for (const group of groups) {
      await this.runGroup(group, input, settled);
    }

    // 兜底：任何在崩溃/中断中丢失结果的调用都合成 not_executed（不是成功）
    const results: ToolResult[] = [];
    input.calls.forEach((call, index) => {
      const existing = settled.get(call.callId);
      if (existing === undefined) {
        const synthesized = this.synthetic(
          { call, index, indexInBatch: call.indexInBatch ?? index },
          'not_executed',
          'ASTER-NOT-EXECUTED',
          'missing_result',
        );
        settled.set(call.callId, synthesized);
        results.push(synthesized);
        return;
      }
      results.push(existing);
    });
    const ordered = results.sort(
      (left, right) => (left.indexInBatch ?? 0) - (right.indexInBatch ?? 0),
    );
    if (ordered.length !== input.calls.length) {
      throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'result_pairing_mismatch' });
    }

    this.deps.journal.append({
      taskId: input.task.taskId,
      type: 'tool.batch_settled',
      payload: { batchId: input.batchId, callCount: input.calls.length, ...countsOf(ordered) },
    });
    return { batchId: input.batchId, results: ordered, counts: countsOf(ordered) };
  }

  private async runGroup(
    group: ScheduleGroup,
    input: InvokeBatchInput,
    settled: Map<string, ToolResult>,
  ): Promise<void> {
    const chains = new Map<string, Promise<void>>();
    const limiter = new ConcurrencyLimiter(
      group.mode === 'exclusive'
        ? 1
        : groupConcurrency(group, this.deps.maxParallel ?? DEFAULT_MAX_PARALLEL),
    );
    const tasks: Promise<void>[] = [];
    for (const entry of group.calls) {
      const previous = entry.barrierKey === null ? undefined : chains.get(entry.barrierKey);
      const run = (): Promise<void> =>
        limiter.run(async () => {
          const result = await this.runCall(entry, input.signal);
          settled.set(entry.call.callId, result);
        });
      const task = previous === undefined ? run() : previous.then(run, run);
      if (entry.barrierKey === null) {
        tasks.push(task);
      } else {
        chains.set(entry.barrierKey, task);
      }
    }
    await Promise.all([...tasks, ...chains.values()]);
  }

  private async runCall(entry: BatchEntry, signal: AbortSignal | undefined): Promise<ToolResult> {
    const startedAt = this.now();
    const { call } = entry;
    if (signal?.aborted === true) {
      return this.synthetic(
        { call, index: 0, indexInBatch: call.indexInBatch ?? 0 },
        'not_executed',
        'ASTER-NOT-EXECUTED',
        'aborted_before_start',
        0,
      );
    }
    const executor = this.deps.registry.get(call.tool);
    if (executor === undefined) {
      return this.synthetic(
        { call, index: 0, indexInBatch: call.indexInBatch ?? 0 },
        'error',
        'ASTER-INTERNAL',
        'unknown_tool',
      );
    }
    this.deps.journal.append({
      taskId: call.taskId,
      type: 'tool.started',
      payload: {
        batchId: call.batchId ?? '',
        callId: call.callId,
        tool: call.tool,
        stepId: call.stepId,
      },
    });

    // 审批：策略型与强制型都必须有与本次调用绑定的令牌
    if (executor.descriptor.requiresApproval !== 'never') {
      this.deps.journal.append({
        taskId: call.taskId,
        type: 'tool.approval_required',
        payload: { callId: call.callId, tool: call.tool, risk: executor.descriptor.risk },
        visibility: 'ui',
      });
      if (this.deps.approvals === undefined) {
        return this.deny(
          call,
          'ASTER-APPROVAL-REQUIRED',
          startedAt,
          'approval_service_unavailable',
        );
      }
      try {
        this.deps.approvals.verify(call.approvalToken, {
          taskId: call.taskId,
          callId: call.callId,
          tool: call.tool,
          argsHash: call.argsHash,
          risk: executor.descriptor.risk,
        });
      } catch (error) {
        return this.fromError(call, call.indexInBatch ?? 0, error, startedAt);
      }
    }

    // 写路径闸门：没有有效 checkpoint 一律拒绝，工具内部没有绕过入口
    if (executor.descriptor.requiresCheckpoint) {
      const checkpointId = call.args['checkpointId'];
      if (typeof checkpointId !== 'string' || checkpointId.length === 0) {
        return this.deny(call, 'ASTER-CKPT-NOT-FOUND', startedAt, 'checkpoint_required');
      }
      if (this.deps.verifyCheckpoint !== undefined) {
        // 必须 await：真实 store.verify 是 async，漏 await 会把 Promise 当真值放行
        let verified: boolean;
        try {
          verified = (await this.deps.verifyCheckpoint(checkpointId, call.taskId)) === true;
        } catch (error) {
          // 校验回调异常只让本次调用失败，不能把整批 invokeBatch 打挂
          return this.fromError(call, call.indexInBatch ?? 0, error, startedAt);
        }
        if (!verified) {
          return this.deny(call, 'ASTER-CKPT-NOT-FOUND', startedAt, 'checkpoint_not_found');
        }
      }
    }

    try {
      const execution = await withTimeout(
        executor.execute(this.deps.contextFor(call), call.args, call),
        Math.min(executor.descriptor.timeoutMs, call.deadlineMs),
        call.callId,
      );
      const durationMs = this.now() - startedAt;
      const capped = capOutput(execution.result, executor.descriptor.maxOutputBytes);
      const result: ToolResult = {
        callId: call.callId,
        status: 'ok',
        settledBy: 'executed',
        ...(call.batchId === undefined ? {} : { batchId: call.batchId }),
        ...(call.indexInBatch === undefined ? {} : { indexInBatch: call.indexInBatch }),
        output: capped.output,
        ...(capped.truncated ? { truncated: true } : {}),
        ...(execution.artifacts === undefined ? {} : { artifacts: execution.artifacts }),
        ...(execution.diffRef === undefined ? {} : { diffRef: execution.diffRef }),
        metrics: { ...EMPTY_METRICS, durationMs, bytesOut: capped.bytesOut },
      };
      this.record(call, result);
      return result;
    } catch (error) {
      return this.fromError(call, call.indexInBatch ?? 0, error, startedAt);
    }
  }

  private record(call: ToolInvocation, result: ToolResult): void {
    // 审计里必须能自证完整性：把结果负载的标量元数据（全文 sha256/字节数/行区间/截断标记）
    // 一并写入 tool.result 事件，导出件即可直接对账"内容哈希 == 源文件哈希"；
    // 正文本身绝不进审计（只取标量、单字段上限 128 字符）。
    const integrity = result.status === 'ok' ? integrityOf(result.output) : {};
    this.deps.journal.append({
      taskId: call.taskId,
      type: 'tool.result',
      payload: {
        ...integrity,
        callId: call.callId,
        tool: call.tool,
        status: result.status,
        durationMs: result.metrics.durationMs,
        ...(result.truncated === true ? { truncated: true } : {}),
        ...(result.error === undefined ? {} : { code: result.error.code }),
      },
    });
  }

  private deny(
    call: ToolInvocation,
    code: AgentRuntimeError['code'],
    startedAt: number,
    reason: string,
  ): ToolResult {
    const result = this.synthetic(
      { call, index: 0, indexInBatch: call.indexInBatch ?? 0 },
      'denied',
      code,
      reason,
      this.now() - startedAt,
    );
    this.deps.journal.append({
      taskId: call.taskId,
      type: 'tool.denied',
      payload: { callId: call.callId, tool: call.tool, code, reason },
    });
    this.record(call, result);
    return result;
  }

  private fromError(
    call: ToolInvocation,
    indexInBatch: number,
    error: unknown,
    startedAt: number,
  ): ToolResult {
    const runtimeError = toRuntimeError(error);
    const result: ToolResult = {
      callId: call.callId,
      status: statusForError(runtimeError.code),
      settledBy: 'executed',
      ...(call.batchId === undefined ? {} : { batchId: call.batchId }),
      indexInBatch,
      error: toToolError(runtimeError),
      metrics: { ...EMPTY_METRICS, durationMs: Math.max(0, this.now() - startedAt) },
    };
    this.record(call, result);
    return result;
  }

  private synthetic(
    entry: { call: ToolInvocation; index?: number; indexInBatch: number },
    status: ToolStatus,
    code: ErrorCode,
    reason: string,
    durationMs = 0,
  ): ToolResult {
    const error: ToolError = {
      code,
      message: reason,
      // 可重试性取自契约注册表，不允许在此处硬编码
      retryable: ERROR_REGISTRY[code].retryable,
      details: { reason },
    };
    return {
      callId: entry.call.callId,
      status,
      settledBy: 'synthesized',
      ...(entry.call.batchId === undefined ? {} : { batchId: entry.call.batchId }),
      indexInBatch: entry.indexInBatch,
      error,
      metrics: { ...EMPTY_METRICS, durationMs },
    };
  }
}
