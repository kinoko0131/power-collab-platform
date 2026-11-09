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
import { buildUsageRecord, resolveSentModel } from './usage.js';
import type {
  AdapterEvent,
  EndpointConfig,
  GatewayAdapterPort,
  GatewayChatRequest,
  GatewayDeps,
  GatewayEvent,
  GatewayTransportResponse,
  ParseContextPort,
  ProviderRequestPort,
  StreamTimers,
} from './types.js';

/** 默认阈值：首字节 30s / 流空闲 60s（spec/14 §7.3、spec/12 §5.2） */
const DEFAULT_STREAM_TIMERS: StreamTimers = { firstByteMs: 30_000, idleMs: 60_000 };

type TimerKind = 'firstByte' | 'idle';

/**
 * 可重置的单次计时器。
 * - `fire`：到达阈值，调用方据此 abort 上游并抛出对应错误码；
 * - `reset`：收到新数据，唤醒正在等待的竞速后重新计时。
 */
interface ArmedTimer {
  promise: Promise<'fire' | 'reset'>;
  /** 重置：唤醒竞速但不判超时 */
  wake(): void;
  /** 正常收尾：清理定时器 */
  stop(): void;
}

function armTimer(ms: number, onFire: () => void): ArmedTimer {
  let settled = false;
  let fireResolve: (() => void) | null = null;
  let resetResolve: (() => void) | null = null;
  const promise = new Promise<'fire' | 'reset'>((resolve) => {
    fireResolve = () => resolve('fire');
    resetResolve = () => resolve('reset');
  });
  const handle = setTimeout(() => {
    if (settled) return;
    settled = true;
    onFire();
    fireResolve?.();
  }, ms);
  return {
    promise,
    wake(): void {
      if (settled) return;
      settled = true;
      clearTimeout(handle);
      resetResolve?.();
    },
    stop(): void {
      if (settled) return;
      settled = true;
      clearTimeout(handle);
    },
  };
}

/** 把调用方 signal 与网关内部 controller 串联：任一 abort 都会终止上游 */
function linkAbort(signal: AbortSignal, controller: AbortController): AbortSignal {
  if (signal.aborted) {
    controller.abort(signal.reason);
  } else {
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

/** 包装上游 chunk：每收到一个 chunk 触发一次回调（用于重置空闲计时） */
async function* observeChunks(
  chunks: AsyncIterable<Uint8Array>,
  onChunk: () => void,
): AsyncGenerator<Uint8Array> {
  for await (const chunk of chunks) {
    onChunk();
    yield chunk;
  }
}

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
  // 计量/审计的模型必须等于真正发出的值（适配器已解析覆盖优先级后的请求体 model），
  // 不能用 endpoint.model，否则「项目覆盖发 A、记录写 B」的归因错误会复发（F-MDL-05）。
  const sentModel = resolveSentModel(providerRequest, endpoint);

  yield {
    type: 'gateway.started',
    requestId: request.requestId,
    endpointId: endpoint.id,
    model: sentModel,
    startedAt,
  };
  logger.log({
    level: 'info',
    code: 'MODEL-REQUEST-START',
    requestId: request.requestId,
    endpointId: endpoint.id,
    message: '发起模型请求',
    fields: { model: sentModel, attempt },
  });

  let providerUsage: { input: number; output: number; cached?: number } | null = null;
  let text = '';
  let firstTokenMs: number | undefined;
  let recorded = false;

  const estimatedInput = (): number =>
    adapter.estimateTokens(request.messages, request.tools ?? []);
  const estimatedOutput = (): number =>
    adapter.estimateTokens([{ role: 'assistant', content: [{ type: 'text', text }] }], []);

  // —— 流式计时器（spec/14 §7.3、spec/12 §5.2）——
  // 默认 30s 首字节 / 60s 空闲；此处只做判定与终止上游，不做任何重试。
  const timers: StreamTimers = {
    firstByteMs: deps.streamTimers?.firstByteMs ?? DEFAULT_STREAM_TIMERS.firstByteMs,
    idleMs: deps.streamTimers?.idleMs ?? DEFAULT_STREAM_TIMERS.idleMs,
  };
  const controller = new AbortController();
  const upstreamSignal = linkAbort(signal, controller);
  let firedKind: TimerKind | null = null;
  /** 触发瞬间的增量快照：不能被后续清理（iterator.return）改动 */
  let firedDeltas = 0;

  /** 超时错误：首字节归 TIMEOUT（spec/14 §4.4），流空闲归 STREAM-STALLED */
  const timeoutError = (kind: TimerKind): GatewayError =>
    kind === 'firstByte'
      ? new GatewayError({
          code: 'ASTER-MODEL-TIMEOUT',
          errorClass: 'timeout',
          message: `首字节超时（${String(timers.firstByteMs)}ms 内未收到上游数据）`,
          retryableHint: true,
          partial: false,
          receivedDeltas: firedDeltas,
          attempt,
        })
      : new GatewayError({
          code: 'ASTER-MODEL-STREAM-STALLED',
          errorClass: 'timeout',
          message: `模型流空闲超时（${String(timers.idleMs)}ms 未收到新数据）`,
          retryableHint: true,
          partial: firedDeltas > 0,
          receivedDeltas: firedDeltas,
          attempt,
        });

  const armKind = (kind: TimerKind): ArmedTimer =>
    armTimer(kind === 'firstByte' ? timers.firstByteMs : timers.idleMs, () => {
      firedKind = kind;
      firedDeltas = ctx.state.receivedDeltas;
      controller.abort();
    });
  let timer = armKind('firstByte');
  /** 收到新数据：唤醒当前竞速并重新从零计时 */
  const resetIdle = (): void => {
    timer.wake();
    timer = armKind('idle');
  };

  try {
    let response: GatewayTransportResponse;
    try {
      const opened = await Promise.race([
        deps.transport.open(providerRequest, upstreamSignal).then((value) => ({
          kind: 'opened' as const,
          value,
        })),
        timer.promise,
      ]);
      if (opened === 'fire') throw timeoutError(firedKind ?? 'firstByte');
      if (opened === 'reset') throw timeoutError('firstByte');
      response = opened.value;
    } catch (error) {
      if (firedKind !== null && !isGatewayError(error)) throw timeoutError(firedKind);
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

    const body = response.body;
    const iterator = adapter
      .parseStream(observeChunks(body, resetIdle), ctx)
      [Symbol.asyncIterator]();
    let stepPromise: Promise<{ kind: 'step'; result: IteratorResult<AdapterEvent> }> | null = null;

    try {
      while (true) {
        stepPromise ??= iterator.next().then((result) => ({ kind: 'step' as const, result }));
        const raced = await Promise.race([stepPromise, timer.promise]);
        if (raced === 'reset') continue; // 计时已重置：继续等待同一个 next()
        if (raced === 'fire') throw timeoutError(firedKind ?? 'idle');
        const { result } = raced;
        // 已消费本次 next()：必须置空，否则下一轮会复用已 settle 的 promise 造成空转
        stepPromise = null;
        if (result.done === true) break;
        const event = result.value;
        // 任一事件都代表上游有数据到达：首字节后转入空闲计时，此后持续重置
        resetIdle();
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
    } finally {
      timer.stop();
      await iterator.return?.().catch(() => undefined);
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
        model: sentModel,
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
    // 超时错误已在触发瞬间定格，不能被清理阶段的上下文变化覆盖；
    // 仍必须走完 usage 记账与日志，不能提前 return
    const gatewayError: GatewayError =
      firedKind !== null
        ? error instanceof GatewayError
          ? error
          : timeoutError(firedKind)
        : toGatewayError(error, adapter, ctx);
    const status =
      gatewayError.errorClass === 'cancelled'
        ? 'cancelled'
        : gatewayError.partial
          ? 'partial'
          : 'error';
    if (!recorded) {
      const latencyMs = deps.clock.now() - startedAt;
      deps.usage.record(
        buildUsageRecord({
          requestId: request.requestId,
          endpointId: endpoint.id,
          provider: endpoint.provider,
          model: sentModel,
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
