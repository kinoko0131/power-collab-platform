/**
 * 契约对齐用例（spec/14 §7.5、spec/30 §2.4）。
 *
 * 错误码闭集与「可重试性」的唯一来源是 `@aster/contracts` 的 `ERROR_REGISTRY`；
 * 本用例把 M3 侧的本地分类表与实现实际抛出的码逐项对账，防止出现第二份码表
 * 或「契约说不可重试、实现仍重试」的漂移。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_REGISTRY, ErrorCodeSchema } from '@aster/contracts';
import { MODEL_ERRORS, classifyHttpStatus, classifyThrown } from '../src/index.js';

/** M3 各运行面（model-provider / 主进程网关 / 身份服务）实际会抛出的码 */
const M3_EMITTED_CODES = [
  'ASTER-MODEL-BAD-REQUEST',
  'ASTER-MODEL-AUTH',
  'ASTER-MODEL-QUOTA',
  'ASTER-MODEL-RATE-LIMIT',
  'ASTER-MODEL-CONTEXT',
  'ASTER-MODEL-SERVER',
  'ASTER-MODEL-NETWORK',
  'ASTER-MODEL-TIMEOUT',
  'ASTER-MODEL-STREAM-STALLED',
  'ASTER-MODEL-CONTENT-FILTER',
  'ASTER-MODEL-CANCELLED',
  'ASTER-MODEL-TOOL-ARGS-INVALID',
  'ASTER-MODEL-STREAM-MALFORMED',
  'ASTER-MODEL-UNKNOWN',
  'ASTER-MODEL-EGRESS-DENIED',
  'ASTER-MODEL-ENDPOINT-UNKNOWN',
  'ASTER-MODEL-CASSETTE-MISS',
  'ASTER-DEP-CREDENTIAL-MISSING',
  'ASTER-DEP-PROFILE-NOT-FOUND',
] as const;

describe('M3 错误码与 contracts 注册表对齐', () => {
  it('契约闭集为 80 码，5 个 ASTER-DEP-* 全部登记', () => {
    expect(ERROR_CODES).toHaveLength(80);
    const depCodes = ERROR_CODES.filter((code) => code.startsWith('ASTER-DEP-'));
    expect(depCodes).toHaveLength(5);
    expect(depCodes).toEqual(
      expect.arrayContaining([
        'ASTER-DEP-CREDENTIAL-MISSING',
        'ASTER-DEP-CONTRACT-MISMATCH',
        'ASTER-DEP-MODE-ILLEGAL',
        'ASTER-DEP-PROFILE-NOT-FOUND',
        'ASTER-DEP-ZEROCHANGE-VIOLATION',
      ]),
    );
  });

  it('本地分类表的每个码都在契约闭集内，且 retryableHint 与注册表逐项一致', () => {
    const drifted: string[] = [];
    for (const [code, local] of Object.entries(MODEL_ERRORS)) {
      const parsed = ErrorCodeSchema.safeParse(code);
      expect(parsed.success, `未登记的错误码：${code}`).toBe(true);
      const expected = ERROR_REGISTRY[code as keyof typeof ERROR_REGISTRY].retryable;
      if (local.retryableHint !== expected) {
        drifted.push(`${code}：实现 ${local.retryableHint}，契约 ${expected}`);
      }
    }
    expect(drifted, '重试性漂移清单').toEqual([]);
  });

  it('M3 实际抛出的码全部可在契约注册表中查到', () => {
    for (const code of M3_EMITTED_CODES) {
      expect(ERROR_CODES, `契约缺少 M3 抛出的码：${code}`).toContain(code);
      expect(ERROR_REGISTRY[code]).toBeDefined();
    }
  });

  it('四项修正码：契约与 M3 实现均判不可重试', () => {
    // 契约侧
    for (const code of [
      'ASTER-MODEL-CONTEXT',
      'ASTER-MODEL-UNKNOWN',
      'ASTER-FS-CHANGED',
      'ASTER-APPROVAL-EXPIRED',
    ] as const) {
      expect(ERROR_REGISTRY[code].retryable, `${code} 契约应判不可重试`).toBe(false);
    }
    // 实现侧：上下文超限与未知错误都不得被建议重试
    const overflow = classifyHttpStatus(422, {
      error: { message: 'maximum context length exceeded' },
    });
    expect(overflow.code).toBe('ASTER-MODEL-CONTEXT');
    expect(overflow.retryableHint).toBe(false);
    const unknown = classifyThrown(new Error('boom'));
    expect(unknown.code).toBe('ASTER-MODEL-UNKNOWN');
    expect(unknown.retryableHint).toBe(false);
  });
});
