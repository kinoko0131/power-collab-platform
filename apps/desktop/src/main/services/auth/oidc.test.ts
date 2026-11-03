/**
 * Adapter/MockTransport/FetchTransport/Loopback 的协议级验证。
 *
 * 作者：Sam（@sam）
 */
import http from 'node:http';
import path from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { DependencyError } from './dependency-errors.js';
import { loadIdentityProfile } from './fixture-profile.js';
import type { IdentityProfile } from './fixture-profile.js';
import { createLoopbackReceiver, createScriptedLoopback } from './loopback.js';
import { createMockTransport } from './mock-transport.js';
import { createDingTalkAdapter } from './oidc-adapter.js';
import { createFetchTransport } from './transport.js';
import { systemClock, TransportError } from './types.js';
import type { Clock, HttpTransport } from './types.js';

const profileDir = path.resolve('fixtures/mock/dingtalk-oidc/dingtalk-v1');
let profile: IdentityProfile;

beforeAll(async () => {
  profile = await loadIdentityProfile(profileDir);
});

function clockAt(value = 1_700_000_000_000): Clock {
  return { now: (): number => value, sleep: async (): Promise<void> => Promise.resolve() };
}

function abortedClock(): Clock {
  return {
    now: (): number => 1_700_000_000_000,
    sleep: async (): Promise<void> => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    },
  };
}

async function makeAdapter(
  faultIds: readonly string[] = [],
  transport?: HttpTransport,
): Promise<ReturnType<typeof createDingTalkAdapter>> {
  const clock = clockAt();
  return createDingTalkAdapter({
    transport:
      transport ??
      createMockTransport(profile, {
        clock,
        faultIds,
      }),
    endpoints: profile.manifest.oauth,
    clock,
  });
}

function staticTransport(response: {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
  text?: string;
}): HttpTransport {
  return {
    request: async () => ({
      status: response.status,
      headers: response.headers ?? { 'content-type': 'application/json' },
      body: response.body,
      text: response.text ?? JSON.stringify(response.body),
    }),
  };
}

function throwingTransport(error: Error): HttpTransport {
  return {
    request: async () => {
      throw error;
    },
  };
}

describe('DingTalkAdapter 正常流程', () => {
  it('授权 URL 带 state/PKCE/回环地址', async () => {
    const adapter = await makeAdapter();
    const url = new URL(
      adapter.buildAuthorizeUrl({
        state: 'state-1',
        codeChallenge: 'challenge-1',
        redirectUri: 'http://127.0.0.1:45678/auth/callback',
      }),
    );
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-1');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:45678/auth/callback');
    expect(url.searchParams.get('client_id')).toBe(profile.manifest.oauth.clientId);
  });

  it('授权码、刷新、用户、企业令牌与目录全部可回放', async () => {
    const adapter = await makeAdapter();
    const tokens = await adapter.exchangeCode({
      appKey: 'synthetic-app',
      appSecret: 'synthetic-secret',
      code: 'mock-code',
      codeVerifier: 'mock-verifier',
    });
    expect(tokens.accessToken.length).toBeGreaterThan(10);
    expect(tokens.corpId).toBe('synthetic-org-100');

    const refreshed = await adapter.refreshToken({
      appKey: 'synthetic-app',
      appSecret: 'synthetic-secret',
      refreshToken: 'mock-refresh',
    });
    expect(refreshed.accessToken).not.toBe(tokens.accessToken);

    const me = await adapter.fetchCurrentUser(tokens.accessToken);
    expect(me.nick).toBe('张三');
    const corpToken = await adapter.fetchCorpToken('synthetic-app', 'synthetic-secret');
    expect(corpToken.length).toBeGreaterThan(10);
    const user = await adapter.resolveDirectoryUser(corpToken, me.unionId);
    expect(user.userId).toBe('mock-user-1001');
    expect(user.deptIds).toEqual([2]);
    expect(user.status).toBe('active');
    const departments = await adapter.listDepartments(corpToken, 1);
    expect(departments.map((item) => item.deptId)).toEqual([2, 3]);
    const members = await adapter.listMembers(corpToken, 2, 0);
    expect(members.members).toHaveLength(2);
    expect(members.nextCursor).toBe(0);
  });
});

describe('DingTalkAdapter 失败映射', () => {
  it('HTTP 429/401 revoked/400 invalid_grant 映射到 AUTH-2009/2008/2004', async () => {
    const rate = await makeAdapter([], staticTransport({ status: 429, body: {} }));
    await expect(
      rate.exchangeCode({ appKey: 'a', appSecret: 'b', code: 'c' }),
    ).rejects.toMatchObject({ code: 'AUTH-2009' });

    const revoked = await makeAdapter(
      [],
      staticTransport({ status: 401, body: { code: 'session_revoked' } }),
    );
    await expect(
      revoked.exchangeCode({ appKey: 'a', appSecret: 'b', code: 'c' }),
    ).rejects.toMatchObject({ code: 'AUTH-2008' });

    const expired = await makeAdapter(
      [],
      staticTransport({ status: 400, body: { code: 'invalid_grant' } }),
    );
    await expect(
      expired.exchangeCode({ appKey: 'a', appSecret: 'b', code: 'c' }),
    ).rejects.toMatchObject({ code: 'AUTH-2004' });
  });

  it('传输超时/取消映射到 AUTH-2002/2005', async () => {
    const timeout = await makeAdapter(
      [],
      throwingTransport(new TransportError('timeout', 'upstream timeout')),
    );
    await expect(
      timeout.exchangeCode({ appKey: 'a', appSecret: 'b', code: 'c' }),
    ).rejects.toMatchObject({ code: 'AUTH-2002' });

    const aborted = await makeAdapter(
      [],
      throwingTransport(new TransportError('aborted', 'caller aborted')),
    );
    await expect(
      aborted.exchangeCode({ appKey: 'a', appSecret: 'b', code: 'c' }),
    ).rejects.toMatchObject({ code: 'AUTH-2005' });
  });

  it('契约字段缺失一律 CONTRACT_MISMATCH，不猜测', async () => {
    const missingToken = await makeAdapter([], staticTransport({ status: 200, body: {} }));
    await expect(
      missingToken.exchangeCode({ appKey: 'a', appSecret: 'b', code: 'c' }),
    ).rejects.toBeInstanceOf(DependencyError);

    const missingErrcode = await makeAdapter(
      [],
      staticTransport({ status: 200, body: { result: [] } }),
    );
    await expect(missingErrcode.listDepartments('corp', 1)).rejects.toBeInstanceOf(DependencyError);

    const badDate = await makeAdapter(
      [],
      staticTransport({ status: 200, body: {}, headers: { date: 'not-a-date' } }),
    );
    await expect(badDate.fetchCorpToken('a', 'b')).rejects.toBeInstanceOf(DependencyError);

    const notArray = await makeAdapter(
      [],
      staticTransport({ status: 200, body: { errcode: 0, result: {} } }),
    );
    await expect(notArray.listDepartments('corp', 1)).rejects.toBeInstanceOf(DependencyError);

    const membersNotArray = await makeAdapter(
      [],
      staticTransport({ status: 200, body: { errcode: 0, result: { list: {} } } }),
    );
    await expect(membersNotArray.listMembers('corp', 1, 0)).rejects.toBeInstanceOf(DependencyError);

    const noAccessToken = await makeAdapter(
      [],
      staticTransport({ status: 200, body: { expireIn: 10 } }),
    );
    await expect(noAccessToken.fetchCorpToken('a', 'b')).rejects.toBeInstanceOf(DependencyError);
  });

  it('顶 API errcode 非零按语义映射，权限错误为 ORG-3004', async () => {
    const permission = await makeAdapter(
      [],
      staticTransport({ status: 200, body: { errcode: 60011 } }),
    );
    await expect(permission.listDepartments('corp', 1)).rejects.toMatchObject({ code: 'ORG-3004' });

    const other = await makeAdapter([], staticTransport({ status: 200, body: { errcode: 60121 } }));
    await expect(other.listDepartments('corp', 1)).rejects.toMatchObject({ code: 'ORG-3001' });
  });

  it('用户详情缺少可选字段时给出确定的降级值', async () => {
    const adapter = await makeAdapter([], {
      request: async (request) => {
        const urlPath = new URL(request.url).pathname;
        if (urlPath === '/topapi/user/getbyunionid') {
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: { errcode: 0, result: { userid: 'u-9' } },
            text: '{}',
          };
        }
        if (urlPath === '/topapi/v2/user/get') {
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: {
              errcode: 0,
              result: { userid: 'u-9', name: '无部门用户', status: 'left', dept_id_list: 'bad' },
            },
            text: '{}',
          };
        }
        throw new Error('unexpected');
      },
    });
    const user = await adapter.resolveDirectoryUser('corp', 'union-9');
    expect(user.deptIds).toEqual([]);
    expect(user.title).toBe('');
    expect(user.status).toBe('left');
  });

  it('分页游标缺失 → ORG-3001；时钟偏差 → AUTH-2011', async () => {
    const cursor = await makeAdapter(['cursor-missing']);
    await expect(cursor.listMembers('corp', 1, 0)).rejects.toMatchObject({ code: 'ORG-3001' });

    const skewed = await makeAdapter(['clock-skew']);
    await expect(
      skewed.exchangeCode({ appKey: 'a', appSecret: 'b', code: 'c' }),
    ).rejects.toMatchObject({ code: 'AUTH-2011' });
  });

  it('接受注入路径 0 命中时按网络不可达处理', async () => {
    const adapter = await makeAdapter();
    await expect(adapter.listDepartments('corp', 999)).rejects.toMatchObject({ code: 'AUTH-2002' });
  });
});

describe('MockTransport', () => {
  it('延迟可被取消，转成 aborted 而非 timeout', async () => {
    const transport = createMockTransport(profile, { clock: abortedClock() });
    const controller = new AbortController();
    await expect(
      transport.request({
        method: 'POST',
        url: profile.manifest.oauth.userTokenUrl,
        headers: {},
        body: { grantType: 'authorization_code' },
        timeoutMs: 10_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'TransportError', kind: 'aborted' });
  });

  it('超时剧本返回 timeout', async () => {
    const transport = createMockTransport(profile, { clock: clockAt(), faultIds: ['timeout'] });
    await expect(
      transport.request({
        method: 'POST',
        url: profile.manifest.oauth.userTokenUrl,
        headers: {},
        body: { grantType: 'authorization_code' },
        timeoutMs: 10_000,
      }),
    ).rejects.toMatchObject({ name: 'TransportError', kind: 'timeout' });
  });

  it('未激活的故障剧本不会影响回放', async () => {
    const transport = createMockTransport(profile, { clock: clockAt() });
    const response = await transport.request({
      method: 'POST',
      url: profile.manifest.oauth.userTokenUrl,
      headers: {},
      body: { grantType: 'authorization_code' },
      timeoutMs: 10_000,
    });
    expect(response.status).toBe(200);
  });
});

describe('FetchTransport', () => {
  async function withServer(
    handler: http.RequestListener,
    run: (base: string) => Promise<void>,
  ): Promise<void> {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    try {
      await run(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('发送 JSON 并解析 JSON 响应', async () => {
    await withServer(
      (request, response) => {
        expect(request.method).toBe('POST');
        let body = '';
        request.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8');
        });
        request.on('end', () => {
          expect(body).toContain('grantType');
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ ok: true }));
        });
      },
      async (base) => {
        const transport = createFetchTransport();
        const result = await transport.request({
          method: 'POST',
          url: `${base}/token`,
          headers: {},
          body: { grantType: 'authorization_code' },
          timeoutMs: 1000,
        });
        expect(result.status).toBe(200);
        expect(result.body).toEqual({ ok: true });
      },
    );
  });

  it('非 JSON 响应保留 text、不猜 body', async () => {
    await withServer(
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('hello');
      },
      async (base) => {
        const result = await createFetchTransport().request({
          method: 'GET',
          url: `${base}/x`,
          headers: {},
          timeoutMs: 1000,
        });
        expect(result.text).toBe('hello');
        expect(result.body).toBeUndefined();
      },
    );
  });

  it('超时与取消分别映射', async () => {
    await withServer(
      (_request, response) => {
        setTimeout(() => {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{}');
        }, 60);
      },
      async (base) => {
        const transport = createFetchTransport();
        await expect(
          transport.request({
            method: 'GET',
            url: `${base}/slow`,
            headers: {},
            timeoutMs: 10,
          }),
        ).rejects.toMatchObject({ kind: 'timeout' });

        const controller = new AbortController();
        const pending = transport.request({
          method: 'GET',
          url: `${base}/slow`,
          headers: {},
          timeoutMs: 1000,
          signal: controller.signal,
        });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
      },
    );
  });

  it('连接失败映射为 network', async () => {
    await expect(
      createFetchTransport().request({
        method: 'GET',
        url: 'http://127.0.0.1:1/never',
        headers: {},
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('LoopbackReceiver', () => {
  it('接收 code/state，页面不反射授权码', async () => {
    const receiver = createLoopbackReceiver({
      redirectPath: '/auth/callback',
      clock: systemClock,
      timeoutMs: 5000,
    });
    const { redirectUri } = await receiver.start();
    const waiting = receiver.waitForCallback(new AbortController().signal);
    const response = await fetch(`${redirectUri}?code=mock-code&state=state-1`);
    const html = await response.text();
    expect(html).toContain('登录完成');
    expect(html).not.toContain('mock-code');
    await expect(waiting).resolves.toMatchObject({ code: 'mock-code', state: 'state-1' });
    await receiver.close();
  });

  it('错误回调与未知路径', async () => {
    const receiver = createLoopbackReceiver({
      redirectPath: '/auth/callback',
      clock: systemClock,
      timeoutMs: 5000,
    });
    const { redirectUri } = await receiver.start();
    const waiting = receiver.waitForCallback(new AbortController().signal);
    const failure = await fetch(`${redirectUri}?error=access_denied&state=s`);
    expect(await failure.text()).toContain('登录未完成');
    await expect(waiting).resolves.toMatchObject({ error: 'access_denied' });

    const missing = await fetch(redirectUri.replace('/auth/callback', '/other'));
    expect(missing.status).toBe(404);
    await receiver.close();
  });

  it('超时与取消', async () => {
    const timeout = createLoopbackReceiver({
      redirectPath: '/auth/callback',
      clock: clockAt(),
      timeoutMs: 10,
    });
    await timeout.start();
    await expect(timeout.waitForCallback(new AbortController().signal)).rejects.toThrow(
      'callback timeout',
    );
    await timeout.close();

    const cancel = createLoopbackReceiver({
      redirectPath: '/auth/callback',
      clock: systemClock,
      timeoutMs: 5000,
    });
    await cancel.start();
    const controller = new AbortController();
    controller.abort();
    await expect(cancel.waitForCallback(controller.signal)).rejects.toThrow('aborted');
    await cancel.close();
  });

  it('未启动即回调、重复启动与重复关闭均安全', async () => {
    const receiver = createLoopbackReceiver({
      redirectPath: '/auth/callback',
      clock: systemClock,
      timeoutMs: 5000,
    });
    await expect(receiver.waitForCallback(new AbortController().signal)).rejects.toThrow(
      '回环服务器未启动',
    );
    const first = await receiver.start();
    const second = await receiver.start();
    expect(second.redirectUri).toBe(first.redirectUri);
    await receiver.close();
    await receiver.close();
  });

  it('脚本化回环用于无浏览器用例', async () => {
    const receiver = createScriptedLoopback({ code: 'c', state: 's' });
    await expect(receiver.start()).resolves.toEqual({
      redirectUri: 'http://127.0.0.1:45678/auth/callback',
    });
    await expect(receiver.waitForCallback(new AbortController().signal)).resolves.toEqual({
      code: 'c',
      state: 's',
    });
    await receiver.close();
  });
});
