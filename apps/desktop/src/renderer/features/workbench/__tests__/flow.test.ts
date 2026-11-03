// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 整链回归：空状态 → 发送 → 流式 → 计划 → 批准自动推进 → 审批 → diff → 应用 → 完成。
 * 使用 FakeGateway，但所有状态变化都经过真实 reducer/controller，不直接改 UI。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { WorkbenchController } from '../controller.js';
import { APPROVAL_WINDOW_MS, PREAUTH_WINDOW_MS, activeTask, toWorkState } from '../machine.js';
import { NOW, FakeGateway, makePlan } from './fixtures.js';

/** 当前任务投影到呈现态，避免在断言里散落非空断言 */
function presentState(controller: WorkbenchController): string {
  const task = activeTask(controller.getState());
  return task === null ? 'none' : toWorkState(task);
}

function setup() {
  localStorage.clear();
  const gateway = new FakeGateway(() => NOW);
  const controller = new WorkbenchController(gateway, { now: () => NOW });
  return { gateway, controller };
}

describe('端到端工作链', () => {
  beforeEach(() => localStorage.clear());

  it('一句话 → 计划 → 自动推进 → 审批 → diff → 应用 → 完成', async () => {
    const { gateway, controller } = setup();
    await controller.boot();

    controller.setDraft('把设置页接到 DeepSeek，并在应用变更前给我审批。');
    await controller.send();

    const taskId = controller.getState().activeTaskId;
    expect(taskId).not.toBeNull();
    expect(controller.getState().page).toBe('chat');

    gateway.emit({ type: 'text', taskId: taskId ?? '', delta: '收到，' });
    gateway.emit({ type: 'text', taskId: taskId ?? '', delta: '先读契约。' });
    gateway.emit({ type: 'text.end', taskId: taskId ?? '' });
    expect(activeTask(controller.getState())?.messages.at(-1)?.text).toBe('收到，先读契约。');

    gateway.emit({ type: 'plan', taskId: taskId ?? '', plan: makePlan(NOW) });
    expect(presentState(controller)).toBe('W-PLAN');

    await controller.approvePlan();
    // D-37-01：批准后自动执行到下一个 L0（s3 的审批）
    expect(presentState(controller)).toBe('W-GATE');
    const pending = activeTask(controller.getState())?.pendingApproval;
    expect(pending?.request.stepId).toBe('s3');
    expect(pending?.request.expiresAt).toBe(NOW + APPROVAL_WINDOW_MS);
    expect(pending?.softReminder).toBe(false);

    await controller.allowOnce();
    expect(presentState(controller)).toBe('W-GATE');
    expect(activeTask(controller.getState())?.diff?.files).toHaveLength(3);
    expect(activeTask(controller.getState())?.preauth).toBeNull();

    await controller.applyDiff();
    const done = activeTask(controller.getState());
    expect(done?.diffAppliedAt).toBe(NOW);
    expect(done?.runtimeStatus).toBe('completed');
    expect(done?.summary).toContain('全部步骤已完成');
    expect(presentState(controller)).toBe('W-SETTLED');
    expect(done?.messages.at(-1)?.text).toContain('全部步骤已完成');

    controller.destroy();
  });

  it('拒绝审批后回到规划态并记录拒绝原因', async () => {
    const { gateway, controller } = setup();
    await controller.boot();
    controller.setDraft('跑一次类型检查');
    await controller.send();
    const taskId = controller.getState().activeTaskId ?? '';
    gateway.emit({ type: 'plan', taskId, plan: makePlan(NOW) });
    await controller.approvePlan();

    expect(activeTask(controller.getState())?.pendingApproval).not.toBeNull();
    await controller.deny();
    const task = activeTask(controller.getState());
    expect(task?.pendingApproval).toBeNull();
    expect(task?.runtimeStatus).toBe('planning');
    expect(task?.approvals.at(-1)).toMatchObject({ decision: 'denied', reason: 'user' });
    expect(task?.plan?.steps.find((step) => step.stepId === 's3')?.status).toBe('failed');

    controller.destroy();
  });

  it('任务级授权写入 30 分钟预授权，可撤销且不跨任务', async () => {
    const { gateway, controller } = setup();
    await controller.boot();
    controller.setDraft('跑一次类型检查');
    await controller.send();
    const taskId = controller.getState().activeTaskId ?? '';
    gateway.emit({ type: 'plan', taskId, plan: makePlan(NOW) });
    await controller.approvePlan();

    await controller.allowTask();
    const granted = activeTask(controller.getState());
    expect(granted?.preauth).toMatchObject({
      tool: 'term.run',
      expiresAt: NOW + PREAUTH_WINDOW_MS,
    });
    expect(granted?.approvals.at(-1)).toMatchObject({ decision: 'allowed', scope: 'task' });

    controller.revokePreauth();
    expect(activeTask(controller.getState())?.preauth).toBeNull();
    expect(activeTask(controller.getState())?.activities.at(-1)?.text).toContain('撤销');

    await controller.newTask();
    expect(activeTask(controller.getState())).toBeNull();

    controller.destroy();
  });

  it('应用后可回退到 checkpoint', async () => {
    const { gateway, controller } = setup();
    await controller.boot();
    controller.setDraft('生成变更');
    await controller.send();
    const taskId = controller.getState().activeTaskId ?? '';
    gateway.emit({ type: 'plan', taskId, plan: makePlan(NOW) });
    await controller.approvePlan();
    await controller.allowOnce();
    await controller.applyDiff();
    await controller.revertDiff();

    const task = activeTask(controller.getState());
    expect(task?.diffRevertedAt).toBe(NOW);
    expect(task?.diffAppliedAt).toBeNull();
    expect(controller.getState().toast).toBe('已回退到应用前的回退点');

    controller.destroy();
  });

  it('审批 300s 到期按 denied(timeout) 收口', async () => {
    const { gateway, controller } = setup();
    await controller.boot();
    controller.setDraft('跑一次类型检查');
    await controller.send();
    const taskId = controller.getState().activeTaskId ?? '';
    gateway.emit({ type: 'plan', taskId, plan: makePlan(NOW) });
    await controller.approvePlan();
    expect(activeTask(controller.getState())?.pendingApproval).not.toBeNull();

    controller.tick(NOW + APPROVAL_WINDOW_MS);
    const task = activeTask(controller.getState());
    expect(task?.pendingApproval).toBeNull();
    // 已决行必须保留，供会话恢复与审计
    expect(task?.approvals.at(-1)).toMatchObject({ decision: 'denied', reason: 'timeout' });
    expect(task?.plan?.steps.find((step) => step.stepId === 's3')?.status).toBe('failed');
    // runtime 侧必须收到拒绝决定，否则会一直停在 executing
    expect(gateway.denied).toBe(true);
    expect(task?.runtimeStatus).toBe('failed');
    expect(task?.summary).toContain('审批超时');

    controller.destroy();
  });

  it('发送在途时点停止：任务建立后立即中止', async () => {
    const gateway = new FakeGateway(() => NOW);
    const gate = { release: (): void => {} };
    const waiting = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const original = gateway.startTask.bind(gateway);
    gateway.startTask = async (goal) => {
      await waiting;
      return original(goal);
    };
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    controller.setDraft('跑一次类型检查');
    const sending = controller.send();
    expect(controller.getState().busy).toBe(true);

    await controller.stop();
    gate.release();
    await sending;

    expect(activeTask(controller.getState())?.runtimeStatus).toBe('cancelled');
    controller.destroy();
  });

  it('通道不可用时进入错误态，不伪造任务', async () => {
    const gateway = new FakeGateway(() => NOW);
    gateway.startTask = async () => ({
      ok: false as const,
      error: {
        code: 'ASTER-IPC-UNIMPLEMENTED',
        message: 'aster.v1.agent.send 尚未装配',
        recoverAction: '重启宿主后重试',
      },
    });
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    controller.setDraft('做点什么');
    await controller.send();

    const state = controller.getState();
    expect(activeTask(state)).toBeNull();
    expect(state.page).toBe('workbench');
    expect(state.error).toMatchObject({ code: 'ASTER-IPC-UNIMPLEMENTED' });
    expect(state.busy).toBe(false);

    controller.destroy();
  });
});
