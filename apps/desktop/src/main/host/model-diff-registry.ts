/**
 * 模型循环补丁的「提案登记表」：把 fs.propose_patch 产出接到既有 diff 卡片与用户操作。
 *
 * 单点原则（spec/57 §2）：
 * - 提议发生在模型循环内（只产 diff + checkpoint，绝不落盘）；
 * - 落盘发生在循环外，只由用户点击「应用」触发的 agent.applyDiff 完成；
 * - 本表只保存"可被用户确认的那份提案"，供 applyDiff/revertDiff 在任务记录缺失时回退查找。
 * - 一份提案可含多个文件；每个文件自带 hunk 列表，落盘时逐 hunk 尊重用户决策。
 *
 * 作者：Sam（@sam）
 */
import type { DiffProposal, TaskView } from '@aster/contracts';
import type { AgentEventHub } from '../agent/event-hub.js';
import { buildProposal } from './diff-build.js';

type DiffPlan = NonNullable<TaskView['plan']>;
type DiffFile = DiffProposal['files'][number];

/** 提案内单个文件：路径、基线/提案哈希、hunk 与审阅用 unified */
export interface ModelDiffFile {
  readonly path: string;
  readonly baselineSha256: string;
  readonly afterSha256: string;
  readonly additions: number;
  readonly deletions: number;
  readonly hunks: DiffFile['hunks'];
  readonly unified: string;
}

export interface ModelDiffProposal {
  /** UI 侧的 taskId（=sessionId），与 applyDiff/revertDiff 入参一致 */
  readonly taskId: string;
  readonly sessionId: string;
  readonly turnId: string;
  /** checkpoint 清单里记录的 taskId（回合级 ToolBus 的 taskId=turnId） */
  readonly checkpointTaskId: string;
  readonly diffId: string;
  readonly checkpointId: string;
  readonly files: readonly ModelDiffFile[];
  readonly additions: number;
  readonly deletions: number;
  /** 多文件按顺序拼接的 unified 文本，仅作审阅回显 */
  readonly unified: string;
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

/** 单个文件的提案输入：before/after 全文只用于本地构造 hunk，不回灌模型上下文 */
export interface ModelDiffFileInput {
  readonly path: string;
  readonly baselineSha256: string;
  readonly afterSha256: string;
  readonly before: string;
  readonly after: string;
  readonly unified: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface ModelDiffProposalInput {
  readonly sessionId: string;
  readonly turnId: string;
  readonly traceId: string;
  readonly goal: string;
  readonly diffId: string;
  readonly checkpointId: string;
  readonly files: readonly ModelDiffFileInput[];
  readonly now: number;
}

/**
 * 登记提案 + 推送真实的 tool.result 事件。
 * 事件形态与 agent.runStep 的 diff 停点一致，渲染层复用既有 diff-card，不新造通道；
 * 每个文件附带逐 hunk 数据，卡片可直接渲染接受/拒绝。
 */
export function publishModelDiffProposal(
  input: ModelDiffProposalInput,
  deps: { readonly registry: ModelDiffRegistry; readonly events?: AgentEventHub },
): void {
  const taskId = input.sessionId;
  const additions = input.files.reduce((total, file) => total + file.additions, 0);
  const deletions = input.files.reduce((total, file) => total + file.deletions, 0);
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
        summary: input.files.map((file) => file.path).join('、'),
        target: input.files[0]?.path ?? '',
        risk: 'R1',
        acceptance: '用户点击「应用」后才落盘',
        status: 'running',
        gate: 'diff',
      },
    ],
  };
  // 同一个 diffId 下用文件序号参与 hunkId，保证跨文件唯一、可被 IPC 决策精确命中
  const files: ModelDiffFile[] = input.files.map((file, fileIndex) => {
    const proposal = buildProposal({
      diffId: input.diffId,
      taskId,
      checkpointId: input.checkpointId,
      target: file.path,
      baseline: file.before,
      baselineSha256: file.baselineSha256,
      content: file.after,
      at: input.now,
      fileIndex,
    });
    return {
      path: file.path,
      baselineSha256: file.baselineSha256,
      afterSha256: file.afterSha256,
      additions: file.additions,
      deletions: file.deletions,
      hunks: proposal.files[0]?.hunks ?? [],
      unified: file.unified,
    };
  });
  deps.registry.register({
    taskId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    checkpointTaskId: input.turnId,
    diffId: input.diffId,
    checkpointId: input.checkpointId,
    files,
    additions,
    deletions,
    unified: files.map((file) => file.unified).join('\n'),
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
      files: files.map((file) => ({
        path: file.path,
        status: 'modified',
        additions: file.additions,
        deletions: file.deletions,
        unified: file.unified,
        beforeSha256: file.baselineSha256,
        afterSha256: file.afterSha256,
        hunks: file.hunks,
      })),
      stats: { additions, deletions },
      unified: files.map((file) => file.unified).join('\n'),
    },
  });
}
