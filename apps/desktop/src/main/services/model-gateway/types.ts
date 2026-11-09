/**
 * 主进程模型网关端口定义（spec/14 §2）。
 *
 * 说明：本文件是网关与 Provider 适配器/设置仓库之间的注入契约。
 * M3 内无法使用 `@aster/model-provider` 包入口（根 tsconfig 路径与包依赖不在可写范围），
 * 因此保留最小结构镜像，待接线任务合并后替换为包类型。
 * 已登记于 reports/M3-MDL/<runId>/contract-requests.md。
 *
 * 作者：Sam（@sam）
 */
export interface EndpointConfig {
  id: string;
  provider: string;
  label: string;
  baseUrl: string;
  model: string;
  keyRef?: string;
  /** 授权端点声明的上下文窗口（只读能力值，未探测时缺省） */
  contextWindowLimit?: number;
  authStyle: 'bearer' | 'header' | 'none';
  authHeaderName?: string;
  enabled: boolean;
  maxOutputTokens: number;
  /** 上下文窗口（token）；请求前预算闸的唯一来源，不在调用点硬编码 */
  contextWindow: number;
  /** true=baseUrl 即完整请求地址，不再追加 `/chat/completions`（自定义模型表单的“完整 URL”开关） */
  fullUrl?: boolean;
  /** 端点来源：预置或用户自定义（列表展示用） */
  source?: 'preset' | 'user';
}

export interface GatewayChatRequest {
  requestId: string;
  endpointId: string;
  model: string;
  messages: unknown[];
  tools?: unknown[];
  maxOutputTokens: number;
  metadata: { traceId: string; sessionId: string; purpose: string; taskId?: string };
  attempt?: number;
}

export interface ProviderRequestPort {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface ParseContextPort {
  requestId: string;
  startedAt: number;
  attempt: number;
  clock: { now(): number };
  state: { receivedDeltas: number; firstTokenAt?: number };
  onDiagnostic?: (event: { code: string; unknownFieldCount?: number }) => void;
}

export interface GatewayErrorPort {
  code: string;
  errorClass: string;
  message: string;
  retryableHint: boolean;
  partial: boolean;
  receivedDeltas: number;
  attempt: number;
  httpStatus?: number;
  retryAfterMs?: number;
}

/** 适配器产出的归一化事件；字段按 spec/14 §2.5 对齐 */
export interface AdapterEvent {
  type: string;
  requestId: string;
  [key: string]: unknown;
}

export interface GatewayAdapterPort {
  buildRequest(request: GatewayChatRequest, endpoint: EndpointConfig): ProviderRequestPort;
  parseStream(
    chunks: AsyncIterable<Uint8Array>,
    ctx: ParseContextPort,
  ): AsyncIterable<AdapterEvent>;
  classifyError(error: unknown, httpStatus?: number, ctx?: ParseContextPort): GatewayErrorPort;
  estimateTokens(messages: unknown[], tools: unknown[]): number;
}

export interface GatewayEvent {
  type: string;
  requestId: string;
  [key: string]: unknown;
}

export interface GatewayTransportResponse {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array> | null;
  text(): Promise<string>;
}

export interface GatewayTransport {
  open(request: ProviderRequestPort, signal: AbortSignal): Promise<GatewayTransportResponse>;
}

export interface EndpointRegistry {
  get(endpointId: string): EndpointConfig | undefined;
}

/** 设置仓库的密钥解析端口；返回 null 表示未配置密钥 */
export interface SecretResolverPort {
  resolve(endpoint: EndpointConfig): Promise<string | null>;
}

export interface AdapterFactoryPort {
  create(endpoint: EndpointConfig): GatewayAdapterPort;
}

export interface UsageRecord {
  requestId: string;
  endpointId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  source: 'provider' | 'estimated';
  status: 'success' | 'error' | 'cancelled' | 'partial';
  startedAt: number;
  latencyMs: number;
  firstTokenMs?: number;
  attempt: number;
  httpStatus?: number;
  errorCode?: string;
  traceId: string;
  sessionId: string;
  purpose: string;
}

export interface UsageSinkPort {
  record(record: UsageRecord): void;
}

export interface GatewayLogEvent {
  level: 'info' | 'warn';
  code: string;
  requestId: string;
  endpointId: string;
  message: string;
  fields?: Record<string, string | number | boolean>;
}

export interface GatewayLoggerPort {
  log(event: GatewayLogEvent): void;
}

export interface EgressPolicy {
  /** 允许的域名白名单；回环地址必须显式列出 */
  allowedHosts: string[];
}

/**
 * 流式超时阈值（spec/14 §7.3、spec/12 §5.2）。
 * 注入点：默认 30s 首字节 / 60s 空闲；测试注入毫秒级阈值，
 * 以验证网关自身的计时器（而不是测试侧 AbortSignal 模拟）。
 */
export interface StreamTimers {
  /** 首字节守卫：transport.open 返回后至首个上游 chunk/事件到达 */
  firstByteMs: number;
  /** 流空闲超时：首个 chunk/事件后开始，每收到一个 chunk 重置 */
  idleMs: number;
}

export interface GatewayDeps {
  endpoints: EndpointRegistry;
  secrets: SecretResolverPort;
  adapters: AdapterFactoryPort;
  transport: GatewayTransport;
  usage: UsageSinkPort;
  logger: GatewayLoggerPort;
  policy: EgressPolicy;
  clock: { now(): number };
  /** 未注入时按 DEFAULT_STREAM_TIMERS（30s / 60s） */
  streamTimers?: StreamTimers;
}
