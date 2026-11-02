/**
 * 工具结果配对与状态收敛（spec/12 §5.4）。
 * 该模块是纯函数，崩溃恢复流程可以脱离总线直接复用。
 *
 * 作者：Sam（@sam）
 */
import { ERROR_REGISTRY } from '@aster/contracts';
import { AgentRuntimeError, toRuntimeError } from '../errors.js';
import {
  EMPTY_METRICS,
  type ToolError,
  type ToolInvocation,
  type ToolResult,
  type ToolStatus,
} from '../types.js';

const STATUS_PREFIXES: readonly [string, ToolStatus][] = [
  ['ASTER-NOT-EXECUTED', 'not_executed'],
  ['ASTER-CANCELLED', 'cancelled'],
  ['ASTER-USER-CANCELLED', 'cancelled'],
  ['ASTER-TERM-TIMEOUT', 'timeout'],
  ['ASTER-TIMEOUT', 'timeout'],
  ['ASTER-APPROVAL-', 'denied'],
  ['ASTER-POLICY-DENIED', 'denied'],
  ['ASTER-CKPT-', 'denied'],
  ['ASTER-FS-OUTSIDE-WORKSPACE', 'denied'],
  ['ASTER-TERM-BLOCKED', 'denied'],
  ['ASTER-TERM-ENV-NOT-ALLOWED', 'denied'],
  ['ASTER-PLAN-STEP-NOT-FOUND', 'denied'],
];

export function statusForError(code: string): ToolStatus {
  const match = STATUS_PREFIXES.find(([prefix]) => code.startsWith(prefix));
  return match === undefined ? 'error' : match[1];
}

export function toToolError(error: unknown): ToolError {
  const runtimeError = toRuntimeError(error);
  return {
    code: runtimeError.code,
    message: runtimeError.message,
    retryable: runtimeError.retryable,
    details: runtimeError.details,
  };
}

export function countsOf(results: readonly ToolResult[]): Readonly<Record<ToolStatus, number>> {
  const counts: Record<ToolStatus, number> = {
    ok: 0,
    error: 0,
    denied: 0,
    timeout: 0,
    cancelled: 0,
    not_executed: 0,
    unknown_outcome: 0,
  };
  for (const result of results) {
    counts[result.status] += 1;
  }
  return counts;
}

/** 崩溃/中断后补齐缺失结果：保持模型调用顺序，绝不把缺失当成功 */
export function completePairing(
  calls: readonly ToolInvocation[],
  results: readonly ToolResult[],
): readonly ToolResult[] {
  const byId = new Map(results.map((result) => [result.callId, result]));
  return calls.map((call, index) => {
    const existing = byId.get(call.callId);
    if (existing !== undefined) {
      return existing;
    }
    return {
      callId: call.callId,
      status: 'not_executed',
      settledBy: 'synthesized',
      ...(call.batchId === undefined ? {} : { batchId: call.batchId }),
      indexInBatch: call.indexInBatch ?? index,
      error: {
        code: 'ASTER-NOT-EXECUTED',
        message: 'missing_result',
        retryable: ERROR_REGISTRY['ASTER-NOT-EXECUTED'].retryable,
      },
      metrics: EMPTY_METRICS,
    };
  });
}

/** 配对闭合断言：多一条、少一条、executed-but-not_executed 都属于违约 */
export function assertPaired(
  calls: readonly ToolInvocation[],
  results: readonly ToolResult[],
): void {
  const expected = new Set(calls.map((call) => call.callId));
  const actual = new Set(results.map((result) => result.callId));
  if (expected.size !== actual.size || [...expected].some((id) => !actual.has(id))) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'pairing_closure_violated' });
  }
  if (
    results.some((result) => result.settledBy === 'executed' && result.status === 'not_executed')
  ) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'executed_but_not_executed' });
  }
}
