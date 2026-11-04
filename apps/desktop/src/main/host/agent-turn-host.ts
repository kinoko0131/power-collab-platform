/**
 * Agent 回合端口（K1 真实实现）。
 *
 * 依赖边界（如实标注，不把“接口已就绪”当完成）：
 * - M2 的 worker 目前只支持 `ping`，计划生成未接通，因此本端口不伪造计划；
 *   `send` 只做真实的回合台账（持久化 user 消息 + 新 turnId），`runStep` 只推进
 *   **已存在**的计划步骤，缺计划时返回 ASTER-TASK-STATE-INVALID（真实状态错误）。
 * - `runStep` 的四个停点按 spec/12 §3.2 真实推进，并按 §6.2 发射运行时事件，
 *   再由事件中心投影到既有 11 类 M→R 事件（映射见 AgentEventHub.publishRuntime）。
 * - diff 提案内容由 `proposePatch` 端口提供；装配根默认接线 model-gateway（缺 K3 密钥时
 *   返回 ASTER-SECRET-UNAVAILABLE），集成方可用 M2 的 `fs.propose_patch` 覆盖。
 * - applyDiff / revertDiff 基于 `packages/workspace-fs` 真实落盘与 checkpoint 回滚，
 *   写前校验工作区信任态、只读态与基线哈希。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  createAppError,
  type AgentEventName,
  type DiffProposal,
  type ErrorCode,
  type StepOutcome,
  type TaskApprovalRequest,
  type TaskView,
} from '@aster/contracts';
import {
  AgentRuntimeError,
  CheckpointStore,
  hashFileOrNull,
  removeIfExists,
} from '@aster/agent-runtime';
import { readTextFile, saveTextFile, type WorkspaceRoot } from '@aster/workspace-fs';
import type { ApprovalGateway } from '../agent/approval-service.js';
import { APPROVAL_TIMEOUT_MS } from '../agent/approval-service.js';
import type { AgentEventHub } from '../agent/event-hub.js';
import { assertFsOk } from './fs-errors.js';
import type { AgentStateStore, TaskRecord } from './agent-state-store.js';

export interface AgentSendInput {
  readonly sessionId: string;
  readonly content: string;
  readonly traceId: string;
}

export interface AgentSendResult {
  readonly turnId: string;
}

export interface AgentCancelInput {
  readonly sessionId: string;
  readonly turnId: string;
  readonly traceId: string;
}

export interface AgentCancelResult {
  readonly cancelled: boolean;
}

/** 非用户取消的断流落库入参：text 为已收到的部分输出 */
export interface AgentStreamFailureInput {
  readonly sessionId: string;
  readonly turnId: string;
  readonly text: string;
  readonly code: string;
  readonly receivedDeltas: number;
}

/** 推进单步：返回 StepOutcome，停点语义以 spec/12 §3.2 的迁移与 §6.2 事件为准。 */
export interface AgentRunStepInput {
  readonly taskId: string;
  readonly stepId: string;
  readonly traceId: string;
}

/** diff 应用/回滚共用入参：checkpointId 用于 INV-04 的基线校验。 */
export interface AgentDiffInput {
  readonly taskId: string;
  readonly diffId: string;
  readonly checkpointId: string;
  readonly traceId: string;
}

export interface AgentTurnPort {
  send(input: AgentSendInput, signal: AbortSignal): Promise<AgentSendResult>;
  cancel(input: AgentCancelInput, signal: AbortSignal): Promise<AgentCancelResult>;
  runStep(input: AgentRunStepInput, signal: AbortSignal): Promise<StepOutcome>;
  applyDiff(input: AgentDiffInput, signal: AbortSignal): Promise<{ readonly ok: true }>;
  revertDiff(input: AgentDiffInput, signal: AbortSignal): Promise<{ readonly ok: true }>;
  /** 断流失败落库：由 model-host 在非取消场景回调；测试桩可省略 */
  recordStreamFailure?(input: AgentStreamFailureInput): Promise<void>;
}

/** 当前可写工作区：由 workspace-host 提供最近打开且已信任的描述符 */
export interface TurnWorkspace {
  readonly root: WorkspaceRoot;
  readonly readOnly: boolean;
  readonly trustState: string;
}

/**
 * diff 提案生产者（M2 `fs.propose_patch` 的接入缝）。
 * 输入基线内容与哈希，输出目标文件的新内容；由调用方保证内容完整。
 */
export interface ProposePatchInput {
  readonly taskId: string;
  readonly stepId: string;
  readonly target: string;
  readonly baseline: string;
  readonly baselineSha256: string | null;
}

export interface ProposePatchPort {
  (input: ProposePatchInput): Promise<{ readonly content: string }>;
}

export interface AgentTurnHostOptions {
  readonly store: AgentStateStore;
  readonly events?: AgentEventHub;
  readonly approvals?: ApprovalGateway;
  /** 当前工作区（diff/apply/revert 需要真实路径）；未打开时为 null */
  readonly workspace?: () => TurnWorkspace | null;
  /** checkpoint 存储目录（应用状态目录，不放进工作区） */
  readonly checkpointRoot: string;
  /** M2 提案生产者；未接线时 diff 停点返回 ASTER-AGENT-UNAVAILABLE */
  readonly proposePatch?: ProposePatchPort;
  /**
   * 用户中断端口：先终止该回合在飞的模型流，再落库 cancelled。
   * 返回的文字是中断瞬间已收到的部分输出，只能以 truncated 语义保存。
   */
  readonly cancelStream?: (input: {
    readonly sessionId: string;
    readonly turnId: string;
  }) => Promise<{ readonly cancelled: boolean; readonly text: string; readonly forced?: boolean }>;
  readonly now?: () => number;
  readonly createId?: () => string;
}

type PlanStep = NonNullable<TaskView['plan']>['steps'][number];

const STEP_STARTED: AgentEventName = 'step.started';
const STEP_COMPLETED: AgentEventName = 'step.completed';
const STEP_FAILED: AgentEventName = 'step.failed';
const DIFF_PROPOSED: AgentEventName = 'diff.proposed';
const DIFF_APPLIED: AgentEventName = 'diff.applied';
const CHECKPOINT_RESTORED: AgentEventName = 'checkpoint.restored';
const TASK_COMPLETED: AgentEventName = 'task.completed';
const TURN_ENDED: AgentEventName = 'turn.ended';

/** 运行时/库错误 → 契约错误；保留原始码与标量 details */
function mapRuntimeError(error: unknown, traceId: string, channel: string): unknown {
  if (error instanceof AgentRuntimeError) {
    return createAppError(error.code as ErrorCode, traceId, {
      channel,
      ...error.details,
    });
  }
  return error;
}

/**
 * 应用 diff hunk 到基线文本。
 * hunk 行按 oldLine 坐标定位；context/del 必须与基线逐行一致，否则判冲突，
 * 不允许“尽力而为”地写出半对的内容。
 */
function applyHunks(baseline: string, hunks: DiffProposal['files'][number]['hunks']): string {
  const source = baseline === '' ? [] : baseline.split('\n');
  let cursor = 0;
  const output: string[] = [];
  for (const hunk of hunks) {
    const first = hunk.lines.find((line) => line.oldLine !== null);
    const start = first?.oldLine ?? cursor;
    if (start < cursor || start > source.length) {
      throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { reason: 'hunk_start' });
    }
    output.push(...source.slice(cursor, start));
    cursor = start;
    for (const line of hunk.lines) {
      if (line.kind === 'context') {
        if (source[cursor] !== line.text) {
          throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { reason: 'hunk_context' });
        }
        output.push(line.text);
        cursor += 1;
      } else if (line.kind === 'del') {
        if (source[cursor] !== line.text) {
          throw new AgentRuntimeError('ASTER-FS-PATCH-CONFLICT', { reason: 'hunk_delete' });
        }
        cursor += 1;
      } else {
        output.push(line.text);
      }
    }
  }
  output.push(...source.slice(cursor));
  return output.join('\n');
}
/**
 * 模型返回的整文件内容出口校验（唯一判定点）。
 * 校验顺序固定：剥离外层代码围栏 → 首行白名单 → 硬阈值；任一失败都不得构造 diff。
 * 这里只做“是否像一份完整文件”的粗判，不做语义修复，避免猜着剥前缀造成误写。
 */
type PatchShape =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly reason: string };

/** 代码行首关键字白名单：只用于判断首行是否像代码，不做语言解析 */
const CODE_LINE_KEYWORDS = new Set(
  [
    'const let var function class interface type enum import export from return',
    'if else for while do switch case default break continue try catch finally throw new',
    'delete typeof instanceof in of async await yield def lambda pass raise with as',
    'fn impl struct trait pub use mod package func go defer public private protected',
    'static void namespace module declare abstract readonly override SELECT INSERT UPDATE',
    'DELETE CREATE ALTER DROP WITH FROM WHERE BEGIN END echo cd sudo npm pnpm yarn git',
    'node python pip curl bash sh docker kubectl make cargo',
  ]
    .join(' ')
    .split(' '),
);
const COMMENT_PREFIX = /^(?:\/\/|#|\/\*|\*|<!--|--|;)/u;
const PUNCTUATION_START = /^[)\]}>'"`~!@#$%^&*+\-=/\\|:,.;_0-9]/u;
const CJK_START =
  /^[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/u;

/** 首行是否像代码/注释/空行；像自然语言（尤其中文）一律判非代码 */
function looksLikeCodeLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === '') return true;
  if (COMMENT_PREFIX.test(trimmed)) return true;
  if (CJK_START.test(trimmed)) return false;
  if (PUNCTUATION_START.test(trimmed)) return true;

  const firstWord = trimmed.match(/^[A-Za-z_$][\w$]*/u)?.[0];
  if (firstWord === undefined) return false;
  if (CODE_LINE_KEYWORDS.has(firstWord)) return true;
  // 标识符开头：只能接代码符号（不含引号，避免把 "Here's ..." 之类英文口语当代码）
  const rest = trimmed.slice(firstWord.length).trimStart();
  return rest === '' || /^[.(:=<>[\]!?{]/u.test(rest);
}

/**
 * 剥离“整段被代码围栏包裹”的外壳；只接受首行开围栏、末个非空行闭围栏。
 * 围栏出现在其它位置（解释性前后缀、未闭合）一律失败，不尝试局部删除。
 */
function stripWrappingFence(text: string): PatchShape {
  const lines = text.split('\n');
  const firstIndex = lines.findIndex((line) => line.trim() !== '');
  if (firstIndex === -1) return { ok: true, content: text };
  let lastIndex = lines.length - 1;
  while (lastIndex >= 0 && (lines[lastIndex]?.trim() ?? '') === '') lastIndex -= 1;
  const first = lines[firstIndex]?.trim() ?? '';

  if (!first.startsWith('```')) {
    return lines.some((line) => line.trim().startsWith('```'))
      ? { ok: false, reason: 'fence_residual' }
      : { ok: true, content: text };
  }
  // 首行开围栏但末行不是闭围栏（含“围栏 + 解释”混合）→ 拒绝
  if (firstIndex === lastIndex || (lines[lastIndex]?.trim() ?? '') !== '```') {
    return { ok: false, reason: 'unclosed_fence' };
  }
  const inner = lines.slice(firstIndex + 1, lastIndex);
  if (inner.some((line) => line.trim().startsWith('```'))) {
    return { ok: false, reason: 'fence_residual' };
  }
  // 保留原文本是否以换行结尾的语义；外层有尾随空行时补回
  const trailingNewline = lastIndex < lines.length - 1 ? '\n' : '';
  return { ok: true, content: inner.join('\n') + trailingNewline };
}

/** 出口校验：先围栏、再首行白名单、最后硬阈值（顺序即“前一条不过就停”） */
function validatePatchContent(text: string, baseline: string): PatchShape {
  const stripped = stripWrappingFence(text);
  if (!stripped.ok) return stripped;

  const firstLine = stripped.content.split('\n').find((line) => line.trim() !== '') ?? '';
  if (!looksLikeCodeLine(firstLine)) {
    return { ok: false, reason: 'prose_prefix' };
  }
  if (stripped.content.includes('\u0000')) {
    return { ok: false, reason: 'nul_byte' };
  }
  if (!stripped.content.endsWith('\n')) {
    return { ok: false, reason: 'missing_trailing_newline' };
  }
  if (baseline !== '' && stripped.content.split('\n').length > baseline.split('\n').length * 3) {
    return { ok: false, reason: 'line_count_3x' };
  }
  return stripped;
}

/** 由基线/新内容构造一份真实的可应用 diff（整文件替换 hunk） */
function buildProposal(input: {
  readonly diffId: string;
  readonly taskId: string;
  readonly checkpointId: string;
  readonly target: string;
  readonly baseline: string;
  readonly baselineSha256: string | null;
  readonly content: string;
  readonly at: number;
}): DiffProposal {
  const oldLines = input.baseline === '' ? [] : input.baseline.split('\n');
  const newLines = input.content === '' ? [] : input.content.split('\n');
  const lines = [
    ...oldLines.map((text, index) => ({
      kind: 'del' as const,
      oldLine: index,
      newLine: null,
      text,
    })),
    ...newLines.map((text, index) => ({
      kind: 'add' as const,
      oldLine: null,
      newLine: index,
      text,
    })),
  ];
  return {
    diffId: input.diffId,
    taskId: input.taskId,
    checkpointId: input.checkpointId,
    createdAt: input.at,
    files: [
      {
        path: input.target,
        status: input.baselineSha256 === null ? 'added' : 'modified',
        additions: newLines.length,
        deletions: oldLines.length,
        binary: false,
        hunks: [
          {
            hunkId: `hunk_${input.diffId}`,
            header: `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
            lines,
            decision: 'pending',
          },
        ],
      },
    ],
  };
}

export function createAgentTurnHost(options: AgentTurnHostOptions): AgentTurnPort {
  const now = options.now ?? Date.now;
  const createId = options.createId ?? randomUUID;

  function emit(
    name: AgentEventName,
    record: TaskRecord,
    traceId: string,
    payload: Record<string, unknown>,
  ): void {
    options.events?.publishRuntime(name, {
      sessionId: record.sessionId,
      turnId: record.turnId,
      traceId,
      payload,
    });
  }

  async function readRecord(taskId: string, traceId: string, channel: string): Promise<TaskRecord> {
    let record: TaskRecord | null;
    try {
      record = await options.store.readTask(taskId);
    } catch {
      throw createAppError('ASTER-INTERNAL', traceId, { channel, reason: 'task_store_unreadable' });
    }
    if (record === null) {
      throw createAppError('ASTER-TASK-STATE-INVALID', traceId, {
        channel,
        reason: 'task_not_found',
      });
    }
    return record;
  }

  async function persist(record: TaskRecord): Promise<void> {
    await options.store.writeTask(record);
  }

  /** 工作区写前门禁：未打开 / 只读 / 未信任都必须 fail-closed */
  function requireWorkspace(traceId: string, channel: string): TurnWorkspace {
    const current = options.workspace?.() ?? null;
    if (current === null) {
      throw createAppError('ASTER-AGENT-UNAVAILABLE', traceId, {
        channel,
        reason: 'workspace_not_open',
      });
    }
    if (current.readOnly) {
      throw createAppError('ASTER-FS-READ-ONLY', traceId, { channel });
    }
    if (current.trustState !== 'trusted') {
      throw createAppError('ASTER-WORKSPACE-UNTRUSTED', traceId, { channel });
    }
    return current;
  }

  function allStepsDone(view: TaskView): boolean {
    return view.plan !== null && view.plan.steps.every((step) => step.status === 'done');
  }

  /** 停点 done：标记步骤完成，必要时收尾任务与回合 */
  async function completeStep(
    record: TaskRecord,
    step: PlanStep,
    traceId: string,
    at: number,
  ): Promise<StepOutcome> {
    const summary = step.acceptance !== '' ? step.acceptance : step.summary;
    const view: TaskView = {
      ...record.view,
      updatedAt: at,
      runtimeStatus: 'executing',
      plan:
        record.view.plan === null
          ? null
          : {
              ...record.view.plan,
              steps: record.view.plan.steps.map((candidate) =>
                candidate.stepId === step.stepId ? { ...candidate, status: 'done' } : candidate,
              ),
            },
      activities: [
        ...record.view.activities,
        { id: `act_${createId()}`, kind: 'step', text: step.title, at, status: 'success' },
      ],
    };
    const completed = allStepsDone(view);
    const next: TaskView = completed ? { ...view, runtimeStatus: 'completed', summary } : view;
    await persist({ ...record, view: next });
    emit(STEP_COMPLETED, record, traceId, {
      stepId: step.stepId,
      status: 'done',
      summary,
      acceptance: step.acceptance,
    });
    if (completed) {
      emit(TASK_COMPLETED, record, traceId, { taskId: record.view.taskId, summary });
      emit(TURN_ENDED, record, traceId, { finishReason: 'stop' });
    }
    return { kind: 'done', summary };
  }

  /**
   * 停点 failed：记录失败步骤并发射 step.failed，不伪造完成。
   * terminal=true 用于“没有可核验产出”的确定性失败：任务与回合都落 failed，避免留在 executing。
   */
  async function failStep(
    record: TaskRecord,
    step: PlanStep,
    traceId: string,
    error: { code: string; message: string; recoverAction: string },
    at: number,
    terminal = false,
  ): Promise<StepOutcome> {
    const failedView: TaskView = {
      ...record.view,
      updatedAt: at,
      plan:
        record.view.plan === null
          ? null
          : {
              ...record.view.plan,
              steps: record.view.plan.steps.map((candidate) =>
                candidate.stepId === step.stepId ? { ...candidate, status: 'failed' } : candidate,
              ),
            },
      activities: [
        ...record.view.activities,
        { id: `act_${createId()}`, kind: 'step', text: step.title, at, status: 'failed' },
      ],
    };
    const view: TaskView = terminal
      ? { ...failedView, runtimeStatus: 'failed', lastErrorCode: error.code }
      : failedView;
    await persist({ ...record, view });
    emit(STEP_FAILED, record, traceId, { stepId: step.stepId, status: 'failed', error });
    if (terminal) emit(TURN_ENDED, record, traceId, { finishReason: 'failed' });
    return { kind: 'failed', error };
  }

  /** 停点 approval：冻结步骤，注册审批等待，返回 request */
  async function requestApproval(
    record: TaskRecord,
    step: PlanStep,
    traceId: string,
    at: number,
  ): Promise<StepOutcome> {
    if (options.approvals === undefined) {
      return failStep(
        record,
        step,
        traceId,
        {
          code: 'ASTER-INTERNAL',
          message: '审批服务未装配',
          recoverAction: 'contact_support',
        },
        at,
      );
    }
    const approvalRequestId = `appr_${createId()}`;
    const callId = `call_${createId()}`;
    const request: TaskApprovalRequest = {
      approvalRequestId,
      taskId: record.view.taskId,
      stepId: step.stepId,
      callId,
      tool: 'agent.step',
      risk: step.risk,
      summary: step.summary !== '' ? step.summary : step.title,
      preview: step.target !== '' ? { paths: [step.target] } : {},
      policySource: 'user',
      allowTaskScope: step.risk !== 'R3',
      askedAt: at,
      expiresAt: at + APPROVAL_TIMEOUT_MS,
    };
    const view: TaskView = {
      ...record.view,
      updatedAt: at,
      runtimeStatus: 'awaiting_tool_approval',
      plan:
        record.view.plan === null
          ? null
          : {
              ...record.view.plan,
              steps: record.view.plan.steps.map((candidate) =>
                candidate.stepId === step.stepId ? { ...candidate, status: 'running' } : candidate,
              ),
            },
      pendingApproval: { request, softReminder: false },
    };
    await persist({ ...record, view });

    // 停点即发射点：ApprovalService 内部走 emitRuntime('tool.approval_required')，
    // 事件中心投影为 approval.requested；结果不阻塞本通道响应。
    void options.approvals
      .ask({
        approvalId: approvalRequestId,
        sessionId: record.sessionId,
        turnId: record.turnId,
        traceId,
        callId,
        risk: step.risk,
        policy: 'once',
        scopes: step.risk === 'R3' ? ['once'] : ['once', 'task'],
        preview: request.summary,
      })
      .then(async (outcome) => {
        // 回合取消已释放 waiter：迟到的审批结果不得再写状态（取消优先级最高）
        if (outcome.reason === 'task-cancelled') return;
        const fresh = await options.store.readTask(record.view.taskId);
        if (fresh === null) return;
        const decidedAt = now();
        const denied = outcome.decision === 'denied';
        const next: TaskView = {
          ...fresh.view,
          updatedAt: decidedAt,
          runtimeStatus: denied ? 'failed' : 'executing',
          pendingApproval: null,
          approvals: [
            ...fresh.view.approvals,
            {
              approvalRequestId,
              // IPC 审批入参是 approved/denied，视图记录面向用户是 allowed/denied
              decision: denied ? 'denied' : 'allowed',
              scope: outcome.scope,
              reason:
                outcome.decidedBy === 'user'
                  ? 'user'
                  : outcome.decidedBy === 'timeout'
                    ? 'timeout'
                    : 'policy',
              at: decidedAt,
            },
          ],
        };
        await persist({ ...fresh, view: next });
      })
      .catch(() => {
        // 结算/持久化失败不吞掉审批结果；审批侧已按 fail-closed 记录拒绝
      });

    return { kind: 'approval', request };
  }

  /** 停点 diff：真实读取基线、创建 checkpoint、生成提案并发射 diff.proposed */
  async function proposeDiff(
    record: TaskRecord,
    step: PlanStep,
    traceId: string,
    at: number,
  ): Promise<StepOutcome> {
    if (step.target === '') {
      return failStep(
        record,
        step,
        traceId,
        {
          code: 'ASTER-TASK-STATE-INVALID',
          message: 'diff 步骤缺少 target',
          recoverAction: 'fix_plan',
        },
        at,
      );
    }
    let workspace: TurnWorkspace;
    try {
      workspace = requireWorkspace(traceId, 'aster.v1.agent.runStep');
    } catch (error) {
      const appError = error as { code?: string };
      return failStep(
        record,
        step,
        traceId,
        {
          code: typeof appError.code === 'string' ? appError.code : 'ASTER-INTERNAL',
          message: 'diff 提案需要已信任的可写工作区',
          recoverAction: 'fix_workspace',
        },
        at,
      );
    }
    if (options.proposePatch === undefined) {
      // M2 未合入时的明确失败码：不是“永远 AGENT-UNAVAILABLE”，只有该停点缺依赖
      return failStep(
        record,
        step,
        traceId,
        {
          code: 'ASTER-AGENT-UNAVAILABLE',
          message: '提案生成器未接线（M2 fs.propose_patch）',
          recoverAction: 'retry_step',
        },
        at,
      );
    }

    let baseline = '';
    let baselineSha256: string | null = null;
    const read = await readTextFile({ root: workspace.root, relativePath: step.target });
    if (read.ok) {
      const opened = read.value;
      if (opened.truncated) {
        return failStep(
          record,
          step,
          traceId,
          {
            code: 'ASTER-FS-TOO-LARGE',
            message: '基线文件超过可编辑上限',
            recoverAction: 'open_in_editor',
          },
          at,
        );
      }
      baseline = opened.content;
      baselineSha256 = opened.sha256;
    } else if (read.error.code !== 'ASTER-FS-NOT-FOUND') {
      return failStep(
        record,
        step,
        traceId,
        {
          code: read.error.code,
          message: read.error.message,
          recoverAction: 'fix_workspace',
        },
        at,
      );
    }

    // 模型文本的唯一校验出口：首轮出现非代码前缀时明确失败并只重试一次，
    // 不做“猜着剥前缀”；两次都不合格则落 failed，绝不把原文当整文件写盘。
    let content = '';
    let shape: PatchShape | null = null;
    let thrown: unknown = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        content = (
          await options.proposePatch({
            taskId: record.view.taskId,
            stepId: step.stepId,
            target: step.target,
            baseline,
            baselineSha256,
          })
        ).content;
        shape = validatePatchContent(content, baseline);
      } catch (error) {
        thrown = error;
        shape = null;
        break;
      }
      if (shape === null) break;
      // 仅“非代码前缀”允许重试一次；围栏/硬阈值问题重试也不会改变结果
      if (shape.ok || shape.reason !== 'prose_prefix' || attempt === 2) break;
    }
    if (shape === null) {
      // 保留执行体抛出的契约错误码：例如 K3 密钥未接线时为 ASTER-SECRET-UNAVAILABLE，
      // 不能把真实失败原因统一吞成 ASTER-AGENT-UNAVAILABLE。
      const code = (thrown as { code?: unknown }).code;
      return failStep(
        record,
        step,
        traceId,
        {
          code: typeof code === 'string' ? code : 'ASTER-AGENT-UNAVAILABLE',
          message: thrown instanceof Error ? thrown.message : '提案生成失败',
          recoverAction: 'retry_step',
        },
        at,
      );
    }
    if (!shape.ok) {
      return failStep(
        record,
        step,
        traceId,
        {
          // 复用已登记的模型输出错误码，具体形状原因放在消息里便于诊断
          code: 'ASTER-MODEL-TOOL-ARGS-INVALID',
          message: `提案内容未通过出口校验（${shape.reason}）`,
          recoverAction: 'retry_step',
        },
        at,
      );
    }
    content = shape.content;
    if (content === baseline) {
      // spec/12 T10：空变更不得进入 reviewing_diff
      return failStep(
        record,
        step,
        traceId,
        {
          code: 'ASTER-TASK-STATE-INVALID',
          message: '提案未产生任何变更',
          recoverAction: 'fix_plan',
        },
        at,
      );
    }

    const checkpointStore = new CheckpointStore({
      workspaceRoot: workspace.root.realRootPath,
      checkpointRoot: options.checkpointRoot,
      now,
    });
    let checkpointId: string;
    try {
      const manifest = await checkpointStore.create({
        taskId: record.view.taskId,
        trigger: 'propose_patch',
        message: `step:${step.stepId}`,
        paths: [step.target],
      });
      checkpointId = manifest.checkpointId;
    } catch (error) {
      const appError = mapRuntimeError(error, traceId, 'aster.v1.agent.runStep');
      const code = (appError as { code?: string }).code;
      return failStep(
        record,
        step,
        traceId,
        {
          code: typeof code === 'string' ? code : 'ASTER-INTERNAL',
          message: '无法为提案创建基线 checkpoint',
          recoverAction: 'fix_workspace',
        },
        at,
      );
    }

    const diff = buildProposal({
      diffId: `diff_${createId()}`,
      taskId: record.view.taskId,
      checkpointId,
      target: step.target,
      baseline,
      baselineSha256,
      content,
      at,
    });
    const view: TaskView = {
      ...record.view,
      updatedAt: at,
      runtimeStatus: 'reviewing_diff',
      diff,
      plan:
        record.view.plan === null
          ? null
          : {
              ...record.view.plan,
              steps: record.view.plan.steps.map((candidate) =>
                candidate.stepId === step.stepId ? { ...candidate, status: 'running' } : candidate,
              ),
            },
    };
    await persist({ ...record, view });
    emit(DIFF_PROPOSED, record, traceId, {
      // 投影到 11 类里的 tool.result，因此携带工具名与结果状态
      toolName: 'fs.propose_patch',
      status: 'success',
      diffId: diff.diffId,
      checkpointId,
      files: diff.files.map((file) => ({
        path: file.path,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
      })),
    });
    return { kind: 'diff', diff };
  }

  return {
    async send(input, signal) {
      signal.throwIfAborted();
      let sessions;
      try {
        sessions = await options.store.readSessions();
      } catch {
        throw createAppError('ASTER-INTERNAL', input.traceId, {
          channel: 'aster.v1.agent.send',
          reason: 'session_store_unreadable',
        });
      }
      const session = sessions.find((record) => record.id === input.sessionId);
      if (session === undefined) {
        // B3 契约债的清偿点：会话不存在必须可区分，不再统一 AGENT-UNAVAILABLE
        throw createAppError('ASTER-SESSION-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.agent.send',
          sessionId: input.sessionId,
        });
      }
      const record = await readRecord(session.taskId, input.traceId, 'aster.v1.agent.send');
      const at = now();
      const turnId = `turn_${createId()}`;
      const view: TaskView = {
        ...record.view,
        updatedAt: at,
        runtimeStatus: 'planning',
        messages: [
          ...record.view.messages,
          { id: `msg_${createId()}`, role: 'user', text: input.content, at },
        ],
      };
      await persist({ sessionId: record.sessionId, turnId, view });
      return { turnId };
    },

    async cancel(input, signal) {
      signal.throwIfAborted();
      let sessions;
      try {
        sessions = await options.store.readSessions();
      } catch {
        throw createAppError('ASTER-INTERNAL', input.traceId, {
          channel: 'aster.v1.agent.cancel',
          reason: 'session_store_unreadable',
        });
      }
      const session = sessions.find((record) => record.id === input.sessionId);
      if (session === undefined) {
        throw createAppError('ASTER-SESSION-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.agent.cancel',
          sessionId: input.sessionId,
        });
      }
      const record = await readRecord(session.taskId, input.traceId, 'aster.v1.agent.cancel');
      if (record.turnId !== input.turnId || record.view.runtimeStatus === 'cancelled') {
        return { cancelled: false };
      }

      // 1) 先释放审批 waiter：避免取消后还挂到 300s，并阻止迟到结果写状态
      options.approvals?.cancelTask?.(input.sessionId, input.turnId);
      // 2) 真正终止在飞流并取回已收文本；失败也只影响取证，不应阻塞用户取消
      let partial: {
        readonly cancelled: boolean;
        readonly text: string;
        readonly forced?: boolean;
      } | null = null;
      if (options.cancelStream !== undefined) {
        try {
          partial = await options.cancelStream({
            sessionId: input.sessionId,
            turnId: input.turnId,
          });
        } catch {
          partial = null;
        }
      }

      const at = now();
      const messages =
        partial !== null && partial.text.length > 0
          ? [
              ...record.view.messages,
              {
                id: `msg_${createId()}`,
                role: 'assistant' as const,
                text: partial.text,
                at,
                streaming: false,
                // 半截内容必须显式标记，重启/回放时不得被当成完整回答
                truncated: true,
              },
            ]
          : record.view.messages;
      const plan =
        record.view.plan === null
          ? null
          : {
              ...record.view.plan,
              steps: record.view.plan.steps.map((step) =>
                step.status === 'running' ? { ...step, status: 'skipped' as const } : step,
              ),
            };
      await persist({
        ...record,
        view: {
          ...record.view,
          updatedAt: at,
          runtimeStatus: 'cancelled',
          cancelledAt: at,
          messages,
          plan,
          // 未完成的工具调用不得继续挂起：清空待审批，运行中活动标记未执行
          pendingApproval: null,
          activities: record.view.activities.map((activity) =>
            activity.status === 'running'
              ? { ...activity, status: 'not_executed' as const }
              : activity,
          ),
        },
      });
      emit(TURN_ENDED, record, input.traceId, {
        finishReason: 'cancelled',
        ...(partial?.forced === true ? { forced: true } : {}),
      });
      return { cancelled: true };
    },

    /**
     * 非用户取消的断流落库：保留半截消息并标 truncated，运行态落 failed。
     * `receivedDeltas=0` 时不落空消息；用户已取消的回合不改写（取消优先）。
     */
    async recordStreamFailure(input) {
      let sessions;
      try {
        sessions = await options.store.readSessions();
      } catch {
        return;
      }
      const session = sessions.find((record) => record.id === input.sessionId);
      if (session === undefined) return;
      let record: TaskRecord | null;
      try {
        record = await options.store.readTask(session.taskId);
      } catch {
        return;
      }
      if (record === null || record.turnId !== input.turnId) return;

      // 取消路径已落 cancelled + truncated；释放残留 waiter 后直接返回
      options.approvals?.cancelTask?.(input.sessionId, input.turnId);
      if (record.view.runtimeStatus === 'cancelled' || record.view.runtimeStatus === 'failed') {
        return;
      }

      const at = now();
      const hasPartial = input.receivedDeltas > 0 && input.text.length > 0;
      const messages = hasPartial
        ? [
            ...record.view.messages,
            {
              id: `msg_${createId()}`,
              role: 'assistant' as const,
              text: input.text,
              at,
              streaming: false,
              // 断流与取消都标 truncated，但终态不同：failed vs cancelled
              truncated: true,
            },
          ]
        : record.view.messages;
      const plan =
        record.view.plan === null
          ? null
          : {
              ...record.view.plan,
              steps: record.view.plan.steps.map((step) =>
                step.status === 'running' ? { ...step, status: 'failed' as const } : step,
              ),
            };
      await persist({
        ...record,
        view: {
          ...record.view,
          updatedAt: at,
          runtimeStatus: 'failed',
          // 错误码一并记录，重启后仍可诊断断流原因
          lastErrorCode: input.code,
          messages,
          plan,
          pendingApproval: null,
          activities: record.view.activities.map((activity) =>
            activity.status === 'running' ? { ...activity, status: 'failed' as const } : activity,
          ),
        },
      });
    },

    async runStep(input, signal) {
      signal.throwIfAborted();
      const record = await readRecord(input.taskId, input.traceId, 'aster.v1.agent.runStep');
      const view = record.view;
      if (view.runtimeStatus !== 'executing') {
        throw createAppError('ASTER-TASK-STATE-INVALID', input.traceId, {
          channel: 'aster.v1.agent.runStep',
          reason: 'runtime_status',
          status: view.runtimeStatus,
        });
      }
      if (view.plan === null) {
        throw createAppError('ASTER-TASK-STATE-INVALID', input.traceId, {
          channel: 'aster.v1.agent.runStep',
          reason: 'plan_missing',
        });
      }
      const step = view.plan.steps.find((candidate) => candidate.stepId === input.stepId);
      if (step === undefined) {
        throw createAppError('ASTER-PLAN-STEP-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.agent.runStep',
          stepId: input.stepId,
        });
      }
      if (step.status === 'done') {
        throw createAppError('ASTER-TASK-STATE-INVALID', input.traceId, {
          channel: 'aster.v1.agent.runStep',
          reason: 'step_already_done',
        });
      }
      const at = now();
      emit(STEP_STARTED, record, input.traceId, { stepId: step.stepId, title: step.title });

      if (step.gate === 'approval') {
        return requestApproval(record, step, input.traceId, at);
      }
      if (step.gate === 'diff') {
        return proposeDiff(record, step, input.traceId, at);
      }
      // 非 gate 步骤当前没有任何执行器，也就没有 artifact/命令回执；
      // 判据只写在这里：无证据不得 completed，必须落 failed 并终止回合。
      return failStep(
        record,
        step,
        input.traceId,
        {
          code: 'ASTER-NOT-EXECUTED',
          message: '步骤没有任何可核验的产物（artifact/diff/回执）',
          recoverAction: 'retry_step',
        },
        at,
        true,
      );
    },

    async applyDiff(input, signal) {
      signal.throwIfAborted();
      const record = await readRecord(input.taskId, input.traceId, 'aster.v1.agent.applyDiff');
      const diff = record.view.diff;
      if (diff === null || diff.diffId !== input.diffId) {
        throw createAppError('ASTER-IPC-INVALID-ARGS', input.traceId, {
          channel: 'aster.v1.agent.applyDiff',
          reason: 'diff_not_found',
        });
      }
      if (diff.checkpointId !== input.checkpointId) {
        throw createAppError('ASTER-CKPT-CONFLICT', input.traceId, {
          channel: 'aster.v1.agent.applyDiff',
          reason: 'checkpoint_mismatch',
        });
      }
      const workspace = requireWorkspace(input.traceId, 'aster.v1.agent.applyDiff');
      const checkpointStore = new CheckpointStore({
        workspaceRoot: workspace.root.realRootPath,
        checkpointRoot: options.checkpointRoot,
        now,
      });
      let manifest;
      try {
        manifest = await checkpointStore.get(input.checkpointId);
      } catch (error) {
        throw mapRuntimeError(error, input.traceId, 'aster.v1.agent.applyDiff');
      }
      if (manifest === null || manifest.taskId !== input.taskId) {
        throw createAppError('ASTER-CKPT-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.agent.applyDiff',
          checkpointId: input.checkpointId,
        });
      }

      // INV-04：逐文件比对当前磁盘与 checkpoint 基线，任何外部修改都必须拒绝
      const expectations: {
        readonly file: DiffProposal['files'][number];
        readonly baselineSha256: string | null;
        readonly absolutePath: string;
        readonly baselineContent: string;
      }[] = [];
      for (const file of diff.files) {
        const baseline = manifest.files.find((item) => item.path === file.path);
        if (baseline === undefined) {
          throw createAppError('ASTER-CKPT-CONFLICT', input.traceId, {
            channel: 'aster.v1.agent.applyDiff',
            reason: 'checkpoint_missing_path',
          });
        }
        const absolutePath = join(workspace.root.realRootPath, file.path);
        const disk = await hashFileOrNull(absolutePath);
        if (disk !== baseline.sha256) {
          throw createAppError('ASTER-FS-CHANGED', input.traceId, {
            channel: 'aster.v1.agent.applyDiff',
            path: file.path,
          });
        }
        let baselineContent = '';
        if (baseline.sha256 !== null) {
          const opened = await readTextFile({ root: workspace.root, relativePath: file.path });
          baselineContent = assertFsOk(opened, input.traceId, 'aster.v1.agent.applyDiff').content;
        }
        expectations.push({ file, baselineSha256: baseline.sha256, absolutePath, baselineContent });
      }

      try {
        for (const item of expectations) {
          if (item.file.status === 'deleted') {
            await removeIfExists(item.absolutePath);
            continue;
          }
          const content = applyHunks(item.baselineContent, item.file.hunks);
          const saved = await saveTextFile({
            root: workspace.root,
            relativePath: item.file.path,
            content,
            ...(item.baselineSha256 === null
              ? { overwrite: true }
              : { expectedSha256: item.baselineSha256 }),
          });
          assertFsOk(saved, input.traceId, 'aster.v1.agent.applyDiff');
        }
      } catch (error) {
        // 全有或全无：任一文件失败即回滚到提案基线
        await checkpointStore.restore(input.checkpointId).catch(() => undefined);
        throw mapRuntimeError(error, input.traceId, 'aster.v1.agent.applyDiff');
      }

      const at = now();
      const firstPath = diff.files[0]?.path ?? '';
      const appliedSteps =
        record.view.plan === null
          ? []
          : record.view.plan.steps.map((step) =>
              step.gate === 'diff' && step.target === firstPath && step.status !== 'done'
                ? { ...step, status: 'done' as const }
                : step,
            );
      const view: TaskView = {
        ...record.view,
        updatedAt: at,
        runtimeStatus: 'executing',
        diffAppliedAt: at,
        diffRevertedAt: null,
        plan: record.view.plan === null ? null : { ...record.view.plan, steps: appliedSteps },
      };
      const completed = allStepsDone(view);
      const next: TaskView = completed ? { ...view, runtimeStatus: 'completed' } : view;
      await persist({ ...record, view: next });
      emit(DIFF_APPLIED, record, input.traceId, {
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
        files: diff.files.map((file) => file.path),
      });
      if (completed) {
        emit(TASK_COMPLETED, record, input.traceId, {
          taskId: view.taskId,
          summary: view.summary ?? '',
        });
        emit(TURN_ENDED, record, input.traceId, { finishReason: 'stop' });
      }
      return { ok: true };
    },

    async revertDiff(input, signal) {
      signal.throwIfAborted();
      const record = await readRecord(input.taskId, input.traceId, 'aster.v1.agent.revertDiff');
      const diff = record.view.diff;
      if (diff === null || diff.diffId !== input.diffId) {
        throw createAppError('ASTER-IPC-INVALID-ARGS', input.traceId, {
          channel: 'aster.v1.agent.revertDiff',
          reason: 'diff_not_found',
        });
      }
      if (diff.checkpointId !== input.checkpointId) {
        throw createAppError('ASTER-CKPT-CONFLICT', input.traceId, {
          channel: 'aster.v1.agent.revertDiff',
          reason: 'checkpoint_mismatch',
        });
      }
      const workspace = requireWorkspace(input.traceId, 'aster.v1.agent.revertDiff');
      const checkpointStore = new CheckpointStore({
        workspaceRoot: workspace.root.realRootPath,
        checkpointRoot: options.checkpointRoot,
        now,
      });
      try {
        await checkpointStore.restore(input.checkpointId);
      } catch (error) {
        throw mapRuntimeError(error, input.traceId, 'aster.v1.agent.revertDiff');
      }

      const at = now();
      const firstPath = diff.files[0]?.path ?? '';
      const view: TaskView = {
        ...record.view,
        updatedAt: at,
        runtimeStatus: 'executing',
        diffAppliedAt: null,
        diffRevertedAt: at,
        plan:
          record.view.plan === null
            ? null
            : {
                ...record.view.plan,
                steps: record.view.plan.steps.map((step) =>
                  step.gate === 'diff' && step.target === firstPath
                    ? { ...step, status: 'pending' }
                    : step,
                ),
              },
      };
      await persist({ ...record, view });
      // 回滚可能发生在回合已收尾之后；此时再发射会破坏“turn.done 唯一收尾”，故仅在回合仍活跃时推送
      if (record.view.runtimeStatus !== 'completed' && record.view.runtimeStatus !== 'cancelled') {
        emit(CHECKPOINT_RESTORED, record, input.traceId, {
          checkpointId: input.checkpointId,
          files: diff.files.map((file) => file.path),
        });
      }
      return { ok: true };
    },
  };
}
