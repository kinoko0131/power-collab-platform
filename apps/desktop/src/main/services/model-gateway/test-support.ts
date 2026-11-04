/**
 * 网关测试支撑：端点、假适配器、假传输、日志采集。
 *
 * 作者：Sam（@sam）
 */
import { GatewayError } from './errors.js';
import type {
  AdapterEvent,
  EndpointConfig,
  GatewayAdapterPort,
  GatewayDeps,
  GatewayEvent,
  GatewayLoggerPort,
  GatewayLogEvent,
  ProviderRequestPort,
  StreamTimers,
  UsageRecord,
} from './types.js';

export const SECRET = 'sk-gateway-test-0123456789abcdef';

export function endpointOf(overrides: Partial<EndpointConfig> = {}): EndpointConfig {
  return {
    id: 'dep.deepseek',
    provider: 'deepseek',
    label: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyRef: 'model.dep.deepseek.api_key',
    authStyle: 'bearer',
    enabled: true,
    contextWindow: 64_000,
    maxOutputTokens: 8192,
    ...overrides,
  };
}

export interface FakeAdapterOptions {
  events: AdapterEvent[];
  /** 在第 N 个事件前抛出（从 0 开始）；等于 events.length 表示流结束后抛 */
  throwAt?: number;
  thrown?: GatewayError;
  classifyWith?: (httpStatus?: number) => GatewayError;
  tokensPerCall?: number;
  lastRequest?: ProviderRequestPort;
  /** 首个事件前等待（模拟首字节迟迟不到） */
  firstEventDelayMs?: number;
  /** 相邻事件之间等待（模拟 chunk 间隔） */
  gapMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function fakeAdapter(options: FakeAdapterOptions): GatewayAdapterPort {
  const adapter: GatewayAdapterPort = {
    buildRequest(request, endpoint): ProviderRequestPort {
      const built: ProviderRequestPort = {
        url: `${endpoint.baseUrl}/chat/completions`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { model: request.model },
      };
      options.lastRequest = built;
      return built;
    },
    async *parseStream(_chunks: AsyncIterable<Uint8Array>, ctx): AsyncGenerator<AdapterEvent> {
      if (options.firstEventDelayMs !== undefined) await sleep(options.firstEventDelayMs);
      for (let index = 0; index < options.events.length; index += 1) {
        if (index > 0 && options.gapMs !== undefined) await sleep(options.gapMs);
        if (options.throwAt === index && options.thrown !== undefined) throw options.thrown;
        const event = options.events[index];
        if (event === undefined) continue;
        if (
          (event.type === 'gateway.text_delta' || event.type === 'gateway.reasoning_delta') &&
          typeof event['delta'] === 'string'
        ) {
          ctx.state.receivedDeltas += 1;
          if (ctx.state.firstTokenAt === undefined) ctx.state.firstTokenAt = ctx.clock.now();
        }
        yield event;
      }
      if (options.throwAt === options.events.length && options.thrown !== undefined)
        throw options.thrown;
    },
    classifyError(error, httpStatus): GatewayError {
      if (options.classifyWith !== undefined) return options.classifyWith(httpStatus);
      if (options.thrown !== undefined) return options.thrown;
      if (error instanceof GatewayError) return error;
      return new GatewayError({
        code: 'ASTER-MODEL-UNKNOWN',
        errorClass: 'unknown',
        message: '未知错误',
      });
    },
    estimateTokens(): number {
      return options.tokensPerCall ?? 10;
    },
  };
  return adapter;
}

export interface FakeTransportOptions {
  status?: number;
  bodyText?: string;
  fail?: Error;
  /** 2xx 但响应体为 null：模拟上游未返回可解析的流式响应体 */
  nullBody?: boolean;
}

export interface FakeTransport {
  transport: GatewayDeps['transport'];
  calls: ProviderRequestPort[];
  /** 网关是否 abort 过上游（用于验证超时会主动终止请求） */
  aborted: boolean;
}

export function fakeTransport(options: FakeTransportOptions = {}): FakeTransport {
  const calls: ProviderRequestPort[] = [];
  const handle: FakeTransport = {
    calls,
    aborted: false,
    transport: {
      async open(
        request,
        signal,
      ): Promise<{
        status: number;
        headers: Record<string, string>;
        body: AsyncIterable<Uint8Array> | null;
        text(): Promise<string>;
      }> {
        calls.push(request);
        signal.addEventListener(
          'abort',
          () => {
            handle.aborted = true;
          },
          { once: true },
        );
        if (options.fail !== undefined) throw options.fail;
        const status = options.status ?? 200;
        const bodyText = options.bodyText ?? '';
        const body = (async function* (): AsyncGenerator<Uint8Array> {
          if (status >= 200 && status < 300) yield new TextEncoder().encode(bodyText);
        })();
        return {
          status,
          headers: { 'content-type': 'application/json' },
          body: options.nullBody === true ? null : body,
          text: async () => bodyText,
        };
      },
    },
  };
  return handle;
}

export interface TestHarness {
  deps: GatewayDeps;
  logs: GatewayLogEvent[];
  usage: UsageRecord[];
  adapter: GatewayAdapterPort;
  transport: FakeTransport;
}

export function harnessOf(config: {
  endpoint?: EndpointConfig;
  adapter?: FakeAdapterOptions;
  transport?: FakeTransportOptions;
  secret?: string | null;
  allowedHosts?: string[];
  /** 毫秒级注入，验证网关自身计时器；缺省走 30s / 60s */
  timers?: StreamTimers;
}): TestHarness {
  const endpoint = config.endpoint ?? endpointOf();
  const adapter = fakeAdapter(config.adapter ?? { events: [] });
  const transport = fakeTransport(config.transport ?? {});
  const logs: GatewayLogEvent[] = [];
  const usage: UsageRecord[] = [];
  const logger: GatewayLoggerPort = {
    log(event): void {
      logs.push(event);
    },
  };
  const deps: GatewayDeps = {
    endpoints: {
      get(endpointId: string): EndpointConfig | undefined {
        return endpointId === endpoint.id ? endpoint : undefined;
      },
    },
    secrets: {
      async resolve(): Promise<string | null> {
        return config.secret === undefined ? SECRET : config.secret;
      },
    },
    adapters: {
      create(): GatewayAdapterPort {
        return adapter;
      },
    },
    transport: transport.transport,
    usage: {
      record(record): void {
        usage.push(record);
      },
    },
    logger,
    policy: { allowedHosts: config.allowedHosts ?? ['api.deepseek.com'] },
    clock: {
      now: (() => {
        let tick = 0;
        return (): number => {
          tick += 5;
          return tick;
        };
      })(),
    },
    ...(config.timers !== undefined ? { streamTimers: config.timers } : {}),
  };
  return { deps, logs, usage, adapter, transport };
}

export async function collectEvents(events: AsyncIterable<GatewayEvent>): Promise<GatewayEvent[]> {
  const output: GatewayEvent[] = [];
  for await (const event of events) output.push(event);
  return output;
}

export async function captureThrow(events: AsyncIterable<GatewayEvent>): Promise<unknown> {
  try {
    for await (const event of events) void event;
    return null;
  } catch (error) {
    return error;
  }
}
