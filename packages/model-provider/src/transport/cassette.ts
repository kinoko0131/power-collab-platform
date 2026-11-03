/**
 * Cassette 传输层：离线回放录制好的上游响应（spec/30 §3.6、spec/14 §8.4）。
 *
 * 设计要点：
 * - 请求按规范化 JSON 的 SHA-256 匹配，命中与否决定可重放性；未命中直接报错，绝不落真实网络。
 * - 分片按录制顺序回放，可选择注入 `timing`，配合 `VirtualClock` 断言首包与间隔时序。
 * - `chunks` 字段用于测试边界切分（半包、多字节字符截断、JSON 分片）。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { createGatewayError } from '../errors.js';
import type { Clock, ProviderRequest, Transport, TransportResponse } from '../types.js';

export interface CassetteTiming {
  firstByteDelayMs: number;
  interChunkMs: number;
}

/** 可推进的时钟：仅虚拟时钟实现，生产时钟不实现 advance */
export interface AdvancingClock extends Clock {
  advance(ms: number): void;
}

export interface CassetteRecord {
  id: string;
  requestHash: string;
  status: number;
  headers?: Record<string, string>;
  body?: string;
  frames?: string[];
  chunks?: string[];
  timing?: CassetteTiming;
}

/** 稳定序列化：键排序 + 数组保序，保证同一请求哈希跨版本一致 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function hashProviderRequest(request: ProviderRequest): string {
  const material = canonicalJson({
    method: request.method,
    url: request.url,
    body: request.body,
    headers: request.headers,
  });
  return createHash('sha256').update(material).digest('hex');
}

/** 解析 JSONL：每行一条记录，空行忽略 */
export function parseCassette(jsonl: string): CassetteRecord[] {
  return jsonl
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as CassetteRecord);
}

function chunksOf(record: CassetteRecord): string[] {
  if (record.chunks !== undefined) return record.chunks;
  if (record.frames !== undefined) return record.frames.map((frame) => `${frame}\n\n`);
  return [];
}

export interface CassetteTransportOptions {
  clock?: AdvancingClock;
  /** 未命中时的行为；默认抛错（fail-closed，禁止回落真实网络） */
  onMiss?: 'throw';
}

export class CassetteTransport implements Transport {
  private readonly byHash: Map<string, CassetteRecord>;

  constructor(
    records: CassetteRecord[],
    private readonly options: CassetteTransportOptions = {},
  ) {
    this.byHash = new Map(records.map((record) => [record.requestHash, record]));
  }

  async open(request: ProviderRequest, signal: AbortSignal): Promise<TransportResponse> {
    const record = this.byHash.get(hashProviderRequest(request));
    if (record === undefined) {
      throw createGatewayError({
        code: 'ASTER-MODEL-CASSETTE-MISS',
        message: 'cassette 未录制该请求（禁止回落真实网络）',
      });
    }
    if (signal.aborted) throw abortError();
    const chunks = chunksOf(record);
    const bodyText = record.body ?? chunks.join('');
    const clock = this.options.clock;
    const timing = record.timing;

    const body = (async function* (): AsyncGenerator<Uint8Array> {
      const encoder = new TextEncoder();
      for (let index = 0; index < chunks.length; index += 1) {
        if (signal.aborted) throw abortError();
        if (timing !== undefined && clock !== undefined) {
          clock.advance(index === 0 ? timing.firstByteDelayMs : timing.interChunkMs);
        }
        const chunk = chunks[index];
        if (chunk !== undefined) yield encoder.encode(chunk);
      }
    })();

    const response: TransportResponse = {
      status: record.status,
      headers: record.headers ?? {},
      body,
      text: async () => bodyText,
    };
    return response;
  }
}

/** 合成传输层：不依赖录制内容，只按给定分片与时序回放（时序测试专用） */
export function createTimedTransport(input: {
  chunks: string[];
  timing: CassetteTiming;
  clock: AdvancingClock;
  status?: number;
  headers?: Record<string, string>;
}): Transport {
  return {
    async open(request: ProviderRequest, signal: AbortSignal): Promise<TransportResponse> {
      if (signal.aborted) throw abortError();
      const bodyText = input.chunks.join('');
      const clock = input.clock;
      const body = (async function* (): AsyncGenerator<Uint8Array> {
        const encoder = new TextEncoder();
        for (let index = 0; index < input.chunks.length; index += 1) {
          if (signal.aborted) throw abortError();
          clock.advance(index === 0 ? input.timing.firstByteDelayMs : input.timing.interChunkMs);
          const chunk = input.chunks[index];
          if (chunk !== undefined) yield encoder.encode(chunk);
        }
      })();
      return {
        status: input.status ?? 200,
        headers: input.headers ?? {},
        body,
        text: async () => bodyText,
      };
    },
  };
}

function abortError(): Error {
  const error = new Error('请求已取消');
  error.name = 'AbortError';
  return error;
}
