/**
 * 模型网关桥接（K1）。
 *
 * `apps/desktop/src/main/services/model-gateway` 是 M3 留下的最小端口镜像，
 * 这里把它与真正的 `@aster/model-provider` 适配器/传输接起来，避免修改 services/**（K3 所有权）。
 *
 * 作者：Sam（@sam）
 */
import {
  createDeepSeekAdapter,
  createPrivateOpenAiAdapter,
  type ChatMessage,
  type ChatRequest,
  type GatewayError as ProviderGatewayError,
  type ModelEndpoint,
  type ParseContext,
  type ProviderAdapter,
  type ProviderRequest,
  type ToolSchema,
  type Transport,
  type TransportResponse,
} from '@aster/model-provider';
import type {
  AdapterEvent,
  AdapterFactoryPort,
  EndpointConfig,
  GatewayAdapterPort,
  GatewayErrorPort,
  GatewayTransport,
  ProviderRequestPort,
} from '../services/model-gateway/types.js';

/** 缺省上下文窗口；设置记录未提供 contextWindowLimit 时使用，保持单一来源 */
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 32_768;

const DEFAULT_CAPABILITIES = {
  streaming: true,
  functionCalling: true,
  parallelToolCalls: false,
  toolChoice: 'auto',
  contextWindow: DEFAULT_CONTEXT_WINDOW_TOKENS,
  maxOutputTokens: 8_192,
  vision: false,
  reasoningContent: false,
  usageInStream: true,
  jsonMode: false,
} as const;

/** 设置记录/内置项 → provider 端点快照 */
export function toModelEndpoint(endpoint: EndpointConfig): ModelEndpoint {
  return {
    id: endpoint.id,
    provider: endpoint.provider === 'deepseek' ? 'deepseek' : 'openai-compatible',
    label: endpoint.label,
    baseUrl: endpoint.baseUrl,
    model: endpoint.model,
    ...(endpoint.keyRef !== undefined ? { keyRef: endpoint.keyRef } : {}),
    authStyle: endpoint.authStyle,
    ...(endpoint.authHeaderName !== undefined ? { authHeaderName: endpoint.authHeaderName } : {}),
    maxTokensField: 'max_tokens',
    contextWindow: endpoint.contextWindow,
    maxOutputTokens: endpoint.maxOutputTokens,
    capabilities: DEFAULT_CAPABILITIES,
    dataClass: 'private',
    enabled: endpoint.enabled,
    ...(endpoint.fullUrl === true ? { fullUrl: true } : {}),
  };
}

function adaptAdapter(provider: ProviderAdapter): GatewayAdapterPort {
  return {
    buildRequest(request, endpoint) {
      const chat: ChatRequest = {
        requestId: request.requestId,
        endpointId: request.endpointId,
        model: request.model,
        messages: request.messages as ChatMessage[],
        maxOutputTokens: request.maxOutputTokens,
        stream: true,
        metadata: {
          traceId: request.metadata.traceId,
          sessionId: request.metadata.sessionId,
          purpose: 'chat',
          ...(request.metadata.taskId !== undefined ? { taskId: request.metadata.taskId } : {}),
        },
        ...(request.attempt !== undefined ? { attempt: request.attempt } : {}),
        // 工具清单必须随请求下发，否则模型永远看不到工具（spec/57 §2）
        ...(request.tools !== undefined && request.tools.length > 0
          ? { tools: request.tools as ToolSchema[] }
          : {}),
      };
      return provider.buildRequest(
        chat,
        toModelEndpoint(endpoint),
      ) as unknown as ProviderRequestPort;
    },
    parseStream(chunks, ctx) {
      return provider.parseStream(
        chunks,
        ctx as unknown as ParseContext,
      ) as AsyncIterable<AdapterEvent>;
    },
    classifyError(error, httpStatus, ctx): GatewayErrorPort {
      const classified = provider.classifyError(
        error,
        httpStatus,
        ctx as unknown as ParseContext | undefined,
      ) as ProviderGatewayError;
      return {
        code: classified.code,
        errorClass: classified.errorClass,
        message: classified.message,
        retryableHint: classified.retryableHint,
        partial: classified.partial,
        receivedDeltas: classified.receivedDeltas,
        attempt: classified.attempt,
        ...(classified.httpStatus !== undefined ? { httpStatus: classified.httpStatus } : {}),
        ...(classified.retryAfterMs !== undefined ? { retryAfterMs: classified.retryAfterMs } : {}),
      };
    },
    estimateTokens(messages, tools) {
      return provider.estimateTokens(messages as ChatMessage[], tools as ToolSchema[]);
    },
  };
}

/** 传输层桥接：provider Transport 与网关 Transport 结构一致，仅做类型收敛 */
export function adaptTransport(transport: Transport): GatewayTransport {
  return {
    async open(request: ProviderRequestPort, signal: AbortSignal) {
      const response = await transport.open(request as unknown as ProviderRequest, signal);
      return response as unknown as TransportResponse & {
        readonly body: AsyncIterable<Uint8Array> | null;
      };
    },
  };
}

/** 适配器工厂：按端点 provider 选择 DeepSeek 或兼容 OpenAI 的实现 */
export function createAdapterFactory(transport: Transport): AdapterFactoryPort {
  const cache = new Map<string, GatewayAdapterPort>();
  return {
    create(endpoint: EndpointConfig): GatewayAdapterPort {
      const key = `${endpoint.provider}:${endpoint.id}`;
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      const provider =
        endpoint.provider === 'deepseek'
          ? createDeepSeekAdapter(transport)
          : createPrivateOpenAiAdapter(transport);
      const adapted = adaptAdapter(provider);
      cache.set(key, adapted);
      return adapted;
    },
  };
}
