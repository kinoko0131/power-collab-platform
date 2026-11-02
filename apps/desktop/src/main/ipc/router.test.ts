/**
 * IPC 路由行为测试（B-05 阻断项）。
 * 覆盖：6 类来源拒绝、请求非法与 traceId 重建、真实 timeoutMs 到点后中止下游、
 * 响应 schema 非法拦截且不透传原值、普通异常与已登记 AppError 的映射差异、
 * 以及“只为 handlers Map 中存在的通道注册”这一注册面。
 * 内部函数 handleInvocation 不导出，全部通过捕获 ipcMain.handle 注册的处理器驱动。
 *
 * 作者：Sam（@sam）
 */
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  IPC_CHANNELS,
  TraceIdSchema,
  appGetVersion,
  appHealth,
  createAppError,
  findIpcChannel,
  type AppError,
  type IpcResult,
} from '@aster/contracts';
import type { BrowserWindow } from 'electron';

import type { LogFields, LogLevel, Logger } from '../lifecycle/logger.js';
import type { IpcChannelHandler } from './handlers.js';
import { registerIpcRouter } from './router.js';

interface HandlerRegistration {
  readonly channel: string;
  readonly handler: (...args: never[]) => unknown;
}

interface LogRecord {
  readonly level: LogLevel;
  readonly event: string;
  readonly fields: LogFields | undefined;
  readonly traceId: string | undefined;
}

interface FakeFrame {
  readonly frameTreeNodeId: number;
  readonly processId: number;
  readonly url: string;
}

interface FakeInvokeEvent {
  readonly senderFrame: FakeFrame | null;
}

interface DenialCase {
  readonly label: string;
  readonly event: FakeInvokeEvent;
  readonly getMainWindow: () => BrowserWindow | null;
}

interface HarnessOptions {
  readonly handlers?: ReadonlyMap<string, IpcChannelHandler>;
  readonly getMainWindow?: () => BrowserWindow | null;
  readonly allowedUrlPrefixes?: readonly string[];
}

interface Harness {
  readonly invoke: (
    channelName: string,
    event: FakeInvokeEvent,
    request: unknown,
  ) => Promise<IpcResult<unknown>>;
  readonly registrations: readonly HandlerRegistration[];
  readonly logs: readonly LogRecord[];
}

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const OTHER_TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ1';
const ALLOWED_URL = pathToFileURL('/app/dist/renderer/index.html').href;
const ALLOWED_PREFIXES: readonly string[] = [ALLOWED_URL];
const TRUSTED_FRAME: FakeFrame = { frameTreeNodeId: 7, processId: 4242, url: ALLOWED_URL };
const VALID_HEALTH = {
  status: 'ok',
  uptimeMs: 10,
  startedAt: 1,
  agent: { state: 'ready', restarts: 0, lastHeartbeatAt: null },
} as const;

const electronMock = vi.hoisted(() => ({
  registrations: [] as HandlerRegistration[],
}));

// electron 在 node 环境不可用：只提供 ipcMain.handle 的闭包替身，捕获注册的处理器
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown): void => {
      electronMock.registrations.push({ channel, handler });
    },
  },
}));

function createMainWindow(
  overrides: { readonly destroyed?: boolean; readonly mainFrame?: FakeFrame } = {},
): BrowserWindow {
  const mainFrame = overrides.mainFrame ?? TRUSTED_FRAME;
  return {
    webContents: {
      isDestroyed: (): boolean => overrides.destroyed ?? false,
      mainFrame,
    },
  } as unknown as BrowserWindow;
}

function trustedEvent(): FakeInvokeEvent {
  return { senderFrame: TRUSTED_FRAME };
}

function createFakeLogger(records: LogRecord[]): Logger {
  const record =
    (level: LogLevel) =>
    (event: string, fields?: LogFields, traceId?: string): void => {
      records.push({ level, event, fields, traceId });
    };
  return {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
}

function createHarness(options: HarnessOptions = {}): Harness {
  electronMock.registrations.length = 0;
  const logs: LogRecord[] = [];
  const registrations = electronMock.registrations;
  registerIpcRouter({
    logger: createFakeLogger(logs),
    getMainWindow: options.getMainWindow ?? ((): BrowserWindow => createMainWindow()),
    allowedUrlPrefixes: options.allowedUrlPrefixes ?? ALLOWED_PREFIXES,
    handlers: options.handlers ?? new Map<string, IpcChannelHandler>(),
  });

  const invoke = async (
    channelName: string,
    event: FakeInvokeEvent,
    request: unknown,
  ): Promise<IpcResult<unknown>> => {
    const registration = registrations.find((item) => item.channel === channelName);
    if (registration === undefined) {
      throw new Error(`通道未被注册：${channelName}`);
    }
    const invokeHandler = registration.handler as unknown as (
      event: FakeInvokeEvent,
      request: unknown,
    ) => Promise<IpcResult<unknown>>;
    return invokeHandler(event, request);
  };

  return { invoke, registrations, logs };
}

function expectFailure(result: IpcResult<unknown>): AppError {
  if (result.ok) {
    throw new Error('预期失败，但 router 返回了成功信封');
  }
  return result.error;
}

function expectSuccess(result: IpcResult<unknown>): unknown {
  if (!result.ok) {
    throw new Error(`预期成功，但 router 返回了错误：${result.error.code}`);
  }
  return result.value;
}

afterEach(() => {
  vi.useRealTimers();
});

const DENIAL_CASES: readonly DenialCase[] = [
  {
    label: '主窗口不存在',
    event: trustedEvent(),
    getMainWindow: () => null,
  },
  {
    label: 'webContents 已销毁',
    event: trustedEvent(),
    getMainWindow: () => createMainWindow({ destroyed: true }),
  },
  {
    label: 'senderFrame 为 null',
    event: { senderFrame: null },
    getMainWindow: () => createMainWindow(),
  },
  {
    label: 'frameTreeNodeId 与 mainFrame 不一致',
    event: { senderFrame: { ...TRUSTED_FRAME, frameTreeNodeId: 99 } },
    getMainWindow: () => createMainWindow(),
  },
  {
    label: 'processId 与 mainFrame 不一致',
    event: { senderFrame: { ...TRUSTED_FRAME, processId: 99 } },
    getMainWindow: () => createMainWindow(),
  },
  {
    label: 'URL 不在白名单',
    event: { senderFrame: { ...TRUSTED_FRAME, url: 'https://example.com/' } },
    getMainWindow: () => createMainWindow(),
  },
];

describe('来源校验', () => {
  it.each(DENIAL_CASES)('$label → ASTER-IPC-DENIED 且业务处理器不执行', async (testCase) => {
    let businessCalls = 0;
    const handler: IpcChannelHandler = async () => {
      businessCalls += 1;
      return VALID_HEALTH;
    };
    const harness = createHarness({
      handlers: new Map([[appHealth.name, handler]]),
      getMainWindow: testCase.getMainWindow,
    });

    const result = await harness.invoke(appHealth.name, testCase.event, { traceId: TRACE_ID });
    const error = expectFailure(result);

    expect(error.code).toBe('ASTER-IPC-DENIED');
    expect(error.traceId).toBe(TRACE_ID);
    expect(error.details).toEqual({ channel: appHealth.name });
    expect(businessCalls).toBe(0);

    const deniedLogs = harness.logs.filter((log) => log.fields?.['result'] === 'denied');
    expect(deniedLogs).toHaveLength(1);
    expect(deniedLogs[0]?.fields?.['code']).toBe('ASTER-IPC-DENIED');
    expect(deniedLogs[0]?.traceId).toBe(TRACE_ID);
  });

  it('来源可信时业务处理器被调用且参数为 schema 解析后的值', async () => {
    const seen: unknown[] = [];
    const handler: IpcChannelHandler = async (request) => {
      seen.push(request);
      return VALID_HEALTH;
    };
    const harness = createHarness({ handlers: new Map([[appHealth.name, handler]]) });

    const result = await harness.invoke(appHealth.name, trustedEvent(), { traceId: TRACE_ID });
    expectSuccess(result);
    expect(result).toEqual({ ok: true, value: VALID_HEALTH, traceId: TRACE_ID });
    expect(seen).toEqual([{ traceId: TRACE_ID }]);
  });
});

describe('请求参数校验', () => {
  it.each([
    { label: 'traceId 非法', request: { traceId: 'not-a-ulid' } },
    { label: 'traceId 缺失', request: {} },
    { label: '请求为 null', request: null },
    { label: '请求为非对象字符串', request: 'oops' },
  ])('$label → ASTER-IPC-INVALID-ARGS 并新建合法 traceId', async ({ request }) => {
    let businessCalls = 0;
    const handler: IpcChannelHandler = async () => {
      businessCalls += 1;
      return VALID_HEALTH;
    };
    const harness = createHarness({ handlers: new Map([[appHealth.name, handler]]) });

    const result = await harness.invoke(appHealth.name, trustedEvent(), request);
    const error = expectFailure(result);

    expect(error.code).toBe('ASTER-IPC-INVALID-ARGS');
    expect(error.traceId).not.toBe('not-a-ulid');
    // 新建的 traceId 必须仍是合法 ULID，才能用于日志关联
    expect(TraceIdSchema.safeParse(error.traceId).success).toBe(true);
    expect(businessCalls).toBe(0);
    expect(harness.logs.filter((log) => log.fields?.['result'] === 'error')).toHaveLength(1);
  });
});

describe('超时控制', () => {
  it('真实 timeoutMs 到点后返回 ASTER-TIMEOUT，且下游 AbortSignal 已被 abort', async () => {
    vi.useFakeTimers();
    const channel = findIpcChannel(appHealth.name);
    if (channel === undefined) {
      throw new Error('契约中缺少 app.health 通道');
    }
    const timeoutMs = channel.timeoutMs;

    let capturedSignal: AbortSignal | undefined;
    const neverSettles: IpcChannelHandler = (_request, context) => {
      capturedSignal = context.signal;
      return new Promise<unknown>(() => {
        // 故意永不 settle：只有 router 的超时路径能让调用返回
      });
    };
    const harness = createHarness({ handlers: new Map([[appHealth.name, neverSettles]]) });

    let settled = false;
    const pending = harness
      .invoke(appHealth.name, trustedEvent(), { traceId: TRACE_ID })
      .then((result) => {
        settled = true;
        return result;
      });

    await vi.advanceTimersByTimeAsync(0);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    // 差 1ms 时既不能提前超时，也不能提前 abort
    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    expect(settled).toBe(false);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    const error = expectFailure(result);

    expect(error.code).toBe('ASTER-TIMEOUT');
    expect(error.traceId).toBe(TRACE_ID);
    // 证明超时确实中止了下游，而不是只给调用方返回错误码
    expect(capturedSignal?.aborted).toBe(true);
    expect(harness.logs.some((log) => log.fields?.['code'] === 'ASTER-TIMEOUT')).toBe(true);
  });
});

describe('响应 schema 校验', () => {
  it.each([
    { label: '缺少必填字段', value: { status: 'ok' } },
    {
      label: '字段类型越界',
      value: {
        status: 'ok',
        uptimeMs: 'RAW-SENTINEL',
        startedAt: 1,
        agent: { state: 'ready', restarts: 0, lastHeartbeatAt: null },
      },
    },
  ])('$label → ASTER-INTERNAL 且不透传原始返回值', async ({ value }) => {
    const handler: IpcChannelHandler = async () => value;
    const harness = createHarness({ handlers: new Map([[appHealth.name, handler]]) });

    const result = await harness.invoke(appHealth.name, trustedEvent(), { traceId: TRACE_ID });
    const error = expectFailure(result);

    expect(error.code).toBe('ASTER-INTERNAL');
    expect(error.details).toEqual({ channel: appHealth.name });
    expect(result).not.toHaveProperty('value');
    expect(JSON.stringify(result)).not.toContain('RAW-SENTINEL');
  });
});

describe('异常映射', () => {
  it('普通 Error → ASTER-INTERNAL，且异常正文不外泄', async () => {
    const handler: IpcChannelHandler = async () => {
      throw new Error('SECRET-TOKEN-123');
    };
    const harness = createHarness({ handlers: new Map([[appHealth.name, handler]]) });

    const result = await harness.invoke(appHealth.name, trustedEvent(), { traceId: TRACE_ID });
    const error = expectFailure(result);

    expect(error.code).toBe('ASTER-INTERNAL');
    expect(error.traceId).toBe(TRACE_ID);
    expect(error.message).toBe('应用内部错误');
    expect(JSON.stringify(result)).not.toContain('SECRET-TOKEN-123');
  });

  it('处理器抛 ZodError → ASTER-IPC-INVALID-ARGS（schema 错误归为参数非法）', async () => {
    const handler: IpcChannelHandler = async () => {
      throw new ZodError([]);
    };
    const harness = createHarness({ handlers: new Map([[appHealth.name, handler]]) });

    const result = await harness.invoke(appHealth.name, trustedEvent(), { traceId: TRACE_ID });
    const error = expectFailure(result);

    expect(error.code).toBe('ASTER-IPC-INVALID-ARGS');
    expect(error.traceId).toBe(TRACE_ID);
  });

  it('已登记 AppError 保留原错误码、traceId 与 details', async () => {
    const registered: AppError = createAppError('ASTER-AGENT-UNAVAILABLE', OTHER_TRACE_ID, {
      agentState: 'failed',
    });
    const handler: IpcChannelHandler = async () => {
      throw registered;
    };
    const harness = createHarness({ handlers: new Map([[appHealth.name, handler]]) });

    const result = await harness.invoke(appHealth.name, trustedEvent(), { traceId: TRACE_ID });
    const error = expectFailure(result);

    expect(error).toEqual(registered);
    expect(error.code).toBe('ASTER-AGENT-UNAVAILABLE');
    expect(error.traceId).toBe(OTHER_TRACE_ID);
    expect(harness.logs.some((log) => log.fields?.['code'] === 'ASTER-AGENT-UNAVAILABLE')).toBe(
      true,
    );
  });
});

describe('通道注册面', () => {
  const handler: IpcChannelHandler = async () => VALID_HEALTH;

  it('只为 handlers Map 中存在的通道注册，顺序与 IPC_CHANNELS 一致', () => {
    const harness = createHarness({
      handlers: new Map([
        [appGetVersion.name, handler],
        [appHealth.name, handler],
      ]),
    });
    expect(harness.registrations.map((item) => item.channel)).toEqual([
      appGetVersion.name,
      appHealth.name,
    ]);
    expect(harness.registrations).toHaveLength(2);
  });

  it('未登记通道即使出现在 handlers 中也不会注册', () => {
    const harness = createHarness({
      handlers: new Map([['aster.v1.unknown.channel', handler]]),
    });
    expect(harness.registrations).toHaveLength(0);
  });

  it('handlers 为空 Map 时注册次数为 0', () => {
    const harness = createHarness();
    expect(harness.registrations).toHaveLength(0);
  });

  it('全量 handlers 精确注册 IPC_CHANNELS 的每个通道', () => {
    const all = new Map(IPC_CHANNELS.map((channel) => [channel.name, handler]));
    const harness = createHarness({ handlers: all });
    expect(harness.registrations.map((item) => item.channel)).toEqual(
      IPC_CHANNELS.map((channel) => channel.name),
    );
    expect(harness.registrations).toHaveLength(IPC_CHANNELS.length);
  });
});
