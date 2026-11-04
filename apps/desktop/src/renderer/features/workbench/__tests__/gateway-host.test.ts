// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 生产网关回归：真实 preload 通道被使用、停止由回合事件收口、面向用户错误不泄露内部符号。
 * 作者：Sam（@sam）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentPushEvent } from '@aster/contracts';
import * as gatewayModule from '../gateway.js';
import { createHostGateway } from '../gateway.js';
import { WorkbenchController } from '../controller.js';
import { activeTask } from '../machine.js';
import { NOW } from './fixtures.js';

interface StubOptions {
  readonly sendImpl?: () => Promise<unknown>;
  readonly chatImpl?: () => Promise<unknown>;
  readonly cancelImpl?: () => Promise<unknown>;
  readonly runStepImpl?: () => Promise<unknown>;
  readonly projects?: readonly unknown[];
}

function installBridge(options: StubOptions = {}): {
  send: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  chat: ReturnType<typeof vi.fn>;
  runStep: ReturnType<typeof vi.fn>;
  push: (event: AgentPushEvent) => void;
} {
  const send = vi.fn(
    options.sendImpl ?? (() => Promise.resolve({ ok: true, value: { turnId: 'turn-1' } })),
  );
  const cancel = vi.fn(
    options.cancelImpl ?? (() => Promise.resolve({ ok: true, value: { cancelled: true } })),
  );
  const chat = vi.fn(options.chatImpl ?? (() => Promise.resolve({ ok: true, value: {} })));
  const runStep = vi.fn(
    options.runStepImpl ?? (() => Promise.resolve({ ok: true, value: { kind: 'done' } })),
  );
  let subscriber: ((event: AgentPushEvent) => void) | null = null;

  const v1 = {
    project: {
      list: () => Promise.resolve({ ok: true, value: { projects: options.projects ?? [] } }),
    },
    session: {
      list: () => Promise.resolve({ ok: true, value: { sessions: [] } }),
      create: () => Promise.resolve({ ok: true, value: { sessionId: 'sess-1' } }),
      load: () => Promise.resolve({ ok: false, error: { code: 'ASTER-INTERNAL', message: 'x' } }),
    },
    model: {
      list: () =>
        Promise.resolve({
          ok: true,
          value: {
            models: [{ id: 'deepseek-chat', displayName: 'DeepSeek Chat', provider: 'deepseek' }],
          },
        }),
      chat,
    },
    agent: {
      send,
      cancel,
      runStep,
      subscribeEvents: (handler: (event: AgentPushEvent) => void) => {
        subscriber = handler;
        return () => {
          subscriber = null;
        };
      },
    },
  };

  Object.defineProperty(window, 'aster', { value: { v1 }, configurable: true });
  return {
    send,
    cancel,
    chat,
    runStep,
    push: (event) => subscriber?.(event),
  };
}

function context(overrides: Partial<Parameters<typeof createGatewayContext>[0]> = {}) {
  return createGatewayContext(overrides);
}

function createGatewayContext(overrides: { sessionId?: string | null; modelId?: string }) {
  return {
    permission: 'standard' as const,
    modelId: overrides.modelId ?? 'deepseek-chat',
    workspacePath: null,
    attachments: [],
    sessionId: overrides.sessionId ?? null,
    history: [],
  };
}

beforeEach(() => {
  Reflect.deleteProperty(window, 'aster');
});

afterEach(() => {
  Reflect.deleteProperty(window, 'aster');
});

describe('生产态真实网关', () => {
  it('走 agent.send + model.chat，且代码中不再存在 createUnavailableGateway', async () => {
    const bridge = installBridge();
    expect('createUnavailableGateway' in gatewayModule).toBe(false);

    const gateway = createHostGateway();
    expect(gateway.available).toBe(true);
    const events: unknown[] = [];
    const off = gateway.subscribe((event) => events.push(event));

    const result = await gateway.startTask('你好', context(), NOW);
    expect(result.ok).toBe(true);
    expect(bridge.send).toHaveBeenCalledWith({ sessionId: 'sess-1', content: '你好' });

    // 模型流由真实的 model.chat 触发，而不是预览数据
    await vi.waitFor(() => {
      expect(bridge.chat).toHaveBeenCalledWith({
        sessionId: 'sess-1',
        turnId: 'turn-1',
        modelId: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
      });
    });
    expect(events).toContainEqual({ type: 'turn.start', taskId: 'sess-1' });

    bridge.push({
      traceId: 'trace-1',
      eventId: 'event-1',
      seq: 1,
      ts: NOW,
      type: 'text.delta',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      payload: { text: '在' },
    });
    expect(events).toContainEqual({ type: 'text', taskId: 'sess-1', delta: '在' });

    off();
  });

  it('停止按钮出现在流式中，点击后终态为 cancelled 且消息流出现“已停止”', async () => {
    const bridge = installBridge({ chatImpl: () => new Promise(() => {}) });
    const controller = new WorkbenchController(createHostGateway(), { now: () => NOW });
    await controller.boot();

    controller.setDraft('跑一次类型检查');
    await controller.send();
    const state = controller.getState();
    expect(state.busy).toBe(true);
    expect(activeTask(state)?.taskId).toBe('sess-1');

    await controller.stop();
    expect(bridge.cancel).toHaveBeenCalledWith({ sessionId: 'sess-1', turnId: 'turn-1' });
    // 宿主推送取消终态：渲染层据此收口，不本地伪造
    bridge.push({
      traceId: 'trace-1',
      eventId: 'event-2',
      seq: 2,
      ts: NOW,
      type: 'turn.done',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      payload: { finishReason: 'cancelled' },
    });

    const cancelled = activeTask(controller.getState());
    expect(cancelled?.runtimeStatus).toBe('cancelled');
    expect(cancelled?.cancelledAt).toBe(NOW);
    expect(cancelled?.messages.at(-1)).toMatchObject({ role: 'system', text: '已停止' });
    expect(controller.getState().busy).toBe(false);
    controller.destroy();
  });

  it('Toast 只出现“本地服务未连接”，不含 aster.v1./preload', async () => {
    // 无桥：真实未连接
    const gateway = createHostGateway();
    expect(gateway.available).toBe(false);
    const result = await gateway.startTask('你好', context(), NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('本地服务未连接');

    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    const toast = controller.getState().toast ?? '';
    expect(toast).toBe('本地服务未连接');
    expect(toast).not.toMatch(/aster\.v1\.|preload/i);
    controller.destroy();
  });

  it('未信任与根不可还原分别映射为“允许写入 / 重新绑定项目路径”', async () => {
    installBridge({
      runStepImpl: () =>
        Promise.resolve({
          ok: false,
          error: { code: 'ASTER-WORKSPACE-UNTRUSTED', message: '工作区尚未信任' },
        }),
    });
    const gateway = createHostGateway();
    const untrusted = await gateway.runStep('sess-1', 'step_01', Date.now());
    expect(untrusted.ok).toBe(false);
    if (!untrusted.ok) {
      expect(untrusted.error.code).toBe('ASTER-WORKSPACE-UNTRUSTED');
      expect(untrusted.error.recoverAction).toBe('trust-workspace');
    }

    installBridge({
      runStepImpl: () =>
        Promise.resolve({
          ok: false,
          error: {
            code: 'ASTER-AGENT-UNAVAILABLE',
            message: '会话根不可还原',
            details: { reason: 'project_workspace_unrestorable' },
          },
        }),
    });
    const restorable = await createHostGateway().runStep('sess-1', 'step_01', Date.now());
    expect(restorable.ok).toBe(false);
    if (!restorable.ok) {
      expect(restorable.error.code).toBe('ASTER-AGENT-UNAVAILABLE');
      expect(restorable.error.recoverAction).toBe('rebind-project');
    }
  });

  it('宿主错误文案含内部符号时被替换为中性提示', () => {
    const bridge = installBridge();
    const gateway = createHostGateway();
    const events: unknown[] = [];
    const off = gateway.subscribe((event) => events.push(event));
    // 模拟主进程把内部通道名塞进 error.message
    bridge.push({
      traceId: 'trace-1',
      eventId: 'event-3',
      seq: 3,
      ts: NOW,
      type: 'error',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      payload: { code: 'ASTER-INTERNAL', message: 'preload/aster.v1.agent.send 调用失败' },
    });
    expect(events).toContainEqual({
      type: 'turn.error',
      taskId: 'sess-1',
      error: {
        code: 'ASTER-INTERNAL',
        message: '本地服务未连接',
        recoverAction: 'retry',
      },
    });
    off();
  });

  it('事件路径 fix_workspace（未信任）映射为“允许写入”，与失败停点同语义', () => {
    const bridge = installBridge();
    const gateway = createHostGateway();
    const events: unknown[] = [];
    const off = gateway.subscribe((event) => events.push(event));
    // 真机路径：主进程在未信任工作区推送 fix_workspace，渲染层必须给写入授权入口
    bridge.push({
      traceId: 'trace-1',
      eventId: 'event-4',
      seq: 4,
      ts: NOW,
      type: 'error',
      sessionId: 'sess-1',
      turnId: 'turn-1',
      payload: {
        code: 'ASTER-WORKSPACE-UNTRUSTED',
        message: '工作区尚未信任，写入被拒绝',
        recoverAction: 'fix_workspace',
      },
    });
    expect(events).toContainEqual({
      type: 'turn.error',
      taskId: 'sess-1',
      error: {
        code: 'ASTER-WORKSPACE-UNTRUSTED',
        message: '工作区尚未信任，写入被拒绝',
        recoverAction: 'trust-workspace',
      },
    });
    off();
  });

  it('runStep 失败停点走同一映射：未信任→允许写入，根不可还原→重新绑定', async () => {
    installBridge({
      runStepImpl: () =>
        Promise.resolve({
          ok: true,
          value: {
            kind: 'failed',
            error: {
              code: 'ASTER-WORKSPACE-UNTRUSTED',
              message: 'diff 提案需要已信任的可写工作区',
              recoverAction: 'fix_workspace',
            },
          },
        }),
    });
    const untrusted = await createHostGateway().runStep('sess-1', 'step_01', NOW);
    expect(untrusted.ok).toBe(true);
    if (untrusted.ok && untrusted.value.kind === 'failed') {
      expect(untrusted.value.error.recoverAction).toBe('trust-workspace');
    }

    installBridge({
      runStepImpl: () =>
        Promise.resolve({
          ok: true,
          value: {
            kind: 'failed',
            error: {
              code: 'ASTER-AGENT-UNAVAILABLE',
              message: 'diff 提案需要已信任的可写工作区',
              recoverAction: 'fix_workspace',
            },
          },
        }),
    });
    const restorable = await createHostGateway().runStep('sess-1', 'step_01', NOW);
    expect(restorable.ok).toBe(true);
    if (restorable.ok && restorable.value.kind === 'failed') {
      expect(restorable.value.error.recoverAction).toBe('rebind-project');
    }
  });
});
