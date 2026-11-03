/**
 * 真实传输层：唯一出网点。超时与取消在这里统一转换，业务层只看到 TransportError。
 *
 * 作者：Sam（@sam）
 */
import type { HttpRequest, HttpResponse, HttpTransport } from './types.js';
import { TransportError } from './types.js';

export interface FetchTransportOptions {
  /** 测试可注入替身；生产使用全局 fetch */
  readonly fetchImpl?: typeof fetch;
}

function isJsonResponse(headers: Readonly<Record<string, string>>): boolean {
  const contentType = headers['content-type'] ?? '';
  return contentType.includes('json');
}

function parseBody(text: string, headers: Readonly<Record<string, string>>): unknown {
  if (!isJsonResponse(headers) || text.trim() === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
}

export function createFetchTransport(options: FetchTransportOptions = {}): HttpTransport {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    async request(request: HttpRequest): Promise<HttpResponse> {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, request.timeoutMs);
      const onCallerAbort = (): void => controller.abort();
      request.signal?.addEventListener('abort', onCallerAbort, { once: true });
      try {
        const headers: Record<string, string> = { ...request.headers };
        const init: RequestInit = {
          method: request.method,
          headers,
          signal: controller.signal,
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        };
        if (request.body !== undefined) headers['content-type'] = 'application/json';
        const response = await fetchImpl(request.url, init);
        const record = headersToRecord(response.headers);
        const text = await response.text();
        return {
          status: response.status,
          headers: record,
          body: parseBody(text, record),
          text,
        };
      } catch (error) {
        if (request.signal?.aborted === true) {
          throw new TransportError('aborted', 'caller aborted');
        }
        if (timedOut) {
          throw new TransportError('timeout', `timeout after ${request.timeoutMs}ms`);
        }
        throw new TransportError(
          'network',
          error instanceof Error ? error.message : 'network request failed',
        );
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}
