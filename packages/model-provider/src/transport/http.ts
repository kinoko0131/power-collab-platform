/**
 * 真实 HTTP 传输：与 cassette 实现同一 `Transport` 端口，供 live mock 契约测试使用。
 * 生产接线时由主进程注入；本文件不做域名校验（出网白名单属于网关职责）。
 *
 * 作者：Sam（@sam）
 */
import type { ProviderRequest, Transport, TransportResponse } from '../types.js';

export interface HttpTransportOptions {
  /** 便于测试注入；默认使用全局 fetch */
  fetchImpl?: typeof fetch;
  /** 额外请求头（如 user-agent），认证头仍由调用方提供 */
  headers?: Record<string, string>;
}

export function createHttpTransport(options: HttpTransportOptions = {}): Transport {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  return {
    async open(request: ProviderRequest, signal: AbortSignal): Promise<TransportResponse> {
      const response = await fetchImpl(request.url, {
        method: request.method,
        headers: { ...options.headers, ...request.headers },
        body: JSON.stringify(request.body),
        signal,
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const body = response.body;
      return {
        status: response.status,
        headers,
        body:
          body === null
            ? null
            : {
                async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
                  const reader = body.getReader();
                  try {
                    while (true) {
                      const chunk = await reader.read();
                      if (chunk.done) return;
                      yield chunk.value;
                    }
                  } finally {
                    reader.releaseLock();
                  }
                },
              },
        text: (): Promise<string> => response.text(),
      };
    },
  };
}
