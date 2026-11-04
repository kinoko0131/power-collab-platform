/* eslint-disable no-restricted-imports -- 跨层端到端测试：必须同时装配主进程宿主与渲染层控制器 */
/**
 * 端到端证据：假模型端口 → 真实宿主（createHostAdapters + createIpcHandlers）
 * → 真实渲染层控制器与 diff 卡片 → 真实磁盘写入/回滚。
 *
 * 覆盖两段真实用户回合：
 * 1. 打开目录但选择「仅浏览」：不做 workspace.setTrust，runStep 以
 *    ASTER-WORKSPACE-UNTRUSTED 可见失败，卡片不出现，磁盘不变；
 * 2. 信任确认（渲染层经 aster.v1.workspace.setTrust）后：发送 → plan.proposed
 *    → 自动 pump（不走 agent.approve）→ diff 卡片出现 → apply 落盘 → revert 还原。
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
import { bindMenuDismissal } from '../../renderer/features/workbench/views/app-shell.js';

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
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

interface Mounted {
  readonly controller: WorkbenchController;
  readonly card: ReturnType<typeof createDiffCard>;
  readonly trustCalls: Array<{ workspaceId: string; trust: string }>;
  readonly approveCalls: () => number;
  /** 渲染层真实发起的写操作次数（按 IPC 调用计，不按 handler 实现计） */
  readonly applyCalls: () => number;
  readonly revertCalls: () => number;
  dispose(): void;
}

/**
 * 装配一次真实用户回合：全部通道落到真实 handler；
 * `decision` 代表用户在信任确认中的选择（可用函数在回合中途改变选择），
 * askTrust 只在确认时被调用。
 */
function mount(decision: 'trusted' | 'restricted' | (() => 'trusted' | 'restricted')): Mounted {
  let approveCalls = 0;
  let applyCalls = 0;
  let revertCalls = 0;
  const trustCalls: Array<{ workspaceId: string; trust: string }> = [];

  // 假模型端口：只产出模型文本；计划必须由主进程 agent.send 的真实计划线生成，
  // 用例不得在此伪造 plan（否则等于绕过被测链路）
  const chat = async (request: unknown): Promise<Record<string, unknown>> => {
    const input = request as { sessionId: string; turnId: string };
    const record = await store.readTask(input.sessionId);
    if (record === null) throw new Error('任务不存在');
    return { ok: true, value: { text: '已按要求修改 a.ts' } };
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
      applyDiff: (request?: Record<string, unknown>) => {
        applyCalls += 1;
        return invoke('aster.v1.agent.applyDiff')(request);
      },
      revertDiff: (request?: Record<string, unknown>) => {
        revertCalls += 1;
        return invoke('aster.v1.agent.revertDiff')(request);
      },
      approve: (request?: Record<string, unknown>) => {
        approveCalls += 1;
        return invoke('aster.v1.agent.approve')(request);
      },
    },
    workspace: {
      pickFolder: () => Promise.resolve({ ok: true, value: { path: workspaceDir } }),
      open: invoke('aster.v1.workspace.open'),
      // 渲染层真实调用点：记录后透传给真实 handler
      setTrust: (request?: Record<string, unknown>) => {
        const input = request as { workspaceId: string; trust: string };
        trustCalls.push(input);
        return invoke('aster.v1.workspace.setTrust')(request);
      },
    },
  };
  Object.defineProperty(window, 'aster', { value: { v1 }, configurable: true });

  const controller = new WorkbenchController(createHostGateway(), {
    now: () => Date.now(),
    askTrust: async () => (typeof decision === 'function' ? decision() : decision),
  });
  const card = createDiffCard({
    onApply: () => controller.applyDiff(),
    onRevert: () => controller.revertDiff(),
  });
  document.body.append(card.element);
  const unsubscribe = controller.subscribe((state) => {
    const task = activeTask(state);
    if (task !== null) card.update(task);
  });

  return {
    controller,
    card,
    trustCalls,
    approveCalls: () => approveCalls,
    applyCalls: () => applyCalls,
    revertCalls: () => revertCalls,
    dispose: () => {
      unsubscribe();
      controller.destroy();
      card.element.remove();
    },
  };
}

describe('端到端：工作区信任门控与 plan → pump → diff → apply → revert', () => {
  it('选择「仅浏览」时可见失败且卡片不出现，磁盘不变', async () => {
    await writeFile(filePath, ORIGINAL, 'utf8');
    const mounted = mount('restricted');
    try {
      await mounted.controller.boot();
      await mounted.controller.pickWorkspace();
      expect(mounted.controller.getState().activeProjectId).not.toBeNull();
      // 取消信任不调用 setTrust，宿主保持 restricted
      expect(mounted.trustCalls).toHaveLength(0);

      await mounted.controller.newTask();
      mounted.controller.setDraft('把 a.ts 里的 hello 改成 hello world');
      await mounted.controller.send();

      await vi.waitFor(
        () => {
          expect(activeTask(mounted.controller.getState())?.plan).not.toBeNull();
        },
        { timeout: 5_000 },
      );
      await vi.waitFor(
        () => {
          expect(mounted.controller.getState().error?.code).toBe('ASTER-WORKSPACE-UNTRUSTED');
        },
        { timeout: 5_000 },
      );
      expect(mounted.card.element.hidden).toBe(true);
      expect(await readFile(filePath, 'utf8')).toBe(ORIGINAL);
      expect(mounted.approveCalls()).toBe(0);
    } finally {
      mounted.dispose();
    }
  }, 20_000);

  it('未信任失败后点“允许写入”：setTrust 恰好 1 次并原地重跑，取消时磁盘零变化', async () => {
    await writeFile(filePath, ORIGINAL, 'utf8');
    let decision: 'trusted' | 'restricted' = 'restricted';
    const mounted = mount(() => decision);
    try {
      await mounted.controller.boot();
      await mounted.controller.pickWorkspace();
      const projectId = mounted.controller.getState().activeProjectId;
      expect(projectId).not.toBeNull();
      expect(mounted.trustCalls).toHaveLength(0);

      await mounted.controller.newTask();
      mounted.controller.setDraft('把 a.ts 里的 hello 改成 hello world');
      await mounted.controller.send();

      await vi.waitFor(
        () => {
          expect(mounted.controller.getState().error?.code).toBe('ASTER-WORKSPACE-UNTRUSTED');
        },
        { timeout: 5_000 },
      );
      // 真机同形：错误卡必须落到「允许写入」，而不是「重试」
      expect(mounted.controller.getState().error?.recoverAction).toBe('trust-workspace');
      expect(mounted.card.element.hidden).toBe(true);
      expect(await readFile(filePath, 'utf8')).toBe(ORIGINAL);

      // 取消信任确认：零 setTrust、错误保留、磁盘仍不变、不出现 diff 卡片
      await mounted.controller.grantWorkspaceAccess();
      expect(mounted.trustCalls).toHaveLength(0);
      expect(mounted.controller.getState().error?.code).toBe('ASTER-WORKSPACE-UNTRUSTED');
      expect(mounted.card.element.hidden).toBe(true);
      expect(await readFile(filePath, 'utf8')).toBe(ORIGINAL);

      // 确认信任：setTrust 恰好 1 次，并从失败的 diff 步骤原地重跑出卡片
      decision = 'trusted';
      await mounted.controller.grantWorkspaceAccess();
      expect(mounted.trustCalls).toEqual([{ workspaceId: projectId, trust: 'trusted' }]);
      await vi.waitFor(
        () => {
          expect(mounted.controller.getState().error).toBeNull();
          expect(mounted.card.element.hidden).toBe(false);
        },
        { timeout: 5_000 },
      );
      // 重跑只生成提案，未点“应用”前磁盘保持零变化
      expect(await readFile(filePath, 'utf8')).toBe(ORIGINAL);
    } finally {
      mounted.dispose();
    }
  }, 20_000);

  it('信任确认后 diff 卡片出现，应用/回滚断言落在磁盘', async () => {
    await writeFile(filePath, ORIGINAL, 'utf8');
    const mounted = mount('trusted');
    try {
      await mounted.controller.boot();
      await mounted.controller.pickWorkspace();
      const projectId = mounted.controller.getState().activeProjectId;
      expect(projectId).not.toBeNull();
      // 用户确认后渲染层真实调用 setTrust，参数来自 workspace.open 的 workspaceId
      expect(mounted.trustCalls).toEqual([{ workspaceId: projectId, trust: 'trusted' }]);

      await mounted.controller.newTask();
      mounted.controller.setDraft('把 a.ts 里的 hello 改成 hello world');
      await mounted.controller.send();

      // 会话归属真实落库：session.create 下发的 projectId 由宿主持久化
      const sessions = await host.sessions.list(new AbortController().signal);
      expect(sessions.sessions[0]?.projectId).toBe(projectId);

      // 计划到达后自动推进：卡片出现且应用按钮可点，不必手动批准计划
      await vi.waitFor(
        () => {
          const task = activeTask(mounted.controller.getState());
          expect(task?.plan).not.toBeNull();
          expect(mounted.card.element.hidden).toBe(false);
          expect(
            mounted.card.element.querySelector<HTMLButtonElement>('.pc-diff__actions button'),
          ).not.toBeNull();
        },
        { timeout: 5_000 },
      );
      expect(mounted.approveCalls()).toBe(0);
      // 形状锁定：主进程 diff 事件必须带 per-file unified，卡片才渲染出代码行；
      // 若两边形状漂移（缺 unified），这里会空而失败，而不是静默丢弃整个事件
      expect(
        mounted.card.element.querySelector('.pc-diff__line--add')?.textContent ?? '',
      ).toContain('hello world');

      const applyButton = mounted.card.element.querySelector<HTMLButtonElement>(
        '.pc-diff__actions button',
      );
      applyButton?.click();
      await vi.waitFor(
        async () => {
          expect(await readFile(filePath, 'utf8')).toBe(PATCHED);
        },
        { timeout: 5_000 },
      );

      await vi.waitFor(
        () => {
          expect(mounted.card.element.dataset['status']).toBe('applied');
        },
        { timeout: 5_000 },
      );
      const revertButton = mounted.card.element.querySelector<HTMLButtonElement>(
        '.pc-diff__actions button',
      );
      revertButton?.click();
      await vi.waitFor(
        async () => {
          expect(await readFile(filePath, 'utf8')).toBe(ORIGINAL);
        },
        { timeout: 5_000 },
      );
      // 磁盘写入先于 IPC 回包可见，状态提交在回包之后；等待而不是即时断言，避免竞态
      await vi.waitFor(
        () => {
          expect(mounted.card.element.dataset['status']).toBe('reverted');
        },
        { timeout: 5_000 },
      );
    } finally {
      mounted.dispose();
    }
  }, 20_000);

  it('鼠标 pointerdown → mousedown → click：应用/回滚各恰好 1 次', async () => {
    await writeFile(filePath, ORIGINAL, 'utf8');
    const mounted = mount('trusted');
    // 复用外壳同一条文档级监听：菜单已关闭时不得提交状态
    const unbind = bindMenuDismissal(mounted.controller);
    try {
      await mounted.controller.boot();
      await mounted.controller.pickWorkspace();
      await mounted.controller.newTask();
      mounted.controller.setDraft('把 a.ts 里的 hello 改成 hello world');
      await mounted.controller.send();

      await vi.waitFor(
        () => {
          const apply = mounted.card.element.querySelector<HTMLButtonElement>(
            '.pc-diff__actions button',
          );
          expect(mounted.card.element.hidden).toBe(false);
          expect(apply).not.toBeNull();
        },
        { timeout: 5_000 },
      );

      // 行首前缀：不依赖背景色也能读出增删
      const addLine = mounted.card.element.querySelector('.pc-diff__line--add');
      const delLine = mounted.card.element.querySelector('.pc-diff__line--del');
      expect(addLine?.textContent?.startsWith('+')).toBe(true);
      expect(delLine?.textContent?.startsWith('-')).toBe(true);
      expect(addLine?.textContent ?? '').toContain('hello world');

      const press = (button: HTMLButtonElement): void => {
        // 真实浏览器顺序：pointerdown → mousedown → click。
        // 若 pointerdown 触发了重渲染，按钮节点被替换，click 会落在
        // mousedown/mouseup 的最近共同祖先上而不是按钮本身。
        button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        const live = mounted.card.element.querySelector<HTMLButtonElement>(
          '.pc-diff__actions button',
        );
        const target: Element = live === button ? button : mounted.card.element;
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      };

      press(
        mounted.card.element.querySelector<HTMLButtonElement>(
          '.pc-diff__actions button',
        ) as HTMLButtonElement,
      );
      await vi.waitFor(
        async () => {
          expect(await readFile(filePath, 'utf8')).toBe(PATCHED);
          expect(mounted.card.element.dataset['status']).toBe('applied');
        },
        { timeout: 5_000 },
      );
      expect(mounted.applyCalls()).toBe(1);

      press(
        mounted.card.element.querySelector<HTMLButtonElement>(
          '.pc-diff__actions button',
        ) as HTMLButtonElement,
      );
      await vi.waitFor(
        async () => {
          expect(await readFile(filePath, 'utf8')).toBe(ORIGINAL);
          expect(mounted.card.element.dataset['status']).toBe('reverted');
        },
        { timeout: 5_000 },
      );
      expect(mounted.revertCalls()).toBe(1);
    } finally {
      unbind();
      mounted.dispose();
    }
  }, 20_000);
});
