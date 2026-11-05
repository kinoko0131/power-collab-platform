// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 计划授权来源（provenance）回归：人工批准与代码自动放行必须在界面可读区分。
 *
 * ADR-029 删掉了数据层的虚假审批声明（TaskPlan.approved 恒为代码自置 true）；
 * 本文件守住同一类欺骗在渲染层的最后一处：自动推进不得再显示「计划已批准」。
 * machine.test.ts 里既有的 plan.approved 用例是人工路径，不在此重复也不得替代。
 *
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchController } from '../controller.js';
import { activeTask, reduce } from '../machine.js';
import { t } from '../i18n.js';
import { createPlanCard } from '../views/plan-card.js';
import type { GatewayResult, Plan, TaskStart, TaskView } from '../types.js';
import { NOW, FakeGateway, makePlan, makeState, makeTask } from './fixtures.js';

/** 去掉全部 approval 门：等价于宿主当前形态下发的「无需人工批准即可执行」的计划 */
function gatelessPlan(at = NOW): Plan {
  const plan = makePlan(at);
  return {
    ...plan,
    steps: plan.steps.map((step) =>
      step.gate === 'approval' ? { ...step, gate: 'none' as const } : step,
    ),
  };
}

function planState(task: TaskView): HTMLElement {
  const card = createPlanCard({ approve: vi.fn(), reject: vi.fn() });
  document.body.append(card.element);
  card.update(task);
  const state = card.element.querySelector<HTMLElement>('.pc-plan__state');
  expect(state).not.toBeNull();
  return state as HTMLElement;
}

/** 取最后一条说明行：advance 会在其后追加步骤行，所以只能按 kind 过滤 */
function lastNote(task: TaskView | null): string | undefined {
  return task?.activities.filter((line) => line.kind === 'note').at(-1)?.text;
}

describe('plan.ordered：自动放行的视图动作与人工批准分裂', () => {
  it('自动放行同样完成步骤重置与 executing，但 provenance 记为 auto-ordered', () => {
    const state = reduce(makeState(makeTask({}, NOW)), { type: 'plan.ordered', at: NOW + 1 });
    const task = activeTask(state);
    expect(task?.runtimeStatus).toBe('executing');
    // 自动推进不得丢掉步骤重置：重置是 plan.approved 既有的必要行为
    expect(task?.plan?.steps[0]?.status).toBe('running');
    expect(task?.plan?.steps[1]?.status).toBe('pending');
    expect(task?.planProvenance).toBe('auto-ordered');
  });

  it('自动放行的活动行不复用「计划已批准」文案', () => {
    const state = reduce(makeState(makeTask({}, NOW)), { type: 'plan.ordered', at: NOW + 1 });
    const note = lastNote(activeTask(state));
    expect(note).toBe(t('plan.ordered.activity'));
    expect(note).not.toContain('已批准');
  });

  it('人工批准路径的 provenance 为 human-approved，文案保持不变', () => {
    const state = reduce(makeState(makeTask({}, NOW)), { type: 'plan.approved', at: NOW + 1 });
    const task = activeTask(state);
    expect(task?.planProvenance).toBe('human-approved');
    expect(lastNote(task)).toBe('计划已批准 · 自动执行到下一个 L0');
  });

  it('新计划到达即作废上一份计划的 provenance', () => {
    const approved = reduce(makeState(makeTask({}, NOW)), { type: 'plan.approved', at: NOW + 1 });
    const ready = reduce(approved, { type: 'plan.ready', plan: gatelessPlan() });
    expect(activeTask(ready)?.planProvenance).toBeNull();
  });
});

describe('plan-card 标签由 provenance 驱动', () => {
  it('人工批准显示「计划已批准」', () => {
    const task = makeTask({ runtimeStatus: 'executing', planProvenance: 'human-approved' });
    expect(planState(task).textContent).toBe(t('plan.approved'));
  });

  it('自动放行显示「无需批准，已开始执行」，不再复用人工批准文案', () => {
    const task = makeTask({ runtimeStatus: 'executing', planProvenance: 'auto-ordered' });
    const state = planState(task);
    expect(state.textContent).toBe(t('plan.ordered'));
    expect(state.textContent).not.toBe(t('plan.approved'));
    expect(state.textContent).not.toContain('计划已批准');
  });

  it('等待批准显示「等待批准」并保留批准入口', () => {
    const card = createPlanCard({ approve: vi.fn(), reject: vi.fn() });
    document.body.append(card.element);
    card.update(makeTask({}, NOW));
    expect(card.element.querySelector('.pc-plan__state')?.textContent).toBe(t('plan.waiting'));
    expect(card.element.querySelector<HTMLElement>('.pc-plan__actions')?.hidden).toBe(false);
  });

  it('来源未知（宿主恢复的历史任务）时不声称任何审批含义', () => {
    const restored = makeTask({ runtimeStatus: 'completed' });
    expect(planState(restored).textContent).toBe('');
  });

  it('同一卡片在来源由未知变为自动放行后必须刷新标签', () => {
    const card = createPlanCard({ approve: vi.fn(), reject: vi.fn() });
    document.body.append(card.element);
    // 先以恢复态（非等待、无来源）渲染一次，缓存键此时已是 idle:none
    card.update(makeTask({ runtimeStatus: 'executing' }, NOW));
    expect(card.element.querySelector('.pc-plan__state')?.textContent).toBe('');
    // 自动推进只改 provenance、不改等待态：只比等待态的实现会把标签留在旧值上
    const ordered = reduce(makeState(makeTask({ runtimeStatus: 'executing' }, NOW)), {
      type: 'plan.ordered',
      at: NOW + 1,
    });
    const orderedTask = activeTask(ordered);
    expect(orderedTask?.planProvenance).toBe('auto-ordered');
    if (orderedTask !== null) card.update(orderedTask);
    expect(card.element.querySelector('.pc-plan__state')?.textContent).toBe(t('plan.ordered'));
  });
});

describe('控制器两条自动推进路径不得记为人工批准', () => {
  beforeEach(() => localStorage.clear());

  it('plan 事件无 approval 门时自动推进，不调用 approvePlan', async () => {
    const gateway = new FakeGateway(() => NOW);
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    controller.setDraft('跑一次类型检查');
    await controller.send();
    const taskId = controller.getState().activeTaskId ?? '';
    const approveSpy = vi.spyOn(gateway, 'approvePlan');

    gateway.emit({ type: 'plan', taskId, plan: gatelessPlan() });

    const task = activeTask(controller.getState());
    expect(task?.runtimeStatus).toBe('executing');
    expect(task?.planProvenance).toBe('auto-ordered');
    expect(approveSpy).not.toHaveBeenCalled();
    controller.destroy();
  });

  it('approvePlan() 才是 human-approved 的唯一来源', async () => {
    const gateway = new FakeGateway(() => NOW);
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    controller.setDraft('跑一次类型检查');
    await controller.send();
    const taskId = controller.getState().activeTaskId ?? '';
    const approveSpy = vi.spyOn(gateway, 'approvePlan');

    gateway.emit({ type: 'plan', taskId, plan: makePlan(NOW) });
    await controller.approvePlan();

    expect(approveSpy).toHaveBeenCalledTimes(1);
    expect(activeTask(controller.getState())?.planProvenance).toBe('human-approved');
    controller.destroy();
  });

  it('send() 里宿主已置 executing 的无门计划同样记为 auto-ordered', async () => {
    class AutoExecutingGateway extends FakeGateway {
      override async startTask(goal: string): Promise<GatewayResult<TaskStart>> {
        return {
          ok: true,
          value: {
            task: makeTask(
              { goal, title: goal.slice(0, 24), runtimeStatus: 'executing', plan: gatelessPlan() },
              NOW,
            ),
          },
        };
      }
    }
    const gateway = new AutoExecutingGateway(() => NOW);
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    controller.setDraft('整理告警链路');
    await controller.send();

    expect(activeTask(controller.getState())?.planProvenance).toBe('auto-ordered');
    controller.destroy();
  });
});
