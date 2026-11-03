/**
 * 钉钉登录回调端点：固定端口 + 可配置 redirect_uri 的验证。
 *
 * 覆盖验收要求的五组：①固定端口真实监听 ②端口占用显式失败 ③覆盖地址优先
 * ④非法配置启动期拒绝（含装配链路） ⑤未配置时默认地址字符串。
 *
 * 作者：Sam（@sam）
 */
import http from 'node:http';

import { describe, expect, it } from 'vitest';

import { isDomainError } from './auth-errors.js';
import {
  CALLBACK_HOST_ENV,
  CALLBACK_PORT_ENV,
  CALLBACK_REDIRECT_URI_ENV,
  DEFAULT_CALLBACK_HOST,
  DEFAULT_CALLBACK_PORT,
  resolveCallbackEndpoint,
} from './callback-endpoint.js';
import { createLoopbackReceiver } from './loopback.js';
import { systemClock } from './types.js';

const REDIRECT_PATH = '/auth/callback';

/** 取一个当前空闲端口，再释放，用于固定端口监听用例 */
async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('端口探测失败');
  return address.port;
}

function expectAuth2013(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(isDomainError(error)).toBe(true);
    expect((error as { code?: string }).code).toBe('AUTH-2013');
    return;
  }
  throw new Error('期望抛出 AUTH-2013，但没有抛出');
}

describe('⑤ 回调端点默认值', () => {
  it('未配置时为 http://127.0.0.1:53682/auth/callback', () => {
    const callback = resolveCallbackEndpoint(REDIRECT_PATH, {});
    expect(callback).toEqual({
      host: DEFAULT_CALLBACK_HOST,
      port: DEFAULT_CALLBACK_PORT,
      redirectUri: undefined,
      effectiveRedirectUri: 'http://127.0.0.1:53682/auth/callback',
      source: 'fixed-port',
    });
  });

  it('端口与 host 均可通过环境变量覆盖（仍拼回环地址）', () => {
    const callback = resolveCallbackEndpoint(REDIRECT_PATH, {
      [CALLBACK_PORT_ENV]: '54001',
      [CALLBACK_HOST_ENV]: '0.0.0.0',
    });
    expect(callback.effectiveRedirectUri).toBe('http://0.0.0.0:54001/auth/callback');
    expect(callback.source).toBe('fixed-port');
  });
});

describe('③ 完整 redirect_uri 覆盖', () => {
  it('设置 ASTER_IDP_DINGTALK_REDIRECT_URI 后不再拼回环地址，并按原值使用', () => {
    const callback = resolveCallbackEndpoint(REDIRECT_PATH, {
      [CALLBACK_REDIRECT_URI_ENV]: 'https://id.example.com/auth/callback',
    });
    expect(callback.redirectUri).toBe('https://id.example.com/auth/callback');
    expect(callback.effectiveRedirectUri).toBe('https://id.example.com/auth/callback');
    expect(callback.effectiveRedirectUri).not.toContain('127.0.0.1');
    expect(callback.source).toBe('override');
  });

  it('覆盖地址生效时仍真实监听固定端口，只是对外公布域名地址', async () => {
    const port = await freePort();
    const receiver = createLoopbackReceiver({
      redirectPath: REDIRECT_PATH,
      clock: systemClock,
      host: DEFAULT_CALLBACK_HOST,
      port,
      redirectUri: 'https://id.example.com/auth/callback',
    });
    const { redirectUri } = await receiver.start();
    // 对外公布的是覆盖地址，不再拼 127.0.0.1
    expect(redirectUri).toBe('https://id.example.com/auth/callback');

    // 服务端仍必须在本机固定端口监听（否则反向代理无处转发，登录回调永远收不到）
    const response = await fetch(`http://127.0.0.1:${port}${REDIRECT_PATH}?code=c&state=s`);
    expect(response.status).toBe(200);
    await receiver.close();
  });
});

describe('④ 非法配置在启动期拒绝（AUTH-2013）', () => {
  it('相对地址被拒', () => {
    expectAuth2013(() =>
      resolveCallbackEndpoint(REDIRECT_PATH, {
        [CALLBACK_REDIRECT_URI_ENV]: '/auth/callback',
      }),
    );
  });

  it('非 http(s) 协议（ftp://）被拒', () => {
    expectAuth2013(() =>
      resolveCallbackEndpoint(REDIRECT_PATH, {
        [CALLBACK_REDIRECT_URI_ENV]: 'ftp://example.com/auth/callback',
      }),
    );
  });

  it('缺少 /auth/callback 路径被拒', () => {
    expectAuth2013(() =>
      resolveCallbackEndpoint(REDIRECT_PATH, {
        [CALLBACK_REDIRECT_URI_ENV]: 'https://example.com/other',
      }),
    );
  });

  it('带账号信息的地址被拒', () => {
    expectAuth2013(() =>
      resolveCallbackEndpoint(REDIRECT_PATH, {
        [CALLBACK_REDIRECT_URI_ENV]: 'https://user:pass@example.com/auth/callback',
      }),
    );
  });

  it('端口越界/非数字被拒', () => {
    for (const value of ['0', '65536', '-1', 'abc', '53682abc']) {
      expectAuth2013(() => resolveCallbackEndpoint(REDIRECT_PATH, { [CALLBACK_PORT_ENV]: value }));
    }
  });

  it('host 带 scheme/路径被拒', () => {
    expectAuth2013(() =>
      resolveCallbackEndpoint(REDIRECT_PATH, { [CALLBACK_HOST_ENV]: 'http://127.0.0.1' }),
    );
  });
});

describe('① 固定端口真实监听', () => {
  it('listen 在非 0 固定端口，redirect_uri 使用该端口且回调可达', async () => {
    const port = await freePort();
    const receiver = createLoopbackReceiver({
      redirectPath: REDIRECT_PATH,
      clock: systemClock,
      host: DEFAULT_CALLBACK_HOST,
      port,
    });
    const { redirectUri } = await receiver.start();
    expect(port).not.toBe(0);
    expect(redirectUri).toBe(`http://127.0.0.1:${port}/auth/callback`);

    const response = await fetch(`${redirectUri}?code=mock-code&state=mock-state`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('登录完成');
    await receiver.close();
  });
});

describe('② 端口占用显式失败', () => {
  it('端口被占用时抛 AUTH-2013（detail 含 EADDRINUSE），不回落到随机端口', async () => {
    const occupied = http.createServer();
    await new Promise<void>((resolve) => occupied.listen(0, '127.0.0.1', () => resolve()));
    const address = occupied.address();
    if (address === null || typeof address === 'string') throw new Error('端口占用准备失败');

    const receiver = createLoopbackReceiver({
      redirectPath: REDIRECT_PATH,
      clock: systemClock,
      host: DEFAULT_CALLBACK_HOST,
      port: address.port,
    });
    const error: unknown = await receiver.start().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(isDomainError(error)).toBe(true);
    expect((error as { code?: string }).code).toBe('AUTH-2013');
    expect(String((error as { cause?: unknown }).cause)).toContain('EADDRINUSE');

    await receiver.close();
    await new Promise<void>((resolve) => occupied.close(() => resolve()));
  });
});
