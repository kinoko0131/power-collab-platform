/**
 * M3 第二轮复验 · BI-4 自建反例：非 sk- 前缀 20 位密钥三出口 0 明文。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { GatewayError } from '../../apps/desktop/src/main/services/model-gateway/errors.js';
import {
  createRedactingLogger,
  redactDeep,
  redactText,
} from '../../apps/desktop/src/main/services/model-gateway/redaction.js';
import { createDiagnosticsBundle } from '../../apps/desktop/src/main/services/model-gateway/diagnostics.js';
import type { GatewayLogEvent } from '../../apps/desktop/src/main/services/model-gateway/types.js';

const SECRET = 'Zx9Qw8Er7Ty6Ui5Op4As';
const REQUEST_ID = '123e4567-e89b-12d3-a456-426614174000';

describe('BI-4 异常/日志/JSON.stringify 三出口', () => {
  it('20 位非 sk- 密钥在异常消息与序列化中 0 明文', () => {
    const error = new GatewayError({
      code: 'ASTER-MODEL-AUTH',
      errorClass: 'auth',
      message: `401 invalid credential ${SECRET}`,
    });
    const serialized = JSON.stringify(error);
    expect(error.message).not.toContain(SECRET);
    expect(serialized).not.toContain(SECRET);
    expect(error.message).toContain('[REDACTED]');
  });

  it('日志 message 与 fields 均 0 明文', () => {
    const captured: GatewayLogEvent[] = [];
    const logger = createRedactingLogger({
      log(event): void {
        captured.push(event);
      },
    });
    logger.log({
      level: 'error',
      code: 'ASTER-MODEL-AUTH',
      requestId: REQUEST_ID,
      endpointId: 'dep.deepseek',
      message: `upstream echoed ${SECRET}`,
      fields: { echoed: SECRET, requestId: REQUEST_ID },
    });
    expect(JSON.stringify(captured)).not.toContain(SECRET);
    expect(captured[0]?.fields?.['requestId']).toBe(REQUEST_ID);
  });

  it('redactDeep 对对象/数组字符串值生效，且不改标量', () => {
    const output = redactDeep({ nested: [{ text: `key ${SECRET}` }], count: 2 });
    expect(JSON.stringify(output)).not.toContain(SECRET);
    expect(output.count).toBe(2);
  });

  it('uuid/路径/域名不被误伤', () => {
    const text = `requestId=${REQUEST_ID} path=/v1/chat/completions host=api.deepseek.com`;
    expect(redactText(text)).toBe(text);
  });

  it('诊断包构造即脱敏，序列化 0 明文', () => {
    const bundle = createDiagnosticsBundle({
      generatedAt: 1,
      endpoints: [],
      usage: [],
      logs: [
        {
          code: 'ECHO',
          requestId: REQUEST_ID,
          endpointId: 'dep.deepseek',
          message: `回显 ${SECRET}`,
        },
      ],
      secretStorageMode: 'system-keychain',
      notes: [`备注里也有 ${SECRET}`],
    });
    expect(JSON.stringify(bundle)).not.toContain(SECRET);
    expect(JSON.stringify(bundle)).toContain(REQUEST_ID);
  });
});
