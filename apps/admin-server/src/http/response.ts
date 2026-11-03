/**
 * 响应与请求体的底层写出。
 * 所有响应都带 `x-trace-id`：前端 HttpApiError 在 body 无 traceId 时回落到该响应头。
 * 作者：Sam（@sam）
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  traceId: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    'x-trace-id': traceId,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

export function sendHtml(res: ServerResponse, status: number, html: string, traceId: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(html)),
    'x-trace-id': traceId,
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

export function sendRedirect(
  res: ServerResponse,
  location: string,
  traceId: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  res.writeHead(302, {
    Location: location,
    'x-trace-id': traceId,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end();
}

/** 读取 JSON 请求体；超过上限直接中断，不做「截断后照常解析」 */
export async function readJsonBody(req: IncomingMessage, limitBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.byteLength;
    if (size > limitBytes) throw new Error('请求体超过上限');
    chunks.push(buffer);
  }
  if (size === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
