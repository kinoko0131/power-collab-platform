/**
 * 模型回合的运行时重试策略（spec/14 §7.6）。
 *
 * 网关本身不重试（§11「网关不重试，重试上移运行时」），本文件只做**纯决策**：
 * 输入归一化错误 + 已完成尝试次数，输出是否可重试、下一次 attempt 与退避毫秒。
 * 决策不依赖网络、时钟或环境变量，便于逐条验证边界。
 *
 * 作者：Sam（@sam）
 */
import type { ErrorClass } from '@aster/model-provider';

/** 最多 2 次重试（总尝试 ≤3），与 §7.6 一致 */
export const MAX_ATTEMPTS = 3;

/** 仅这些 errorClass 允许自动重试；其余（auth/quota/bad_request/...）一律不重试 */
const RETRYABLE_CLASSES: readonly ErrorClass[] = ['network', 'timeout', 'rate_limit', 'server'];

/** 默认退避：第 1→2 次 1s，第 2→3 次 4s（§7.6） */
const BASE_BACKOFF_MS = [1_000, 4_000] as const;
/** ±20% 抖动 */
const JITTER_RATIO = 0.2;
/** Retry-After 超过 30s 不再等待重试，交由运行时换端点（§7.5） */
export const MAX_RETRY_AFTER_MS = 30_000;

export interface RetryDecisionInput {
  readonly errorClass: ErrorClass;
  readonly retryableHint: boolean;
  /** 已收到任何文本增量：禁止重试，避免重复输出（§7.6 第 1 条） */
  readonly partial: boolean;
  /** 已完成尝试次数（1 表示第一次刚失败） */
  readonly attempt: number;
  readonly retryAfterMs?: number;
  /** 抖动来源；测试注入固定值，生产默认 Math.random */
  readonly random?: () => number;
}

export type RetryDecision =
  | { readonly retry: true; readonly nextAttempt: number; readonly delayMs: number }
  | { readonly retry: false; readonly reason: RetryDecisionReason };

export type RetryDecisionReason =
  | 'attempts_exhausted'
  | 'partial_output'
  | 'not_retryable'
  | 'retry_after_too_long'
  | 'signal_cancelled';

/**
 * 判定是否允许重试。
 * 保守原则：`retryableHint` 与错误分类冲突时取更保守的一侧（不重试）。
 */
export function decideRetry(input: RetryDecisionInput): RetryDecision {
  if (input.errorClass === 'cancelled') return { retry: false, reason: 'signal_cancelled' };
  if (input.partial) return { retry: false, reason: 'partial_output' };
  if (!input.retryableHint || !RETRYABLE_CLASSES.includes(input.errorClass)) {
    return { retry: false, reason: 'not_retryable' };
  }
  if (input.attempt >= MAX_ATTEMPTS) return { retry: false, reason: 'attempts_exhausted' };

  if (input.errorClass === 'rate_limit') {
    const retryAfter = input.retryAfterMs;
    if (retryAfter !== undefined && retryAfter > MAX_RETRY_AFTER_MS) {
      return { retry: false, reason: 'retry_after_too_long' };
    }
    // 429 优先服从上游 Retry-After，且不得低于 1s（§7.5）
    const base = Math.max(retryAfter ?? 0, BASE_BACKOFF_MS[0]);
    return {
      retry: true,
      nextAttempt: input.attempt + 1,
      delayMs: withJitter(base, input.random ?? Math.random),
    };
  }

  const base = BASE_BACKOFF_MS[input.attempt - 1] ?? BASE_BACKOFF_MS[1];
  return {
    retry: true,
    nextAttempt: input.attempt + 1,
    delayMs: withJitter(base, input.random ?? Math.random),
  };
}

/** ±20% 抖动；random 必须是 [0,1) */
function withJitter(baseMs: number, random: () => number): number {
  const factor = 1 - JITTER_RATIO + JITTER_RATIO * 2 * random();
  return Math.round(baseMs * factor);
}
