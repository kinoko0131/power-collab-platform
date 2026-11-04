// @vitest-environment jsdom
/**
 * 审批 IPC 往返回归：宿主 approval.requested 必须进入渲染层，
 * 用户点“拒绝/允许”后经 agent.approve 回传，拒绝结果回灌为 planning 调整态。
 *
 * 作者：Sam（@sam）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentPushEvent } from '@aster/contracts';
import { createHostGateway } from '../gateway.js';
import { WorkbenchController } from '../controller.js';
import { activeTask } from '../machine.js';

const NOW = 1_700_000_000_000;
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ1';

interface Bridge {
  readonly approve: ReturnType<typeof vi.fn>;
  readonly push: (event: AgentPushEvent) => void;
}

function installBridge(): Bridge {
  const approve = vi.fn(() => Promise.resolve({ ok: true, value: { ok: true } }));
  let subscriber: ((event: AgentPushEvent) => void) | null = null;
  const v1 = {
    project: { list: () => Promise.resolve({ ok: true, value: { projects: [] } }) },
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
      // 保持流式悬挂：审批事件在回合内到达，不需要模型真正收敛
      chat: () => new Promise(() => undefined),
    },
    agent: {
      send: () => Promise.resolve({ ok: true, value: { turnId: 'turn-1' } }),
      cancel: () => Promise.resolve({ ok: true, value: { cancelled: true } }),
      runStep: () => Promise.resolve({ ok: true, value: { kind: 'done' } }),
      approve,
      subscribeEvents: (handler: (event: AgentPushEvent) => void) => {
        subscriber = handler;
        return () => {
          subscriber = null;
        };
      },
    },
  };
  Object.defineProperty(window, 'aster', { value: { v1 }, configurable: true });
  return { approve, push: (event) => subscriber?.(event) };
}

function approvalEvent(approvalId: string): AgentPushEvent {
  return {
    traceId: TRACE_ID,
    eventId: `event-${approvalId}`,
    seq: 1,
    ts: NOW,
    type: 'approval.requested',
    sessionId: 'sess-1',
    turnId: 'turn-1',
    payload: {
      approvalId,
      scope: 'once',
      scopes: ['once', 'task'],
      deadlineMs: 300_000,
      risk: 'R2',
      preview: 'market.install {"packageId":"pkg"}',
      tool: 'market.install',
      callId: 'call_1',
      stepId: 'step_01',
    },
  };
}

async function startTask(controller: WorkbenchController): Promise<void> {
  await controller.boot();
  controller.setDraft('安装插件');
  await controller.send();
}

beforeEach(() => {
  Reflect.deleteProperty(window, 'aster');
});

afterEach(() => {
  Reflect.deleteProperty(window, 'aster');
});

describe('审批 IPC 往返', () => {
  it('收到 approval.requested 后渲染审批态，点拒绝经 agent.approve 回传并转入调整态', async () => {
    const bridge = installBridge();
    const controller = new WorkbenchController(createHostGateway(), { now: () => NOW });
    await startTask(controller);

    bridge.push(approvalEvent('apr-1'));

    const pending = activeTask(controller.getState())?.pendingApproval;
    expect(pending?.request).toMatchObject({
      approvalRequestId: 'apr-1',
      tool: 'market.install',
      risk: 'R2',
      callId: 'call_1',
      stepId: 'step_01',
      allowTaskScope: true,
      askedAt: NOW,
      expiresAt: NOW + 300_000,
    });
    expect(activeTask(controller.getState())?.runtimeStatus).toBe('awaiting_tool_approval');

    await controller.deny();

    expect(bridge.approve).toHaveBeenCalledWith({
      approvalId: 'apr-1',
      decision: 'denied',
      scope: 'once',
    });
    const task = activeTask(controller.getState());
    expect(task?.runtimeStatus).toBe('planning');
    expect(task?.messages.at(-1)?.text).toContain('调整方案');
    expect(task?.approvals.at(-1)).toMatchObject({ decision: 'denied', reason: 'user' });
    controller.destroy();
  });

  it('允许路径不变：agent.approve 收到 approved + once', async () => {
    const bridge = installBridge();
    const controller = new WorkbenchController(createHostGateway(), { now: () => NOW });
    await startTask(controller);

    bridge.push(approvalEvent('apr-2'));
    await controller.allowOnce();

    expect(bridge.approve).toHaveBeenCalledWith({
      approvalId: 'apr-2',
      decision: 'approved',
      scope: 'once',
    });
    expect(activeTask(controller.getState())?.approvals.at(-1)).toMatchObject({
      decision: 'allowed',
      scope: 'once',
    });
    controller.destroy();
  });
});
