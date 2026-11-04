/**
 * 账户错误映射用例：未配置地址与上游 5xx 必须落到两个不同、可行动的码。
 *
 * 作者：Sam（@sam）
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAccountHost } from './account-host.js';
import type { Session } from '../services/auth/types.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

function session(): Session {
  return { accessToken: 'token-dev', deptPath: '总部/研发' } as unknown as Session;
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

async function expectCode(promise: Promise<unknown>, expected: string): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(codeOf(error)).toBe(expected);
}

describe('account-host 错误映射', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('未配置管理服务地址 → ASTER-ACCOUNT-UNCONFIGURED', async () => {
    const host = createAccountHost({ adminBaseUrl: undefined, currentSession: session });
    await expectCode(
      host({ traceId: TRACE_ID }, new AbortController().signal),
      'ASTER-ACCOUNT-UNCONFIGURED',
    );
  });

  it('上游 503 → ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE（不再落应用内部错误）', async () => {
    vi.stubGlobal('fetch', async () => new Response('maintenance', { status: 503 }));
    const host = createAccountHost({
      adminBaseUrl: 'https://admin.example',
      currentSession: session,
    });
    await expectCode(
      host({ traceId: TRACE_ID }, new AbortController().signal),
      'ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE',
    );
  });

  it('两个错误码确实不同', async () => {
    const unconfigured = createAccountHost({ adminBaseUrl: '', currentSession: session });
    vi.stubGlobal('fetch', async () => new Response('boom', { status: 500 }));
    const upstream = createAccountHost({
      adminBaseUrl: 'https://admin.example',
      currentSession: session,
    });
    const codes = new Set<string | undefined>();
    await expectCode(
      unconfigured({ traceId: TRACE_ID }, new AbortController().signal),
      'ASTER-ACCOUNT-UNCONFIGURED',
    );
    codes.add('ASTER-ACCOUNT-UNCONFIGURED');
    await expectCode(
      upstream({ traceId: TRACE_ID }, new AbortController().signal),
      'ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE',
    );
    codes.add('ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE');
    expect(codes.size).toBe(2);
  });
});
