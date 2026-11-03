/**
 * 验收方自建：错误码 80 项完整性 / 重复 / retryable 语义（PR #8 r2）。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_REGISTRY, DEPRECATED_ERROR_CODES } from '@aster/contracts';

describe('错误码面（自算）', () => {
  it('80 项、无重复', () => {
    expect(ERROR_CODES.length).toBe(80);
    expect(new Set(ERROR_CODES).size).toBe(80);
  });

  it('注册表与 ERROR_CODES 1:1', () => {
    const registryKeys = Object.keys(ERROR_REGISTRY).sort();
    expect(registryKeys).toEqual([...ERROR_CODES].sort());
  });

  it('retryable 语义与 spec/14 §7.5 + spec/13 §1.4 一致', () => {
    expect(ERROR_REGISTRY['ASTER-MODEL-CONTEXT'].retryable).toBe(false);
    expect(ERROR_REGISTRY['ASTER-MODEL-UNKNOWN'].retryable).toBe(false);
    expect(ERROR_REGISTRY['ASTER-FS-CHANGED'].retryable).toBe(false);
    expect(ERROR_REGISTRY['ASTER-APPROVAL-EXPIRED'].retryable).toBe(false);
    for (const code of ERROR_CODES.filter((c) => c.startsWith('ASTER-DEP-'))) {
      expect(ERROR_REGISTRY[code].retryable, code).toBe(false);
    }
  });

  it('ASTER-DEP-* 恰为 spec/30 §2.4 的 5 项', () => {
    expect(ERROR_CODES.filter((c) => c.startsWith('ASTER-DEP-'))).toEqual([
      'ASTER-DEP-CREDENTIAL-MISSING',
      'ASTER-DEP-CONTRACT-MISMATCH',
      'ASTER-DEP-MODE-ILLEGAL',
      'ASTER-DEP-PROFILE-NOT-FOUND',
      'ASTER-DEP-ZEROCHANGE-VIOLATION',
    ]);
  });

  it('弃用码唯一映射且保留到 M4', () => {
    expect(DEPRECATED_ERROR_CODES).toEqual({
      'ASTER-FS-NOT-DIRECTORY': 'ASTER-FS-NOT-A-DIRECTORY',
    });
    // 旧码仍在册，说明尚未移除（M4 才允许删）
    expect(ERROR_CODES).toContain('ASTER-FS-NOT-DIRECTORY');
    expect(ERROR_CODES).toContain('ASTER-FS-NOT-A-DIRECTORY');
  });
});
