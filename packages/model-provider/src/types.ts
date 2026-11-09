/**
 * Provider 统一类型（spec/14 §2、§3）。
 *
 * 约束：
 * - 本文件只定义结构，不实现逻辑；所有适配器共享同一套类型，避免各 Provider 各自造字段。
 * - `exactOptionalPropertyTypes` 生效，可选字段一律用 `?:` 且不显式赋 undefined。
 *
 * 作者：Sam（@sam）
 */

/** Provider 闭集（spec/14 §2.1）；企业网关本里程碑不实现 */
export type ProviderKind = 'deepseek' | 'openai-compatible';

/** 错误分类枚举（spec/14 §7.5），运行时重试决策的唯一依据 */
export type ErrorClass =
  | 'network'
  | 'timeout'
  | 'rate_limit'
  | 'auth'
  | 'quota'
  | 'bad_request'
  | 'context_overflow'
  | 'content_filter'
  | 'server'
  | 'cancelled'
  | 'unknown';

/** 终态原因；未知值不得当作 tool_calls（spec/14 §5.2） */
export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter';

export type ToolChoice = 'auto' | 'required' | 'none';

export interface ModelCapabilities {
  streaming: boolean;
  functionCalling: boolean;
  parallelToolCalls: boolean;
  toolChoice: 'auto' | 'required' | 'none' | 'unsupported';
  contextWindow: number;
  maxOutputTokens: number;
  vision: boolean;
  reasoningContent: boolean;
  usageInStream: boolean;
  jsonMode: boolean;
}

/** 端点配置（不可变快照）；密钥永远不在此结构中 */
export interface ModelEndpoint {
  id: string;
  provider: ProviderKind;
  label: string;
  baseUrl: string;
  model: string;
  keyRef?: string;
  authStyle: 'bearer' | 'header' | 'none';
  authHeaderName?: string;
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  contextWindow: number;
  maxOutputTokens: number;
  capabilities: ModelCapabilities;
  dataClass: 'private' | 'public';
  headers?: Readonly<Record<string, string>>;
  enabled: boolean;
  /** true=baseUrl 即完整请求地址（不再追加协议路径） */
  fullUrl?: boolean;
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; artifactRef: string; mime: string }
  | { type: 'file_ref'; path: string; startLine?: number; endLine?: number };

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: ChatRole;
  content: ContentPart[];
  name?: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type RequestPurpose = 'agent' | 'chat' | 'inline' | 'completion' | 'summarize' | 'probe';

export interface ChatRequest {
  requestId: string;
  endpointId: string;
  model: string;
  messages: ChatMessage[];
  tools?: ToolSchema[];
  toolChoice?: ToolChoice;
  temperature?: number;
  topP?: number;
  maxOutputTokens: number;
  stop?: string[];
  stream: boolean;
  metadata: { traceId: string; sessionId: string; purpose: RequestPurpose; taskId?: string };
  attempt?: number;
}

/** 网关归一化事件（spec/14 §2.5）；适配器只产出下列事件 */
export type GatewayEvent =
  | {
      type: 'gateway.started';
      requestId: string;
      endpointId: string;
      model: string;
      startedAt: number;
    }
  | { type: 'gateway.text_delta'; requestId: string; delta: string; index: number }
  | { type: 'gateway.reasoning_delta'; requestId: string; delta: string; index: number }
  | {
      type: 'gateway.tool_call_delta';
      requestId: string;
      index: number;
      id?: string;
      name?: string;
      argsDelta?: string;
    }
  | { type: 'gateway.tool_call_done'; requestId: string; call: ToolCall }
  | {
      type: 'gateway.usage';
      requestId: string;
      inputTokens: number;
      outputTokens: number;
      cachedTokens?: number;
      source: 'provider';
    }
  | {
      type: 'gateway.done';
      requestId: string;
      finishReason: FinishReason;
      durationMs: number;
      firstTokenMs?: number;
    };

/** 已脱敏的错误对象（spec/14 §3） */
export interface GatewayError {
  code: string;
  errorClass: ErrorClass;
  message: string;
  httpStatus?: number;
  retryableHint: boolean;
  retryAfterMs?: number;
  partial: boolean;
  receivedDeltas: number;
  attempt: number;
}

/** 传输层请求；认证头由网关注入，适配器不得自行读取密钥 */
export interface ProviderRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** 传输层响应；`body` 为字节流，交给 SSE 解析器处理分帧 */
export interface TransportResponse {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: AsyncIterable<Uint8Array> | null;
  text(): Promise<string>;
}

/** 传输层抽象：唯一可替换的仿真/真实边界（spec/30 §2.2） */
export interface Transport {
  open(request: ProviderRequest, signal: AbortSignal): Promise<TransportResponse>;
}

export interface Clock {
  now(): number;
}

export interface DiagnosticEvent {
  code: string;
  unknownFieldCount?: number;
}

/** 解析过程中的可变计数：partial 判定与首字延迟的唯一来源 */
export interface ParseState {
  receivedDeltas: number;
  firstTokenAt?: number;
}

export interface ParseContext {
  requestId: string;
  startedAt: number;
  attempt: number;
  clock: Clock;
  state: ParseState;
  onDiagnostic?: (event: DiagnosticEvent) => void;
}

export interface ProbeStepResult {
  step: 'P0' | 'P1' | 'P2' | 'P3' | 'P4';
  ok: boolean;
  detail?: string;
}

export interface ProbeResult {
  status: 'ok' | 'partial' | 'failed';
  capabilities: ModelCapabilities;
  steps: ProbeStepResult[];
}

export interface ProviderAdapter {
  readonly provider: ProviderKind;
  probe(endpoint: ModelEndpoint, signal: AbortSignal): Promise<ProbeResult>;
  buildRequest(request: ChatRequest, endpoint: ModelEndpoint): ProviderRequest;
  parseStream(chunks: AsyncIterable<Uint8Array>, ctx: ParseContext): AsyncIterable<GatewayEvent>;
  classifyError(error: unknown, httpStatus?: number, parseCtx?: ParseContext): GatewayError;
  estimateTokens(messages: ChatMessage[], tools: ToolSchema[]): number;
}
