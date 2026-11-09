/**
 * 验收方独立验证：故障分类（spec/14 §7.5）与身份服务七类故障。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDeepSeekAdapter } from '../packages/model-provider/src/adapter/deepseek.js';
import { MockIdentityService } from '../services/identity/src/mock-service.js';
import { loadProfile } from '../services/identity/src/profile.js';
import type { MockHttpRequest, MockHttpResponse } from '../services/identity/src/types.js';

const adapter = createDeepSeekAdapter({
  open: async () => {
    throw new Error('unused');
  },
});

const call = (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): MockHttpRequest => ({ method, path, headers, body });

function makeService(): { svc: MockIdentityService; clock: { t: number; now(): number } } {
  const clock = { t: 1_700_000_000_000, now: () => clock.t };
  const svc = new MockIdentityService({ clock, profile: loadProfile(), orgAllowList: ['org-1'] });
  return { svc, clock };
}

function ok(res: MockHttpResponse): Record<string, any> {
  expect(res.status).toBe(200);
  return res.body as Record<string, any>;
}
function code(res: MockHttpResponse): string {
  return (res.body as any)?.error?.code ?? (res.body as any)?.code ?? '';
}

describe('classifyError 与 spec/14 §7.5 对照', () => {
  const table: Array<{ s: number; cls: string; retry: boolean; hint?: string }> = [
    { s: 400, cls: 'bad_request', retry: false },
    { s: 401, cls: 'auth', retry: false },
    { s: 402, cls: 'quota', retry: false },
    { s: 403, cls: 'auth', retry: false },
    { s: 408, cls: 'timeout', retry: true },
    { s: 422, cls: 'bad_request', retry: false },
    { s: 429, cls: 'rate_limit', retry: true },
    { s: 500, cls: 'server', retry: true },
    { s: 502, cls: 'server', retry: true },
    { s: 503, cls: 'server', retry: true },
    { s: 504, cls: 'server', retry: true },
  ];
  it('常见状态映射', () => {
    for (const row of table) {
      const err = adapter.classifyError(new Error('upstream'), row.s);
      expect({ s: row.s, cls: err.errorClass, retry: err.retryableHint }).toEqual({
        s: row.s,
        cls: row.cls,
        retry: row.retry,
      });
    }
  });

  it('【偏差】5xx 全覆盖：应全部 server/可重试（实现仅 500-504）', () => {
    const failures: string[] = [];
    for (const s of [505, 506, 507, 508, 511, 520, 522, 524, 599]) {
      const err = adapter.classifyError(new Error('upstream'), s);
      const got = `HTTP ${s} → ${err.errorClass}/retry=${String(err.retryableHint)}`;
      if (err.errorClass !== 'server' || err.retryableHint !== true) failures.push(got);
    }
    expect(failures).toEqual([]); // 失败即证明 5xx 尾部状态被误判为不可重试
  });

  it('422 带上下文超限提示 → context_overflow 不可重试', () => {
    const err = adapter.classifyError(
      { body: { error: { message: 'This model maximum context length is 65536 tokens' } }, headers: {} },
      422,
    );
    expect(err.errorClass).toBe('context_overflow');
    expect(err.retryableHint).toBe(false);
  });

  it('传输异常映射：超时/取消/连接断开；消息脱敏', () => {
    const timeout = adapter.classifyError(Object.assign(new Error('t'), { name: 'TimeoutError' }));
    expect(timeout.errorClass).toBe('timeout');
    expect(timeout.retryableHint).toBe(true);
    const cancelled = adapter.classifyError(Object.assign(new Error('c'), { name: 'AbortError' }));
    expect(cancelled.code).toBe('ASTER-MODEL-CANCELLED');
    const net = adapter.classifyError(Object.assign(new Error('n'), { code: 'ECONNRESET' }));
    expect(net.errorClass).toBe('network');
    expect(net.retryableHint).toBe(true);
    const leaky = adapter.classifyError(new Error('bad key sk-ABCDEFGH12345678 in header'));
    expect(leaky.message).not.toContain('sk-ABCDEFGH12345678');
  });
});

describe('身份服务七类故障注入', () => {
  it('timeout / server_error / rate_limit / auth_fail 在 exchange 上按序消费', () => {
    for (const [type, status, expected] of [
      ['timeout', 502, 'AUTH-2002'],
      ['server_error', 503, 'AUTH-2012'],
      ['rate_limit', 429, 'AUTH-2009'],
      ['auth_fail', 401, 'AUTH-2003'],
    ] as const) {
      const { svc } = makeService();
      svc.handle(call('POST', '/__mock/control/fault', { type }));
      const res = svc.handle(call('POST', '/auth/dingtalk/exchange', {}));
      expect(res.status).toBe(status);
      expect(code(res)).toBe(expected);
    }
  });

  it('rate_limit 带 retry-after', () => {
    const { svc } = makeService();
    svc.handle(call('POST', '/__mock/control/fault', { type: 'rate_limit', params: { retryAfterSec: 2 } }));
    const res = svc.handle(call('POST', '/auth/dingtalk/exchange', {}));
    expect(res.headers['retry-after']).toBe('2');
  });

  it('disconnect 只作用于二维码轮询（status=0）', () => {
    const { svc } = makeService();
    const qr = ok(
      svc.handle(
        call('POST', '/auth/dingtalk/qrcode', {
          deviceId: 'dev-1',
          state: 'st-1',
          codeChallenge: 'x',
          redirectUri: 'http://127.0.0.1/cb',
        }),
      ),
    );
    svc.handle(call('POST', '/__mock/control/fault', { type: 'disconnect' }));
    const res = svc.handle(call('GET', `/auth/dingtalk/qrcode/${qr.qrId}`));
    expect(res.status).toBe(0);
  });

  it('usage_missing 在组织同步上返回 ORG-3001', () => {
    const { svc } = makeService();
    svc.handle(call('POST', '/__mock/control/fault', { type: 'usage_missing' }));
    const res = svc.handle(call('GET', '/org/sync/incremental?cursor=c1'));
    expect(res.status).toBe(502);
    expect(code(res)).toBe('ORG-3001');
  });

  it('【缺口】malformed_chunk 无消费方，注入后被静默忽略', () => {
    const { svc } = makeService();
    svc.handle(call('POST', '/__mock/control/fault', { type: 'malformed_chunk' }));
    const res = svc.handle(call('POST', '/auth/dingtalk/exchange', {}));
    // 未被 faultResponse 覆盖，也没有任何路由消费 → 不会返回 501
    expect(res.status).toBe(400);
    expect(code(res)).toBe('AUTH-2001');
    expect((svc.state() as any).faults.some((f: any) => f.type === 'malformed_chunk')).toBe(true);
  });
});
