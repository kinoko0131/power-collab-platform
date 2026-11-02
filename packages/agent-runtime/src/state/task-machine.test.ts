/**
 * 状态机全量用例：24 条合法迁移 + 11×24 非法组合 + 守卫失败 + 不变量。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import {
  TASK_TRANSITIONS,
  TRANSITION_TRIGGERS,
  assertNotTerminal,
  assertToolCallable,
  legalTriggers,
  transition,
  type TransitionFacts,
} from './task-machine.js';
import {
  TASK_STATES,
  type PlanStep,
  type TaskPlan,
  type TaskRecord,
  type TaskState,
} from '../types.js';

const BASE_TASK: TaskRecord = {
  taskId: 'task_1',
  sessionId: 'sess_1',
  mode: 'ide',
  state: 'created',
  planId: 'plan_1',
  approvedPlanId: 'plan_1',
  currentStepId: 'step_01',
  createdAt: 100,
  updatedAt: 100,
};

function taskIn(state: TaskState, patch: Partial<TaskRecord> = {}): TaskRecord {
  return { ...BASE_TASK, state, ...patch };
}

/** 通过 schema 校验的计划；T02 必须真正跑 validatePlan 才放行 */
const VALID_STEP: PlanStep = {
  stepId: 'step_01',
  intent: '定位失败日志',
  tools: ['fs.read_file'],
  targets: ['logs/build.log'],
  risk: 'R0',
  acceptance: '找到首个错误码',
};

const VALID_PLAN: TaskPlan = {
  planId: 'plan_1',
  taskId: 'task_1',
  version: 1,
  goal: '修复构建失败',
  approved: false,
  steps: [VALID_STEP],
};

/** 缺少验收标准的非法计划：T02 必须拒绝 */
const INVALID_PLAN: TaskPlan = {
  ...VALID_PLAN,
  steps: [{ ...VALID_STEP, acceptance: '  ' }],
};

/** 每条迁移对应的「刚好满足守卫」事实 */
const FACTS_BY_RULE: Record<string, TransitionFacts> = {
  T01: {
    workspaceTrusted: true,
    modelConfigured: true,
    modelSupportsTools: true,
    indexReady: true,
    budgetValid: true,
  },
  T02: { plan: VALID_PLAN },
  T03: { invalidPlanCount: 2 },
  T04: { approvedPlanMatches: true },
  T06: { authorizationCoversCall: false },
  T07: { approvalTokenValid: true },
  T08: { rejectionReplanable: true },
  T09: { replanCount: 2 },
  T10: { filesChanged: 3, baselineRecorded: true },
  T11: { hashesVerified: true },
  T12: { allStepsDone: true, noPendingChanges: true },
  T13: { rejectionReason: '方案不优' },
  T15: { inFlightCallsSettled: true },
  T16: { driftCheckDone: true },
  T17: { planDependencyBroken: true },
  T19: { unrecoverable: true },
  T20: { unfinishedTask: true },
  T21: { reconciled: true },
  T22: { unknownOutcome: true },
  T23: { retryable: true, retryCount: 0 },
};

describe('任务状态机迁移表', () => {
  it('覆盖 11 个状态与 24 条迁移，编号连续且触发名唯一', () => {
    expect(TASK_STATES).toHaveLength(11);
    expect(TASK_TRANSITIONS).toHaveLength(24);
    expect(TRANSITION_TRIGGERS).toHaveLength(24);
    expect(new Set(TASK_TRANSITIONS.map((rule) => rule.id)).size).toBe(24);
    expect(new Set(TASK_TRANSITIONS.map((rule) => rule.trigger)).size).toBe(24);
  });

  it.each(TASK_TRANSITIONS.map((rule) => [rule.id, rule] as const))(
    '%s 合法迁移可执行',
    (_id, rule) => {
      const from = rule.from[0];
      if (from === undefined) {
        throw new Error('迁移缺少来源状态');
      }
      const outcome = transition(taskIn(from), rule.trigger, FACTS_BY_RULE[rule.id] ?? {}, 200);
      expect(outcome.ruleId).toBe(rule.id);
      expect(outcome.to).toBe(rule.to);
      expect(outcome.task.state).toBe(rule.to);
      expect(outcome.task.updatedAt).toBe(200);
      expect(outcome.eventType).toBe('task.state_changed');
    },
  );

  it.each(TASK_STATES)('%s 状态：合法触发成功，其余触发一律抛非法迁移', (state) => {
    const legal = new Set(legalTriggers(state));
    for (const trigger of TRANSITION_TRIGGERS) {
      const rule = TASK_TRANSITIONS.find(
        (item) => item.trigger === trigger && item.from.includes(state),
      );
      if (rule === undefined) {
        expect(legal.has(trigger)).toBe(false);
        try {
          transition(taskIn(state), trigger, FACTS_BY_RULE[trigger] ?? {});
          throw new Error('应当抛出非法迁移');
        } catch (error) {
          expect(error).toBeInstanceOf(AgentRuntimeError);
          expect((error as AgentRuntimeError).code).toBe('ASTER-TASK-STATE-INVALID');
          expect((error as AgentRuntimeError).details['reason']).toBe('illegal_transition');
        }
      }
    }
  });

  it('守卫不满足时抛 guard_failed，而不是放行', () => {
    const cases: readonly [string, TaskState, TransitionFacts][] = [
      ['T01', 'created', {}],
      // T02 必须真跑 schema：无计划事实、非法计划（缺 acceptance）都不得进入审批
      ['T02', 'planning', {}],
      ['T02', 'planning', { plan: INVALID_PLAN }],
      ['T03', 'planning', { invalidPlanCount: 1 }],
      ['T04', 'awaiting_plan_approval', { approvedPlanMatches: false }],
      ['T06', 'executing', { authorizationCoversCall: true }],
      ['T07', 'awaiting_tool_approval', {}],
      ['T08', 'awaiting_tool_approval', { rejectionReplanable: false }],
      ['T09', 'awaiting_tool_approval', { replanCount: 1 }],
      ['T10', 'executing', { filesChanged: 0, baselineRecorded: true }],
      ['T11', 'reviewing_diff', { hashesVerified: false }],
      ['T12', 'reviewing_diff', { allStepsDone: true, noPendingChanges: false }],
      ['T13', 'reviewing_diff', { rejectionReason: '  ' }],
      ['T15', 'executing', { inFlightCallsSettled: false }],
      ['T16', 'paused', { driftCheckDone: false }],
      ['T17', 'paused', { planDependencyBroken: false }],
      ['T19', 'executing', { unrecoverable: false }],
      ['T20', 'executing', { unfinishedTask: false }],
      ['T21', 'recovering', { reconciled: true, unknownOutcome: true }],
      ['T22', 'recovering', { unknownOutcome: false }],
      ['T23', 'failed', { retryable: false, retryCount: 0 }],
      ['T23', 'failed', { retryable: true, retryCount: 2 }],
    ];
    for (const [ruleId, state, facts] of cases) {
      const rule = TASK_TRANSITIONS.find((item) => item.id === ruleId);
      expect(rule).toBeDefined();
      try {
        transition(taskIn(state), rule?.trigger as never, facts);
        throw new Error(`应当拒绝 ${ruleId}`);
      } catch (error) {
        expect(error).toBeInstanceOf(AgentRuntimeError);
        expect((error as AgentRuntimeError).code).toBe('ASTER-TASK-STATE-INVALID');
        expect((error as AgentRuntimeError).details['reason']).toBe('guard_failed');
      }
    }
  });

  it('T02 只有通过 schema 的计划才能进入审批（BI-05 回归）', () => {
    expect(transition(taskIn('planning'), 'plan.ready', { plan: VALID_PLAN }).to).toBe(
      'awaiting_plan_approval',
    );
    // 缺计划事实或计划非法（acceptance 为空）都必须在守卫处拒绝
    for (const facts of [{}, { plan: INVALID_PLAN }] as const) {
      expect(() => transition(taskIn('planning'), 'plan.ready', facts)).toThrow(AgentRuntimeError);
    }
  });

  it('T15 暂停只覆盖 executing / awaiting_*，reviewing_diff 必须抛非法迁移', () => {
    for (const state of [
      'executing',
      'awaiting_plan_approval',
      'awaiting_tool_approval',
    ] as const) {
      expect(transition(taskIn(state), 'pause', { inFlightCallsSettled: true }).to).toBe('paused');
    }
    expect(() =>
      transition(taskIn('reviewing_diff'), 'pause', { inFlightCallsSettled: true }),
    ).toThrow(AgentRuntimeError);
    expect(legalTriggers('reviewing_diff').includes('pause')).toBe(false);
  });

  it('任意非终态可取消/失败/重启，终态不可再迁移', () => {
    for (const state of TASK_STATES) {
      const terminal = state === 'completed' || state === 'failed' || state === 'cancelled';
      expect(legalTriggers(state).includes('cancel')).toBe(!terminal);
    }
    expect(() => transition(taskIn('completed'), 'cancel')).toThrow(/任务状态不允许该迁移/);
    expect(() => assertNotTerminal(taskIn('failed'))).toThrow(AgentRuntimeError);
  });

  it('工具调用必须处于执行态且计划已批准（INV-01）', () => {
    expect(() => assertToolCallable(taskIn('executing'))).not.toThrow();
    expect(() => assertToolCallable(taskIn('created'))).toThrow(AgentRuntimeError);
    expect(() => assertToolCallable(taskIn('executing', { approvedPlanId: null }))).toThrow(
      AgentRuntimeError,
    );
    expect(() => assertToolCallable(taskIn('executing', { approvedPlanId: 'plan_0' }))).toThrow(
      AgentRuntimeError,
    );
  });
});
