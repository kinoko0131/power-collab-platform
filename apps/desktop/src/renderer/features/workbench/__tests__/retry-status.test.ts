// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * turn.status(retrying) 的渲染层消费：
 * 1. 真实推送（aster.v1.agent.events）经网关收窄为 retrying / retry.clear；
 * 2. 消息流出现单行“正在重试（第 N 次）”，turn.done 后消失。
 *
 * 作者：Sam（@sam）
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentPushEvent } from '@aster/contracts';
import { WorkbenchController } from '../controller.js';
import { createHostGateway } from '../gateway.js';
import type { PageHandlers } from '../views/handlers.js';
import { createWorkbenchPage } from '../views/pages.js';
import { NOW, FakeGateway } from './fixtures.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

function pageHandlers(): PageHandlers {
  return {
    onDraft: () => undefined,
    onSend: () => undefined,
    onStop: () => undefined,
    onAttach: () => undefined,
    onRemoveAttachment: () => undefined,
    onPermission: () => undefined,
    onModel: () => undefined,
    onMenu: () => undefined,
    onWorkspace: () => undefined,
    onQuick: () => undefined,
    onNotice: () => undefined,
    onApprovePlan: () => undefined,
    onRejectPlan: () => undefined,
    onAllowOnce: () => undefined,
    onAllowTask: () => undefined,
    onDeny: () => undefined,
    onRevokePreauth: () => undefined,
    onApplyDiff: () => undefined,
    onRevertDiff: () => undefined,
    onHunk: () => undefined,
    onCancelTerminal: () => undefined,
    onRetry: () => undefined,
    onPage: () => undefined,
  };
}

/** 构造最小推送事件；只填消费路径需要的字段 */
function pushEvent(type: AgentPushEvent['type'], payload: Record<string, unknown>): AgentPushEvent {
  return {
    type,
    sessionId: 'task-retry-1',
    turnId: 'turn-1',
    traceId: TRACE_ID,
    seq: 1,
    payload,
  } as AgentPushEvent;
}

describe('retrying 渲染消费', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.replaceChildren();
  });

  afterEach(() => {
    delete (window as unknown as { aster?: unknown }).aster;
  });

  it('推送 turn.status(retrying) 被收窄为界面事件，turn.done 转为清除', () => {
    const bridge: { handler?: (event: AgentPushEvent) => void } = {};
    (window as unknown as { aster: unknown }).aster = {
      v1: {
        agent: {
          subscribeEvents: (next: (event: AgentPushEvent) => void) => {
            bridge.handler = next;
            return () => undefined;
          },
        },
      },
    };

    const received: unknown[] = [];
    createHostGateway().subscribe((event) => received.push(event));
    const handler = bridge.handler;
    if (handler === undefined) throw new Error('未捕获推送订阅');

    handler(pushEvent('turn.status', { status: 'retrying', attempt: 2, delayMs: 1_000 }));
    handler(pushEvent('turn.done', { finishReason: 'stop' }));

    expect(received).toEqual([
      { type: 'retrying', taskId: 'task-retry-1', attempt: 2 },
      { type: 'retry.clear', taskId: 'task-retry-1' },
    ]);
  });

  it('重试期间消息流出现单行状态，turn.done 后消失', async () => {
    const gateway = new FakeGateway(() => NOW);
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    const view = createWorkbenchPage(pageHandlers());
    document.body.append(view.element);

    await controller.boot();
    controller.setDraft('把手上的会话接上重试状态。');
    await controller.send();
    const taskId = controller.getState().activeTaskId;
    expect(taskId).not.toBeNull();
    view.update(controller.getState());

    gateway.emit({ type: 'retrying', taskId: taskId ?? '', attempt: 2 });
    view.update(controller.getState());
    const retryRow = view.conversation.element.querySelector('.pc-msg__retrying');
    expect(retryRow?.textContent).toBe('正在重试（第 2 次）');

    // 对应宿主 turn.done：网关已映射为 retry.clear
    gateway.emit({ type: 'retry.clear', taskId: taskId ?? '' });
    view.update(controller.getState());
    expect(view.conversation.element.querySelector('.pc-msg__retrying')).toBeNull();

    controller.destroy();
  });
});
