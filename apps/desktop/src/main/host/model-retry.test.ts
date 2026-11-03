/**
 * 运行时重试策略边界（spec/14 §7.6）。
 *
 * 网关不重试，本用例只验证纯决策函数：次数上限、错误分类、半截输出、Retry-After 上限与退避值。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  decideRetry,
  MAX_ATTEMPTS,
  MAX_RETRY_AFTER_MS,
  type RetryDecision,
} from './model-retry.js';

const base = { retryableHint: true, partial: false } as const;

/** 只取可重试分支的退避值；不可重试直接判失败，避免测试掩盖决策类型收窄 */
function delayOf(decision: RetryDecision): number {
  if (!decision.retry) throw new Error(`预期可重试，实际 ${decision.reason}`);
  return decision.delayMs;
}

describe('decideRetry：次数与退避', () => {
  it('前两次失败可重试，第 3 次失败必须停止（总尝试 ≤3）', () => {
    expect(decideRetry({ ...base, errorClass: 'network', attempt: 1, random: () => 0.5 })).toEqual({
      retry: true,
      nextAttempt: 2,
      delayMs: 1_000,
    });
    expect(decideRetry({ ...base, errorClass: 'network', attempt: 2, random: () => 0.5 })).toEqual({
      retry: true,
      nextAttempt: 3,
      delayMs: 4_000,
    });
    expect(decideRetry({ ...base, errorClass: 'network', attempt: MAX_ATTEMPTS })).toEqual({
      retry: false,
      reason: 'attempts_exhausted',
    });
  });

  it('退避带 ±20% 抖动且不越界', () => {
    expect(
      delayOf(decideRetry({ ...base, errorClass: 'server', attempt: 1, random: () => 0 })),
    ).toBe(800);
    expect(
      delayOf(decideRetry({ ...base, errorClass: 'server', attempt: 2, random: () => 1 })),
    ).toBe(4_800);
  });

  it('429 优先服从 Retry-After，且不得低于 1s', () => {
    expect(
      decideRetry({
        ...base,
        errorClass: 'rate_limit',
        attempt: 1,
        retryAfterMs: 2_000,
        random: () => 0.5,
      }),
    ).toEqual({ retry: true, nextAttempt: 2, delayMs: 2_000 });
    expect(
      delayOf(
        decideRetry({
          ...base,
          errorClass: 'rate_limit',
          attempt: 1,
          retryAfterMs: 100,
          random: () => 0.5,
        }),
      ),
    ).toBe(1_000);
  });

  it('Retry-After 超过 30s 不再等待，交由运行时换端点', () => {
    expect(
      decideRetry({
        ...base,
        errorClass: 'rate_limit',
        attempt: 1,
        retryAfterMs: MAX_RETRY_AFTER_MS + 1,
      }),
    ).toEqual({ retry: false, reason: 'retry_after_too_long' });
  });
});

describe('decideRetry：不可重试的边界', () => {
  it('已有半截输出禁止重试（避免重复输出）', () => {
    expect(decideRetry({ ...base, errorClass: 'server', partial: true, attempt: 1 })).toEqual({
      retry: false,
      reason: 'partial_output',
    });
  });

  it('非可重试分类与 retryableHint=false 一律不重试', () => {
    expect(decideRetry({ ...base, errorClass: 'auth', attempt: 1 })).toEqual({
      retry: false,
      reason: 'not_retryable',
    });
    expect(
      decideRetry({
        ...base,
        retryableHint: false,
        errorClass: 'network',
        attempt: 1,
      }),
    ).toEqual({ retry: false, reason: 'not_retryable' });
  });

  it('用户取消不重试', () => {
    expect(decideRetry({ ...base, errorClass: 'cancelled', attempt: 1 })).toEqual({
      retry: false,
      reason: 'signal_cancelled',
    });
  });
});
