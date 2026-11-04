/* eslint-disable no-restricted-imports -- 跨层端到端测试：必须同时装配主进程宿主与渲染层控制器 */
/**
 * 端到端证据：假模型端口 → 真实宿主（createHostAdapters + createIpcHandlers）
 * → 真实渲染层控制器与 diff 卡片 → 真实磁盘写入/回滚。
 *
 * 断言链路：新建会话 → 发送 → 收到 plan.proposed → 自动 pump（不走 agent.approve）
 * → runStep 返回 diff → 卡片出现且按钮可点 → apply 落盘 → revert 还原。
 *
 * 作者：Sam（@sam）
 */
// @vitest-environment jsdom
import { mkdtempSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AGENT_EVENTS_CHANNEL, type AgentPushEvent } from '@aster/contracts';
import type { AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import { ApprovalService } from '../agent/approval-service.js';
import { AgentEventHub } from '../agent/event-hub.js';
import { createAgentStateStore, type AgentStateStore } from './agent-state-store.js';
import { createHostAdapters, type HostAdapters } from './index.js';
import { createIpcHandlers } from '../ipc/handlers.js';
import { WorkbenchController } from '../../renderer/features/workbench/controller.js';
import { createHostGateway } from '../../renderer/features/workbench/gateway.js';
import { activeTask } from '../../renderer/features/workbench/machine.js';
import { createDiffCard } from '../../renderer/features/workbench/views/diff-card.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const ORIGINAL = "const hello = 'hello';\n";
const PATCHED = "const hello = 'hello world';\n";

let root: string;
let workspaceDir: string;
let filePath: string;
let host: HostAdapters;
let store: AgentStateStore;
let hub: AgentEventHub;
let handlers: ReadonlyMap<string, unknown>;
/** 渲染层最近一次 workspace.open 得到的 workspaceId（用于补信任态） */
let latestWorkspaceId: string | null = null;

/** 调用真实 IPC handler 并包成 preload 的 IpcResult 信封 */
function invoke(
  channel: string,
): (request?: Record<string, unknown>) => Promise<Record<string, unknown>> {
  const handler = handlers.get(channel) as
    | ((request: unknown, context: { traceId: string; signal: AbortSignal }) => Promise<unknown>)
    | undefined;
  if (handler === undefined) throw new Error(`未注册通道：${channel}`);
  return async (request = {}) => {
    try {
      const value = await handler(
        { ...request, traceId: TRACE_ID },
        { traceId: TRACE_ID, signal: new AbortController().signal },
      );
      return { ok: true, value };
    } catch (error) {
      const record = error as { code?: unknown; message?: unknown; details?: unknown };
      return {
        ok: false,
        error: {
          code: typeof record.code === 'string' ? record.code : 'ASTER-INTERNAL',
          message: typeof record.message === 'string' ? record.message : String(error),
          details: record.details,
        },
      };
    }
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'aster-renderer-e2e-'));
  workspaceDir = join(root, 'workspace');
  filePath = join(workspaceDir, 'a.ts');
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(filePath, ORIGINAL, 'utf8');

  hub = new AgentEventHub({});
  store = createAgentStateStore(join(root, 'agent-state'));
  host = createHostAdapters({
    recentStorePath: join(root, 'recent-projects.json'),
    agentStore: store,
    checkpointRoot: join(root, 'checkpoints'),
    events: hub,
    // 假模型端口：真实返回修改后的完整文件内容，落盘由宿主完成
    proposePatch: async (input: { readonly baseline: string }) => ({
      content: input.baseline.replace("'hello'", "'hello world'"),
    }),
  });
  handlers = createIpcHandlers({
    version: '0.0.0-test',
    buildId: 'test',
    startedAt: 0,
    agent: {} as AgentSupervisor,
    host,
    approvals: new ApprovalService({
      emit: (input) => hub.publish(input),
      emitRuntime: (name, input) => hub.publishRuntime(name, input),
      hasAnswerer: () => hub.hasSubscribers(),
    }),
    events: hub,
    sessions: host.sessions,
    turns: host.turns,
  }) as unknown as ReadonlyMap<string, unknown>;

  const workspaceApi = host.workspace;
  if (workspaceApi?.open === undefined || workspaceApi.setTrust === undefined) {
    throw new Error('workspace 适配器未装配');
  }
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('端到端：假模型端口驱动 plan → pump → diff → apply → revert', () => {
  it('真实用户回合可跑通，应用/回滚断言落在磁盘', async () => {
    await writeFile(filePath, ORIGINAL, 'utf8');
    let approveCalls = 0;

    // 假模型端口：模拟主进程计划线——先落库计划并置 executing，再推送 plan.proposed
    const chat = async (request: unknown): Promise<Record<string, unknown>> => {
      const input = request as { sessionId: string; turnId: string };
      const record = await store.readTask(input.sessionId);
      if (record === null) throw new Error('任务不存在');
      const plan = {
        planId: `plan_${input.sessionId}`,
        taskId: input.sessionId,
        goal: '',
        riskSummary: '',
        createdAt: 1_000,
        steps: [
          {
            stepId: 's1',
            title: '修改 a.ts',
            summary: '修改 a.ts',
            target: 'a.ts',
            risk: 'R1' as const,
            acceptance: '修改完成',
            status: 'pending' as const,
            gate: 'diff' as const,
          },
        ],
      };
      await store.writeTask({
        ...record,
        view: { ...record.view, runtimeStatus: 'executing', plan },
      });
      hub.publish({
        type: 'plan.proposed',
        sessionId: input.sessionId,
        turnId: input.turnId,
        traceId: TRACE_ID,
        payload: { plan },
      });
      return { ok: true, value: { text: '' } };
    };

    const v1 = {
      project: { list: invoke('aster.v1.project.list') },
      session: {
        list: invoke('aster.v1.session.list'),
        create: invoke('aster.v1.session.create'),
        load: invoke('aster.v1.session.load'),
      },
      model: { list: invoke('aster.v1.model.list'), chat },
      agent: {
        send: invoke('aster.v1.agent.send'),
        cancel: invoke('aster.v1.agent.cancel'),
        subscribeEvents: (handler: (event: AgentPushEvent) => void) => {
          const id = hub.subscribe({
            send: (channel, payload) => {
              if (channel === AGENT_EVENTS_CHANNEL) handler(payload as AgentPushEvent);
            },
            isDestroyed: () => false,
          });
          return () => {
            hub.unsubscribe(id);
          };
        },
        runStep: invoke('aster.v1.agent.runStep'),
        applyDiff: invoke('aster.v1.agent.applyDiff'),
        revertDiff: invoke('aster.v1.agent.revertDiff'),
        approve: (request?: Record<string, unknown>) => {
          approveCalls += 1;
          return invoke('aster.v1.agent.approve')(request);
        },
      },
      workspace: {
        pickFolder: () => Promise.resolve({ ok: true, value: { path: workspaceDir } }),
        open: async (request?: Record<string, unknown>) => {
          const result = await invoke('aster.v1.workspace.open')(request);
          const value = result['value'] as { workspaceId?: unknown } | undefined;
          if (typeof value?.workspaceId === 'string') latestWorkspaceId = value.workspaceId;
          return result;
        },
      },
    };
    Object.defineProperty(window, 'aster', { value: { v1 }, configurable: true });

    const controller = new WorkbenchController(createHostGateway(), { now: () => Date.now() });
    const card = createDiffCard({
      onApply: () => controller.applyDiff(),
      onRevert: () => controller.revertDiff(),
    });
    document.body.append(card.element);
    const unsubscribe = controller.subscribe((state) => {
      const task = activeTask(state);
      if (task !== null) card.update(task);
    });

    try {
      await controller.boot();
      await controller.pickWorkspace();
      const projectId = controller.getState().activeProjectId;
      expect(projectId).not.toBeNull();

      // 打开目录后用户授予信任：activeWorkspace 才能放行 diff 读取/写盘
      const workspaceApi = host.workspace;
      if (workspaceApi?.setTrust === undefined || latestWorkspaceId === null) {
        throw new Error('workspace 未打开');
      }
      await workspaceApi.setTrust(
        { traceId: TRACE_ID, workspaceId: latestWorkspaceId, trust: 'trusted' },
        new AbortController().signal,
      );

      await controller.newTask();
      controller.setDraft('把 a.ts 里的 hello 改成 hello world');
      await controller.send();

      // 会话归属真实落库：session.create 下发的 projectId 由宿主持久化
      const sessions = await host.sessions.list(new AbortController().signal);
      expect(sessions.sessions[0]?.projectId).toBe(projectId);

      // 计划到达后自动推进：卡片出现且应用按钮可点，不必手动批准计划
      await vi.waitFor(
        () => {
          const task = activeTask(controller.getState());
          expect(task?.plan).not.toBeNull();
          expect(card.element.hidden).toBe(false);
          expect(
            card.element.querySelector<HTMLButtonElement>('.pc-diff__actions button'),
          ).not.toBeNull();
        },
        { timeout: 5_000 },
      );
      expect(approveCalls).toBe(0);

      const applyButton = card.element.querySelector<HTMLButtonElement>('.pc-diff__actions button');
      applyButton?.click();
      await vi.waitFor(
        async () => {
          expect(await readFile(filePath, 'utf8')).toBe(PATCHED);
        },
        { timeout: 5_000 },
      );

      await vi.waitFor(
        () => {
          expect(card.element.dataset['status']).toBe('applied');
        },
        { timeout: 5_000 },
      );
      const revertButton = card.element.querySelector<HTMLButtonElement>(
        '.pc-diff__actions button',
      );
      revertButton?.click();
      await vi.waitFor(
        async () => {
          expect(await readFile(filePath, 'utf8')).toBe(ORIGINAL);
        },
        { timeout: 5_000 },
      );
      expect(card.element.dataset['status']).toBe('reverted');
    } finally {
      unsubscribe();
      controller.destroy();
      card.element.remove();
    }
  }, 20_000);
});
