/**
 * 验收代理自建反例：错误码吞没与非法 schema（07 条）。
 *
 * 目标：渲染进程收到的任何失败都必须是规范错误信封（code ∈ ERROR_CODES、traceId 非空、
 * recoverActions ≥1），不允许出现 undefined / 空 code / 原始异常对象。
 * 执行位置同 01（复制到 `<repo>/.accept/cases/`）。
 */
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, createAppError, isAppError } from '@aster/contracts';
import { createPreloadApi } from '../../apps/desktop/src/preload/api.js';

const codes = new Set<string>(ERROR_CODES);

/** 断言失败信封可用；同时也断言不会把 undefined 透给渲染进程 */
function expectCanonicalError(result: unknown, expectedCode: string): void {
  expect(result, '返回值不能是 undefined').toBeDefined();
  expect(typeof result).toBe('object');
  const envelope = result as { ok?: unknown; error?: unknown };
  expect(envelope.ok).toBe(false);
  expect(envelope.error, '失败信封必须带 error').toBeDefined();
  expect(isAppError(envelope.error)).toBe(true);
  const error = envelope.error as { code: string; traceId: string; recoverActions: unknown[] };
  expect(error.code).toBe(expectedCode);
  expect(codes.has(error.code)).toBe(true);
  expect(error.traceId.length).toBeGreaterThan(0);
  expect(Array.isArray(error.recoverActions) && error.recoverActions.length > 0).toBe(true);
}

describe('AC-04 handler 抛错 / 返回非法 schema / 超时', () => {
  it('handler 抛普通异常 → ASTER-INTERNAL，不泄漏原始异常', async () => {
    const api = createPreloadApi(async () => {
      throw new Error('boom: /secret/path token=abc');
    });
    const result = await api.app.getVersion();
    expectCanonicalError(result, 'ASTER-INTERNAL');
    expect(JSON.stringify(result)).not.toContain('/secret/path');
    expect(JSON.stringify(result)).not.toContain('token=abc');
  });

  it('handler 返回 undefined → ASTER-INTERNAL（不是 ok:true 或 undefined）', async () => {
    const api = createPreloadApi(async () => undefined);
    const result = await api.app.getVersion();
    expectCanonicalError(result, 'ASTER-INTERNAL');
  });

  it('handler 返回缺少必填字段的 schema → ASTER-INTERNAL', async () => {
    const api = createPreloadApi(async () => ({
      ok: true,
      value: { version: '9.9.9' },
      traceId: 'trace-x',
    }));
    const result = await api.app.getVersion();
    expectCanonicalError(result, 'ASTER-INTERNAL');
  });

  it('handler 返回越界/非法类型（version 超长 + 数字）→ ASTER-INTERNAL', async () => {
    const api = createPreloadApi(async () => ({
      ok: true,
      value: { version: 'v'.repeat(65), buildId: 123 },
      traceId: 'trace-x',
    }));
    const result = await api.app.getVersion();
    expectCanonicalError(result, 'ASTER-INTERNAL');
  });

  it('handler 返回未登记错误码 → ASTER-INTERNAL（不把未知码透传）', async () => {
    const api = createPreloadApi(async () => ({
      ok: false,
      error: { code: 'ASTER-EVIL', message: 'x', retryable: false, traceId: 't', recoverActions: ['retry'] },
    }));
    const result = await api.app.getVersion();
    expectCanonicalError(result, 'ASTER-INTERNAL');
  });
});

describe('AC-05 已登记错误码必须原样保留', () => {
  it('IPC 抛已登记错误（ASTER-AGENT-UNAVAILABLE）→ 码值不变，不是 INTERNAL', async () => {
    const api = createPreloadApi(async () => {
      throw createAppError('ASTER-AGENT-UNAVAILABLE', 'trace-agent-down');
    });
    const result = await api.agent.ping({ taskId: 'accept' });
    expectCanonicalError(result, 'ASTER-AGENT-UNAVAILABLE');
    expect((result as { error: { traceId: string } }).error.traceId).toBe('trace-agent-down');
  });

  it('主进程返回规范失败信封（ASTER-IPC-DENIED）→ 原样透传', async () => {
    const api = createPreloadApi(async () => ({
      ok: false,
      error: createAppError('ASTER-IPC-DENIED', 'trace-denied', { channel: 'aster.v1.app.health' }),
    }));
    const result = await api.app.health();
    expectCanonicalError(result, 'ASTER-IPC-DENIED');
  });
});
