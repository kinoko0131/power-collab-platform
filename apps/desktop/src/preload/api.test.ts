/**
 * preload 白名单 API 单测（spec/11 §3.4、spec/33 §5）。
 * 覆盖：通道映射、taskId 透传、traceId 唯一性、暴露面最小化、非法信封收敛与已登记错误码透传。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { TraceIdSchema, createAppError, findIpcChannel, type PreloadApi } from '@aster/contracts';

import { createPreloadApi, type PreloadInvoke } from './api.js';

const VALID_TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const WORKSPACE_ID = '0123456789abcdef0123456789abcdef';

const VERSION_VALUE = { version: '0.1.0', buildId: 'test-build' };
const HEALTH_VALUE = {
  status: 'ok',
  uptimeMs: 10,
  startedAt: 1,
  agent: { state: 'ready', restarts: 0, lastHeartbeatAt: null },
};
const PING_VALUE = { pong: true, seq: 1, agentPid: 4321, echo: 't1' };

interface Invocation {
  readonly channelName: string;
  readonly request: unknown;
}

function createFakeInvoke(responder: (channelName: string, request: unknown) => Promise<unknown>): {
  readonly calls: Invocation[];
  readonly invoke: PreloadInvoke;
} {
  const calls: Invocation[] = [];
  const invoke: PreloadInvoke = async (channelName, request) => {
    calls.push({ channelName, request });
    return responder(channelName, request);
  };
  return { calls, invoke };
}

function firstInvocation(calls: readonly Invocation[]): Invocation {
  const first = calls[0];
  if (first === undefined) {
    throw new Error('idle invoke：没有产生调用');
  }
  return first;
}

function readRequestField(request: unknown, key: string): unknown {
  if (typeof request !== 'object' || request === null) {
    throw new Error('请求不是对象');
  }
  return Reflect.get(request, key);
}

describe('preload API 通道映射', () => {
  it('app.getVersion 调用 aster.v1.app.getVersion', async () => {
    const fake = createFakeInvoke(async () => ({
      ok: true,
      value: VERSION_VALUE,
      traceId: 'fake',
    }));
    const api = createPreloadApi(fake.invoke);

    const result = await api.app.getVersion();
    expect(result.ok).toBe(true);

    const call = firstInvocation(fake.calls);
    expect(call.channelName).toBe('aster.v1.app.getVersion');
  });

  it('app.health 调用 aster.v1.app.health', async () => {
    const fake = createFakeInvoke(async () => ({ ok: true, value: HEALTH_VALUE, traceId: 'fake' }));
    const api = createPreloadApi(fake.invoke);

    const result = await api.app.health();
    expect(result.ok).toBe(true);

    expect(firstInvocation(fake.calls).channelName).toBe('aster.v1.app.health');
  });

  it('agent.ping 透传 taskId，无入参时使用 health-check', async () => {
    const fake = createFakeInvoke(async () => ({ ok: true, value: PING_VALUE, traceId: 'fake' }));
    const api = createPreloadApi(fake.invoke);

    await api.agent.ping({ taskId: 't1' });
    const withTask = firstInvocation(fake.calls);
    expect(withTask.channelName).toBe('aster.v1.agent.ping');
    expect(readRequestField(withTask.request, 'taskId')).toBe('t1');

    fake.calls.length = 0;
    await api.agent.ping();
    const withoutTask = firstInvocation(fake.calls);
    expect(readRequestField(withoutTask.request, 'taskId')).toBe('health-check');
  });
});

describe('preload API 请求 traceId', () => {
  it('每次调用生成不同且合法（26 位 ULID）的 traceId', async () => {
    const fake = createFakeInvoke(async () => ({
      ok: true,
      value: VERSION_VALUE,
      traceId: 'fake',
    }));
    const api = createPreloadApi(fake.invoke);

    await api.app.getVersion();
    await api.app.getVersion();

    const traceIds = fake.calls.map((call) => readRequestField(call.request, 'traceId'));
    expect(traceIds).toHaveLength(2);
    for (const traceId of traceIds) {
      expect(typeof traceId).toBe('string');
      expect(String(traceId)).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    }
    expect(traceIds[0]).not.toBe(traceIds[1]);
  });
});

describe('preload API 防伪造 traceId', () => {
  /**
   * 渲染进程可在运行时塞入 traceId（类型校验只在编译期生效），
   * 组包顺序若不正确会覆盖 preload 生成值，导致链路 ID 被伪造。
   * 每个带业务入参的通道都必须以 preload 生成值为准。
   */
  const POISONED_CALLS: readonly [string, string, (api: PreloadApi) => Promise<unknown>][] = [
    [
      'workspace.open',
      'attacker',
      (api) => api.workspace.open({ path: '/tmp/ws', traceId: 'attacker' } as never),
    ],
    [
      'fs.save',
      'attacker',
      (api) =>
        api.fs.save({
          workspaceId: WORKSPACE_ID,
          path: 'src/a.ts',
          content: 'x',
          traceId: 'attacker',
        } as never),
    ],
    [
      'model.chat',
      'attacker',
      (api) => api.model.chat({ request: { traceId: 'inner' }, traceId: 'attacker' } as never),
    ],
    [
      'settings.set',
      'attacker',
      (api) => api.settings.set({ input: { endpointId: 'ep-1' }, traceId: 'attacker' } as never),
    ],
  ];

  it.each(POISONED_CALLS)(
    '%s 入参携带伪造 traceId 时不得覆盖生成值',
    async (_label, forgedId, call) => {
      const { calls, invoke } = createFakeInvoke(async () => undefined);
      const api = createPreloadApi(invoke);

      await call(api);

      const request = firstInvocation(calls).request;
      const actual = readRequestField(request, 'traceId');
      expect(actual).not.toBe(forgedId);
      expect(TraceIdSchema.safeParse(actual).success).toBe(true);
    },
  );

  it('model.chat 嵌套 metadata.traceId 也被强制覆盖', async () => {
    const { calls, invoke } = createFakeInvoke(async () => undefined);
    const api = createPreloadApi(invoke);

    await api.model.chat({
      request: {
        requestId: 'req-1',
        endpointId: 'ep-1',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        maxOutputTokens: 256,
        stream: false,
        // 渲染进程伪造内层链路 ID
        metadata: { traceId: 'forged-inner', sessionId: 's-1', purpose: 'chat' },
      },
      traceId: 'forged-outer',
    } as never);

    const request = firstInvocation(calls).request as {
      traceId: string;
      request: { metadata: { traceId: string } };
    };
    expect(request.traceId).not.toBe('forged-outer');
    expect(request.request.metadata.traceId).toBe(request.traceId);
    expect(TraceIdSchema.safeParse(request.request.metadata.traceId).success).toBe(true);
  });
});

const NAMESPACES = [
  'agent',
  'app',
  'fs',
  'model',
  'project',
  'session',
  'settings',
  'workspace',
] as const;

describe('preload API 暴露面', () => {
  it('只暴露 8 个白名单命名空间，方法与对象全部冻结', () => {
    const api = createPreloadApi(async () => ({
      ok: false,
      error: createAppError('ASTER-INTERNAL', VALID_TRACE_ID),
    }));

    expect(Object.keys(api).sort()).toEqual([...NAMESPACES].sort());
    expect(Object.keys(api.app).sort()).toEqual(['getVersion', 'health']);
    expect(Object.keys(api.agent).sort()).toEqual(['approve', 'cancel', 'onEvent', 'ping', 'send']);
    expect(Object.keys(api.project)).toEqual(['list']);
    expect(Object.keys(api.session).sort()).toEqual(['create', 'list', 'rename']);
    expect(Object.keys(api.workspace).sort()).toEqual([
      'create',
      'listRecent',
      'open',
      'pickFolder',
      'removeRecent',
      'setTrust',
    ]);
    expect(Object.keys(api.fs).sort()).toEqual(['readDir', 'readFile', 'save', 'unwatch', 'watch']);
    expect(Object.keys(api.settings).sort()).toEqual(['get', 'set']);
    expect(Object.keys(api.model).sort()).toEqual(['chat', 'list']);

    expect(Object.isFrozen(api)).toBe(true);
    // 每层命名空间都必须冻结，防止渲染进程替换方法绕过白名单
    for (const namespace of NAMESPACES) {
      expect(Object.isFrozen(api[namespace]), namespace).toBe(true);
    }
  });

  it('暴露的方法名都能映射回契约通道', () => {
    const api = createPreloadApi(async () => ({}));

    for (const namespace of NAMESPACES) {
      for (const method of Object.keys(api[namespace])) {
        // onEvent 是 M→R 订阅的本地包装（对应 agent.subscribeEvents），不是同名 invoke
        if (namespace === 'agent' && method === 'onEvent') continue;
        const channelName = `aster.v1.${namespace}.${method}`;
        expect(findIpcChannel(channelName), `${channelName} 必须对应已登记通道`).toBeDefined();
      }
    }
  });
});

describe('M1/M3 通道映射', () => {
  const CHAT_REQUEST = {
    requestId: 'req-1',
    endpointId: 'ep-1',
    model: 'deepseek-chat',
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
    maxOutputTokens: 256,
    stream: false,
    metadata: { traceId: VALID_TRACE_ID, sessionId: 's-1', purpose: 'chat' as const },
  };

  const CALLS: readonly [string, (api: PreloadApi) => Promise<unknown>][] = [
    ['aster.v1.workspace.open', (api) => api.workspace.open({ path: '/tmp/ws' })],
    [
      'aster.v1.workspace.create',
      (api) => api.workspace.create({ parentPath: '/tmp', name: 'ws' }),
    ],
    ['aster.v1.workspace.listRecent', (api) => api.workspace.listRecent()],
    ['aster.v1.workspace.removeRecent', (api) => api.workspace.removeRecent({ path: '/tmp/ws' })],
    [
      'aster.v1.workspace.setTrust',
      (api) => api.workspace.setTrust({ workspaceId: WORKSPACE_ID, trust: 'trusted' }),
    ],
    ['aster.v1.fs.readDir', (api) => api.fs.readDir({ workspaceId: WORKSPACE_ID, path: 'src' })],
    [
      'aster.v1.fs.readFile',
      (api) => api.fs.readFile({ workspaceId: WORKSPACE_ID, path: 'src/a.ts' }),
    ],
    [
      'aster.v1.fs.save',
      (api) => api.fs.save({ workspaceId: WORKSPACE_ID, path: 'src/a.ts', content: 'x' }),
    ],
    ['aster.v1.fs.watch', (api) => api.fs.watch({ workspaceId: WORKSPACE_ID })],
    ['aster.v1.fs.unwatch', (api) => api.fs.unwatch({ subscriptionId: 'sub-1' })],
    ['aster.v1.workspace.pickFolder', (api) => api.workspace.pickFolder()],
    ['aster.v1.settings.get', (api) => api.settings.get()],
    [
      'aster.v1.settings.set',
      (api) =>
        api.settings.set({
          input: {
            endpointId: 'ep-1',
            label: '默认端点',
            provider: 'deepseek',
            baseUrl: 'https://api.deepseek.com',
            model: 'deepseek-chat',
            contextWindowLimit: 64000,
            enabled: true,
          },
        }),
    ],
    ['aster.v1.model.chat', (api) => api.model.chat({ request: CHAT_REQUEST })],
    ['aster.v1.model.list', (api) => api.model.list()],
    ['aster.v1.project.list', (api) => api.project.list()],
    ['aster.v1.session.list', (api) => api.session.list()],
    ['aster.v1.session.create', (api) => api.session.create({ name: '新会话' })],
    ['aster.v1.session.rename', (api) => api.session.rename({ sessionId: 's-1', name: '重命名' })],
    ['aster.v1.agent.send', (api) => api.agent.send({ sessionId: 's-1', content: '你好' })],
    ['aster.v1.agent.cancel', (api) => api.agent.cancel({ sessionId: 's-1', turnId: 't-1' })],
    [
      'aster.v1.agent.approve',
      (api) => api.agent.approve({ approvalId: 'a-1', decision: 'approved', scope: 'once' }),
    ],
  ];

  it('agent.onEvent 订阅、校验、取消后不再收到事件', async () => {
    const calls: Array<{ channelName: string; request: unknown }> = [];
    const holder: { listener: ((payload: unknown) => void) | null } = { listener: null };
    let detached = 0;
    const invoke = async (channelName: string, request: unknown): Promise<unknown> => {
      calls.push({ channelName, request });
      if (channelName === 'aster.v1.agent.subscribeEvents') {
        return { ok: true, value: { subscriptionId: 'sub-1' }, traceId: VALID_TRACE_ID };
      }
      return { ok: true, value: { ok: true }, traceId: VALID_TRACE_ID };
    };
    const events = {
      subscribe: (_channel: string, next: (payload: unknown) => void) => {
        holder.listener = next;
        return () => {
          detached += 1;
          holder.listener = null;
        };
      },
    };
    const api = createPreloadApi(invoke, events);
    const received: string[] = [];
    const off = api.agent.onEvent((event) => {
      received.push(event.type);
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const valid = {
      eventId: '01JABCDEFGHJKMNPQRSTVWXYZ0',
      type: 'text.delta',
      seq: 1,
      sessionId: 's-1',
      turnId: 't-1',
      traceId: VALID_TRACE_ID,
      ts: 1_000,
      payload: { text: 'hi' },
    };
    holder.listener?.(valid);
    // 坏结构在 preload 侧被丢弃，不进入渲染进程
    holder.listener?.({ type: 'text.delta' });
    expect(received).toEqual(['text.delta']);

    off();
    expect(detached).toBe(1);
    holder.listener?.(valid);
    expect(received).toEqual(['text.delta']);

    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    const unsubscribed = calls.find(
      (call) => call.channelName === 'aster.v1.agent.unsubscribeEvents',
    );
    expect(unsubscribed?.request).toMatchObject({ subscriptionId: 'sub-1' });
  });

  it.each(CALLS)('%s 只调用同名通道，且请求携带合法 traceId', async (channelName, call) => {
    const { calls, invoke } = createFakeInvoke(async () => undefined);
    const api = createPreloadApi(invoke);

    await call(api);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.channelName).toBe(channelName);
    const request = calls[0]?.request as { traceId: string };
    expect(TraceIdSchema.safeParse(request.traceId).success).toBe(true);
  });
});

describe('preload 返回信封收敛', () => {
  it('信封缺 value 时返回 ASTER-INTERNAL', async () => {
    const fake = createFakeInvoke(async () => ({ ok: true, traceId: VALID_TRACE_ID }));
    const api = createPreloadApi(fake.invoke);

    const result = await api.app.getVersion();
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('期望失败信封');
    }
    expect(result.error.code).toBe('ASTER-INTERNAL');
  });

  it('value 类型错误时返回 ASTER-INTERNAL', async () => {
    const fake = createFakeInvoke(async () => ({
      ok: true,
      value: { version: 123, buildId: 'test-build' },
      traceId: VALID_TRACE_ID,
    }));
    const api = createPreloadApi(fake.invoke);

    const result = await api.app.getVersion();
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('期望失败信封');
    }
    expect(result.error.code).toBe('ASTER-INTERNAL');
  });

  it('已登记 AppError 原样返回，不被吞成 ASTER-INTERNAL', async () => {
    const unavailable = createAppError('ASTER-AGENT-UNAVAILABLE', VALID_TRACE_ID);
    const fake = createFakeInvoke(async () => {
      throw unavailable;
    });
    const api = createPreloadApi(fake.invoke);

    const result = await api.agent.ping({ taskId: 't1' });
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('期望失败信封');
    }
    expect(result.error.code).toBe('ASTER-AGENT-UNAVAILABLE');
    expect(result.error.traceId).toBe(VALID_TRACE_ID);
  });
});
