/**
 * 桌面主进程工具运行时的计划视图 → 运行时计划映射（从 agent-tools.ts 拆出，AGENTS §4.4 单文件 ≤400 行）。
 *
 * 职责边界不变：工具闸门只认运行时计划（含 step/targets/risk）；
 * ADR-029：计划是内部执行顺序，不声称任何人工审批权威；
 * `PlanApprovalEvidence` 接口与 `approved` 字段均已移除，写盘安全由 per-tool 人工令牌保证。
 * 作者：Sam（@sam）
 */
import type { TaskPlan } from '@aster/agent-runtime';

/** 视图计划 → 运行时计划：工具闸门只认运行时计划（含 step/targets/risk） */
export interface ToolPlanView {
  readonly planId: string;
  readonly goal: string;
  readonly steps: readonly {
    readonly stepId: string;
    readonly title: string;
    readonly summary: string;
    readonly target: string;
    readonly risk: 'R0' | 'R1' | 'R2' | 'R3';
    readonly acceptance: string;
    readonly gate: 'none' | 'approval' | 'diff';
  }[];
}

export function toRuntimePlan(taskId: string, plan: ToolPlanView): TaskPlan {
  // ADR-029：不设置 approved 字段（该字段已移除）。
  // 计划是内部执行顺序的结构描述，不是人工审批凭证；
  // 写盘安全由 per-tool 人工令牌路径独立保证。
  return {
    planId: plan.planId,
    taskId,
    version: 1,
    goal: plan.goal,
    steps: plan.steps.map((step) => ({
      stepId: step.stepId,
      intent: step.title,
      // 页面地址步骤对应的运行时工具是 browser.navigate；其余只读步骤仍是 fs.read_file
      tools:
        step.gate === 'diff'
          ? ['fs.propose_patch']
          : step.target.startsWith('http://') || step.target.startsWith('https://')
            ? ['browser.navigate']
            : ['fs.read_file'],
      targets: step.target === '' ? [] : [step.target],
      risk: step.risk,
      acceptance: step.acceptance,
    })),
  };
}
