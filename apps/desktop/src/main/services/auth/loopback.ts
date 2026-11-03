/**
 * 本地回环接收授权结果。
 *
 * 真实实现：监听 127.0.0.1 随机端口，仅接受预设 path，响应体为固定 HTML
 * （绝不反射 code/state，避免 XSS 与 token 泄漏）。
 * 测试实现：脚本化回调，直接返回构造好的 query 参数。
 *
 * 作者：Sam（@sam）
 */
import http from 'node:http';

import type { Clock } from './types.js';

export interface CallbackParams {
  readonly code?: string;
  readonly state?: string;
  readonly error?: string;
  readonly errorDescription?: string;
}

export interface LoopbackReceiver {
  start(): Promise<{ redirectUri: string }>;
  waitForCallback(signal: AbortSignal): Promise<CallbackParams>;
  close(): Promise<void>;
}

export interface LoopbackOptions {
  readonly redirectPath: string;
  readonly clock: Clock;
  readonly timeoutMs?: number;
  readonly host?: string;
}

function parseCallback(url: string | undefined): CallbackParams | undefined {
  if (url === undefined) return undefined;
  const parsed = new URL(url, 'http://127.0.0.1');
  const params = parsed.searchParams;
  const code = params.get('code');
  const state = params.get('state');
  const error = params.get('error');
  const errorDescription = params.get('error_description');
  return {
    ...(code === null ? {} : { code }),
    ...(state === null ? {} : { state }),
    ...(error === null ? {} : { error }),
    ...(errorDescription === null ? {} : { errorDescription }),
  };
}

const SUCCESS_HTML =
  '<!doctype html><meta charset="utf-8"><title>登录完成</title><p>登录完成，可以关闭此页面。</p>';
const FAILURE_HTML =
  '<!doctype html><meta charset="utf-8"><title>登录未完成</title><p>登录未完成，请回到应用重试。</p>';

export function createLoopbackReceiver(options: LoopbackOptions): LoopbackReceiver {
  const host = options.host ?? '127.0.0.1';
  const timeoutMs = options.timeoutMs ?? 120_000;
  let server: http.Server | undefined;
  let redirectUri: string | undefined;
  let pending: ((params: CallbackParams) => void) | undefined;
  let received: CallbackParams | undefined;

  function handleRequest(request: http.IncomingMessage, response: http.ServerResponse): void {
    const params = parseCallback(request.url);
    const expectedPath = options.redirectPath;
    const pathname =
      request.url === undefined ? '' : new URL(request.url, `http://${host}`).pathname;
    if (pathname !== expectedPath) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }
    if (params === undefined) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('bad request');
      return;
    }
    const failed = params.error !== undefined || params.code === undefined;
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(failed ? FAILURE_HTML : SUCCESS_HTML);
    received = params;
    pending?.(params);
    pending = undefined;
  }

  return {
    async start(): Promise<{ redirectUri: string }> {
      if (redirectUri !== undefined) return { redirectUri };
      const instance = http.createServer(handleRequest);
      server = instance;
      await new Promise<void>((resolve, reject) => {
        instance.once('error', reject);
        instance.listen(0, host, () => resolve());
      });
      const address = instance.address();
      if (address === null || typeof address === 'string') {
        throw new Error('回环端口分配失败');
      }
      redirectUri = `http://${host}:${address.port}${options.redirectPath}`;
      return { redirectUri };
    },

    async waitForCallback(signal: AbortSignal): Promise<CallbackParams> {
      if (redirectUri === undefined) throw new Error('回环服务器未启动');
      if (signal.aborted) throw new Error('aborted');
      if (received !== undefined) {
        const buffered = received;
        received = undefined;
        return buffered;
      }
      const timerController = new AbortController();
      const callback = new Promise<CallbackParams>((resolve) => {
        pending = (params): void => {
          timerController.abort();
          resolve(params);
        };
      });
      const timeout = options.clock.sleep(timeoutMs, timerController.signal).then((): never => {
        throw new Error('callback timeout');
      });
      return Promise.race([callback, timeout]);
    },

    async close(): Promise<void> {
      pending = undefined;
      received = undefined;
      if (server === undefined) return;
      const closing = server;
      server = undefined;
      await new Promise<void>((resolve) => {
        closing.close(() => resolve());
      });
    },
  };
}

export function createScriptedLoopback(
  params: CallbackParams | Promise<CallbackParams>,
): LoopbackReceiver {
  return {
    start: async (): Promise<{ redirectUri: string }> => ({
      redirectUri: 'http://127.0.0.1:45678/auth/callback',
    }),
    waitForCallback: async (): Promise<CallbackParams> => params,
    close: async (): Promise<void> => Promise.resolve(),
  };
}
