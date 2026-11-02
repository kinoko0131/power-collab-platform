/**
 * IPC 业务处理器行为测试（B-05 阻断项）。
 * 使用假 AgentSupervisor 覆盖：app.health 的 ok / degraded 分支、uptimeMs 走注入时钟、
 * agent.ping 的成功、Agent 返回非法结构、Agent 抛已登记 AppError、
 * 请求参数非法由 zod 抛出（交给 router 映射 INVALID_ARGS）以及 AbortSignal 透传。
 *
 * 作者：Sam（@sam）
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  AgentPingResultSchema,
  IPC_CHANNELS,
  agentPing,
  appGetVersion,
  appHealth,
  createAppError,
  isAppError,
  type AgentPingResult,
} from '@aster/contracts';

import type { AgentSnapshot, AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import { createIpcHandlers, type IpcChannelHandler, type IpcHandlerContext } from './handlers.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const STARTED_AT = 1_000;

const READY_SNAPSHOT: AgentSnapshot = {
  state: 'ready',
  restarts: 0,
  lastHeartbeatAt: 2_500,
  pid: 4321,
};

const PING_RESULT: AgentPingResult = { pong: true, seq: 2, agentPid: 4321, echo: TRACE_ID };

interface RequestOptions {
  readonly traceId: string;
  readonly taskId: string;
  readonly signal?: AbortSignal;
}

interface RequestCall {
  readonly method: string;
  readonly options: RequestOptions;
}

type RequestFn = (method: 'ping', options: RequestOptions) => Promise<unknown>;

interface HandlerTestConfig {
  readonly snapshot: () => AgentSnapshot;
  readonly request: RequestFn;
  readonly now?: () => number;
}

interface HandlerTestHarness {
  readonly calls: RequestCall[];
  readonly get: (channelName: string) => IpcChannelHandler;
  readonly channelNames: readonly string[];
}

function createHarness(config: HandlerTestConfig): HandlerTestHarness {
  const calls: RequestCall[] = [];
  const fakeAgent = {
    snapshot: config.snapshot,
    request: async (method: 'ping', options: RequestOptions): Promise<unknown> => {
      calls.push({ method, options });
      return config.request(method, options);
    },
  } as unknown as AgentSupervisor;

  const handlers = createIpcHandlers({
    version: '0.1.0',
    buildId: 'build-1',
    startedAt: STARTED_AT,
    agent: fakeAgent,
    ...(config.now === undefined ? {} : { now: config.now }),
  });

  const get = (channelName: string): IpcChannelHandler => {
    const handler = handlers.get(channelName);
    if (handler === undefined) {
      throw new Error(`缺少处理器：${channelName}`);
    }
    return handler;
  };

  return { calls, get, channelNames: [...handlers.keys()] };
}

function createContext(): IpcHandlerContext {
  const controller = new AbortController();
  return { traceId: TRACE_ID, signal: controller.signal };
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** 保留原始 rejection 对象，避免成功路径被误判 */
async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('预期 rejection，但处理器成功返回');
    },
    (error: unknown) => error,
  );
}

describe('处理器注册集合', () => {
  it('M0 基座通道在前，随后接线 M1/M3 宿主通道，总数与登记表一致', () => {
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => PING_RESULT,
    });
    expect(harness.channelNames.slice(0, 3)).toEqual([
      appGetVersion.name,
      appHealth.name,
      agentPing.name,
    ]);
    // 新增通道只增不改：总数必须等于 IPC_CHANNELS 登记数
    expect(harness.channelNames).toHaveLength(IPC_CHANNELS.length);
  });
});

describe('app.getVersion', () => {
  it('返回注入的版本与构建号', async () => {
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => PING_RESULT,
    });
    const value = await harness.get(appGetVersion.name)({ traceId: TRACE_ID }, createContext());
    expect(value).toEqual({ version: '0.1.0', buildId: 'build-1' });
  });
});

describe('app.health', () => {
  it('Agent ready 时返回 ok，uptimeMs 由注入时钟计算', async () => {
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => PING_RESULT,
      now: () => STARTED_AT + 1_345,
    });
    const value = await harness.get(appHealth.name)({ traceId: TRACE_ID }, createContext());
    expect(value).toEqual({
      status: 'ok',
      uptimeMs: 1_345,
      startedAt: STARTED_AT,
      agent: { state: 'ready', restarts: 0, lastHeartbeatAt: 2_500 },
    });
  });

  it('Agent 非 ready 时返回 degraded，并透传重启次数与最后心跳', async () => {
    const crashed: AgentSnapshot = {
      state: 'failed',
      restarts: 3,
      lastHeartbeatAt: null,
      pid: null,
    };
    const harness = createHarness({
      snapshot: () => crashed,
      request: async () => PING_RESULT,
      now: () => STARTED_AT + 250,
    });
    const value = await harness.get(appHealth.name)({ traceId: TRACE_ID }, createContext());
    expect(value).toEqual({
      status: 'degraded',
      uptimeMs: 250,
      startedAt: STARTED_AT,
      agent: { state: 'failed', restarts: 3, lastHeartbeatAt: null },
    });
  });

  it('时钟早于 startedAt 时 uptimeMs 被夹到 0', async () => {
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => PING_RESULT,
      now: () => STARTED_AT - 999,
    });
    const value = await harness.get(appHealth.name)({ traceId: TRACE_ID }, createContext());
    expect(value).toMatchObject({ status: 'ok', uptimeMs: 0 });
  });

  it('未注入时钟时回退到 Date.now 计算 uptimeMs', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(STARTED_AT + 500);
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => PING_RESULT,
    });
    const value = await harness.get(appHealth.name)({ traceId: TRACE_ID }, createContext());
    expect(value).toMatchObject({ uptimeMs: 500 });
  });
});

describe('agent.ping', () => {
  it('成功路径返回 Agent 的合法结果，并把 traceId/taskId/signal 透传给下游', async () => {
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => PING_RESULT,
    });
    const context = createContext();
    const value = await harness.get(agentPing.name)(
      { traceId: TRACE_ID, taskId: 'task-1' },
      context,
    );

    expect(value).toEqual(PING_RESULT);
    expect(AgentPingResultSchema.safeParse(value).success).toBe(true);
    expect(harness.calls).toHaveLength(1);
    const call = harness.calls[0];
    expect(call?.method).toBe('ping');
    expect(call?.options.traceId).toBe(TRACE_ID);
    expect(call?.options.taskId).toBe('task-1');
    // 必须是同一个 signal 实例，才能保证 router 超时真正中止下游
    expect(call?.options.signal).toBe(context.signal);
    expect(call?.options.signal?.aborted).toBe(false);
  });

  it('Agent 返回非法结构 → 抛 ASTER-INTERNAL，且不透传原始值', async () => {
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => ({ pong: false, seq: 0, agentPid: -1, echo: 'RAW-SENTINEL' }),
    });
    const error = await captureRejection(
      harness.get(agentPing.name)({ traceId: TRACE_ID, taskId: 'task-1' }, createContext()),
    );

    expect(isAppError(error)).toBe(true);
    if (!isAppError(error)) {
      throw new Error('预期抛出已登记 AppError');
    }
    expect(error.code).toBe('ASTER-INTERNAL');
    expect(error.traceId).toBe(TRACE_ID);
    expect(error.details).toEqual({ channel: agentPing.name });
    expect(JSON.stringify(error)).not.toContain('RAW-SENTINEL');
  });

  it('Agent 抛已登记 AppError 时原样向上传递（保留错误码与 traceId）', async () => {
    const failure = createAppError('ASTER-AGENT-UNAVAILABLE', TRACE_ID, { agentState: 'failed' });
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => {
        throw failure;
      },
    });
    const error = await captureRejection(
      harness.get(agentPing.name)({ traceId: TRACE_ID, taskId: 'task-1' }, createContext()),
    );

    expect(error).toBe(failure);
    expect(isAppError(error)).toBe(true);
  });

  it('请求参数非法 → zod parse 抛错（由 router 映射为 INVALID_ARGS），且不触达 Agent', async () => {
    const harness = createHarness({
      snapshot: () => READY_SNAPSHOT,
      request: async () => PING_RESULT,
    });
    const error = await captureRejection(
      harness.get(agentPing.name)({ traceId: 'bad-trace', taskId: '' }, createContext()),
    );

    expect(error).toBeInstanceOf(ZodError);
    expect(harness.calls).toHaveLength(0);
  });
});
