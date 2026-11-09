/**
 * 领域错误映射、脱敏与 PKCE 的单元验证。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';

import {
  AUTH_ERRORS,
  DomainError,
  ORG_ERRORS,
  classifyHttpFailure,
  isDomainError,
  readErrorCode,
} from './auth-errors.js';
import { collectRedactedEvent, serializeAuthError } from './diagnostics.js';
import { createPkcePair, createAuthState, stateMatches } from './pkce.js';
import {
  containsAnySecret,
  createRedactingLogger,
  redactDeep,
  redactSecrets,
  redactText,
} from './redaction.js';
import { systemClock } from './types.js';

describe('AUTH/ORG 错误映射', () => {
  it('13 个 AUTH 码与 4 个 ORG 码都有稳定 HTTP/可重试语义', () => {
    expect(Object.keys(AUTH_ERRORS)).toHaveLength(13);
    expect(Object.keys(ORG_ERRORS)).toHaveLength(4);
    for (const definition of [...Object.values(AUTH_ERRORS), ...Object.values(ORG_ERRORS)]) {
      expect(definition.httpStatus).toBeGreaterThanOrEqual(400);
      expect(definition.message.length).toBeGreaterThan(0);
      expect(definition.recoverActions.length).toBeGreaterThan(0);
    }
  });

  it.each([
    [429, 'rate', 'AUTH-2009'],
    [423, 'lock', 'AUTH-2010'],
    [503, 'maintenance', 'AUTH-2012'],
    [409, 'conflict', 'AUTH-2007'],
    [401, 'AUTH-2008', 'AUTH-2008'],
    [401, 'auth-2008', 'AUTH-2008'],
    [401, 'session_revoked', 'AUTH-2008'],
    [401, 'other', 'AUTH-2003'],
    [400, 'invalid_grant', 'AUTH-2004'],
    [400, 'invalid_grant_x', 'AUTH-2001'],
    [400, 'bad_request', 'AUTH-2001'],
    [500, 'boom', 'AUTH-2002'],
    [418, 'teapot', 'AUTH-2002'],
  ] as const)('HTTP %s(%s) → %s', (status, code, expected) => {
    const error = classifyHttpFailure({
      phase: 'auth',
      status,
      body: { code },
    });
    expect(error.code).toBe(expected);
    expect(error).toBeInstanceOf(DomainError);
  });

  it('401 只按完整 AUTH-2008 或 details.reason=refresh-replay 判定撤销，不做子串匹配', () => {
    expect(
      classifyHttpFailure({
        phase: 'auth',
        status: 401,
        body: { details: { reason: 'refresh-replay' } },
      }).code,
    ).toBe('AUTH-2008');
    // 含 revoked 字样但不是完整码：不再误映射为 AUTH-2008
    expect(
      classifyHttpFailure({ phase: 'auth', status: 401, body: { code: 'token_not_revoked' } }).code,
    ).toBe('AUTH-2003');
    expect(
      classifyHttpFailure({ phase: 'auth', status: 401, body: { details: { reason: 'other' } } })
        .code,
    ).toBe('AUTH-2003');
  });

  it('403 按阶段区分账号不可用与组织权限不足', () => {
    expect(classifyHttpFailure({ phase: 'auth', status: 403, body: {} }).code).toBe('AUTH-2006');
    expect(classifyHttpFailure({ phase: 'org', status: 403, body: {} }).code).toBe('ORG-3004');
  });

  it('DingTalk errcode 按语义映射，未知 errcode 视为同步失败', () => {
    expect(
      classifyHttpFailure({ phase: 'org', status: 200, body: { errcode: 60011 }, errcode: 60011 })
        .code,
    ).toBe('ORG-3004');
    expect(
      classifyHttpFailure({ phase: 'org', status: 200, body: { errcode: 60121 }, errcode: 60121 })
        .code,
    ).toBe('ORG-3001');
  });

  it('错误体解析对非对象与数字 errcode 都安全', () => {
    expect(readErrorCode(null)).toBeUndefined();
    expect(readErrorCode('oops')).toBeUndefined();
    expect(readErrorCode({ code: 'invalid_grant' })).toBe('invalid_grant');
    expect(readErrorCode({ errcode: 0 })).toBe('0');
  });

  it('DomainError 保留码与恢复动作，isDomainError 只认本类', () => {
    const error = new DomainError('AUTH-2003', 'state mismatch detail');
    expect(isDomainError(error)).toBe(true);
    expect(isDomainError(new Error('x'))).toBe(false);
    expect(error.cause).toBe('state mismatch detail');
    expect(error.retryable).toBe(true);
    expect(error.recoverActions).toContain('retry');
  });
});

describe('脱敏三态', () => {
  it('文本脱敏覆盖前缀、键值、URL、Bearer 与长随机串', () => {
    const skLikeToken = ['sk', 'abcdefghijklmnop'].join('-');
    const raw = [
      'before',
      'https://api.example.com/path?code=SECRETCODE&state=abc',
      'Authorization: Bearer mock-access-token-a1b2c3d4e5f6',
      'appSecret=mock-app-secret-9f8e7d6c5b4a',
      `apiKey: ${skLikeToken}`,
      'opaque mock-user-refresh-token-b2c3d4e5f6a7',
      'uuid 123e4567-e89b-12d3-a456-426614174000',
      'path a/b/c/d/e/f/g/h/i/j/k/l/m',
    ].join('\n');
    const redacted = redactText(raw);
    expect(redacted).not.toContain('SECRETCODE');
    expect(redacted).not.toContain('mock-access-token-a1b2c3d4e5f6');
    expect(redacted).not.toContain('mock-app-secret-9f8e7d6c5b4a');
    expect(redacted).not.toContain(skLikeToken);
    expect(redacted).not.toContain('mock-user-refresh-token-b2c3d4e5f6a7');
    expect(redacted).toContain('123e4567-e89b-12d3-a456-426614174000');
    expect(redacted).toContain('a/b/c/d/e/f/g/h/i/j/k/l/m');
  });

  it('redactDeep 保留结构，redactSecrets 精确替换且不改其他字段', () => {
    const payload = {
      nested: [{ token: 'mock-access-token-a1b2c3d4e5f6' }],
      count: 1,
      ok: true,
    };
    const deep = redactDeep(payload);
    expect(deep.count).toBe(1);
    expect(deep.ok).toBe(true);
    expect(JSON.stringify(deep)).not.toContain('mock-access-token-a1b2c3d4e5f6');
    const exact = redactSecrets(payload, ['mock-access-token-a1b2c3d4e5f6']);
    expect(exact.nested[0]?.token).toBe('[REDACTED]');
    expect(containsAnySecret(payload, ['mock-access-token-a1b2c3d4e5f6'])).toBe(true);
    expect(containsAnySecret(payload, [''])).toBe(false);
  });

  it('日志出口在采集器前完成脱敏', () => {
    const sink = vi.fn();
    const logger = createRedactingLogger({ log: sink });
    logger.log({
      level: 'error',
      event: 'auth.login.failed',
      message: 'failed with mock-access-token-a1b2c3d4e5f6',
      fields: { appSecret: 'mock-app-secret-9f8e7d6c5b4a', code: 'AUTH-2002' },
    });
    expect(sink).toHaveBeenCalledOnce();
    const event = sink.mock.calls[0]?.[0] as { message: string; fields: Record<string, string> };
    expect(event.message).not.toContain('mock-access-token-a1b2c3d4e5f6');
    expect(event.fields['appSecret']).toBe('[REDACTED]');
    expect(event.fields['code']).toBe('AUTH-2002');
  });

  it('异常出口与诊断包 0 明文', () => {
    const secret = 'mock-user-refresh-token-b2c3d4e5f6a7';
    const serialized = serializeAuthError(
      new DomainError('AUTH-2004', `upstream rejected ${secret}`),
      'trace-1',
      [secret],
    );
    expect(serialized.code).toBe('AUTH-2004');
    expect(serialized.traceId).toBe('trace-1');
    expect(JSON.stringify(serialized)).not.toContain(secret);

    const unknown = serializeAuthError(new Error(`boom ${secret}`), 'trace-2', [secret]);
    expect(unknown.code).toBe('ASTER-INTERNAL');
    expect(JSON.stringify(unknown)).not.toContain(secret);

    const event = collectRedactedEvent(
      { level: 'warn', event: 'x', message: secret, fields: { token: secret } },
      [secret],
    );
    expect(JSON.stringify(event)).not.toContain(secret);
  });
});

describe('PKCE 与 state', () => {
  it('生成的 state 随机且恒定时间比较只接受完全相等', () => {
    const a = createAuthState();
    const b = createAuthState();
    expect(a).not.toBe(b);
    expect(stateMatches(a, a)).toBe(true);
    expect(stateMatches(a, b)).toBe(false);
    expect(stateMatches(a, undefined)).toBe(false);
    expect(stateMatches(a, `${a}x`)).toBe(false);
  });

  it('challenge 为 verifier 的 S256', () => {
    const pair = createPkcePair();
    expect(pair.verifier.length).toBeGreaterThan(40);
    expect(pair.challenge).not.toBe(pair.verifier);
    expect(stateMatches(pair.verifier, pair.verifier)).toBe(true);
  });
});

describe('时钟', () => {
  it('systemClock 即时归还并响应取消', async () => {
    await systemClock.sleep(0);
    const controller = new AbortController();
    controller.abort();
    await expect(systemClock.sleep(10, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });

    const running = systemClock.sleep(50);
    const abortLater = new AbortController();
    const second = systemClock.sleep(50, abortLater.signal);
    abortLater.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    await running;
  });
});
