// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 状态机测试：六态投影、D-37-01 自动推进、300s 超时、90s 软提醒、30 分钟预授权。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_SOFT_REMIND_MS,
  APPROVAL_WINDOW_MS,
  PREAUTH_WINDOW_MS,
  activeTask,
  createInitialState,
  reduce,
  toWorkState,
} from '../machine.js';
import type { RuntimeStatus, WorkbenchState } from '../types.js';
import { NOW, makeApproval, makePlan, makeState, makeTask } from './fixtures.js';

describe('六态投影', () => {
  const cases: readonly [RuntimeStatus, string][] = [
    ['created', 'W-DRAFT'],
    ['planning', 'W-DRAFT'],
    ['awaiting_plan_approval', 'W-PLAN'],
    ['executing', 'W-RUN'],
    ['awaiting_tool_approval', 'W-GATE'],
    ['reviewing_diff', 'W-GATE'],
    ['paused', 'W-HOLD'],
    ['recovering', 'W-HOLD'],
    ['completed', 'W-SETTLED'],
    ['failed', 'W-SETTLED'],
    ['cancelled', 'W-SETTLED'],
  ];

  it.each(cases)('把运行时 %s 映射为 %s', (status, expected) => {
    expect(toWorkState(makeTask({ runtimeStatus: status }))).toBe(expected);
  });
});

describe('会话列表回传', () => {
  it('sessions.loaded 整体替换，多项目回传不会产生重复行', () => {
    const base = makeState(null, NOW);
    const stale: WorkbenchState = {
      ...base,
      sessions: [
        {
          taskId: 'a',
          projectId: 'p1',
          title: 'A',
          state: 'W-DRAFT' as const,
          updatedAt: NOW,
          pendingDecision: 0,
        },
        {
          taskId: 'a',
          projectId: 'p1',
          title: 'A',
          state: 'W-DRAFT' as const,
          updatedAt: NOW,
          pendingDecision: 0,
        },
      ],
    };
    const next = reduce(stale, {
      type: 'sessions.loaded',
      sessions: [
        {
          taskId: 'a',
          projectId: 'p1',
          title: 'A',
          state: 'W-DRAFT' as const,
          updatedAt: NOW,
          pendingDecision: 0,
        },
        {
          taskId: 'b',
          projectId: 'p2',
          title: 'B',
          state: 'W-DRAFT' as const,
          updatedAt: NOW,
          pendingDecision: 0,
        },
      ],
    });
    expect(next.sessions.map((session) => session.taskId)).toEqual(['a', 'b']);
  });
});

describe('D-37-01 计划批准后自动推进到下一个 L0', () => {
  it('批准计划会启动首个步骤，步骤完成后推进到下一步', () => {
    let state = makeState(makeTask({}, NOW));
    expect(activeTask(state)?.runtimeStatus).toBe('awaiting_plan_approval');

    state = reduce(state, { type: 'plan.approved', at: NOW + 1 });
    const afterApprove = activeTask(state);
    expect(afterApprove?.runtimeStatus).toBe('executing');
    expect(afterApprove?.plan?.steps[0]?.status).toBe('running');
    expect(afterApprove?.plan?.steps[1]?.status).toBe('pending');

    state = reduce(state, {
      type: 'step.completed',
      stepId: 's1',
      summary: '已读取契约',
      at: NOW + 2,
    });
    const afterStep = activeTask(state);
    expect(afterStep?.plan?.steps[0]?.status).toBe('done');
    expect(afterStep?.plan?.steps[1]?.status).toBe('running');
  });

  it('最后一步完成时任务收束为 completed', () => {
    const plan = makePlan(NOW);
    const steps = plan.steps.map((step, index) => ({
      ...step,
      status: index < 4 ? ('done' as const) : ('running' as const),
    }));
    const task = makeTask({
      runtimeStatus: 'executing',
      plan: { ...plan, steps },
    });
    const state = reduce(makeState(task, NOW), {
      type: 'step.completed',
      stepId: 's5',
      summary: '汇总完成',
      at: NOW + 3,
    });
    expect(activeTask(state)?.runtimeStatus).toBe('completed');
    const settled = activeTask(state);
    expect(settled === null ? null : toWorkState(settled)).toBe('W-SETTLED');
  });
});

describe('审批窗口数值（spec/12 §5.6）', () => {
  const pendingTask = () =>
    makeTask(
      {
        runtimeStatus: 'awaiting_tool_approval',
        pendingApproval: { request: makeApproval(NOW), softReminder: false },
      },
      NOW,
    );

  it('常量固定为 300s / 90s / 30min', () => {
    expect(APPROVAL_WINDOW_MS).toBe(300_000);
    expect(APPROVAL_SOFT_REMIND_MS).toBe(90_000);
    expect(PREAUTH_WINDOW_MS).toBe(1_800_000);
  });

  it('剩余时间跨过 90s 时置软提醒', () => {
    const state = makeState(pendingTask(), NOW);
    const before = reduce(state, { type: 'clock', now: NOW + 209_999 });
    expect(activeTask(before)?.pendingApproval?.softReminder).toBe(false);

    const after = reduce(state, { type: 'clock', now: NOW + 210_000 });
    expect(activeTask(after)?.pendingApproval?.softReminder).toBe(true);
  });

  it('到期按拒绝处理并写入 timeout 记录', () => {
    const state = reduce(makeState(pendingTask(), NOW), { type: 'clock', now: NOW + 300_000 });
    const task = activeTask(state);
    expect(task?.pendingApproval).toBeNull();
    expect(task?.approvals.at(-1)).toMatchObject({ decision: 'denied', reason: 'timeout' });
    // 超时必须收口到 failed，不能留在 executing 让任务卡死
    expect(task?.runtimeStatus).toBe('failed');
    expect(task?.summary).toContain('审批超时');
  });
});

describe('D-37-02 预授权', () => {
  const stateWithApproval = () =>
    makeState(
      makeTask(
        {
          runtimeStatus: 'awaiting_tool_approval',
          pendingApproval: { request: makeApproval(NOW), softReminder: false },
        },
        NOW,
      ),
      NOW,
    );

  it('任务级允许写入 30 分钟预授权，允许一次不写', () => {
    const once = reduce(stateWithApproval(), {
      type: 'approval.decided',
      decision: 'allowed',
      scope: 'once',
      at: NOW + 1,
    });
    expect(activeTask(once)?.preauth).toBeNull();
    expect(activeTask(once)?.approvals.at(-1)).toMatchObject({
      decision: 'allowed',
      scope: 'once',
    });

    const task = reduce(stateWithApproval(), {
      type: 'approval.decided',
      decision: 'allowed',
      scope: 'task',
      at: NOW + 2,
    });
    expect(activeTask(task)?.preauth?.expiresAt).toBe(NOW + 2 + PREAUTH_WINDOW_MS);
  });

  it('预授权可撤销', () => {
    const granted = reduce(stateWithApproval(), {
      type: 'approval.decided',
      decision: 'allowed',
      scope: 'task',
      at: NOW + 2,
    });
    const revoked = reduce(granted, { type: 'preauth.revoked', at: NOW + 10 });
    expect(activeTask(revoked)?.preauth).toBeNull();
  });

  it('新任务不继承旧预授权', () => {
    const granted = reduce(stateWithApproval(), {
      type: 'approval.decided',
      decision: 'allowed',
      scope: 'task',
      at: NOW + 2,
    });
    const fresh = reduce(granted, { type: 'new.task', at: NOW + 20 });
    expect(fresh.activeTaskId).toBeNull();
    expect(fresh.draft).toBe('');
    expect(activeTask(fresh)).toBeNull();
  });
});

describe('拒绝路径', () => {
  it('拒绝后步骤失败并回到规划态', () => {
    const state = makeState(
      makeTask(
        {
          runtimeStatus: 'awaiting_tool_approval',
          pendingApproval: { request: makeApproval(NOW), softReminder: false },
          plan: {
            ...makePlan(NOW),
            steps: makePlan(NOW).steps.map((step) => ({
              ...step,
              status: step.stepId === 's3' ? ('running' as const) : step.status,
            })),
          },
        },
        NOW,
      ),
      NOW,
    );
    const denied = reduce(state, {
      type: 'approval.decided',
      decision: 'denied',
      scope: 'once',
      at: NOW + 4,
    });
    const task = activeTask(denied);
    expect(task?.pendingApproval).toBeNull();
    expect(task?.plan?.steps.find((step) => step.stepId === 's3')?.status).toBe('failed');
    expect(task?.runtimeStatus).toBe('planning');
    expect(task?.approvals.at(-1)).toMatchObject({ decision: 'denied', reason: 'user' });
  });
});

describe('页面与输入器状态', () => {
  it('task.created 清空草稿并切到对话页', () => {
    let state: WorkbenchState = { ...createInitialState(NOW, true, 'demo'), draft: '旧草稿' };
    const task = makeTask({}, NOW);
    state = reduce(state, { type: 'task.created', task });
    expect(state.page).toBe('chat');
    expect(state.draft).toBe('');
    expect(state.activeTaskId).toBe(task.taskId);
  });

  it('审批期间输入器被门禁', () => {
    const state = makeState(
      makeTask(
        {
          runtimeStatus: 'awaiting_tool_approval',
          pendingApproval: { request: makeApproval(NOW), softReminder: false },
        },
        NOW,
      ),
      NOW,
    );
    expect(activeTask(state)?.pendingApproval).not.toBeNull();
  });
});
