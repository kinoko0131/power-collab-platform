/**
 * M3 第二轮复验 · BI-1 自建反例：HTTP 状态闭区间映射。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { classifyHttpStatus } from '@aster/model-provider';

const body = { error: { message: 'upstream failed' } };

describe('classifyHttpStatus 5xx 全段', () => {
  for (const status of [500, 505, 520, 522, 524, 599]) {
    it(`${status} → server 可重试`, () => {
      const e = classifyHttpStatus(status, body);
      expect(e.errorClass).toBe('server');
      expect(e.code).toBe('ASTER-MODEL-SERVER');
      expect(e.retryableHint).toBe(true);
      expect(e.httpStatus).toBe(status);
    });
  }
});

describe('429 与 Retry-After', () => {
  it('429 保持 rate_limit，Retry-After: 2 → 2000ms', () => {
    const e = classifyHttpStatus(429, body, undefined, { 'retry-after': '2' });
    expect(e.errorClass).toBe('rate_limit');
    expect(e.code).toBe('ASTER-MODEL-RATE-LIMIT');
    expect(e.retryableHint).toBe(true);
    expect(e.retryAfterMs).toBe(2000);
  });
});

describe('4xx 不可重试与 408', () => {
  for (const status of [404, 410, 418, 451]) {
    it(`${status} 不可重试`, () => {
      const e = classifyHttpStatus(status, body);
      expect(e.retryableHint).toBe(false);
      expect(e.errorClass).toBe('bad_request');
    });
  }
  it('408 → timeout 可重试', () => {
    const e = classifyHttpStatus(408, body);
    expect(e.errorClass).toBe('timeout');
    expect(e.retryableHint).toBe(true);
  });
});
