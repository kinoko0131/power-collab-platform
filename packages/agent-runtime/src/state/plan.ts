/**
 * 计划与步骤校验（spec/12 §3.2 T02 守卫、§3.3 INV-07、spec/13 §10）。
 * 计划一旦批准即不可原地修改：任何变更必须新 planId 并重新确认。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import { TOOL_RISKS, type TaskPlan } from '../types.js';

const STEP_ID_PATTERN = /^step_[0-9]{2}$/;
const MAX_STEPS = 40;

/** 返回问题列表而非抛错，便于「连续 2 次非法」计数与测试逐条断言 */
export function validatePlan(plan: TaskPlan): readonly string[] {
  const problems: string[] = [];
  if (plan.planId.length === 0) {
    problems.push('planId_empty');
  }
  if (plan.goal.trim().length === 0) {
    problems.push('goal_empty');
  }
  if (plan.steps.length < 1 || plan.steps.length > MAX_STEPS) {
    problems.push(`steps_out_of_range:${plan.steps.length}`);
  }
  const seen = new Set<string>();
  for (const step of plan.steps) {
    if (!STEP_ID_PATTERN.test(step.stepId)) {
      problems.push(`step_id_format:${step.stepId}`);
    }
    if (seen.has(step.stepId)) {
      problems.push(`step_id_duplicate:${step.stepId}`);
    }
    seen.add(step.stepId);
    if (step.acceptance.trim().length === 0) {
      problems.push(`acceptance_missing:${step.stepId}`);
    }
    if (step.intent.trim().length === 0) {
      problems.push(`intent_missing:${step.stepId}`);
    }
    if (step.tools.length === 0) {
      problems.push(`tools_empty:${step.stepId}`);
    }
    if (!(TOOL_RISKS as readonly string[]).includes(step.risk)) {
      problems.push(`risk_invalid:${step.stepId}`);
    }
  }
  return problems;
}

/** T02 守卫：任何问题都不允许进入 awaiting_plan_approval */
export function assertPlanReady(plan: TaskPlan): void {
  const problems = validatePlan(plan);
  if (problems.length > 0) {
    throw new AgentRuntimeError('ASTER-PLAN-INVALID', { problems: problems.join(',') });
  }
}

/**
 * INV-07 修订（ADR-029）：approvedPlanId 为"当前执行计划指针"（结构事实），不是人工审批凭证。
 * 本函数只验证结构匹配：taskRecord 的执行指针必须与传入 plan.planId 一致。
 * 移除原 `!plan.approved` 分支：原 approved 字段始终由代码置为 true，无法携带任何人工授权含义。
 */
export function assertApprovedPlan(plan: TaskPlan, approvedPlanId: string | null): void {
  if (approvedPlanId === null || approvedPlanId !== plan.planId) {
    throw new AgentRuntimeError('ASTER-APPROVAL-REQUIRED', {
      reason: 'plan_pointer_mismatch',
      planId: plan.planId,
    });
  }
}

/**
 * spec/13 §10 + ADR-029：工具调用必须属于当前计划中的步骤（结构存在性校验）。
 * 原 `assertStepInApprovedPlan` 已改名：移除 `!plan.approved` 分支后函数不再检查"审批状态"，
 * 只做计划结构层步骤存在性验证；若将来引入真实人工计划审批应走新 IPC，不复活此字段。
 */
export function assertStepInPlan(plan: TaskPlan, stepId: string): void {
  if (!plan.steps.some((step) => step.stepId === stepId)) {
    throw new AgentRuntimeError('ASTER-PLAN-STEP-NOT-FOUND', {
      planId: plan.planId,
      stepId,
    });
  }
}

/** 计划变更必须生成新 planId（旧 id 复用视为协议违约） */
export function assertNewPlanVersion(previous: TaskPlan, next: TaskPlan): void {
  if (next.planId === previous.planId || next.version <= previous.version) {
    throw new AgentRuntimeError('ASTER-PLAN-INVALID', {
      reason: 'plan_version_not_advanced',
      previous: previous.planId,
      next: next.planId,
    });
  }
}
