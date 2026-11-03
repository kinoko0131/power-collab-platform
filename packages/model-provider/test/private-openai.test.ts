/**
 * OpenAI 兼容私有端点适配器：ToolChoice 降级、usage 缺失、推理字段、兼容性边界。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createPrivateOpenAiAdapter } from '../src/adapter/private-openai.js';
import { createProbePlan } from '../src/adapter/probe.js';
import { contextError, isGatewayError } from '../src/errors.js';
import type { Transport, TransportResponse } from '../src/types.js';
import {
  collect,
  contextOf,
  doneFrame,
  endpointOf,
  frameOf,
  requestOf,
  textChunk,
} from './support.js';

function streamOf(frames: string[]): AsyncIterable<Uint8Array> {
  return (async function* (): AsyncGenerator<Uint8Array> {
    const encoder = new TextEncoder();
    for (const frame of frames) yield encoder.encode(frame);
  })();
}

const dummyTransport: Transport = {
  async open(): Promise<TransportResponse> {
    throw contextError('ASTER-MODEL-CASSETTE-MISS', '测试不经过传输层');
  },
};

function privateEndpoint() {
  return endpointOf({
    id: 'dep.private',
    provider: 'openai-compatible',
    baseUrl: 'https://llm.corp.example/v1',
    model: 'qwen-32b',
    maxTokensField: 'max_completion_tokens',
    capabilities: { ...endpointOf().capabilities, toolChoice: 'auto', usageInStream: false },
    headers: { Authorization: 'Bearer leaked', 'x-tenant': 't1' },
  });
}

/** 按调用顺序返回预设状态的传输层双 */
function queueTransport(statuses: number[], bodies: string[]): Transport {
  return {
    async open(): Promise<TransportResponse> {
      const status = statuses.shift() ?? 500;
      const body = bodies.shift() ?? '{}';
      return { status, headers: {}, body: null, text: async () => body };
    },
  };
}

describe('OpenAI 兼容私有端点适配器', () => {
  it('请求体降级：required→auto、无 stream_options、max_completion_tokens、剥离认证头', () => {
    const adapter = createPrivateOpenAiAdapter(dummyTransport);
    const request = adapter.buildRequest(
      requestOf({
        endpointId: 'dep.private',
        tools: [
          {
            name: 'read_file',
            description: '读文件',
            parameters: { type: 'object', properties: {} },
          },
        ],
        toolChoice: 'required',
        maxOutputTokens: 300,
      }),
      privateEndpoint(),
    );
    expect(request.url).toBe('https://llm.corp.example/v1/chat/completions');
    expect(request.body['tool_choice']).toBe('auto');
    expect(request.body['stream_options']).toBeUndefined();
    expect(request.body['max_completion_tokens']).toBe(300);
    expect(request.body['max_tokens']).toBeUndefined();
    expect(request.headers['Authorization']).toBeUndefined();
    expect(request.headers['x-tenant']).toBe('t1');
  });

  it('流式 usage 缺失时只产出 done（由网关估算补齐）', async () => {
    const adapter = createPrivateOpenAiAdapter(dummyTransport);
    const { ctx } = contextOf();
    const events = await collect(
      adapter.parseStream(streamOf([textChunk('答案', 'stop'), doneFrame()]), ctx),
    );
    expect(events.some((event) => event.type === 'gateway.usage')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'gateway.done', finishReason: 'stop' });
  });

  it('识别 reasoning 字段（私有网关常用命名）', async () => {
    const adapter = createPrivateOpenAiAdapter(dummyTransport);
    const { ctx } = contextOf();
    const events = await collect(
      adapter.parseStream(
        streamOf([
          frameOf({ choices: [{ index: 0, delta: { reasoning: '推理中' }, finish_reason: null }] }),
          textChunk('结论', 'stop'),
          doneFrame(),
        ]),
        ctx,
      ),
    );
    expect(events[0]).toMatchObject({ type: 'gateway.reasoning_delta', delta: '推理中' });
  });

  it('未知 finish_reason 归为 stop，未知字段计入诊断', async () => {
    const adapter = createPrivateOpenAiAdapter(dummyTransport);
    const { ctx } = contextOf();
    const diagnostics: string[] = [];
    await collect(
      adapter.parseStream(
        streamOf([
          frameOf({
            choices: [{ index: 0, delta: { content: 'x' }, finish_reason: 'vendor_stop' }],
          }),
          doneFrame(),
        ]),
        { ...ctx, onDiagnostic: (event) => diagnostics.push(event.code) },
      ),
    );
    expect(diagnostics).toContain('MODEL-FINISH-UNKNOWN');
  });

  it('200 流内嵌 error 对象 → 归一化为服务端错误（保留已收到增量）', async () => {
    const adapter = createPrivateOpenAiAdapter(dummyTransport);
    const { ctx } = contextOf();
    let caught: unknown;
    try {
      for await (const event of adapter.parseStream(
        streamOf([
          textChunk('部分'),
          frameOf({ error: { message: 'upstream boom', type: 'server_error' } }),
        ]),
        ctx,
      )) {
        void event;
      }
    } catch (error) {
      caught = error;
    }
    expect(isGatewayError(caught)).toBe(true);
    if (isGatewayError(caught)) {
      expect(caught.errorClass).toBe('server');
      expect(caught.partial).toBe(true);
    }
  });

  it('首个 finish_reason 为 content_filter 且无增量 → 内容过滤错误', async () => {
    const adapter = createPrivateOpenAiAdapter(dummyTransport);
    const { ctx } = contextOf();
    let caught: unknown;
    try {
      for await (const event of adapter.parseStream(
        streamOf([
          frameOf({ choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] }),
          doneFrame(),
        ]),
        ctx,
      )) {
        void event;
      }
    } catch (error) {
      caught = error;
    }
    expect(isGatewayError(caught)).toBe(true);
    if (isGatewayError(caught)) expect(caught.errorClass).toBe('content_filter');
  });

  it('探测计划：非关键步骤失败 → partial 且能力降级', async () => {
    // P1=200、P2=400（不支持 tool_choice=required）、P3=200、P4=200 但无 usage
    const statuses = [200, 400, 200, 200];
    const bodies = ['{}', '{}', '{}', '{}'];
    const adapter = createPrivateOpenAiAdapter(queueTransport(statuses, bodies), {
      streamUsage: true,
    });
    const result = await adapter.probe(privateEndpoint(), new AbortController().signal);
    expect(result.status).toBe('partial');
    expect(result.capabilities.toolChoice).toBe('auto');
    expect(result.capabilities.usageInStream).toBe(false);
  });

  it('关键步骤失败（P1 鉴权失败）→ failed', async () => {
    const adapter = createPrivateOpenAiAdapter(
      queueTransport([401], ['{"error":{"message":"bad key"}}']),
    );
    const result = await adapter.probe(privateEndpoint(), new AbortController().signal);
    expect(result.status).toBe('failed');
    expect(result.steps.at(0)).toMatchObject({ step: 'P1', ok: false });
  });

  it('探测计划成本上限：最多 4 次请求且全部为 max_tokens=1', () => {
    const plan = createProbePlan(privateEndpoint(), false);
    expect(plan).toHaveLength(4);
    for (const item of plan) expect(item.request.body['max_tokens']).toBe(1);
  });
});
