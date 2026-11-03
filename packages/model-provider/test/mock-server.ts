/**
 * 模型侧 live mock（仅测试使用，不进产品包）：按 fixtures profile 提供真实 HTTP/SSE，
 * 并复刻 spec/30 §3.6 控制面（target 白名单 + 故障闭集 + reset/state/health）。
 *
 * 作者：Sam（@sam）
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const FAULT_TYPES = [
  'rate_limit',
  'timeout',
  'disconnect',
  'malformed_chunk',
  'usage_missing',
  'auth_fail',
  'server_error',
  'slow_first_byte',
] as const;

export type ModelFaultType = (typeof FAULT_TYPES)[number];

interface FaultSpec {
  type: ModelFaultType;
  count: number;
  params: Record<string, unknown>;
}

interface Manifest {
  depId: string;
  profileId: string;
  contractVersion: string;
  endpointPath: string;
  model: string;
  usageInStream?: boolean;
}

interface Timing {
  firstByteDelayMs: number;
  interChunkMs: number;
  slowFirstByteMs: number;
  retryAfterSec: number;
  disconnectAfterFrames: number;
}

export interface ModelMockHandle {
  url: string;
  state(): { faults: FaultSpec[]; requests: number; lastPath: string | null; lastDelayMs: number };
  close(): Promise<void>;
}

function readJson<T>(dir: string, name: string): T {
  return JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;
}

function isFaultType(value: unknown): value is ModelFaultType {
  return typeof value === 'string' && (FAULT_TYPES as readonly string[]).includes(value);
}

function frame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function errorBody(code: string, message: string, requestId: string): string {
  return JSON.stringify({ code, message, requestId, details: {} });
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function startModelMockServer(profileDir: string): Promise<ModelMockHandle> {
  const manifest = readJson<Manifest>(profileDir, 'manifest.json');
  const timing = readJson<Timing>(profileDir, 'timing.json');
  const faults: FaultSpec[] = [];
  let requests = 0;
  let lastPath: string | null = null;
  let lastDelayMs = 0;

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(errorBody('ASTER-MODEL-UNKNOWN', 'mock 内部错误', 'mock'));
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';

    if (method === 'GET' && url.pathname === '/__mock/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, depId: manifest.depId, profileId: manifest.profileId }));
      return;
    }
    if (method === 'GET' && url.pathname === '/__mock/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ faults, requests, lastPath, lastDelayMs }));
      return;
    }
    if (method === 'POST' && url.pathname === '/__mock/control/reset') {
      faults.length = 0;
      requests = 0;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (method === 'POST' && url.pathname === '/__mock/control/fault') {
      const body = await readBody(req);
      const rejection = injectFault(body);
      res.writeHead(rejection === null ? 200 : 400, { 'content-type': 'application/json' });
      res.end(
        rejection === null
          ? JSON.stringify({ ok: true })
          : errorBody(rejection, '控制面拒绝', 'mock'),
      );
      return;
    }
    if (method === 'POST' && url.pathname === manifest.endpointPath) {
      requests += 1;
      lastPath = url.pathname;
      const body = await readBody(req);
      await streamCompletion(res, body);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(errorBody('ASTER-MODEL-BAD-REQUEST', '接口不存在', 'mock'));
  }

  /** 控制面：target 必须等于本依赖；type 必须落在闭集；count/params 做类型校验 */
  function injectFault(body: Record<string, unknown>): string | null {
    if (typeof body['target'] !== 'string' || body['target'] !== manifest.depId) {
      return 'MOCK-CONTROL-TARGET';
    }
    if (!isFaultType(body['type'])) return 'MOCK-CONTROL-FAULT';
    const count = body['count'];
    if (count !== undefined && (!Number.isInteger(count) || (count as number) < 1)) {
      return 'MOCK-CONTROL-PARAMS';
    }
    const params = body['params'];
    if (params !== undefined && (typeof params !== 'object' || params === null)) {
      return 'MOCK-CONTROL-PARAMS';
    }
    faults.push({
      type: body['type'],
      count: (count as number | undefined) ?? 1,
      params: (params as Record<string, unknown> | undefined) ?? {},
    });
    return null;
  }

  function consume(): FaultSpec | null {
    const spec = faults[0];
    if (spec === undefined) return null;
    if (spec.count <= 1) faults.shift();
    else spec.count -= 1;
    return spec;
  }

  async function streamCompletion(
    res: ServerResponse,
    body: Record<string, unknown>,
  ): Promise<void> {
    const spec = consume();
    if (spec !== null) {
      if (spec.type === 'auth_fail') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(errorBody('ASTER-MODEL-AUTH', '无效的 API Key', 'mock'));
        return;
      }
      if (spec.type === 'server_error') {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(errorBody('ASTER-MODEL-SERVER', '上游维护中', 'mock'));
        return;
      }
      if (spec.type === 'rate_limit') {
        const seconds = Number(spec.params['retryAfterSec'] ?? timing.retryAfterSec);
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after': String(seconds),
        });
        res.end(errorBody('ASTER-MODEL-RATE-LIMIT', '请求过于频繁', 'mock'));
        return;
      }
      if (spec.type === 'timeout') {
        // 不写响应：由客户端 AbortSignal 触发首字节超时
        return;
      }
    }

    const slowMs =
      spec?.type === 'slow_first_byte'
        ? Number(spec.params['delayMs'] ?? timing.slowFirstByteMs)
        : timing.firstByteDelayMs;
    lastDelayMs = slowMs;
    if (slowMs > 0) await delay(slowMs);
    if (spec?.type === 'timeout') return;

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });

    const frames = buildFrames(body, spec);
    const brokenAt =
      spec?.type === 'malformed_chunk' ? Number(spec.params['afterFrames'] ?? 1) : -1;
    const cutAt =
      spec?.type === 'disconnect'
        ? Number(spec.params['afterFrames'] ?? timing.disconnectAfterFrames)
        : -1;

    for (let index = 0; index < frames.length; index += 1) {
      if (index > 0 && timing.interChunkMs > 0) await delay(timing.interChunkMs);
      res.write(frames[index]);
      // 畸形分片：先产出 N 个合法帧，再写入非法 JSON 并断开
      if (brokenAt >= 0 && index + 1 >= brokenAt) {
        res.write('data: {"choices":[{"index":0,"delta":{"content":"坏"}}],不是合法 JSON\n\n');
        res.end();
        return;
      }
      // 模拟中断：写入 N 个帧后正常关闭但不发 [DONE]
      if (cutAt >= 0 && index + 1 >= cutAt) {
        res.end();
        return;
      }
    }
    res.end();
  }

  /** 正常流可由 body 控制回显文本，便于断言；usage 按 profile 能力给出 */
  function buildFrames(body: Record<string, unknown>, spec: FaultSpec | null): string[] {
    const echo = typeof body['echo'] === 'string' ? body['echo'] : '你好，世界';
    const withUsage = manifest.usageInStream !== false && spec?.type !== 'usage_missing';
    const frames = [
      frame({ choices: [{ index: 0, delta: { content: echo.slice(0, 2) }, finish_reason: null }] }),
      frame({ choices: [{ index: 0, delta: { content: echo.slice(2) }, finish_reason: 'stop' }] }),
    ];
    if (withUsage) {
      frames[1] = frame({
        choices: [{ index: 0, delta: { content: echo.slice(2) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 4, prompt_cache_hit_tokens: 0 },
      });
    }
    // 断流剧本里上游还没来得及给出 finish_reason，全部保持 null
    if (spec?.type === 'disconnect') {
      frames[0] = frame({
        choices: [{ index: 0, delta: { content: echo.slice(0, 2) }, finish_reason: null }],
      });
      frames[1] = frame({
        choices: [{ index: 0, delta: { content: echo.slice(2) }, finish_reason: null }],
      });
    }
    frames.push('data: [DONE]\n\n');
    return frames;
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('mock 端口分配失败');

  return {
    url: `http://127.0.0.1:${address.port}`,
    state: () => ({ faults, requests, lastPath }),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    },
  };
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of req) raw += String(chunk);
  if (raw === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
