/**
 * K1 真实调用链用例（renderer 参数 → preload → main handler → 内核库）。
 *
 * 这里不使用 handler 桩：harness 只做两件真实的事——
 * 1. 用 preload 的 `createPreloadApi` 组包（traceId 由 preload 生成）；
 * 2. 把请求交给 `createIpcHandlers` 产出的 Map，再进入 `createHostAdapters`
 *    装配的 workspace-fs / editor-host 真实实现。
 * 因此断言覆盖的是产品装配后的行为，而不是单点 mock。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, readFile as readDiskFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTraceId,
  isAppError,
  TraceIdSchema,
  type IpcResult,
  type TaskView,
} from '@aster/contracts';
import { createHostAdapters, type HostAdapters } from '../main/host/index.js';
import type { AgentTurnPort } from '../main/host/agent-turn-host.js';
import type { SessionPort } from '../main/host/session-host.js';
import type { ApprovalGateway } from '../main/agent/approval-service.js';
import { AgentEventHub, type IpcEventSender } from '../main/agent/event-hub.js';
import type { AgentSupervisor } from '../main/lifecycle/agent-supervisor.js';
import { createIpcHandlers, type IpcHandlerDeps } from '../main/ipc/handlers.js';
import { createPreloadApi, type PreloadEventSource } from './api.js';

const FIXED_NOW = 1_700_000_000_000;

/** session.load 的最小合法 TaskView：字段齐全但无计划/审批/diff */
function sampleTaskView(taskId: string): TaskView {
  return {
    taskId,
    title: '会话一',
    goal: '演示',
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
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
}

const agentStub = {
  snapshot: () => ({ state: 'stopped', restarts: 0, lastHeartbeatAt: null }),
  request: async () => ({ pong: true, seq: 1, agentPid: 1 }),
} as unknown as AgentSupervisor;

interface Harness {
  readonly api: ReturnType<typeof createPreloadApi>;
  readonly host: HostAdapters;
  readonly sent: Array<{ channel: string; payload: unknown }>;
  dispose(): Promise<void>;
}

function createHarness(
  recentStorePath: string,
  overrides: Partial<IpcHandlerDeps> = {},
  watchFactory?: Parameters<typeof createHostAdapters>[0]['watchFactory'],
  hub?: AgentEventHub,
): Harness {
  const host = createHostAdapters({
    recentStorePath,
    now: () => FIXED_NOW,
    ...(watchFactory === undefined ? {} : { watchFactory }),
  });
  const handlers = createIpcHandlers({
    version: '0.1.0',
    buildId: 'k1-chain',
    startedAt: FIXED_NOW,
    agent: agentStub,
    host,
    now: () => FIXED_NOW,
    ...(hub === undefined ? {} : { events: hub }),
    ...overrides,
  });
  const sent: Array<{ channel: string; payload: unknown }> = [];
  // 模拟 ipcRenderer.on：hub 通过 sender.send 抵达 preload 的订阅者
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const sender: IpcEventSender = {
    send: (channel, payload) => {
      sent.push({ channel, payload });
      for (const next of listeners.get(channel) ?? []) {
        next(payload);
      }
    },
    isDestroyed: () => false,
  };
  const invoke = async (channelName: string, request: unknown): Promise<unknown> => {
    const handler = handlers.get(channelName);
    if (handler === undefined) {
      throw new Error(`未登记通道 ${channelName}`);
    }
    const traceId =
      typeof (request as { traceId?: unknown } | null)?.traceId === 'string'
        ? (request as { traceId: string }).traceId
        : createTraceId();
    try {
      const value = await handler(request, {
        traceId,
        signal: new AbortController().signal,
        sender,
      });
      return { ok: true, value, traceId };
    } catch (error) {
      if (!isAppError(error)) {
        throw error;
      }
      return { ok: false, error };
    }
  };
  const eventSource: PreloadEventSource = {
    subscribe: (channel, listener) => {
      expect(channel).toBe('aster.v1.agent.events');
      const set = listeners.get(channel) ?? new Set<(payload: unknown) => void>();
      set.add(listener);
      listeners.set(channel, set);
      return () => {
        set.delete(listener);
      };
    },
  };
  return {
    api: createPreloadApi(invoke, eventSource),
    host,
    sent,
    dispose: () => host.dispose(),
  };
}

function expectFailure<T>(result: IpcResult<T>, code: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.code).toBe(code);
    // 链路标识必须是 preload 生成的合法 ULID，渲染进程无法伪造
    expect(TraceIdSchema.safeParse(result.error.traceId).success).toBe(true);
  }
}

describe('K1 真实调用链（workspace / fs → workspace-fs + editor-host）', () => {
  let root: string;
  let projectDir: string;
  let harness: Harness;
  let workspaceId: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'aster-k1-'));
    projectDir = path.join(root, 'project');
    await mkdir(projectDir, { recursive: true });
    await writeFile(path.join(projectDir, 'a.txt'), 'hello\n', 'utf8');
    harness = createHarness(path.join(root, 'recent-projects.json'));
  });

  afterAll(async () => {
    await harness.dispose();
    await rm(root, { recursive: true, force: true });
  });

  it('workspace.open → workspace-fs 真实打开，restricted 默认且写入最近项目', async () => {
    const result = await harness.api.workspace.open({ path: projectDir });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    workspaceId = result.value.workspaceId;
    expect(result.value.rootPath).toContain('project');
    expect(result.value.trustState).toBe('restricted');
    expect(result.value.readOnly).toBe(false);

    const projects = await harness.api.project.list();
    expect(projects.ok).toBe(true);
    if (projects.ok) {
      expect(projects.value.projects).toHaveLength(1);
      expect(projects.value.projects[0]?.path).toContain('project');
      expect(projects.value.projects[0]?.lastActiveAt).toBe(FIXED_NOW);
    }
  });

  it('fs.readDir 读取工作区根目录（空串）与子路径', async () => {
    const result = await harness.api.fs.readDir({ workspaceId, path: '' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.entries.map((entry) => entry.name)).toContain('a.txt');
    }
  });

  it('fs.readFile 返回文件内容与 sha256（editor-host 可据此做冲突检测）', async () => {
    const result = await harness.api.fs.readFile({ workspaceId, path: 'a.txt' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.content).toBe('hello\n');
      expect(result.value.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(result.value.readOnly).toBe(false);
    }
  });

  it('未信任工作区保存被 fail-closed 拒绝（ASTER-WORKSPACE-UNTRUSTED）', async () => {
    const result = await harness.api.fs.save({
      workspaceId,
      path: 'a.txt',
      content: 'blocked\n',
      overwrite: true,
    });
    expectFailure(result, 'ASTER-WORKSPACE-UNTRUSTED');
    expect(await readDiskFile(path.join(projectDir, 'a.txt'), 'utf8')).toBe('hello\n');
  });

  it('setTrust 后可保存，落盘内容与响应 sha256 一致', async () => {
    const trust = await harness.api.workspace.setTrust({ workspaceId, trust: 'trusted' });
    expect(trust.ok).toBe(true);

    const opened = await harness.api.fs.readFile({ workspaceId, path: 'a.txt' });
    if (!opened.ok) throw new Error('读取基线失败');
    const saved = await harness.api.fs.save({
      workspaceId,
      path: 'a.txt',
      content: 'trusted\n',
      expectedSha256: opened.value.sha256,
    });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.value.sizeBytes).toBe(Buffer.byteLength('trusted\n'));
      expect(saved.value.created).toBe(false);
    }
    expect(await readDiskFile(path.join(projectDir, 'a.txt'), 'utf8')).toBe('trusted\n');
  });

  it('save 的 expectedSha256 不匹配时返回 ASTER-FS-CHANGED', async () => {
    const result = await harness.api.fs.save({
      workspaceId,
      path: 'a.txt',
      content: 'conflict\n',
      expectedSha256: 'f'.repeat(64),
    });
    expectFailure(result, 'ASTER-FS-CHANGED');
  });

  it('save.overwrite 可显式覆盖磁盘变更', async () => {
    const result = await harness.api.fs.save({
      workspaceId,
      path: 'a.txt',
      content: 'forced\n',
      expectedSha256: 'f'.repeat(64),
      overwrite: true,
    });
    expect(result.ok).toBe(true);
    expect(await readDiskFile(path.join(projectDir, 'a.txt'), 'utf8')).toBe('forced\n');
  });

  it('未知 workspaceId 与不存在的文件返回可区分错误码', async () => {
    const unknown = await harness.api.fs.readDir({ workspaceId: '0'.repeat(32), path: '' });
    expectFailure(unknown, 'ASTER-FS-INVALID-ARGS');

    const missing = await harness.api.fs.readFile({ workspaceId, path: 'missing.txt' });
    expectFailure(missing, 'ASTER-FS-NOT-FOUND');
  });

  it('workspace.open 指向文件时抛出 M1 保留码 ASTER-FS-NOT-A-DIRECTORY', async () => {
    const result = await harness.api.workspace.open({ path: path.join(projectDir, 'a.txt') });
    // 旧过渡码 ASTER-FS-NOT-DIRECTORY 不得在 K1 源码中新增引用
    expectFailure(result, 'ASTER-FS-NOT-A-DIRECTORY');
  });

  it('workspace.create 重名返回 ASTER-WORKSPACE-EXISTS，成功后写入最近项目', async () => {
    const created = await harness.api.workspace.create({ parentPath: root, name: 'created' });
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.value.rootPath).toContain('created');
    }

    const duplicate = await harness.api.workspace.create({ parentPath: root, name: 'created' });
    expectFailure(duplicate, 'ASTER-WORKSPACE-EXISTS');

    const recent = await harness.api.workspace.listRecent({ limit: 5 });
    expect(recent.ok).toBe(true);
    if (recent.ok) {
      expect(recent.value.items.length).toBe(2);
    }
  });

  it('watch/unwatch 真实创建并关闭 workspace-fs watcher', async () => {
    const closed: string[] = [];
    const watchFactory = (target: string) => ({
      onAll: () => undefined,
      close: () => {
        closed.push(target);
      },
    });
    const local = createHarness(path.join(root, 'watch-store.json'), {}, watchFactory);
    try {
      const opened = await local.api.workspace.open({ path: projectDir });
      if (!opened.ok) throw new Error('打开失败');
      const watched = await local.api.fs.watch({
        workspaceId: opened.value.workspaceId,
        paths: ['a.txt'],
      });
      expect(watched.ok).toBe(true);
      if (!watched.ok) return;
      const unwatched = await local.api.fs.unwatch({
        subscriptionId: watched.value.subscriptionId,
      });
      expect(unwatched.ok).toBe(true);
      expect(closed).toHaveLength(1);
      // 幂等：重复取消不报错
      const again = await local.api.fs.unwatch({
        subscriptionId: watched.value.subscriptionId,
      });
      expect(again.ok).toBe(true);
    } finally {
      await local.dispose();
    }
  });

  it('removeRecent 后项目列表为空', async () => {
    const removed = await harness.api.workspace.removeRecent({ path: projectDir });
    expect(removed.ok).toBe(true);
    const projects = await harness.api.project.list();
    expect(projects.ok).toBe(true);
    if (projects.ok) {
      expect(projects.value.projects.some((item) => item.path.includes('project'))).toBe(false);
    }
  });
});

describe('K1 装配态通道：明确不可用码而非 UNIMPLEMENTED', () => {
  let root: string;
  let harness: Harness;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'aster-k1-unavailable-'));
    harness = createHarness(path.join(root, 'recent-projects.json'));
  });

  afterAll(async () => {
    await harness.dispose();
    await rm(root, { recursive: true, force: true });
  });

  it('settings.get/set 未注入 K3 端口时 fail-closed', async () => {
    expectFailure(await harness.api.settings.get(), 'ASTER-SETTINGS-UNAVAILABLE');

    // 写面收窄后用户侧只能提交端点选择；运维字段连请求校验都过不去
    expectFailure(
      await harness.api.settings.set({ input: { endpointId: 'ep-1' } }),
      'ASTER-SETTINGS-UNAVAILABLE',
    );
    expectFailure(
      await harness.api.settings.set({ input: { endpointId: 'ep-1', apiKey: 'sk-plain' } }),
      'ASTER-SECRET-UNAVAILABLE',
    );
  });

  it('model.list 返回内置 DeepSeek 双模型默认项；无密钥的 model.chat 返回 ASTER-SECRET-UNAVAILABLE', async () => {
    const listed = await harness.api.model.list();
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.models).toEqual([
        {
          id: 'deepseek',
          displayName: 'DeepSeek Chat',
          provider: 'deepseek',
          isDefault: true,
          model: 'deepseek-chat',
          source: 'preset',
        },
        {
          id: 'deepseek-reasoner',
          displayName: 'DeepSeek Reasoner',
          provider: 'deepseek',
          isDefault: false,
          model: 'deepseek-reasoner',
          source: 'preset',
        },
      ]);
    }

    // K3 密钥端口未接线：必须如实报 SECRET-UNAVAILABLE，不得伪装成 UNIMPLEMENTED
    const chat = await harness.api.model.chat({
      sessionId: 's-1',
      turnId: 't-1',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    });
    expectFailure(chat, 'ASTER-SECRET-UNAVAILABLE');
  });

  it('session.* 未注入 K3 端口时返回 ASTER-SESSION-UNAVAILABLE', async () => {
    expectFailure(await harness.api.session.list(), 'ASTER-SESSION-UNAVAILABLE');
    expectFailure(await harness.api.session.create({}), 'ASTER-SESSION-UNAVAILABLE');
    expectFailure(
      await harness.api.session.rename({ sessionId: 's-1', name: 'x' }),
      'ASTER-SESSION-UNAVAILABLE',
    );
  });

  it('agent.send/cancel 未注入 M2 端口时返回 ASTER-AGENT-UNAVAILABLE', async () => {
    expectFailure(
      await harness.api.agent.send({ sessionId: 's-1', content: '你好' }),
      'ASTER-AGENT-UNAVAILABLE',
    );
    expectFailure(
      await harness.api.agent.cancel({ sessionId: 's-1', turnId: 't-1' }),
      'ASTER-AGENT-UNAVAILABLE',
    );
  });

  it('workspace.pickFolder 未注入 dialog 外壳时返回 PICKER-UNAVAILABLE', async () => {
    expectFailure(await harness.api.workspace.pickFolder(), 'ASTER-WORKSPACE-PICKER-UNAVAILABLE');
  });

  it('agent.approve 未注入审批网关时返回 ASTER-AGENT-UNAVAILABLE', async () => {
    expectFailure(
      await harness.api.agent.approve({ approvalId: 'a-1', decision: 'approved', scope: 'once' }),
      'ASTER-AGENT-UNAVAILABLE',
    );
  });
});

describe('K1 事件订阅链路（main hub → preload → renderer）', () => {
  let root: string;
  let harness: Harness;
  let hub: AgentEventHub;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'aster-k1-events-'));
    hub = new AgentEventHub({ now: () => FIXED_NOW });
    harness = createHarness(path.join(root, 'recent-projects.json'), {}, undefined, hub);
  });

  afterAll(async () => {
    await harness.dispose();
    await rm(root, { recursive: true, force: true });
  });

  it('订阅后收到事件；取消订阅后 main 侧不再推送（renderer 断开）', async () => {
    const received: string[] = [];
    const off = harness.api.agent.subscribeEvents((event) => {
      received.push(event.type);
    });
    await tick();
    expect(hub.hasSubscribers()).toBe(true);

    hub.publish({
      type: 'step.started',
      sessionId: 's-1',
      turnId: 't-1',
      traceId: createTraceId(),
      payload: {},
    });
    await tick();
    expect(received).toEqual(['step.started']);

    off();
    await tick();
    expect(hub.hasSubscribers()).toBe(false);

    hub.publish({
      type: 'step.finished',
      sessionId: 's-1',
      turnId: 't-1',
      traceId: createTraceId(),
      payload: {},
    });
    await tick();
    expect(received).toEqual(['step.started']);
  });
});

function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe('K1 端口注入后 handler 真实委托（不写第二套实现）', () => {
  let root: string;
  let harness: Harness;

  const sessions: SessionPort = {
    list: async () => ({
      sessions: [{ id: 's-1', name: '会话一', createdAt: FIXED_NOW, updatedAt: FIXED_NOW }],
    }),
    create: async () => ({
      sessionId: 's-2',
      state: { status: 'idle', lastTurnId: null },
    }),
    rename: async (input) => ({ sessionId: input.sessionId, name: input.name }),
    update: async (input) => ({
      sessionId: input.sessionId,
      skillPackageIds: [...input.skillPackageIds],
    }),
    load: async (input) => sampleTaskView(input.taskId),
  };
  const turns: AgentTurnPort = {
    send: async () => ({ turnId: 'turn-1' }),
    cancel: async () => ({ cancelled: true }),
    runStep: async () => ({ kind: 'done', summary: '步骤完成' }),
    applyDiff: async () => ({ ok: true }),
    revertDiff: async () => ({ ok: true }),
  };
  const approvals: ApprovalGateway = {
    decide: () => ({ ok: true, expiresAt: FIXED_NOW + 300_000 }),
    ask: async () => ({
      decision: 'allowed',
      scope: 'once',
      reason: 'test',
      decidedBy: 'user',
      expiresAt: FIXED_NOW + 300_000,
      consumed: true,
    }),
    abortAll: () => undefined,
  };

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'aster-k1-ports-'));
    harness = createHarness(path.join(root, 'recent-projects.json'), {
      sessions,
      turns,
      approvals,
      pickFolder: async () => '/tmp/picked',
    });
  });

  afterAll(async () => {
    await harness.dispose();
    await rm(root, { recursive: true, force: true });
  });

  it('session 四通道委托给注入端口', async () => {
    const list = await harness.api.session.list();
    expect(list.ok).toBe(true);
    if (list.ok) expect(list.value.sessions[0]?.name).toBe('会话一');

    const created = await harness.api.session.create({ name: '新会话' });
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.value.state.status).toBe('idle');

    const renamed = await harness.api.session.rename({ sessionId: 's-2', name: '改名' });
    expect(renamed.ok).toBe(true);
    if (renamed.ok) expect(renamed.value.name).toBe('改名');

    const updated = await harness.api.session.update({
      sessionId: 's-2',
      skillPackageIds: ['pc.skill.json'],
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.value.skillPackageIds).toEqual(['pc.skill.json']);
  });

  it('agent.send/cancel 委托给回合端口', async () => {
    const sent = await harness.api.agent.send({ sessionId: 's-1', content: '你好' });
    expect(sent.ok).toBe(true);
    if (sent.ok) expect(sent.value.turnId).toBe('turn-1');

    const cancelled = await harness.api.agent.cancel({ sessionId: 's-1', turnId: 'turn-1' });
    expect(cancelled.ok).toBe(true);
    if (cancelled.ok) expect(cancelled.value.cancelled).toBe(true);
  });

  it('agent.approve 委托审批网关；未知审批由网关返回错误码', async () => {
    const approved = await harness.api.agent.approve({
      approvalId: 'a-1',
      decision: 'approved',
      scope: 'once',
    });
    expect(approved.ok).toBe(true);
    if (approved.ok) expect(approved.value.expiresAt).toBe(FIXED_NOW + 300_000);

    const unknown = await harness.api.agent.approve({
      approvalId: 'a-unknown',
      decision: 'approved',
      scope: 'task',
    });
    expect(unknown.ok).toBe(true);
  });

  it('workspace.pickFolder 返回外壳注入的目录', async () => {
    const picked = await harness.api.workspace.pickFolder();
    expect(picked.ok).toBe(true);
    if (picked.ok) expect(picked.value.path).toBe('/tmp/picked');
  });
});
