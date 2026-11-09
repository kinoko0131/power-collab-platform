/**
 * 宿主通道接线测试（M1 workspace/file + M3 settings/model）。
 *
 * 每个新通道固定三条用例：
 * 1) 未注册通道必拒绝（router 注册面 = handlers Map，未登记即调不到）；
 * 2) 参数校验必拒绝（缺 traceId / 缺必填字段一律 ASTER-IPC-INVALID-ARGS）；
 * 3) 正常调用返回统一信封 `{ ok: true, value, traceId }`。
 *
 * 断言通过捕获 `ipcMain.handle` 的注册表驱动，不依赖真实 Electron。
 *
 * 作者：Sam（@sam）
 */
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IPC_CHANNELS,
  agentApplyDiff,
  agentRevertDiff,
  agentRunStep,
  fsReadDir,
  fsReadFile,
  fsSave,
  fsUnwatch,
  fsWatch,
  modelChat,
  modelList,
  modelRemove,
  modelSave,
  projectList,
  sessionLoad,
  settingsGet,
  settingsSet,
  workspaceCreate,
  workspaceListRecent,
  workspaceOpen,
  workspaceRemoveRecent,
  workspaceSetTrust,
  type AnyIpcChannel,
  type IpcResult,
  type StepOutcome,
  type TaskView,
} from '@aster/contracts';
import type { BrowserWindow } from 'electron';

import type { AgentTurnPort } from '../host/agent-turn-host.js';
import type { SessionPort } from '../host/session-host.js';
import type { AgentSnapshot, AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import type { Logger } from '../lifecycle/logger.js';
import { createIpcHandlers, type HostServiceAdapters, type IpcHandlerDeps } from './handlers.js';
import { registerIpcRouter } from './router.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const WORKSPACE_ID = '0123456789abcdef0123456789abcdef';
const SHA256 = 'a'.repeat(64);
const ALLOWED_URL = pathToFileURL('/app/dist/renderer/index.html').href;
const FRAME = { frameTreeNodeId: 7, processId: 4242, url: ALLOWED_URL };

const electronMock = vi.hoisted(() => ({
  registrations: [] as { channel: string; handler: (...args: never[]) => unknown }[],
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown): void => {
      electronMock.registrations.push({ channel, handler });
    },
  },
}));

/** settings.get/set 的用户侧配置返回值：只有端点选择与密钥引用，不含运维字段 */
const PREFERENCES = { modelId: null, permissionTier: 'standard', theme: 'light' } as const;
const SELECTION = { endpointId: 'ep-1', keyRef: 'safeStorage://key/ep-1' } as const;

/** 每个通道的最小合法请求与适配器返回值，值必须能通过通道 response schema */
const CASES: readonly {
  readonly channel: AnyIpcChannel;
  readonly request: Record<string, unknown>;
  readonly value: unknown;
}[] = [
  {
    channel: projectList,
    request: { traceId: TRACE_ID },
    value: {
      projects: [{ id: 'ws-1', name: 'ws', path: '/tmp/ws', lastActiveAt: 1_000 }],
    },
  },
  {
    channel: workspaceOpen,
    request: { traceId: TRACE_ID, path: '/tmp/ws' },
    value: {
      workspaceId: WORKSPACE_ID,
      rootPath: '/tmp/ws',
      trustState: 'trusted',
      readOnly: false,
      hasGitDir: true,
      openedAt: 1,
    },
  },
  {
    channel: workspaceCreate,
    request: { traceId: TRACE_ID, parentPath: '/tmp', name: 'ws' },
    value: { workspaceId: WORKSPACE_ID, rootPath: '/tmp/ws' },
  },
  {
    channel: workspaceListRecent,
    request: { traceId: TRACE_ID, limit: 5 },
    value: { items: [] },
  },
  {
    channel: workspaceRemoveRecent,
    request: { traceId: TRACE_ID, path: '/tmp/ws' },
    value: { ok: true },
  },
  {
    channel: workspaceSetTrust,
    request: { traceId: TRACE_ID, workspaceId: WORKSPACE_ID, trust: 'trusted' },
    value: { workspaceId: WORKSPACE_ID, trustState: 'trusted' },
  },
  {
    channel: fsReadDir,
    request: { traceId: TRACE_ID, workspaceId: WORKSPACE_ID, path: 'src' },
    value: {
      entries: [],
      total: 0,
      returned: 0,
      nextCursor: null,
      virtualized: false,
      ignored: false,
    },
  },
  {
    channel: fsReadFile,
    request: { traceId: TRACE_ID, workspaceId: WORKSPACE_ID, path: 'src/a.ts' },
    value: {
      path: 'src/a.ts',
      encoding: 'utf-8',
      content: '',
      sizeBytes: 0,
      sha256: SHA256,
      readOnly: false,
      readOnlyReasons: [],
      warnings: [],
      truncated: false,
    },
  },
  {
    channel: fsSave,
    request: {
      traceId: TRACE_ID,
      workspaceId: WORKSPACE_ID,
      path: 'src/a.ts',
      content: 'x',
    },
    value: { path: 'src/a.ts', sha256: SHA256, sizeBytes: 1, created: false },
  },
  {
    channel: fsWatch,
    request: { traceId: TRACE_ID, workspaceId: WORKSPACE_ID },
    value: { subscriptionId: 'sub-1' },
  },
  {
    channel: fsUnwatch,
    request: { traceId: TRACE_ID, subscriptionId: 'sub-1' },
    value: { ok: true },
  },
  {
    channel: settingsGet,
    request: { traceId: TRACE_ID },
    value: { preferences: PREFERENCES, ...SELECTION },
  },
  {
    channel: settingsSet,
    request: {
      traceId: TRACE_ID,
      // 用户侧写面：只有端点选择，运维字段由契约直接拒绝
      input: { endpointId: 'ep-1' },
    },
    value: {
      preferences: PREFERENCES,
      ...SELECTION,
      changedFields: ['endpointId'],
      auditId: 'audit-1',
    },
  },
  {
    channel: modelChat,
    request: {
      traceId: TRACE_ID,
      sessionId: 's-1',
      turnId: 't-1',
      modelId: 'deepseek',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    },
    value: {
      text: 'ok',
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1 },
      modelId: 'deepseek',
    },
  },
  {
    channel: modelList,
    request: { traceId: TRACE_ID },
    value: {
      models: [
        {
          id: 'deepseek-chat',
          displayName: 'DeepSeek Chat',
          provider: 'deepseek',
          isDefault: true,
          model: 'deepseek-chat',
          contextWindowLimit: 64000,
        },
      ],
    },
  },
  {
    channel: modelSave,
    request: {
      traceId: TRACE_ID,
      input: {
        mode: 'create',
        label: '内网模型',
        provider: 'openai-compatible',
        baseUrl: 'https://llm.corp.example/v1',
        model: 'corp-chat',
        apiKey: 'sk-user-0123456789',
        verify: true,
      },
    },
    value: {
      model: {
        id: 'user-0123abcd',
        displayName: '内网模型',
        provider: 'openai-compatible',
        model: 'corp-chat',
        isDefault: false,
        contextWindowLimit: 32768,
        source: 'user',
        keyState: 'set',
      },
      verified: true,
      changedFields: ['label', 'baseUrl', 'model', 'apiKey'],
      auditId: 'audit-2',
    },
  },
  {
    channel: modelRemove,
    request: { traceId: TRACE_ID, input: { endpointId: 'user-0123abcd' } },
    value: {
      removedId: 'user-0123abcd',
      secretDeleted: true,
      selected: { endpointId: 'deepseek-chat', changed: true, reason: 'fallback-preset' },
      auditId: 'audit-3',
    },
  },
];

/** 以 CASES 的值构造全量适配器，保证每条通道都有接线目标 */
function createAdapters(): HostServiceAdapters {
  const reply = (value: unknown) => async (): Promise<unknown> => value;
  const byName = new Map(CASES.map((item) => [item.channel.name, item.value]));
  const pick = (channel: AnyIpcChannel): (() => Promise<unknown>) =>
    reply(byName.get(channel.name));

  return {
    project: { list: pick(projectList) },
    workspace: {
      open: pick(workspaceOpen),
      create: pick(workspaceCreate),
      listRecent: pick(workspaceListRecent),
      removeRecent: pick(workspaceRemoveRecent),
      setTrust: pick(workspaceSetTrust),
    },
    fs: {
      readDir: pick(fsReadDir),
      readFile: pick(fsReadFile),
      save: pick(fsSave),
      watch: pick(fsWatch),
      unwatch: pick(fsUnwatch),
    },
    settings: { get: pick(settingsGet), set: pick(settingsSet) },
    model: {
      chat: pick(modelChat),
      list: pick(modelList),
      save: pick(modelSave),
      remove: pick(modelRemove),
    },
  };
}

const SNAPSHOT: AgentSnapshot = { state: 'ready', restarts: 0, lastHeartbeatAt: 1, pid: 4321 };

function createAgent(): AgentSupervisor {
  return {
    snapshot: (): AgentSnapshot => SNAPSHOT,
    request: async (): Promise<unknown> => ({ pong: true, seq: 1, agentPid: 4321 }),
  } as unknown as AgentSupervisor;
}

function createLogger(): Logger {
  const noop = (): void => undefined;
  return { debug: noop, info: noop, warn: noop, error: noop };
}

afterEach(() => {
  electronMock.registrations.length = 0;
});

interface Harness {
  readonly invoke: (channelName: string, request: unknown) => Promise<IpcResult<unknown>>;
  readonly channels: readonly string[];
}

function createHarness(
  host: HostServiceAdapters,
  extra: Pick<IpcHandlerDeps, 'sessions' | 'turns'> | Record<string, never> = {},
): Harness {
  electronMock.registrations.length = 0;
  const map = createIpcHandlers({
    version: '0.1.0',
    buildId: 'test',
    startedAt: 0,
    agent: createAgent(),
    host,
    ...extra,
  });
  registerIpcRouter({
    logger: createLogger(),
    getMainWindow: () =>
      ({
        webContents: { isDestroyed: () => false, mainFrame: FRAME },
      }) as unknown as BrowserWindow,
    allowedUrlPrefixes: [ALLOWED_URL],
    handlers: map,
  });

  const invoke = async (channelName: string, request: unknown): Promise<IpcResult<unknown>> => {
    const registration = electronMock.registrations.find((item) => item.channel === channelName);
    if (registration === undefined) {
      throw new Error(`通道未注册：${channelName}`);
    }
    // 真实 ipcMain 传给处理器的是 invoke 事件对象，来源校验读取 event.senderFrame
    return (await registration.handler(
      { senderFrame: FRAME } as never,
      request as never,
    )) as IpcResult<unknown>;
  };

  return { invoke, channels: [...map.keys()] };
}

describe('宿主通道注册面', () => {
  it('handlers Map 覆盖全部登记通道，未登记通道不会被 ipcMain.handle 注册', () => {
    const harness = createHarness(createAdapters());

    expect(new Set(harness.channels)).toEqual(new Set(IPC_CHANNELS.map((c) => c.name)));
    expect(electronMock.registrations).toHaveLength(IPC_CHANNELS.length);
    expect(electronMock.registrations.map((item) => item.channel)).not.toContain(
      'aster.v1.evil.channel',
    );
  });

  it('未注册通道调用必拒绝', async () => {
    const harness = createHarness(createAdapters());

    await expect(harness.invoke('aster.v1.evil.channel', { traceId: TRACE_ID })).rejects.toThrow(
      /通道未注册/,
    );
  });
});

describe.each(CASES)('通道 $channel.name', ({ channel, request, value }) => {
  it('正常调用返回统一信封', async () => {
    const harness = createHarness(createAdapters());
    const result = await harness.invoke(channel.name, request);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(`期望成功信封：${JSON.stringify(result.error)}`);
    }
    expect(result.value).toEqual(value);
    expect(result.traceId).toBe(TRACE_ID);
  });

  it('参数校验失败返回 ASTER-IPC-INVALID-ARGS', async () => {
    const harness = createHarness(createAdapters());
    // 缺 traceId 必然失败；请求只有 traceId 的通道用非法类型再证一次
    const result = await harness.invoke(channel.name, { traceId: 'not-a-ulid' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('期望失败信封');
    }
    expect(result.error.code).toBe('ASTER-IPC-INVALID-ARGS');
    expect(result.error.details?.['channel']).toBe(channel.name);
  });

  it('适配器未装配时返回对应不可用码（模型通道与通道未实现区分）', async () => {
    const harness = createHarness({});
    const result = await harness.invoke(channel.name, request);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('期望失败信封');
    }
    const modelChannel = channel.name === modelChat.name || channel.name === modelList.name;
    expect(result.error.code).toBe(
      modelChannel ? 'ASTER-MODEL-UNAVAILABLE' : 'ASTER-IPC-UNIMPLEMENTED',
    );
  });
});

describe('会话恢复与步骤推进通道（M5）', () => {
  const TASK_VIEW: TaskView = {
    taskId: 'task-1',
    title: '会话一',
    goal: '演示',
    createdAt: 1_000,
    updatedAt: 1_000,
    runtimeStatus: 'created',
    plan: null,
    messages: [],
    activities: [],
    approvals: [],
    preauth: null,
    diff: null,
    diffAppliedAt: null,
    diffRevertedAt: null,
    terminal: null,
    summary: null,
    pendingApproval: null,
    artifacts: [],
  };
  const STEP_DONE: StepOutcome = { kind: 'done', summary: '步骤完成' };

  function createSessions(): SessionPort {
    return {
      list: async () => ({ sessions: [] }),
      create: async () => ({
        sessionId: 'session-1',
        state: {
          trustState: 'untrusted',
          readOnly: false,
          openedAt: 1_000,
          status: 'idle',
          lastTurnId: null,
        },
      }),
      rename: async (input) => ({ sessionId: input.sessionId, name: input.name }),
      update: async (input) => ({
        sessionId: input.sessionId,
        skillPackageIds: [...input.skillPackageIds],
      }),
      load: async () => TASK_VIEW,
    };
  }

  function createTurns(): AgentTurnPort {
    return {
      send: async () => ({ turnId: 'turn-1' }),
      cancel: async () => ({ cancelled: true }),
      runStep: async () => STEP_DONE,
      applyDiff: async () => ({ ok: true }),
      revertDiff: async () => ({ ok: true }),
    };
  }

  const CASES: readonly {
    readonly channel: AnyIpcChannel;
    readonly request: Record<string, unknown>;
    readonly value: unknown;
  }[] = [
    {
      channel: sessionLoad,
      request: { traceId: TRACE_ID, taskId: 'task-1' },
      value: TASK_VIEW,
    },
    {
      channel: agentRunStep,
      request: { traceId: TRACE_ID, taskId: 'task-1', stepId: 'step-1' },
      value: STEP_DONE,
    },
    {
      channel: agentApplyDiff,
      request: { traceId: TRACE_ID, taskId: 'task-1', diffId: 'diff-1', checkpointId: 'ckpt-1' },
      value: { ok: true },
    },
    {
      channel: agentRevertDiff,
      request: { traceId: TRACE_ID, taskId: 'task-1', diffId: 'diff-1', checkpointId: 'ckpt-1' },
      value: { ok: true },
    },
  ];

  describe.each(CASES)('通道 $channel.name', ({ channel, request, value }) => {
    it('正常调用返回统一信封', async () => {
      const harness = createHarness(createAdapters(), {
        sessions: createSessions(),
        turns: createTurns(),
      });
      const result = await harness.invoke(channel.name, request);

      expect(result.ok).toBe(true);
      if (!result.ok) {
        throw new Error(`期望成功信封：${JSON.stringify(result.error)}`);
      }
      expect(result.value).toEqual(value);
      expect(result.traceId).toBe(TRACE_ID);
    });

    it('参数校验失败返回 ASTER-IPC-INVALID-ARGS', async () => {
      const harness = createHarness(createAdapters(), {
        sessions: createSessions(),
        turns: createTurns(),
      });
      const result = await harness.invoke(channel.name, { traceId: 'not-a-ulid' });

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('期望失败信封');
      }
      expect(result.error.code).toBe('ASTER-IPC-INVALID-ARGS');
      expect(result.error.details?.['channel']).toBe(channel.name);
    });

    it('端口未装配时返回对应不可用码', async () => {
      const harness = createHarness(createAdapters());
      const result = await harness.invoke(channel.name, request);

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('期望失败信封');
      }
      const expected =
        channel.name === sessionLoad.name ? 'ASTER-SESSION-UNAVAILABLE' : 'ASTER-AGENT-UNAVAILABLE';
      expect(result.error.code).toBe(expected);
    });
  });
});
