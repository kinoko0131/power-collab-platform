/**
 * OpenAI 兼容适配器（覆盖 DeepSeek 官方与私有兼容端点，spec/14 §4）。
 *
 * 职责边界：
 * - `buildRequest`：把内部请求映射为 Provider 请求体，绝不读取密钥（认证头由网关注入）。
 * - `parseStream`：把 SSE 帧归一化为 `gateway.*` 事件，包括 usage、finish_reason、工具参数拼接。
 * - `classifyError`：HTTP 状态与传输异常映射到 spec/14 §7.5 分类表。
 * - `probe`：按能力探测计划执行最小请求，产出降级后的能力快照。
 *
 * 作者：Sam（@sam）
 */
import { classifyHttpStatus, classifyThrown, contextError, createGatewayError } from '../errors.js';
import { runProbe } from './probe.js';
import { ToolCallAggregator } from '../tool-calls.js';
import { parseSse } from '../sse.js';
import type {
  ChatMessage,
  ChatRequest,
  FinishReason,
  GatewayEvent,
  GatewayError,
  ModelEndpoint,
  ParseContext,
  ProbeResult,
  ProviderAdapter,
  ProviderRequest,
  ToolSchema,
  Transport,
} from '../types.js';
import { estimateTokens } from '../estimate.js';

export interface OpenAiCompatibleOptions {
  provider: 'deepseek' | 'openai-compatible';
  /** 推理内容字段名；`none` 表示不识别（未知字段计入诊断） */
  reasoningField?: 'reasoning_content' | 'reasoning' | 'none';
  toolChoiceSupport?: 'full' | 'auto_only' | 'none';
  streamUsage?: boolean;
  supportsModelsList?: boolean;
  transport: Transport;
}

const KNOWN_TOP = new Set([
  'id',
  'object',
  'created',
  'model',
  'choices',
  'usage',
  'system_fingerprint',
  'service_tier',
]);
const KNOWN_DELTA = new Set([
  'role',
  'content',
  'reasoning_content',
  'reasoning',
  'tool_calls',
  'refusal',
  'function_call',
]);
const KNOWN_CHOICE = new Set(['index', 'delta', 'message', 'finish_reason', 'logprobs']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (isRecord(part) ? (asString(part['text']) ?? '') : '')).join('');
  }
  return '';
}

function toProviderMessages(messages: ChatMessage[]): Record<string, unknown>[] {
  return messages.map((message) => {
    const text = message.content
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n');
    const other = message.content.find((part) => part.type !== 'text');
    if (other !== undefined) {
      // P0 仅支持文本；上传附件在 M4 接入内容引用后再放开，避免把路径发到第三方
      throw createGatewayError({
        code: 'ASTER-MODEL-BAD-REQUEST',
        message: 'P0 仅支持文本输入，图片与文件引用需在 M4 开放',
      });
    }
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId ?? '', content: text };
    }
    if (
      message.role === 'assistant' &&
      message.toolCalls !== undefined &&
      message.toolCalls.length > 0
    ) {
      return {
        role: 'assistant',
        content: text === '' ? null : text,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
      };
    }
    return { role: message.role, content: text };
  });
}

function toProviderTools(tools: ToolSchema[]): Record<string, unknown>[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: { ...tool.parameters, additionalProperties: false },
    },
  }));
}

function stripAuthHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (/^(authorization|api[-_]?key|x-api-key|proxy-authorization)$/i.test(key)) continue;
    output[key] = value;
  }
  return output;
}

function mapFinishReason(raw: unknown, ctx: ParseContext): FinishReason | null {
  if (raw === null || raw === undefined) return null;
  const value = asString(raw);
  if (value === 'stop') return 'stop';
  if (value === 'length') return 'length';
  if (value === 'tool_calls' || value === 'function_call') return 'tool_calls';
  if (value === 'content_filter') return 'content_filter';
  ctx.onDiagnostic?.({ code: 'MODEL-FINISH-UNKNOWN' });
  return 'stop';
}

function usageFromFrame(usage: unknown): { input: number; output: number; cached?: number } | null {
  if (!isRecord(usage)) return null;
  const input = asNumber(usage['prompt_tokens']);
  const output = asNumber(usage['completion_tokens']);
  if (input === undefined || output === undefined) return null;
  const details = usage['prompt_tokens_details'];
  const cached =
    (isRecord(details) ? asNumber(details['cached_tokens']) : undefined) ??
    asNumber(usage['prompt_cache_hit_tokens']);
  return cached === undefined ? { input, output } : { input, output, cached };
}

function toolCallDelta(
  raw: unknown,
): { index: number; id?: string; name?: string; argsDelta?: string } | null {
  if (!isRecord(raw)) return null;
  const index = asNumber(raw['index']);
  if (index === undefined) return null;
  const fn = isRecord(raw['function']) ? raw['function'] : undefined;
  const chunk: { index: number; id?: string; name?: string; argsDelta?: string } = { index };
  const id = asString(raw['id']);
  const name = fn === undefined ? undefined : asString(fn['name']);
  const args = fn === undefined ? undefined : asString(fn['arguments']);
  if (id !== undefined) chunk.id = id;
  if (name !== undefined) chunk.name = name;
  if (args !== undefined) chunk.argsDelta = args;
  return chunk;
}

export function createOpenAiCompatibleAdapter(options: OpenAiCompatibleOptions): ProviderAdapter {
  const reasoningField = options.reasoningField ?? 'none';
  const toolChoiceSupport = options.toolChoiceSupport ?? 'full';
  const canStreamUsage = options.streamUsage !== false;

  const adapter: ProviderAdapter = {
    provider: options.provider,

    /** 探测与解析共用同一传输层，保证仿真/真实切换只改注入实例 */
    async probe(endpoint: ModelEndpoint, signal: AbortSignal): Promise<ProbeResult> {
      return runProbe(endpoint, signal, {
        transport: options.transport,
        toolChoiceSupport,
        streamUsage: canStreamUsage,
      });
    },

    buildRequest(request: ChatRequest, endpoint: ModelEndpoint): ProviderRequest {
      const body: Record<string, unknown> = {
        model: request.model === '' ? endpoint.model : request.model,
        messages: toProviderMessages(request.messages),
        stream: true,
        max_tokens: Math.min(request.maxOutputTokens, endpoint.maxOutputTokens),
      };
      if (endpoint.maxTokensField === 'max_completion_tokens') {
        delete body['max_tokens'];
        body['max_completion_tokens'] = Math.min(request.maxOutputTokens, endpoint.maxOutputTokens);
      }
      if (request.temperature !== undefined) body['temperature'] = request.temperature;
      if (request.topP !== undefined) body['top_p'] = request.topP;
      if (request.stop !== undefined && request.stop.length > 0) body['stop'] = request.stop;
      if (canStreamUsage) body['stream_options'] = { include_usage: true };
      if (
        request.tools !== undefined &&
        request.tools.length > 0 &&
        endpoint.capabilities.functionCalling
      ) {
        body['tools'] = toProviderTools(request.tools);
        const choice = request.toolChoice ?? 'auto';
        body['tool_choice'] =
          choice === 'required' && toolChoiceSupport !== 'full' ? 'auto' : choice;
      }
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...stripAuthHeaders(endpoint.headers),
      };
      return {
        // “完整 URL”开关：为 true 时 baseUrl 已是最终地址，不再拼协议路径
        url:
          endpoint.fullUrl === true
            ? endpoint.baseUrl
            : `${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        method: 'POST',
        headers,
        body,
      };
    },

    async *parseStream(
      chunks: AsyncIterable<Uint8Array>,
      ctx: ParseContext,
    ): AsyncGenerator<GatewayEvent> {
      const aggregator = new ToolCallAggregator(ctx);
      let finishReason: FinishReason | null = null;
      let sawDone = false;
      let unknownFieldCount = 0;
      let usageSeen = false;

      const markFirstToken = (): void => {
        if (ctx.state.firstTokenAt === undefined) ctx.state.firstTokenAt = ctx.clock.now();
      };

      for await (const frame of parseSse(chunks)) {
        if (frame.data === '[DONE]') {
          sawDone = true;
          break;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(frame.data);
        } catch {
          throw contextError('ASTER-MODEL-STREAM-MALFORMED', 'SSE 帧不是合法 JSON', ctx);
        }
        if (!isRecord(parsed)) {
          throw contextError('ASTER-MODEL-STREAM-MALFORMED', 'SSE 帧必须是 JSON 对象', ctx);
        }
        if (isRecord(parsed['error'])) {
          throw embeddedStreamError(parsed['error'], ctx);
        }
        for (const key of Object.keys(parsed)) {
          if (!KNOWN_TOP.has(key)) unknownFieldCount += 1;
        }
        const usage = usageFromFrame(parsed['usage']);
        if (usage !== null) {
          usageSeen = true;
          yield makeUsageEvent(ctx.requestId, usage);
        }
        const choices = parsed['choices'];
        if (!Array.isArray(choices) || choices.length === 0) continue;
        const choice = choices[0];
        if (!isRecord(choice)) continue;
        for (const key of Object.keys(choice)) {
          if (!KNOWN_CHOICE.has(key)) unknownFieldCount += 1;
        }
        const delta = isRecord(choice['delta']) ? choice['delta'] : undefined;
        if (delta !== undefined) {
          for (const key of Object.keys(delta)) {
            if (!KNOWN_DELTA.has(key)) unknownFieldCount += 1;
          }
          const text = textOf(delta['content']);
          if (text !== '') {
            markFirstToken();
            ctx.state.receivedDeltas += 1;
            yield { type: 'gateway.text_delta', requestId: ctx.requestId, delta: text, index: 0 };
          }
          if (reasoningField !== 'none') {
            const reasoning = textOf(delta[reasoningField]);
            if (reasoning !== '') {
              markFirstToken();
              ctx.state.receivedDeltas += 1;
              yield {
                type: 'gateway.reasoning_delta',
                requestId: ctx.requestId,
                delta: reasoning,
                index: 0,
              };
            }
          }
          const toolCalls = delta['tool_calls'];
          if (Array.isArray(toolCalls)) {
            for (const raw of toolCalls) {
              const chunk = toolCallDelta(raw);
              if (chunk === null) {
                throw contextError('ASTER-MODEL-STREAM-MALFORMED', 'tool_calls 缺少 index', ctx);
              }
              markFirstToken();
              ctx.state.receivedDeltas += 1;
              for (const event of aggregator.feed(chunk)) yield event;
            }
          }
        }
        const mapped = mapFinishReason(choice['finish_reason'], ctx);
        if (mapped !== null) finishReason = mapped;
      }

      if (unknownFieldCount > 0) {
        ctx.onDiagnostic?.({ code: 'MODEL-UNKNOWN-FIELDS', unknownFieldCount });
      }
      if (!sawDone) {
        if (finishReason === null) {
          // spec/14 §4.4：EOF 前既无 [DONE] 也无可用的 finish_reason 属「断流」，
          // 归 ASTER-MODEL-STREAM-STALLED（partial 由已收 delta 决定），
          // 不得再用 finishReason='length' 伪装成正常截断
          throw contextError('ASTER-MODEL-STREAM-STALLED', '上游流在 [DONE] 前意外结束', ctx);
        }
        // 已收到 finish_reason、仅缺 [DONE]（部分私有实现如此）时按已收到原因收尾并告警
        ctx.onDiagnostic?.({ code: 'MODEL-DONE-MISSING' });
      }
      if (finishReason === null) finishReason = 'stop';
      if (finishReason === 'content_filter' && ctx.state.receivedDeltas === 0) {
        throw contextError('ASTER-MODEL-CONTENT-FILTER', '内容被上游安全策略拦截', ctx);
      }
      for (const event of aggregator.finalize()) yield event;
      if (!usageSeen && aggregator.size === 0 && finishReason === 'tool_calls') {
        ctx.onDiagnostic?.({ code: 'MODEL-FINISH-TOOLCALLS-NO-CALLS' });
      }
      const done: GatewayEvent = {
        type: 'gateway.done',
        requestId: ctx.requestId,
        finishReason,
        durationMs: ctx.clock.now() - ctx.startedAt,
      };
      if (ctx.state.firstTokenAt !== undefined)
        done.firstTokenMs = ctx.state.firstTokenAt - ctx.startedAt;
      yield done;
    },

    classifyError(error: unknown, httpStatus?: number, parseCtx?: ParseContext): GatewayError {
      if (httpStatus !== undefined) {
        const body = isRecord(error) && isRecord(error['body']) ? error['body'] : undefined;
        const headers =
          isRecord(error) && isRecord(error['headers'])
            ? (error['headers'] as Record<string, string>)
            : undefined;
        return classifyHttpStatus(httpStatus, body, parseCtx, headers);
      }
      return classifyThrown(error, parseCtx);
    },

    estimateTokens(messages: ChatMessage[], tools: ToolSchema[]): number {
      return estimateTokens(messages, tools);
    },
  };
  return adapter;
}

function makeUsageEvent(
  requestId: string,
  usage: { input: number; output: number; cached?: number },
): GatewayEvent {
  const event: GatewayEvent = {
    type: 'gateway.usage',
    requestId,
    inputTokens: usage.input,
    outputTokens: usage.output,
    source: 'provider',
  };
  if (usage.cached !== undefined) event.cachedTokens = usage.cached;
  return event;
}

/** 200 响应体内部的错误对象：仍按服务端错误处理，保留已收到增量（spec/14 §5.2） */
function embeddedStreamError(error: Record<string, unknown>, ctx: ParseContext): GatewayError {
  const message = asString(error['message']) ?? '上游在流中返回错误';
  const type = asString(error['type']) ?? '';
  const code =
    type.includes('content_filter') || message.includes('content_filter')
      ? 'ASTER-MODEL-CONTENT-FILTER'
      : 'ASTER-MODEL-SERVER';
  return contextError(code, message, ctx);
}
