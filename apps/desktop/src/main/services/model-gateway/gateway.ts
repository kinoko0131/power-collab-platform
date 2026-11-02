/**
 * 网关主编排：主进程唯一出网点（spec/14 §2.2、§5）。
 *
 * 强制顺序：
 * 1. 端点必须来自注册表（`endpointId` 不能是 URL）；
 * 2. 出网白名单 / 协议校验；
 * 3. 密钥仅在本地变量中短暂存在，注入请求头后立即清零 Buffer；
 * 4. 记录用量（Provider 缺失时估算降级），失败也要落一条带状态与错误码的记录。
 *
 * 密钥、请求头、消息正文永远不进入日志与诊断。
 *
 * 作者：Sam（@sam）
 */
import { assertEndpointEgress } from './endpoint-guard.js';
import { GatewayError, isGatewayError } from './errors.js';
import { createRedactingLogger } from './redaction.js';
import { buildUsageRecord } from './usage.js';
import type {
  EndpointConfig,
  GatewayAdapterPort,
  GatewayChatRequest,
  GatewayDeps,
  GatewayEvent,
  GatewayTransportResponse,
  ParseContextPort,
  ProviderRequestPort,
} from './types.js';

function attachSecret(
  request: ProviderRequestPort,
  endpoint: EndpointConfig,
  secret: string,
): void {
  if (endpoint.authStyle === 'none') return;
  const buffer = Buffer.from(secret, 'utf8');
  try {
    if (endpoint.authStyle === 'bearer') {
      request.headers['authorization'] = `Bearer ${buffer.toString('utf8')}`;
    } else {
      request.headers[(endpoint.authHeaderName ?? 'x-api-key').toLowerCase()] =
        buffer.toString('utf8');
    }
  } finally {
    buffer.fill(0);
  }
}

function toGatewayError(
  error: unknown,
  adapter: GatewayAdapterPort,
  ctx: ParseContextPort,
): GatewayError {
  if (isGatewayError(error)) {
    return new GatewayError({
      code: error.code,
      errorClass: error.errorClass,
      message: error.message,
      retryableHint: error.retryableHint,
      partial: error.partial || ctx.state.receivedDeltas > 0,
      receivedDeltas: error.receivedDeltas || ctx.state.receivedDeltas,
      attempt: error.attempt,
      ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
    });
  }
  const classified = adapter.classifyError(error, undefined, ctx);
  return new GatewayError({
    code: classified.code,
    errorClass: classified.errorClass,
    message: classified.message,
    retryableHint: classified.retryableHint,
    partial: classified.partial,
    receivedDeltas: classified.receivedDeltas,
    attempt: classified.attempt,
    ...(classified.httpStatus !== undefined ? { httpStatus: classified.httpStatus } : {}),
  });
}

export async function* streamChat(
  deps: GatewayDeps,
  request: GatewayChatRequest,
  signal: AbortSignal,
): AsyncGenerator<GatewayEvent> {
  const startedAt = deps.clock.now();
  const attempt = request.attempt ?? 1;
  // 日志出口统一脱敏：调用方注入的 logger 可能直写文件/诊断包，不能依赖它自觉
  const logger = createRedactingLogger(deps.logger);
  const endpoint = deps.endpoints.get(request.endpointId);
  if (endpoint === undefined) {
    throw new GatewayError({
      code: 'ASTER-MODEL-ENDPOINT-UNKNOWN',
      errorClass: 'bad_request',
      message: '端点未注册，禁止直连任意 Base URL',
      attempt,
    });
  }
  if (!endpoint.enabled) {
    throw new GatewayError({
      code: 'ASTER-MODEL-ENDPOINT-UNKNOWN',
      errorClass: 'bad_request',
      message: '端点已禁用',
      attempt,
    });
  }
  assertEndpointEgress(endpoint, deps.policy);

  const secret = await deps.secrets.resolve(endpoint);
  if (secret === null || secret.trim() === '') {
    throw new GatewayError({
      code: 'ASTER-DEP-CREDENTIAL-MISSING',
      errorClass: 'auth',
      message: '端点未配置 API Key',
      attempt,
    });
  }

  const adapter = deps.adapters.create(endpoint);
  const ctx: ParseContextPort = {
    requestId: request.requestId,
    startedAt,
    attempt,
    clock: deps.clock,
    state: { receivedDeltas: 0 },
    onDiagnostic: (diagnostic) => {
      logger.log({
        level: 'warn',
        code: diagnostic.code,
        requestId: request.requestId,
        endpointId: endpoint.id,
        message: '上游响应存在未知字段或缺失终止标记',
        ...(diagnostic.unknownFieldCount !== undefined
          ? { fields: { unknownFieldCount: diagnostic.unknownFieldCount } }
          : {}),
      });
    },
  };

  const providerRequest = adapter.buildRequest(request, endpoint);
  attachSecret(providerRequest, endpoint, secret);

  yield {
    type: 'gateway.started',
    requestId: request.requestId,
    endpointId: endpoint.id,
    model: endpoint.model,
    startedAt,
  };
  logger.log({
    level: 'info',
    code: 'MODEL-REQUEST-START',
    requestId: request.requestId,
    endpointId: endpoint.id,
    message: '发起模型请求',
    fields: { model: endpoint.model, attempt },
  });

  let providerUsage: { input: number; output: number; cached?: number } | null = null;
  let text = '';
  let firstTokenMs: number | undefined;
  let recorded = false;

  const estimatedInput = (): number =>
    adapter.estimateTokens(request.messages, request.tools ?? []);
  const estimatedOutput = (): number =>
    adapter.estimateTokens([{ role: 'assistant', content: [{ type: 'text', text }] }], []);

  try {
    let response: GatewayTransportResponse;
    try {
      response = await deps.transport.open(providerRequest, signal);
    } catch (error) {
      throw toGatewayError(error, adapter, ctx);
    }
    if (response.status < 200 || response.status >= 300) {
      const raw = await response.text();
      let body: unknown = { error: { message: '上游错误响应无法解析' } };
      try {
        body = JSON.parse(raw);
      } catch {
        // 保留兜底错误对象，避免把原始响应体带进日志
      }
      throw adapter.classifyError({ body, headers: response.headers }, response.status, ctx);
    }
    if (response.body === null) {
      throw new GatewayError({
        code: 'ASTER-MODEL-STREAM-MALFORMED',
        errorClass: 'server',
        message: '上游未返回可解析的流式响应体',
        attempt,
      });
    }

    for await (const event of adapter.parseStream(response.body, ctx)) {
      if (event.type === 'gateway.usage') {
        const input = event['inputTokens'];
        const output = event['outputTokens'];
        if (typeof input === 'number' && typeof output === 'number') {
          providerUsage = { input, output };
          const cached = event['cachedTokens'];
          if (typeof cached === 'number') providerUsage.cached = cached;
        }
      } else if (event.type === 'gateway.text_delta' && typeof event['delta'] === 'string') {
        text += event['delta'];
      } else if (event.type === 'gateway.done' && typeof event['firstTokenMs'] === 'number') {
        firstTokenMs = event['firstTokenMs'];
      }
      yield event;
    }

    const latencyMs = deps.clock.now() - startedAt;
    if (firstTokenMs === undefined && ctx.state.firstTokenAt !== undefined) {
      firstTokenMs = ctx.state.firstTokenAt - startedAt;
    }
    deps.usage.record(
      buildUsageRecord({
        requestId: request.requestId,
        endpointId: endpoint.id,
        provider: endpoint.provider,
        model: endpoint.model,
        traceId: request.metadata.traceId,
        sessionId: request.metadata.sessionId,
        purpose: request.metadata.purpose,
        startedAt,
        latencyMs,
        attempt,
        status: 'success',
        source: providerUsage === null ? 'estimated' : 'provider',
        inputTokens: providerUsage?.input ?? estimatedInput(),
        outputTokens: providerUsage?.output ?? estimatedOutput(),
        ...(providerUsage?.cached !== undefined ? { cachedTokens: providerUsage.cached } : {}),
        ...(firstTokenMs !== undefined ? { firstTokenMs } : {}),
      }),
    );
    recorded = true;
    logger.log({
      level: 'info',
      code: 'MODEL-REQUEST-DONE',
      requestId: request.requestId,
      endpointId: endpoint.id,
      message: '模型请求完成',
      fields: { latencyMs, usageSource: providerUsage === null ? 'estimated' : 'provider' },
    });
  } catch (error) {
    const gatewayError = toGatewayError(error, adapter, ctx);
    const status =
      gatewayError.errorClass === 'cancelled'
        ? 'cancelled'
        : ctx.state.receivedDeltas > 0
          ? 'partial'
          : 'error';
    if (!recorded) {
      const latencyMs = deps.clock.now() - startedAt;
      deps.usage.record(
        buildUsageRecord({
          requestId: request.requestId,
          endpointId: endpoint.id,
          provider: endpoint.provider,
          model: endpoint.model,
          traceId: request.metadata.traceId,
          sessionId: request.metadata.sessionId,
          purpose: request.metadata.purpose,
          startedAt,
          latencyMs,
          attempt,
          status,
          source: providerUsage === null ? 'estimated' : 'provider',
          inputTokens: providerUsage?.input ?? estimatedInput(),
          outputTokens: providerUsage?.output ?? estimatedOutput(),
          ...(providerUsage?.cached !== undefined ? { cachedTokens: providerUsage.cached } : {}),
          ...(gatewayError.httpStatus !== undefined ? { httpStatus: gatewayError.httpStatus } : {}),
          errorCode: gatewayError.code,
        }),
      );
    }
    logger.log({
      level: 'warn',
      code: gatewayError.code,
      requestId: request.requestId,
      endpointId: endpoint.id,
      message: gatewayError.message,
      fields: { errorClass: gatewayError.errorClass, partial: gatewayError.partial },
    });
    throw gatewayError;
  }
}
