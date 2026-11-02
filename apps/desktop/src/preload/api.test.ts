/**
 * preload 白名单 API 单测（spec/11 §3.4、spec/33 §5）。
 * 覆盖：通道映射、taskId 透传、traceId 唯一性、暴露面最小化、非法信封收敛与已登记错误码透传。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createAppError, findIpcChannel, type AnyIpcChannel } from '@aster/contracts';

import { createPreloadApi, type PreloadInvoke } from './api.js';

const VALID_TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

const VERSION_VALUE = { version: '0.1.0', buildId: 'test-build' };
const HEALTH_VALUE = {
  status: 'ok',
  uptimeMs: 10,
  startedAt: 1,
  agent: { state: 'ready', restarts: 0, lastHeartbeatAt: null },
};
const PING_VALUE = { pong: true, seq: 1, agentPid: 4321, echo: 't1' };

interface Invocation {
  readonly channel: AnyIpcChannel;
  readonly request: unknown;
}

function createFakeInvoke(
  responder: (channel: AnyIpcChannel, request: unknown) => Promise<unknown>,
): { readonly calls: Invocation[]; readonly invoke: PreloadInvoke } {
  const calls: Invocation[] = [];
  const invoke: PreloadInvoke = async (channel, request) => {
    calls.push({ channel, request });
    return responder(channel, request);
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
    expect(call.channel.name).toBe('aster.v1.app.getVersion');
  });

  it('app.health 调用 aster.v1.app.health', async () => {
    const fake = createFakeInvoke(async () => ({ ok: true, value: HEALTH_VALUE, traceId: 'fake' }));
    const api = createPreloadApi(fake.invoke);

    const result = await api.app.health();
    expect(result.ok).toBe(true);

    expect(firstInvocation(fake.calls).channel.name).toBe('aster.v1.app.health');
  });

  it('agent.ping 透传 taskId，无入参时使用 health-check', async () => {
    const fake = createFakeInvoke(async () => ({ ok: true, value: PING_VALUE, traceId: 'fake' }));
    const api = createPreloadApi(fake.invoke);

    await api.agent.ping({ taskId: 't1' });
    const withTask = firstInvocation(fake.calls);
    expect(withTask.channel.name).toBe('aster.v1.agent.ping');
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

describe('preload API 暴露面', () => {
  it('只有 app / agent 两个命名空间，方法为白名单且对象已冻结', () => {
    const api = createPreloadApi(async () => ({
      ok: false,
      error: createAppError('ASTER-INTERNAL', VALID_TRACE_ID),
    }));

    expect(Object.keys(api).sort()).toEqual(['agent', 'app']);
    expect(Object.keys(api.app).sort()).toEqual(['getVersion', 'health']);
    expect(Object.keys(api.agent)).toEqual(['ping']);

    expect(Object.isFrozen(api)).toBe(true);
    expect(Object.isFrozen(api.app)).toBe(true);
    expect(Object.isFrozen(api.agent)).toBe(true);
  });

  it('暴露的方法名都能映射回契约通道', () => {
    const api = createPreloadApi(async () => ({}));

    for (const method of Object.keys(api.app)) {
      const channelName = `aster.v1.app.${method}`;
      expect(findIpcChannel(channelName), `${method} 必须对应已登记通道`).toBeDefined();
    }
    for (const method of Object.keys(api.agent)) {
      const channelName = `aster.v1.agent.${method}`;
      expect(findIpcChannel(channelName), `${method} 必须对应已登记通道`).toBeDefined();
    }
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
