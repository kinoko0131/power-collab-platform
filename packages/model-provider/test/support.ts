/**
 * 测试支撑：构造端点、解析上下文与 SSE 帧。
 *
 * 作者：Sam（@sam）
 */
import { VirtualClock } from '../src/clock.js';
import type {
  ChatMessage,
  ChatRequest,
  GatewayEvent,
  ModelCapabilities,
  ModelEndpoint,
  ParseContext,
  ParseState,
} from '../src/types.js';

export const BASE_CAPABILITIES: ModelCapabilities = {
  streaming: true,
  functionCalling: true,
  parallelToolCalls: true,
  toolChoice: 'required',
  contextWindow: 65536,
  maxOutputTokens: 8192,
  vision: false,
  reasoningContent: true,
  usageInStream: true,
  jsonMode: true,
};

export function endpointOf(overrides: Partial<ModelEndpoint> = {}): ModelEndpoint {
  return {
    id: 'dep.deepseek',
    provider: 'deepseek',
    label: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    authStyle: 'bearer',
    maxTokensField: 'max_tokens',
    contextWindow: 65536,
    maxOutputTokens: 8192,
    capabilities: BASE_CAPABILITIES,
    dataClass: 'public',
    enabled: true,
    ...overrides,
  };
}

export function requestOf(overrides: Partial<ChatRequest> = {}): ChatRequest {
  const messages: ChatMessage[] = [{ role: 'user', content: [{ type: 'text', text: '你好' }] }];
  return {
    requestId: 'req-1',
    endpointId: 'dep.deepseek',
    model: 'deepseek-chat',
    messages,
    maxOutputTokens: 512,
    stream: true,
    metadata: { traceId: 'trace-1', sessionId: 'sess-1', purpose: 'chat' },
    ...overrides,
  };
}

export interface TestContext {
  ctx: ParseContext;
  clock: VirtualClock;
  state: ParseState;
}

export function contextOf(startAt = 0, attempt = 1): TestContext {
  const clock = new VirtualClock(startAt);
  const state: ParseState = { receivedDeltas: 0 };
  const ctx: ParseContext = { requestId: 'req-1', startedAt: startAt, attempt, clock, state };
  return { ctx, clock, state };
}

export function frameOf(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export function doneFrame(): string {
  return 'data: [DONE]\n\n';
}

export function textChunk(
  content: string,
  finishReason: string | null = null,
  usage?: unknown,
): string {
  const payload: Record<string, unknown> = {
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content }, finish_reason: finishReason }],
  };
  if (usage !== undefined) payload['usage'] = usage;
  return frameOf(payload);
}

export async function collect(events: AsyncIterable<GatewayEvent>): Promise<GatewayEvent[]> {
  const output: GatewayEvent[] = [];
  for await (const event of events) output.push(event);
  return output;
}

export function bytesOf(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

/** 按字节位置切分，可切断多字节字符（spec/30 EQ-03） */
export function splitBytes(value: string, offsets: number[]): Uint8Array[] {
  const bytes = bytesOf(value);
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  for (const offset of offsets) {
    chunks.push(bytes.slice(cursor, offset));
    cursor = offset;
  }
  chunks.push(bytes.slice(cursor));
  return chunks;
}
