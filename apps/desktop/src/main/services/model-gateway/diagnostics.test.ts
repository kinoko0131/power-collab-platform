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

  it('一旦有明文混入即被扫描发现（防止误发诊断包）', () => {
    const bundle = createDiagnosticsBundle({
      generatedAt: 1,
      endpoints: [],
      usage: [],
      logs: [
        { code: 'LEAK', requestId: 'req-1', endpointId: 'dep.deepseek', message: `key=${SECRET}` },
      ],
      secretStorageMode: 'encrypted-file',
      notes: ['降级存储'],
    });
    expect(countPlaintextSecrets(bundle, [SECRET])).toBe(1);
    expect(containsAnySecret(bundle, [SECRET])).toBe(true);
  });

  it('redactSecrets 精确替换密钥并保持结构', () => {
    const redacted = redactSecrets({ message: `abc ${SECRET} def`, other: 1 }, [SECRET]);
    expect(redacted.message).toBe('abc [REDACTED] def');
    expect(redacted.other).toBe(1);
  });
});
