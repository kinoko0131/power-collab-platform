/**
 * 错误码契约对齐回归（契约 PR #8：76 → 80 码，修正 4 项 retryable）。
 *
 * 关键约束：M2 不保留第二份错误定义，message / retryable 必须与
 * `packages/contracts` 的 ERROR_REGISTRY 完全一致。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { ERROR_REGISTRY } from '@aster/contracts';
import { AgentRuntimeError, RUNTIME_ERROR_CODES } from './errors.js';

describe('错误码契约对齐', () => {
  it('M2 产出的 40 个码全部已登记，且 message/retryable 与契约逐项一致', () => {
    for (const code of RUNTIME_ERROR_CODES) {
      const definition = ERROR_REGISTRY[code];
      expect(definition, `${code} 未在契约注册表登记`).toBeDefined();
      const error = new AgentRuntimeError(code);
      expect(error.message, `${code} message 漂移`).toBe(definition.message);
      expect(error.retryable, `${code} retryable 漂移`).toBe(definition.retryable);
    }
  });

  it('复审点名的五类码与契约 retryable 语义一致', () => {
    // 注意：M2 不产出 ASTER-MODEL-UNKNOWN 与 ASTER-DEP-*，此处直接锁定契约值
    expect(new AgentRuntimeError('ASTER-MODEL-CONTEXT').retryable).toBe(
      ERROR_REGISTRY['ASTER-MODEL-CONTEXT'].retryable,
    );
    expect(new AgentRuntimeError('ASTER-FS-CHANGED').retryable).toBe(
      ERROR_REGISTRY['ASTER-FS-CHANGED'].retryable,
    );
    expect(new AgentRuntimeError('ASTER-APPROVAL-EXPIRED').retryable).toBe(
      ERROR_REGISTRY['ASTER-APPROVAL-EXPIRED'].retryable,
    );
    expect(ERROR_REGISTRY['ASTER-MODEL-UNKNOWN'].retryable).toBe(false);
    for (const code of [
      'ASTER-DEP-CREDENTIAL-MISSING',
      'ASTER-DEP-CONTRACT-MISMATCH',
      'ASTER-DEP-MODE-ILLEGAL',
      'ASTER-DEP-PROFILE-NOT-FOUND',
      'ASTER-DEP-ZEROCHANGE-VIOLATION',
    ] as const) {
      expect(ERROR_REGISTRY[code].retryable, `${code} 契约值应为 false`).toBe(false);
    }
  });
});
