/**
 * 独立 HTTP 服务形态（spec/30 §3.1）：用于 E2E/联调走真实网络栈。
 * 契约测试优先使用进程内 handle()，此处只做最薄的 JSON 适配。
 *
 * 作者：Sam（@sam）
 */
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MockIdentityService } from './mock-service.js';

export interface RunningMockServer {
  port: number;
  close(): Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
  if (chunks.length === 0) return null;
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function startMockIdentityServer(
  service: MockIdentityService,
  port = 0,
): Promise<RunningMockServer> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const body = await readBody(request);
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers[key] = value;
      }
      const result = service.handle({
        method: request.method ?? 'GET',
        path: request.url ?? '/',
        body,
        headers,
      });
      if (result.status === 0) {
        // 故障剧本 disconnect：直接断开连接，不发送任何字节
        request.socket.destroy();
        return;
      }
      const payload = result.body === null ? '' : JSON.stringify(result.body);
      response.writeHead(result.status, {
        ...result.headers,
        'content-length': String(Buffer.byteLength(payload)),
      });
      response.end(payload);
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          error: { message: 'mock 内部错误', type: 'server', param: null, code: 'AUTH-2012' },
        }),
      );
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address !== null ? address.port : port;
      resolve({
        port: actualPort,
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((error) => (error === undefined || error === null ? done() : fail(error)));
          }),
      });
    });
  });
}
