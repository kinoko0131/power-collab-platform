/**
 * 诊断包与日志脱敏：密钥 0 明文（spec/31 §6）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createDiagnosticsBundle, countPlaintextSecrets } from './diagnostics.js';
import { redactSecrets, containsAnySecret } from './redaction.js';
import type { UsageRecord } from './types.js';

const SECRET = 'sk-diag-0123456789abcdef';

function usageOf(): UsageRecord {
  return {
    requestId: 'req-1',
    endpointId: 'dep.deepseek',
    provider: 'deepseek',
    model: 'deepseek-chat',
    inputTokens: 10,
    outputTokens: 2,
    totalTokens: 12,
    source: 'provider',
    status: 'success',
    startedAt: 0,
    latencyMs: 5,
    attempt: 1,
    traceId: 't',
    sessionId: 's',
    purpose: 'chat',
  };
}

describe('诊断包', () => {
  it('正常诊断包不含任何明文密钥', () => {
    const bundle = createDiagnosticsBundle({
      generatedAt: 1,
      endpoints: [
        {
          id: 'dep.deepseek',
          provider: 'deepseek',
          model: 'deepseek-chat',
          host: 'api.deepseek.com',
          enabled: true,
        },
      ],
      usage: [usageOf()],
      logs: [
        {
          code: 'MODEL-REQUEST-DONE',
          requestId: 'req-1',
          endpointId: 'dep.deepseek',
          message: '模型请求完成',
        },
      ],
      secretStorageMode: 'system-keychain',
    });
    expect(countPlaintextSecrets(bundle, [SECRET])).toBe(0);
  });

  it('诊断包出口强制脱敏：明文与无前缀密钥都不会进包', () => {
    const opaque = 'Zx9Qw8Er7Ty6Ui5Op4As3Df2';
    const bundle = createDiagnosticsBundle({
      generatedAt: 1,
      endpoints: [],
      usage: [],
      logs: [
        { code: 'LEAK', requestId: 'req-1', endpointId: 'dep.deepseek', message: `key=${SECRET}` },
        {
          code: 'ECHO',
          requestId: 'req-1',
          endpointId: 'dep.deepseek',
          message: `上游回显 ${opaque}`,
        },
      ],
      secretStorageMode: 'encrypted-file',
      notes: ['降级存储', 'Authorization: Bearer abcdef0123456789'],
    });
    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain(opaque);
    expect(serialized).not.toContain('abcdef0123456789');
    expect(serialized).toContain('[REDACTED]');
    expect(countPlaintextSecrets(bundle, [SECRET, opaque])).toBe(0);
  });

  it('扫描器仍能发现未经出口脱敏的明文（防止误发）', () => {
    const raw = {
      logs: [{ message: `key=${SECRET}` }],
    };
    expect(containsAnySecret(raw, [SECRET])).toBe(true);
  });

  it('redactSecrets 精确替换密钥并保持结构', () => {
    const redacted = redactSecrets({ message: `abc ${SECRET} def`, other: 1 }, [SECRET]);
    expect(redacted.message).toBe('abc [REDACTED] def');
    expect(redacted.other).toBe(1);
  });
});
