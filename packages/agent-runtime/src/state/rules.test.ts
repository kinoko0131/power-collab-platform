/**
 * 会话/计划护栏与并发闸门用例。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import type { TaskPlan } from '../types.js';
import {
  assertApprovedPlan,
  assertNewPlanVersion,
  assertPlanReady,
  assertStepInPlan,
  validatePlan,
} from './plan.js';
import { transitionSession } from './session-machine.js';
import { TaskQuotaGate } from './quota.js';

function plan(overrides: Partial<TaskPlan> = {}): TaskPlan {
  return {
    planId: 'plan_1',
    taskId: 'task_1',
    version: 1,
    goal: '修复登录问题',
    // ADR-029：TaskPlan 已移除 approved 字段，计划是内部执行顺序而非授权凭证
    steps: [
      {
        stepId: 'step_01',
        intent: '定位登录逻辑',
        tools: ['fs.read_file'],
        targets: ['src/login.ts'],
        risk: 'R0',
        acceptance: '给出具体行号',
      },
    ],
    ...overrides,
  };
}

describe('会话生命周期', () => {
  it('允许 legal 迁移，归档/删除前必须无活动任务', () => {
    expect(transitionSession({ sessionId: 's', state: 'created' }, 'activate').state).toBe(
      'active',
    );
    expect(
      transitionSession({ sessionId: 's', state: 'active' }, 'idle', { idleElapsed: true }).state,
    ).toBe('idle');
    expect(transitionSession({ sessionId: 's', state: 'archived' }, 'restore').state).toBe('idle');
    expect(transitionSession({ sessionId: 's', state: 'idle' }, 'delete').state).toBe('deleted');
  });

  it('idle 未达 30s、存在活动任务、非法迁移均拒绝', () => {
    expect(() => transitionSession({ sessionId: 's', state: 'active' }, 'idle')).toThrow(
      AgentRuntimeError,
    );
    expect(() =>
      transitionSession({ sessionId: 's', state: 'active' }, 'archive', { hasActiveTask: true }),
    ).toThrow(AgentRuntimeError);
    expect(() => transitionSession({ sessionId: 's', state: 'created' }, 'restore')).toThrow(
      AgentRuntimeError,
    );
  });
});

describe('计划校验', () => {
  it('合法计划通过', () => {
    expect(validatePlan(plan())).toEqual([]);
    expect(() => assertPlanReady(plan())).not.toThrow();
  });

  it('空目标、步骤越界、重复/非法编号、缺验收、空工具、非法风险均报错', () => {
    const cases: readonly [Partial<TaskPlan>, string][] = [
      [{ planId: '' }, 'planId_empty'],
      [{ goal: ' ' }, 'goal_empty'],
      [{ steps: [] }, 'steps_out_of_range:0'],
      [
        {
          steps: Array.from({ length: 41 }, (_, index) => ({
            stepId: `step_${String(index).padStart(2, '0')}`,
            intent: 'x',
            tools: ['fs.read_file'],
            targets: [],
            risk: 'R0' as const,
            acceptance: 'ok',
          })),
        },
        'steps_out_of_range:41',
      ],
      [
        {
          steps: [
            {
              stepId: 'step_1',
              intent: 'x',
              tools: ['fs.read_file'],
              targets: [],
              risk: 'R0' as const,
              acceptance: 'ok',
            },
          ],
        },
        'step_id_format:step_1',
      ],
      [
        {
          steps: [
            {
              stepId: 'step_01',
              intent: 'x',
              tools: ['fs.read_file'],
              targets: [],
              risk: 'R0' as const,
              acceptance: ' ',
            },
          ],
        },
        'acceptance_missing:step_01',
      ],
      [
        {
          steps: [
            {
              stepId: 'step_01',
              intent: ' ',
              tools: [],
              targets: [],
              risk: 'R0' as const,
              acceptance: 'ok',
            },
          ],
        },
        'intent_missing:step_01',
      ],
    ];
    for (const [override, problem] of cases) {
      expect(validatePlan(plan(override))).toContain(problem);
    }
    const duplicate = plan({
      steps: [
        {
          stepId: 'step_01',
          intent: 'a',
          tools: ['fs.read_file'],
          targets: [],
          risk: 'R0',
          acceptance: 'ok',
        },
        {
          stepId: 'step_01',
          intent: 'b',
          tools: ['fs.read_file'],
          targets: [],
          risk: 'R0',
          acceptance: 'ok',
        },
      ],
    });
    expect(validatePlan(duplicate)).toContain('step_id_duplicate:step_01');
    try {
      assertPlanReady(plan({ goal: '' }));
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as AgentRuntimeError).code).toBe('ASTER-PLAN-INVALID');
    }
  });

  it('结构指针不匹配时拒绝（INV-07 ADR-029 修订）', () => {
    // 结构匹配：taskRecord.approvedPlanId === plan.planId → 通过
    expect(() => assertApprovedPlan(plan(), 'plan_1')).not.toThrow();
    // 旧 planId：结构指针不匹配 → 拒绝
    expect(() => assertApprovedPlan(plan(), 'plan_0')).toThrow(AgentRuntimeError);
    // null 指针：无执行计划 → 拒绝
    expect(() => assertApprovedPlan(plan(), null)).toThrow(AgentRuntimeError);
    // 步骤不在计划中 → 拒绝
    expect(() => assertStepInPlan(plan(), 'step_02')).toThrow(AgentRuntimeError);
    // 步骤存在 → 通过
    expect(() => assertStepInPlan(plan(), 'step_01')).not.toThrow();
    expect(() => assertNewPlanVersion(plan(), plan())).toThrow(AgentRuntimeError);
    expect(() =>
      assertNewPlanVersion(plan(), plan({ planId: 'plan_2', version: 2 })),
    ).not.toThrow();
  });
});

/** 取出规范错误码与 details.reason，用于断言 fail-closed 行为 */
function quotaError(run: () => unknown): AgentRuntimeError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentRuntimeError);
    return error as AgentRuntimeError;
  }
  throw new Error('应当抛出配额错误');
}

describe('并发闸门', () => {
  it('单会话 1 个、全应用 2 个：超额 fail-closed 抛 ASTER-TASK-QUOTA-EXCEEDED', () => {
    const gate = new TaskQuotaGate();
    expect(gate.request('t1', 's1').status).toBe('granted');
    const sessionLimited = quotaError(() => gate.request('t2', 's1'));
    expect(sessionLimited.code).toBe('ASTER-TASK-QUOTA-EXCEEDED');
    expect(sessionLimited.details['reason']).toBe('session_limit');
    expect(sessionLimited.details['sessionActive']).toBe(1);
    expect(gate.request('t3', 's2').status).toBe('granted');
    const appLimited = quotaError(() => gate.request('t4', 's2'));
    expect(appLimited.code).toBe('ASTER-TASK-QUOTA-EXCEEDED');
    expect(appLimited.details['reason']).toBe('app_limit');
    expect(appLimited.details['active']).toBe(2);
    // 超限请求不应污染活动集合
    expect(gate.activeCount()).toBe(2);
    expect(gate.queuedTaskIds()).toEqual([]);
  });

  it('显式 enqueue 才排队：FIFO 补位并携带规范错误码', () => {
    const gate = new TaskQuotaGate();
    gate.request('t1', 's1');
    const first = gate.enqueue('t2', 's1');
    expect(first).toEqual({
      status: 'queued',
      position: 1,
      reasonCode: 'ASTER-TASK-QUOTA-EXCEEDED',
    });
    gate.request('t3', 's2');
    expect(gate.enqueue('t4', 's2')).toEqual({
      status: 'queued',
      position: 2,
      reasonCode: 'ASTER-TASK-QUOTA-EXCEEDED',
    });
    expect(gate.queuedTaskIds()).toEqual(['t2', 't4']);
    // 释放 s2 的名额：队首 t2 因会话已满被跳过，t4 补位（同会话 FIFO 仍在队内等待）
    const granted = gate.release('t3');
    expect(granted.map((item) => item.taskId)).toEqual(['t4']);
    expect(gate.queuedTaskIds()).toEqual(['t2']);
    // 释放 t4 后 t2 仍被「单会话 1 个」挡住；再释放 t1 才补位
    expect(gate.release('t4')).toEqual([]);
    expect(gate.queuedTaskIds()).toEqual(['t2']);
    expect(gate.release('t1').map((item) => item.taskId)).toEqual(['t2']);
  });

  it('限制可配置 1–4，重复请求与释放未激活任务报错，dequeue 只取消排队项', () => {
    expect(() => new TaskQuotaGate({ maxPerApp: 0 })).toThrow(AgentRuntimeError);
    expect(() => new TaskQuotaGate({ maxPerSession: 5 })).toThrow(AgentRuntimeError);
    const gate = new TaskQuotaGate({ maxPerApp: 1, maxPerSession: 1 });
    gate.request('t1', 's1');
    expect(() => gate.request('t1', 's1')).toThrow(AgentRuntimeError);
    expect(gate.dequeue('t1')).toBe(false);
    gate.enqueue('t2', 's2');
    expect(gate.dequeue('t2')).toBe(true);
    expect(gate.activeCount()).toBe(1);
    expect(() => gate.release('t9')).toThrow(AgentRuntimeError);
    expect(gate.sessionActiveCount('s1')).toBe(1);
  });
});
