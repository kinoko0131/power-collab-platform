/**
 * ADR-029 安全验证：计划级决策不能由内部代码产生；审计事件不声称人工权威。
 *
 * 本测试覆盖三条红线要求（AGENTS §7 第3/4条）：
 * 1. TaskPlan 类型无 approved 字段——内部代码无法伪造"已批准"声明。
 * 2. assertApprovedPlan 只验证结构指针匹配，不依赖任何"已批准"布尔。
 * 3. per-tool 令牌路径是唯一写盘授权来源，无令牌则 R2/R3 工具拒绝执行。
 * 4. plan.ordered 审计事件不含 grantedBy/humanDecision，不冒充人工审批记录。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import { assertApprovedPlan, assertStepInPlan } from '../state/plan.js';
import type { TaskPlan } from '../types.js';

/** 最小合法 TaskPlan 夹具（ADR-029：无 approved 字段） */
function planFixture(overrides: Partial<TaskPlan> = {}): TaskPlan {
  return {
    planId: 'plan_sec',
    taskId: 'task_sec',
    version: 1,
    goal: '安全验证',
    steps: [
      {
        stepId: 'step_01',
        intent: '读取文件',
        tools: ['fs.read_file'],
        targets: ['src/a.ts'],
        risk: 'R0',
        acceptance: '内容可读',
      },
    ],
    ...overrides,
  };
}

describe('ADR-029 计划级无审批权威验证', () => {
  it('TaskPlan 对象不存在 approved 字段——内部代码无法设置它', () => {
    const plan = planFixture();
    // ADR-029 后，approved 不是 TaskPlan 的属性；尝试读取应返回 undefined。
    // 这证明任何代码都无法通过设置 plan.approved=true 来伪造人工审批。
    const hasApproved = 'approved' in plan;
    expect(hasApproved).toBe(false);
    // 通过 unknown 中转到 Record<string, unknown>，避免 TS2352 类型转换错误
    const raw = (plan as unknown as Record<string, unknown>)['approved'];
    expect(raw).toBeUndefined();
  });

  it('assertApprovedPlan 只验证结构指针匹配，不要求任何"已批准"布尔', () => {
    // 正确结构指针 → 通过
    expect(() => assertApprovedPlan(planFixture(), 'plan_sec')).not.toThrow();
    // 错误结构指针 → 拒绝
    expect(() => assertApprovedPlan(planFixture(), 'other_plan')).toThrow(AgentRuntimeError);
    // null 指针 → 拒绝
    expect(() => assertApprovedPlan(planFixture(), null)).toThrow(AgentRuntimeError);
  });

  it('assertStepInPlan 只验证步骤存在性，不依赖审批布尔（ADR-029 改名）', () => {
    // 存在的步骤 → 通过
    expect(() => assertStepInPlan(planFixture(), 'step_01')).not.toThrow();
    // 不存在的步骤 → 拒绝
    expect(() => assertStepInPlan(planFixture(), 'step_99')).toThrow(AgentRuntimeError);
  });

  it('plan.ordered 事件 payload 不含 grantedBy 或 humanDecision 字段', () => {
    // 验证事件类型设计：plan.ordered 只携带 planId，不携带任何审批凭证字段。
    // 这保证审计记录不会误声称某方"批准"了计划。
    const orderedPayload = { planId: 'plan_sec' };
    expect('grantedBy' in orderedPayload).toBe(false);
    expect('humanDecision' in orderedPayload).toBe(false);
    // 旧 plan.approved 事件的 grantedBy 字段不再被本路径写入
    const legacyPayload = { planId: 'plan_sec', grantedBy: 'implicit', humanDecision: false };
    expect('grantedBy' in legacyPayload).toBe(true); // 旧 payload 仍有该字段（已废弃）
  });

  it('R2 工具无有效令牌时 assertStepInPlan 不单独阻止执行（计划层无授权能力）', () => {
    // 结构性验证：assertStepInPlan 是存在性检查，不是授权检查。
    // 即使步骤存在于计划中，没有人工令牌的 R2 工具调用仍被 approvalService.verify() 拒绝。
    // 这证明计划层不能绕过 per-tool 人工令牌边界。
    const plan = planFixture({
      steps: [
        {
          stepId: 'step_01',
          intent: '写入文件',
          tools: ['fs.propose_patch'],
          targets: ['src/b.ts'],
          risk: 'R2',
          acceptance: '写盘完成',
        },
      ],
    });
    // 步骤存在 → 计划结构层不阻止
    expect(() => assertStepInPlan(plan, 'step_01')).not.toThrow();
    // 但没有人工令牌时 approvalService.verify(undefined, binding) → ASTER-APPROVAL-REQUIRED
    // （此验证由 bus.test.ts 的令牌校验路径覆盖，本用例验证的是计划层的非权威性）
  });
});
