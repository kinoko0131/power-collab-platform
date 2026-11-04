/**
 * 模型循环补丁的「提案登记表」：把 fs.propose_patch 产出接到既有 diff 卡片与用户操作。
 *
 * 单点原则（spec/57 §2）：
 * - 提议发生在模型循环内（只产 diff + checkpoint，绝不落盘）；
 * - 落盘发生在循环外，只由用户点击「应用」触发的 agent.applyDiff 完成；
 * - 本表只保存"可被用户确认的那份提案"，供 applyDiff/revertDiff 在任务记录缺失时回退查找。
 *
 * 作者：Sam（@sam）
 */
import type { TaskView } from '@aster/contracts';
import type { AgentEventHub } from '../agent/event-hub.js';

type DiffPlan = NonNullable<TaskView['plan']>;

export interface ModelDiffProposal {
  /** UI 侧的 taskId（=sessionId），与 applyDiff/revertDiff 入参一致 */
  readonly taskId: string;
  readonly sessionId: string;
  readonly turnId: string;
  /** checkpoint 清单里记录的 taskId（回合级 ToolBus 的 taskId=turnId） */
  readonly checkpointTaskId: string;
  readonly diffId: string;
  readonly checkpointId: string;
  readonly path: string;
  readonly baselineSha256: string;
  readonly afterSha256: string;
  /** 应用后的完整文本：仅用于用户确认后的原子写，不参与模型上下文 */
  readonly afterContent: string;
  readonly unified: string;
  readonly additions: number;
  readonly deletions: number;
  readonly plan: DiffPlan;
  readonly stepId: string;
}

interface StoredProposal extends ModelDiffProposal {
  status: 'proposed' | 'applied' | 'reverted';
}

export interface ModelDiffRegistry {
  register(proposal: ModelDiffProposal): void;
  find(taskId: string, diffId: string): ModelDiffProposal | undefined;
  markApplied(diffId: string): void;
  markReverted(diffId: string): void;
}

export function createModelDiffRegistry(): ModelDiffRegistry {
  const store = new Map<string, StoredProposal>();
  return {
    register(proposal) {
      store.set(proposal.diffId, { ...proposal, status: 'proposed' });
    },
    find(taskId, diffId) {
      const item = store.get(diffId);
      if (item === undefined || item.taskId !== taskId || item.status === 'reverted') {
        return undefined;
      }
      return item;
    },
    markApplied(diffId) {
      const item = store.get(diffId);
      if (item !== undefined) {
        store.set(diffId, { ...item, status: 'applied' });
      }
    },
    markReverted(diffId) {
      const item = store.get(diffId);
      if (item !== undefined) {
        store.set(diffId, { ...item, status: 'reverted' });
      }
    },
  };
}

export interface ModelDiffProposalInput {
  readonly sessionId: string;
  readonly turnId: string;
  readonly traceId: string;
  readonly goal: string;
  readonly diffId: string;
  readonly checkpointId: string;
  readonly path: string;
  readonly baselineSha256: string;
  readonly afterSha256: string;
  readonly afterContent: string;
  readonly unified: string;
  readonly additions: number;
  readonly deletions: number;
  readonly now: number;
}

/**
 * 登记提案 + 推送真实的 tool.result 事件。
 * 事件形态与 agent.runStep 的 diff 停点完全一致，渲染层复用既有 diff-card，不新造通道。
 */
export function publishModelDiffProposal(
  input: ModelDiffProposalInput,
  deps: { readonly registry: ModelDiffRegistry; readonly events?: AgentEventHub },
): void {
  const taskId = input.sessionId;
  const plan: DiffPlan = {
    planId: `plan_${input.turnId}`,
    taskId,
    goal: input.goal.slice(0, 200),
    riskSummary: 'R1 补丁审阅（模型提议，用户确认后落盘）',
    createdAt: input.now,
    steps: [
      {
        stepId: 'step_01',
        title: '模型提出补丁',
        summary: `提出 ${input.path} 的变更`,
        target: input.path,
        risk: 'R1',
        acceptance: '用户点击「应用」后才落盘',
        status: 'running',
        gate: 'diff',
      },
    ],
  };
  deps.registry.register({
    taskId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    checkpointTaskId: input.turnId,
    diffId: input.diffId,
    checkpointId: input.checkpointId,
    path: input.path,
    baselineSha256: input.baselineSha256,
    afterSha256: input.afterSha256,
    afterContent: input.afterContent,
    unified: input.unified,
    additions: input.additions,
    deletions: input.deletions,
    plan,
    stepId: 'step_01',
  });
  deps.events?.publish({
    type: 'tool.result',
    sessionId: input.sessionId,
    turnId: input.turnId,
    traceId: input.traceId,
    payload: {
      toolName: 'fs.propose_patch',
      status: 'success',
      diffId: input.diffId,
      checkpointId: input.checkpointId,
      beforeSha256: input.baselineSha256,
      afterSha256: input.afterSha256,
      files: [
        {
          path: input.path,
          status: 'modified',
          additions: input.additions,
          deletions: input.deletions,
          unified: input.unified,
          beforeSha256: input.baselineSha256,
          afterSha256: input.afterSha256,
        },
      ],
      stats: { additions: input.additions, deletions: input.deletions },
      unified: input.unified,
    },
  });
}
