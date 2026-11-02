/**
 * 契约对齐用例（spec/14 §4.4、§7.5，spec/30 §2.4，ADR-026）。
 *
 * 错误码闭集与「可重试性」的规范来源是 `@aster/contracts` 的 `ERROR_REGISTRY`。
 * 本用例对 M3 侧做**双向对账**：
 * - 正向：`MODEL_ERRORS` 的每个键都在契约闭集内，且 `retryableHint` 与
 *   `ERROR_REGISTRY[code].retryable` 逐项相等；
 * - 反向：`MODEL_ERRORS` 的键集合必须覆盖 M3 源码实际抛出的 model 域码集合
 *   （`M3_MODELLED_CODES`，由源码 grep 导出后固化在下方常量中）。
 * 因此删掉任一被登记码、或改动任一 `retryableHint` 都会让本用例失败，
 * 不会退化成 `lookup()` 的 unknown 兜底。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_REGISTRY, ErrorCodeSchema } from '@aster/contracts';
import {
  MODEL_ERRORS,
  classifyHttpStatus,
  classifyThrown,
  createGatewayError,
} from '../src/index.js';

/**
 * 由 M3 源码实际抛出的 model 域码（从源码清单导出，改动源码需同步此常量）：
 * `grep -rho "ASTER-MODEL-[A-Z-]*" packages/model-provider/src apps/desktop/src/main/services`
 */
const M3_MODELLED_CODES = [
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
] as const;

/** `services/identity` 侧的依赖码：不经 model-provider 分类表，只要求契约登记 */
const M3_DEP_CODES = ['ASTER-DEP-PROFILE-NOT-FOUND'] as const;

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

  it('本地分类表每个码都在契约闭集内，且 retryableHint 与注册表逐项一致', () => {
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

  it('双向对账：本地分类表键集合与 M3 实际抛出的码集合完全相等', () => {
    const registered = Object.keys(MODEL_ERRORS).sort();
    const emitted = [...M3_MODELLED_CODES].sort();
    // 反向断言：M3 抛出的码必须全部在表内（删码 → 此处失败，不会落到 lookup 兜底）
    for (const code of M3_MODELLED_CODES) {
      expect(MODEL_ERRORS, `本地分类表漏登记 M3 实际抛出的码：${code}`).toHaveProperty(code);
    }
    // 正向断言：表内不得有 M3 不抛的僵尸码，避免「登记了却永不生效」
    expect(registered, '本地分类表键集合').toEqual(emitted);
  });

  it('M3 实际抛出的码全部可在契约注册表中查到', () => {
    for (const code of [...M3_MODELLED_CODES, ...M3_DEP_CODES]) {
      expect(ERROR_CODES, `契约缺少 M3 抛出的码：${code}`).toContain(code);
      expect(ERROR_REGISTRY[code]).toBeDefined();
    }
  });

  it('STREAM-MALFORMED 一律不可重试（partial 与否一致），retry 仅用户显式触发', () => {
    const code = 'ASTER-MODEL-STREAM-MALFORMED';
    // 契约：retryable=false，但保留 recoverActions.retry 供用户显式重试
    expect(ERROR_REGISTRY[code].retryable, '契约应判不可重试').toBe(false);
    expect(ERROR_REGISTRY[code].recoverActions).toContain('retry');
    // 实现：partial=true/false 两条路径都不得给出重试建议
    const fresh = createGatewayError({ code, message: '上游未返回可解析的流式响应体' });
    const partial = createGatewayError({
      code,
      message: '上游流式响应结构损坏',
      partial: true,
      receivedDeltas: 3,
    });
    expect(fresh.retryableHint).toBe(false);
    expect(partial.retryableHint).toBe(false);
    expect(partial.partial).toBe(true);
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
