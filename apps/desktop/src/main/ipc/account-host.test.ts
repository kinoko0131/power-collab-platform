/**
 * 账户错误映射用例：未配置地址与上游 5xx 必须落到两个不同、可行动的码。
 * 另锁死请求路径：后台只服务 /api/v1/*，缺前缀会被判 404 并映射成 ASTER-INTERNAL。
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

/** 记录 fetch 收到的完整 URL，应答固定为 404（只需证明请求去哪） */
function captureFetch(adminBaseUrl: string): {
  readonly urls: string[];
  readonly host: ReturnType<typeof createAccountHost>;
} {
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (input: unknown) => {
    urls.push(String(input));
    return new Response('not found', { status: 404 });
  });
  return {
    urls,
    host: createAccountHost({ adminBaseUrl, currentSession: session }),
  };
}

async function runOnce(host: ReturnType<typeof createAccountHost>): Promise<void> {
  let error: unknown;
  try {
    await host({ traceId: TRACE_ID }, new AbortController().signal);
  } catch (caught) {
    error = caught;
  }
  // 404 落到 ASTER-INTERNAL 是既有契约（R-2② 的 401 分支不在本文件判定面内）
  expect(codeOf(error)).toBe('ASTER-INTERNAL');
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

describe('account-host 请求路径（契约前缀）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('配置的地址不带尾斜杠 → 实际请求 <base>/api/v1/me', async () => {
    const { urls, host } = captureFetch('https://admin.example');
    await runOnce(host);
    expect(urls).toEqual(['https://admin.example/api/v1/me']);
  });

  it('配置的地址带尾斜杠 → 前缀仍只出现一次，路径恰为 /api/v1/me', async () => {
    const { urls, host } = captureFetch('https://admin.example/');
    await runOnce(host);
    expect(urls).toEqual(['https://admin.example/api/v1/me']);
  });

  it('配置的地址带多个尾斜杠 → 同样只请求 /api/v1/me', async () => {
    const { urls, host } = captureFetch('https://admin.example///');
    await runOnce(host);
    expect(urls).toEqual(['https://admin.example/api/v1/me']);
  });

  it('请求路径不得退回无前置的 /me（后台会判未知路径并 404）', async () => {
    const { urls, host } = captureFetch('https://admin.example');
    await runOnce(host);
    const requested = urls[0];
    if (requested === undefined) throw new Error('未捕获到任何请求');
    expect(new URL(requested).pathname).toBe('/api/v1/me');
  });
});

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
