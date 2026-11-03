/**
 * 三出口脱敏：日志写入、诊断包生成、异常序列化（BI-4）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { GatewayError } from './errors.js';
import { createDiagnosticsBundle } from './diagnostics.js';
import { createRedactingLogger, redactText } from './redaction.js';
import type { GatewayLogEvent } from './types.js';

const OPAQUE = 'Zx9Qw8Er7Ty6Ui5Op4As3Df2';

describe('redactText 形态覆盖', () => {
  it('sk-/Bearer/api_key=/URL query/长随机串全部脱敏', () => {
    const text =
      'key=sk-live-0123456789abcdef Authorization: Bearer abc.def.ghi ' +
      'api_key=plain-secret https://api.example.com/v1?token=abc&x=1 ' +
      `回显 ${OPAQUE}`;
    const output = redactText(text);
    expect(output).not.toContain('sk-live-0123456789abcdef');
    expect(output).not.toContain('abc.def.ghi');
    expect(output).not.toContain('plain-secret');
    expect(output).not.toContain('token=abc');
    expect(output).not.toContain(OPAQUE);
    expect(output).toContain('https://api.example.com/v1');
  });

  it('uuid/路径/域名不被误伤', () => {
    const requestId = '123e4567-e89b-12d3-a456-426614174000';
    const text = `requestId=${requestId} path=/v1/chat/completions host=api.deepseek.com`;
    expect(redactText(text)).toBe(text);
  });
});

describe('日志写入出口', () => {
  it('注入的 logger 收到的 message/fields 已脱敏', () => {
    const captured: GatewayLogEvent[] = [];
    const logger = createRedactingLogger({
      log(event): void {
        captured.push(event);
      },
    });
    logger.log({
      level: 'warn',
      code: 'ASTER-MODEL-AUTH',
      requestId: 'req-1',
      endpointId: 'dep.deepseek',
      message: `上游回显密钥 ${OPAQUE}`,
      fields: { hint: `api_key=${OPAQUE}` },
    });
    expect(JSON.stringify(captured)).not.toContain(OPAQUE);
    expect(captured[0]?.message).toContain('[REDACTED]');
  });
});

describe('异常序列化出口', () => {
  it('GatewayError 构造即脱敏，序列化不含明文', () => {
    const error = new GatewayError({
      code: 'ASTER-MODEL-AUTH',
      errorClass: 'auth',
      message: `upstream echoed ${OPAQUE} and Bearer abcdef0123456789`,
    });
    expect(error.message).not.toContain(OPAQUE);
    expect(error.message).not.toContain('abcdef0123456789');
    expect(JSON.stringify(error)).not.toContain(OPAQUE);
  });
});

describe('诊断包出口', () => {
  it('非 sk 前缀密钥被上游回显时不进包', () => {
    const bundle = createDiagnosticsBundle({
      generatedAt: 1,
      endpoints: [],
      usage: [],
      logs: [
        { code: 'ECHO', requestId: 'req-1', endpointId: 'dep.deepseek', message: `回显 ${OPAQUE}` },
      ],
      secretStorageMode: 'system-keychain',
    });
    expect(JSON.stringify(bundle)).not.toContain(OPAQUE);
  });
});
