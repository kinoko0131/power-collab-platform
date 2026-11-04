// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 执行链路真实接线：runStep / applyDiff / revertDiff 走 preload 通道，
 * 目录选择真实 workspace.open，新建会话携带 projectId。
 * 作者：Sam（@sam）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHostGateway } from '../gateway.js';
import { WorkbenchController } from '../controller.js';
import { activeTask } from '../machine.js';
import { FakeGateway, NOW, makeDiff, makePlan } from './fixtures.js';

interface BridgeOptions {
  readonly runStep?: () => Promise<unknown>;
  readonly applyDiff?: () => Promise<unknown>;
  readonly revertDiff?: () => Promise<unknown>;
  readonly open?: () => Promise<unknown>;
  readonly pickFolder?: () => Promise<unknown>;
  readonly send?: () => Promise<unknown>;
  readonly load?: () => Promise<unknown>;
}

function installBridge(options: BridgeOptions = {}) {
  let listener: ((event: unknown) => void) | null = null;
  const calls = {
    runStep: vi.fn(
      options.runStep ??
        (() => Promise.resolve({ ok: true, value: { kind: 'diff', diff: makeDiff() } })),
    ),
    applyDiff: vi.fn(
      options.applyDiff ?? (() => Promise.resolve({ ok: true, value: { ok: true } })),
    ),
    revertDiff: vi.fn(
      options.revertDiff ?? (() => Promise.resolve({ ok: true, value: { ok: true } })),
    ),
    open: vi.fn(
      options.open ?? (() => Promise.resolve({ ok: true, value: { workspaceId: 'proj-a' } })),
    ),
    pickFolder: vi.fn(
      options.pickFolder ?? (() => Promise.resolve({ ok: true, value: { path: '/work/proj-a' } })),
    ),
    createSession: vi.fn(() => Promise.resolve({ ok: true, value: { sessionId: 'sess-1' } })),
    send: vi.fn(options.send ?? (() => Promise.resolve({ ok: true, value: { turnId: 'turn-1' } }))),
    load: vi.fn(
      options.load ??
        (() => Promise.resolve({ ok: false, error: { code: 'ASTER-INTERNAL', message: 'x' } })),
    ),
    /** 测试侧直接推送一条真实形状的 M→R 事件 */
    emit: (event: unknown): void => listener?.(event),
  };

  const v1 = {
    project: { list: () => Promise.resolve({ ok: true, value: { projects: [] } }) },
    session: {
      list: () => Promise.resolve({ ok: true, value: { sessions: [] } }),
      create: calls.createSession,
      load: calls.load,
    },
    model: {
      list: () =>
        Promise.resolve({
          ok: true,
          value: {
            models: [{ id: 'deepseek-chat', displayName: 'DeepSeek Chat', provider: 'deepseek' }],
          },
        }),
      chat: () => Promise.resolve({ ok: true, value: {} }),
    },
    agent: {
      send: calls.send,
      cancel: () => Promise.resolve({ ok: true, value: { cancelled: true } }),
      subscribeEvents: (handler: (event: unknown) => void) => {
        listener = handler;
        return () => {
          listener = null;
        };
      },
      runStep: calls.runStep,
      applyDiff: calls.applyDiff,
      revertDiff: calls.revertDiff,
    },
    workspace: { pickFolder: calls.pickFolder, open: calls.open },
  };

  Object.defineProperty(window, 'aster', { value: { v1 }, configurable: true });
  return calls;
}

beforeEach(() => Reflect.deleteProperty(window, 'aster'));
afterEach(() => Reflect.deleteProperty(window, 'aster'));

describe('执行链路真实网关', () => {
  it('runStep 走 agent.runStep 并原样返回 StepOutcome', async () => {
    const calls = installBridge();
    const gateway = createHostGateway();
    const result = await gateway.runStep('sess-1', 'step-1', NOW);
    expect(calls.runStep).toHaveBeenCalledWith({ taskId: 'sess-1', stepId: 'step-1' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toMatchObject({ kind: 'diff' });
  });

  it('plan_missing 按真实错误码可见呈现，不吞掉也不伪造计划', async () => {
    installBridge({
      runStep: () =>
        Promise.resolve({
          ok: false,
          error: {
            code: 'ASTER-TASK-STATE-INVALID',
            message: '任务状态不允许此操作。',
            details: { reason: 'plan_missing' },
          },
        }),
    });
    const gateway = createHostGateway();
    const result = await gateway.runStep('sess-1', 'step-1', NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-TASK-STATE-INVALID');
      expect(result.error.message).toContain('计划缺失');
      expect(result.error.message).toContain('plan_missing');
    }
  });

  it('applyDiff / revertDiff 走真实通道并传完整上下文', async () => {
    const calls = installBridge();
    const gateway = createHostGateway();
    expect(await gateway.applyDiff('sess-1', 'diff-1', 'ckpt-1', NOW)).toEqual({
      ok: true,
      value: null,
    });
    expect(calls.applyDiff).toHaveBeenCalledWith({
      taskId: 'sess-1',
      diffId: 'diff-1',
      checkpointId: 'ckpt-1',
    });
    expect(await gateway.revertDiff('sess-1', 'diff-1', 'ckpt-1', NOW)).toEqual({
      ok: true,
      value: null,
    });
    expect(calls.revertDiff).toHaveBeenCalledWith({
      taskId: 'sess-1',
      diffId: 'diff-1',
      checkpointId: 'ckpt-1',
    });
  });

  it('选择目录后真实 workspace.open，失败时不显示成功反馈', async () => {
    const calls = installBridge({
      open: () =>
        Promise.resolve({ ok: false, error: { code: 'ASTER-FS-DENIED', message: '目录不可用。' } }),
    });
    const gateway = createHostGateway();
    const result = await gateway.openWorkspace('/work/proj-a');
    expect(calls.open).toHaveBeenCalledWith({ path: '/work/proj-a' });
    expect(result.ok).toBe(false);

    const okCalls = installBridge();
    const okGateway = createHostGateway();
    expect(await okGateway.openWorkspace('/work/proj-a')).toEqual({ ok: true, value: 'proj-a' });
    expect(okCalls.open).toHaveBeenCalledWith({ path: '/work/proj-a' });
  });

  it('diff 事件消费真实 ID 与统计：有 diffId 才允许应用', async () => {
    const gateway = new FakeGateway();
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    controller.setDraft('检查变更');
    await controller.send();

    const activeId = controller.getState().activeTaskId;
    if (activeId === null) throw new Error('发送后应有活动任务');
    gateway.emit({
      type: 'diff',
      taskId: activeId,
      diffId: 'diff-1',
      checkpointId: 'ckpt-1',
      files: [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }],
    });

    const state = controller.getState();
    const task = activeTask(state);
    expect(task?.diff).toBeNull();
    expect(task?.diffPreview).toHaveLength(1);
    expect(task?.diffRef).toEqual({ diffId: 'diff-1', checkpointId: 'ckpt-1' });
    expect(state.activeTaskId).toBe(activeId);
    controller.destroy();
  });

  it('plan.proposed 映射为计划态并自动推进（不落 default）', async () => {
    const calls = installBridge({
      runStep: () => Promise.resolve({ ok: true, value: { kind: 'done', summary: '步骤完成' } }),
    });
    const gateway = createHostGateway();
    const seen: string[] = [];
    gateway.subscribe((event) => seen.push(event.type));
    const plan = makePlan(NOW);
    calls.emit({
      eventId: '01J0000000000000000000000',
      type: 'plan.proposed',
      seq: 1,
      sessionId: 'sess-1',
      turnId: 'turn-1',
      traceId: 'trace-1',
      ts: NOW,
      payload: { plan },
    });
    expect(seen).toEqual(['plan']);
  });

  it('tool.result(fs.propose_patch) 映射为带真实 ID 的变更事件', async () => {
    const calls = installBridge();
    const gateway = createHostGateway();
    const seen: unknown[] = [];
    gateway.subscribe((event) => seen.push(event));
    calls.emit({
      eventId: '01J0000000000000000000001',
      type: 'tool.result',
      seq: 2,
      sessionId: 'sess-1',
      turnId: 'turn-1',
      traceId: 'trace-1',
      ts: NOW,
      payload: {
        toolName: 'fs.propose_patch',
        diffId: 'diff-1',
        checkpointId: 'ckpt-1',
        files: [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }],
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      type: 'diff',
      diffId: 'diff-1',
      checkpointId: 'ckpt-1',
    });
  });

  it('新建会话携带 workspace.open 返回的 projectId', async () => {
    const calls = installBridge();
    const controller = new WorkbenchController(createHostGateway(), { now: () => NOW });
    await controller.boot();
    await controller.pickWorkspace();

    const state = controller.getState();
    expect(state.activeProjectId).toBe('proj-a');
    expect(state.projects.map((project) => project.projectId)).toContain('proj-a');

    await controller.newTask();
    expect(calls.createSession).toHaveBeenCalledWith({ name: '未命名任务', projectId: 'proj-a' });
    expect(controller.getState().sessions[0]?.projectId).toBe('proj-a');
    controller.destroy();
  });

  it('发送时 ensureSession 也携带 projectId', async () => {
    const calls = installBridge();
    const controller = new WorkbenchController(createHostGateway(), { now: () => NOW });
    await controller.boot();
    await controller.pickWorkspace();
    controller.setDraft('写一个变更');
    await controller.send();

    // 没有活动会话时由 ensureSession 建会话，且项目归属必须随 create 下发
    expect(calls.createSession).toHaveBeenCalledWith({
      name: '写一个变更',
      projectId: 'proj-a',
    });
    expect(calls.send).toHaveBeenCalledWith({ sessionId: 'sess-1', content: '写一个变更' });
    controller.destroy();
  });
});
