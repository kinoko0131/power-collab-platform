/**
 * 桌面主进程工具运行时的计划视图 → 运行时计划映射（从 agent-tools.ts 拆出，AGENTS §4.4 单文件 ≤400 行）。
 *
 * 职责边界不变：工具闸门只认运行时计划（含 step/targets/risk）；
 * 计划批准凭据只解决「来源可指认、可落审计」，不关闭 H-2，口径保持原样。
 * 作者：Sam（@sam）
 */
import type { TaskPlan } from '@aster/agent-runtime';

/**
 * 计划级批准凭据（H-2 的可指认载体）。
 *
 * grantedBy='user' 表示用户在计划审批手势里确认过这份 planId；
 * grantedBy='implicit' 表示宿主尚未接计划审批 UI、沿用 spec/54 §6.1「视图计划即已批准」口径。
 * 边界说明：本字段只解决"批准来源可指认、可落审计"，**没有**关闭 H-2——
 * 让计划闸门真正依赖人的决定需要新增 plan 审批 IPC/契约（见交付报告 NEEDS-DECISION），
 * 因此 toRuntimePlan 的 approved 口径保持原样，不做任何粉饰。
 */
export interface PlanApprovalEvidence {
  readonly grantedBy: 'user' | 'implicit';
  readonly approvalId?: string;
}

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
  /** 计划批准凭据；缺省按 implicit 记录（不静默伪装成用户批准） */
  readonly planApproval?: PlanApprovalEvidence;
}

export function toRuntimePlan(taskId: string, plan: ToolPlanView): TaskPlan {
  return {
    planId: plan.planId,
    taskId,
    version: 1,
    goal: plan.goal,
    // 本阶段无计划审批 UI：send 生成计划即视为已批准（spec/54 §6.1）；口径未变，来源由 plan.approved 事件指认
    approved: true,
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
