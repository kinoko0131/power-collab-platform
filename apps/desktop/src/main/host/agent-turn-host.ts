/**
 * Agent 回合端口（K1 真实实现）。
 *
 * 依赖边界（如实标注，不把“接口已就绪”当完成）：
 * - `send` 由计划端口（缺省确定性计划器）产出计划并落库，`runStep` 消费同一份计划；
 *   无计划的历史数据在首次 runStep 时就地补齐（spec/54 §6.1）。
 * - `runStep` 只剩 diff 一个可执行停点（审批统一到 ToolBus 令牌）；非 gate 步骤
 *   无 artifact/回执即失败，并按 §6.2 发射运行时事件，再由事件中心投影到既有
 *   11 类 M→R 事件（映射见 AgentEventHub.publishRuntime）。
 * - diff 提案内容由 `proposePatch` 端口提供；装配根默认接线 model-gateway（缺 K3 密钥时
 *   返回 ASTER-SECRET-UNAVAILABLE），集成方可用 M2 的 `fs.propose_patch` 覆盖。
 * - applyDiff 经 `writePatch` 端口落盘（生产实现是 ToolBus 的 fs.write_file：
 *   checkpoint 校验 + 一次性审批令牌 + 临时文件原子替换）；revertDiff 由 checkpoint
 *   快照恢复并校验字节一致。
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
  type TaskView,
} from '@aster/contracts';
import {
  AgentRuntimeError,
  CheckpointStore,
  hashFileOrNull,
  removeIfExists,
  validatePlan,
  type PreviewToolPort,
  type TaskPlan,
} from '@aster/agent-runtime';
import { readTextFile, type WorkspaceRoot } from '@aster/workspace-fs';
import type { AgentEventHub } from '../agent/event-hub.js';
import { assertFsOk } from './fs-errors.js';
import type { AgentStateStore, TaskRecord } from './agent-state-store.js';
import {
  createInstructionPlan,
  type PlanProposalInput,
  type PlanProposalPort,
} from './plan-proposal.js';
import type { ModelDiffProposal, ModelDiffRegistry } from './model-diff-registry.js';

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
 * 会话级根的解析结果（P8）。
 * - unattributed：会话没有 projectId（历史数据），允许沿用活动根回落；
 * - resolved：已解析到会话归属的项目根；
 * - unresolvable：会话有 projectId 但根无法还原（路径已删/移动/未持久化）。
 *   该分支必须 fail-closed，绝不允许“偷偷”回落到活动根写错目录。
 *
 * 作者：Sam（@sam）
 */
export type SessionWorkspaceResolution =
  | { readonly kind: 'unattributed' }
  | { readonly kind: 'resolved'; readonly workspace: TurnWorkspace }
  | { readonly kind: 'unresolvable'; readonly projectId: string };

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
  /** 会话与指令：主进程据此组装上下文（缺省时退回仅目标文件的最小提示） */
  readonly sessionId?: string;
  readonly instruction?: string;
}

/** 回合级技能使用摘要：只含可展示元数据，不含 SKILL.md 正文 */
export interface SkillUsageSummary {
  readonly injected: readonly {
    readonly packageId: string;
    readonly version: string;
    readonly name: string;
  }[];
  readonly failures: readonly {
    readonly packageId: string;
    readonly code: string;
    readonly reason: string;
  }[];
}

export interface ProposePatchResult {
  readonly content: string;
  /** 本次上下文组装实际使用/失败的 skill；无选择时为缺省 */
  readonly skillUsage?: SkillUsageSummary;
}

export interface ProposePatchPort {
  (input: ProposePatchInput): Promise<ProposePatchResult>;
}

/** apply 的落盘端口：由 agent-tools 的 ToolBus 实现（审批 + checkpoint + 原子替换） */
export interface WritePatchInput {
  readonly workspace: TurnWorkspace;
  /** checkpoint 存储目录：与回合内提案使用同一份快照，保证回滚可寻址 */
  readonly checkpointRoot: string;
  readonly taskId: string;
  readonly sessionId: string;
  readonly traceId: string;
  readonly plan: NonNullable<TaskView['plan']>;
  readonly stepId: string;
  readonly path: string;
  readonly content: string;
  readonly baselineSha256: string | null;
  readonly checkpointId: string;
  readonly signal: AbortSignal;
}

export interface AgentTurnHostOptions {
  readonly store: AgentStateStore;
  readonly events?: AgentEventHub;
  /** 当前工作区（diff/apply/revert 需要真实路径）；未打开时为 null */
  readonly workspace?: () => TurnWorkspace | null;
  /**
   * 会话级根解析：有 projectId 时必须走归属恢复，不得回落活动根。
   * 缺省按 unattributed 处理（测试/嵌入式场景）。
   */
  readonly workspaceForSession?: (sessionId: string) => Promise<SessionWorkspaceResolution>;
  /** checkpoint 存储目录（应用状态目录，不放进工作区） */
  readonly checkpointRoot: string;
  /** M2 提案生产者；未接线时 diff 停点返回 ASTER-AGENT-UNAVAILABLE */
  readonly proposePatch?: ProposePatchPort;
  /** 计划生产者；缺省使用确定性计划器（spec/54 §6.1） */
  readonly planProposal?: PlanProposalPort;
  /**
   * 模型循环提案登记表（spec/57 §2）：有任务记录的 diff 走原路径，
   * 模型循环内提出的补丁没有任务记录，applyDiff/revertDiff 按 diffId 回退查找。
   */
  readonly modelDiffs?: ModelDiffRegistry;
  /** 整文件写入端口（由 agent-tools 的 ToolBus 实现）；缺省视为未接线 */
  readonly writePatch?: (input: WritePatchInput) => Promise<void>;
  /**
   * 内置预览端口：runStep 的“打开/检查页面”步骤需要真实导航，
   * 缺省时该步骤明确失败（ASTER-AGENT-UNAVAILABLE），不留永远 NOT-EXECUTED 的步骤。
   */
  readonly preview?: PreviewToolPort;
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
const PLAN_READY: AgentEventName = 'plan.ready';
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

/** unified diff 的上下文行数（与 git 默认一致） */
const HUNK_CONTEXT_LINES = 3;
/** 中间段 LCS 的规模上限：超过即降级为整段替换，避免大文件占用 O(n×m) 内存 */
const LCS_CELL_LIMIT = 4_000_000;

type LineOp = {
  readonly kind: 'context' | 'add' | 'del';
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
};

/** LCS 长度表：只服务最小行差异，行数乘积受 LCS_CELL_LIMIT 约束 */
function lcsTable(oldMid: readonly string[], newMid: readonly string[]): Uint32Array {
  const width = newMid.length + 1;
  const table = new Uint32Array((oldMid.length + 1) * width);
  for (let i = oldMid.length - 1; i >= 0; i -= 1) {
    for (let j = newMid.length - 1; j >= 0; j -= 1) {
      const down = table[(i + 1) * width + j] ?? 0;
      const right = table[i * width + j + 1] ?? 0;
      table[i * width + j] =
        oldMid[i] === newMid[j] ? (table[(i + 1) * width + j + 1] ?? 0) + 1 : Math.max(down, right);
    }
  }
  return table;
}

/**
 * 行级最小差异：先裁公共前后缀，再对中间段做 LCS。
 * 只改一行时输出 1 删 1 加，不再整文件全删全加。
 */
function minimalLineOps(baseline: readonly string[], content: readonly string[]): LineOp[] {
  let prefix = 0;
  while (
    prefix < baseline.length &&
    prefix < content.length &&
    baseline[prefix] === content[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < baseline.length - prefix &&
    suffix < content.length - prefix &&
    baseline[baseline.length - 1 - suffix] === content[content.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const ops: LineOp[] = [];
  for (let index = 0; index < prefix; index += 1) {
    ops.push({ kind: 'context', oldLine: index, newLine: index, text: baseline[index] ?? '' });
  }
  const oldMid = baseline.slice(prefix, baseline.length - suffix);
  const newMid = content.slice(prefix, content.length - suffix);
  const table = oldMid.length * newMid.length <= LCS_CELL_LIMIT ? lcsTable(oldMid, newMid) : null;
  if (table === null) {
    oldMid.forEach((text, index) =>
      ops.push({ kind: 'del', oldLine: prefix + index, newLine: null, text }),
    );
    newMid.forEach((text, index) =>
      ops.push({ kind: 'add', oldLine: null, newLine: prefix + index, text }),
    );
  } else {
    const width = newMid.length + 1;
    let i = 0;
    let j = 0;
    while (i < oldMid.length || j < newMid.length) {
      if (i < oldMid.length && j < newMid.length && oldMid[i] === newMid[j]) {
        ops.push({
          kind: 'context',
          oldLine: prefix + i,
          newLine: prefix + j,
          text: oldMid[i] ?? '',
        });
        i += 1;
        j += 1;
        continue;
      }
      // 平分时优先删除，保持 "- 在 + 前" 的常规 unified 顺序
      const down = table[(i + 1) * width + j] ?? 0;
      const right = table[i * width + j + 1] ?? 0;
      if (j >= newMid.length || (i < oldMid.length && down >= right)) {
        ops.push({ kind: 'del', oldLine: prefix + i, newLine: null, text: oldMid[i] ?? '' });
        i += 1;
      } else {
        ops.push({ kind: 'add', oldLine: null, newLine: prefix + j, text: newMid[j] ?? '' });
        j += 1;
      }
    }
  }
  for (let index = 0; index < suffix; index += 1) {
    const oldIndex = baseline.length - suffix + index;
    const newIndex = content.length - suffix + index;
    ops.push({
      kind: 'context',
      oldLine: oldIndex,
      newLine: newIndex,
      text: baseline[oldIndex] ?? '',
    });
  }
  return ops;
}

/** 把行操作按 3 行上下文切成标准 unified hunk（改动块间距 ≤6 行时合并） */
function hunksOf(ops: readonly LineOp[], diffId: string): DiffProposal['files'][number]['hunks'] {
  const changed = ops.flatMap((op, index) => (op.kind === 'context' ? [] : [index]));
  if (changed.length === 0) return [];
  const ranges: { start: number; end: number }[] = [];
  for (const index of changed) {
    const last = ranges.at(-1);
    if (last !== undefined && index - last.end - 1 <= HUNK_CONTEXT_LINES * 2) {
      last.end = index;
    } else {
      ranges.push({ start: index, end: index });
    }
  }
  return ranges.map((range, hunkIndex) => {
    const from = Math.max(0, range.start - HUNK_CONTEXT_LINES);
    const to = Math.min(ops.length - 1, range.end + HUNK_CONTEXT_LINES);
    const lines = ops.slice(from, to + 1);
    let oldCount = 0;
    let newCount = 0;
    for (const line of lines) {
      if (line.kind !== 'add') oldCount += 1;
      if (line.kind !== 'del') newCount += 1;
    }
    const oldBefore = ops.slice(0, from).filter((line) => line.kind !== 'add').length;
    const newBefore = ops.slice(0, from).filter((line) => line.kind !== 'del').length;
    return {
      hunkId: `hunk_${diffId}_${hunkIndex + 1}`,
      // 计数为 0 时标准写法是 "起点=已消费行数"，不能加 1
      header: `@@ -${oldCount === 0 ? oldBefore : oldBefore + 1},${oldCount} +${
        newCount === 0 ? newBefore : newBefore + 1
      },${newCount} @@`,
      lines: [...lines],
      decision: 'pending' as const,
    };
  });
}

/** 由基线/新内容构造一份真实的最小 hunk diff（before/after 仍保留全文） */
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
  const ops = minimalLineOps(oldLines, newLines);
  const additions = ops.filter((line) => line.kind === 'add').length;
  const deletions = ops.filter((line) => line.kind === 'del').length;
  return {
    diffId: input.diffId,
    taskId: input.taskId,
    checkpointId: input.checkpointId,
    createdAt: input.at,
    files: [
      {
        path: input.target,
        status: input.baselineSha256 === null ? 'added' : 'modified',
        additions,
        deletions,
        binary: false,
        hunks: hunksOf(ops, input.diffId),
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

  /**
   * 无任务记录信封：模型循环提案的 apply/revert 不属于任何 TaskRecord，
   * 但仍要走既有的 tool.result 推送通道（渲染层按 toolName 决定是否重绘卡片）。
   */
  function emitEnvelope(
    sessionId: string,
    turnId: string,
    traceId: string,
    payload: Record<string, unknown>,
  ): void {
    options.events?.publish({ type: 'tool.result', sessionId, turnId, traceId, payload });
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

  /**
   * 工作区写前门禁：会话根优先；未打开 / 只读 / 未信任都必须 fail-closed。
   * 回落活动根只允许发生在“会话无 projectId”的历史数据；有归属但不可还原必须报错。
   */
  async function workspaceForSession(sessionId: string): Promise<SessionWorkspaceResolution> {
    return (
      (await options.workspaceForSession?.(sessionId)) ?? { kind: 'unattributed' as const }
    );
  }

  async function requireWorkspace(
    sessionId: string,
    traceId: string,
    channel: string,
  ): Promise<TurnWorkspace> {
    const resolution = await workspaceForSession(sessionId);
    if (resolution.kind === 'unresolvable') {
      // 有归属但根不可还原：拒绝写入，不回落活动根（否则会把会话写到错误目录）
      throw createAppError('ASTER-AGENT-UNAVAILABLE', traceId, {
        channel,
        reason: 'project_workspace_unrestorable',
        projectId: resolution.projectId,
      });
    }
    const current =
      resolution.kind === 'resolved'
        ? resolution.workspace
        : (options.workspace?.() ?? null);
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

  /**
   * 模型循环提案的落盘（spec/57 §2）：用户在循环外点击「应用」才走到这里。
   * 与任务记录路径共用同一套基线校验与 ToolBus 原子写，差别只在记录来源。
   */
  async function applyModelProposal(
    pending: ModelDiffProposal,
    input: AgentDiffInput,
    signal: AbortSignal,
  ): Promise<{ readonly ok: true }> {
    if (pending.checkpointId !== input.checkpointId) {
      throw createAppError('ASTER-CKPT-CONFLICT', input.traceId, {
        channel: 'aster.v1.agent.applyDiff',
        reason: 'checkpoint_mismatch',
      });
    }
    const workspace = await requireWorkspace(
      pending.sessionId,
      input.traceId,
      'aster.v1.agent.applyDiff',
    );
    const checkpointStore = new CheckpointStore({
      workspaceRoot: workspace.root.realRootPath,
      checkpointRoot: options.checkpointRoot,
      now,
    });
    let manifest;
    try {
      manifest = await checkpointStore.get(pending.checkpointId);
    } catch (error) {
      throw mapRuntimeError(error, input.traceId, 'aster.v1.agent.applyDiff');
    }
    if (manifest === null || manifest.taskId !== pending.checkpointTaskId) {
      throw createAppError('ASTER-CKPT-NOT-FOUND', input.traceId, {
        channel: 'aster.v1.agent.applyDiff',
        checkpointId: pending.checkpointId,
      });
    }
    const baseline = manifest.files.find((item) => item.path === pending.path);
    if (baseline === undefined) {
      throw createAppError('ASTER-CKPT-CONFLICT', input.traceId, {
        channel: 'aster.v1.agent.applyDiff',
        reason: 'checkpoint_missing_path',
      });
    }
    // INV-04：磁盘必须仍是提案时的基线，外部修改一律拒绝
    const absolutePath = join(workspace.root.realRootPath, pending.path);
    const disk = await hashFileOrNull(absolutePath);
    if (disk !== pending.baselineSha256) {
      throw createAppError('ASTER-FS-CHANGED', input.traceId, {
        channel: 'aster.v1.agent.applyDiff',
        path: pending.path,
      });
    }
    const writePatch = options.writePatch;
    if (writePatch === undefined) {
      throw createAppError('ASTER-AGENT-UNAVAILABLE', input.traceId, {
        channel: 'aster.v1.agent.applyDiff',
        reason: 'write_patch_unwired',
      });
    }
    try {
      await writePatch({
        workspace,
        checkpointRoot: options.checkpointRoot,
        // checkpoint 清单与校验都按回合级 taskId 记录
        taskId: pending.checkpointTaskId,
        sessionId: pending.sessionId,
        traceId: input.traceId,
        plan: pending.plan,
        stepId: pending.stepId,
        path: pending.path,
        content: pending.afterContent,
        baselineSha256: pending.baselineSha256,
        checkpointId: pending.checkpointId,
        signal,
      });
    } catch (error) {
      await checkpointStore.restore(pending.checkpointId).catch(() => undefined);
      throw mapRuntimeError(error, input.traceId, 'aster.v1.agent.applyDiff');
    }
    options.modelDiffs?.markApplied(pending.diffId);
    emitEnvelope(pending.sessionId, pending.turnId, input.traceId, {
      toolName: 'fs.write_file',
      status: 'success',
      diffId: pending.diffId,
      checkpointId: pending.checkpointId,
      files: [pending.path],
      stats: { additions: pending.additions, deletions: pending.deletions },
      unified: pending.unified,
    });
    return { ok: true };
  }

  /** 模型循环提案的回滚：恢复提案基线 checkpoint，字节级还原 */
  async function revertModelProposal(
    pending: ModelDiffProposal,
    input: AgentDiffInput,
    signal: AbortSignal,
  ): Promise<{ readonly ok: true }> {
    signal.throwIfAborted();
    if (pending.checkpointId !== input.checkpointId) {
      throw createAppError('ASTER-CKPT-CONFLICT', input.traceId, {
        channel: 'aster.v1.agent.revertDiff',
        reason: 'checkpoint_mismatch',
      });
    }
    const workspace = await requireWorkspace(
      pending.sessionId,
      input.traceId,
      'aster.v1.agent.revertDiff',
    );
    const checkpointStore = new CheckpointStore({
      workspaceRoot: workspace.root.realRootPath,
      checkpointRoot: options.checkpointRoot,
      now,
    });
    try {
      await checkpointStore.restore(pending.checkpointId);
    } catch (error) {
      throw mapRuntimeError(error, input.traceId, 'aster.v1.agent.revertDiff');
    }
    options.modelDiffs?.markReverted(pending.diffId);
    emitEnvelope(pending.sessionId, pending.turnId, input.traceId, {
      checkpointId: pending.checkpointId,
      files: [pending.path],
    });
    return { ok: true };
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
    extraActivities: readonly TaskView['activities'][number][] = [],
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
        ...extraActivities,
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

  /** 计划里的页面地址：只有显式 http(s) 才走浏览器分支，其余保持文件/文本语义 */
  function isHttpTarget(target: string): boolean {
    if (!target.startsWith('http://') && !target.startsWith('https://')) return false;
    try {
      new URL(target);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * “打开/检查页面”步骤的真实执行点：由宿主预览端口直执 browser.navigate。
   * 导航回执进入活动流，既满足 hasVisibleOutput 的 tool.success 判据，
   * 也把真实落点地址留给用户/后续回合核对。
   */
  async function runPageStep(
    record: TaskRecord,
    step: PlanStep,
    traceId: string,
    at: number,
  ): Promise<StepOutcome> {
    if (options.preview === undefined) {
      return failStep(
        record,
        step,
        traceId,
        {
          code: 'ASTER-AGENT-UNAVAILABLE',
          message: '预览端口未接线（preview.navigate）',
          recoverAction: 'retry_step',
        },
        at,
      );
    }
    let url: string;
    try {
      const navigated = await options.preview.navigate({
        traceId,
        sessionId: record.sessionId,
        url: step.target,
      });
      url = navigated.url;
    } catch (error) {
      const appError = error as { code?: unknown; message?: unknown };
      return failStep(
        record,
        step,
        traceId,
        {
          code: typeof appError.code === 'string' ? appError.code : 'ASTER-INTERNAL',
          message:
            typeof appError.message === 'string' ? appError.message : '预览导航失败',
          recoverAction: 'retry_step',
        },
        at,
      );
    }
    return completeStep(record, step, traceId, at, [
      {
        id: `act_${createId()}`,
        kind: 'tool',
        text: `browser.navigate · ${url}`,
        at,
        status: 'success',
      },
    ]);
  }

  /** 把技能使用摘要渲染为活动流条目；成功与失败都可见，失败带错误码 */
  function skillActivityLines(
    usage: SkillUsageSummary | undefined,
    at: number,
  ): TaskView['activities'] {
    if (usage === undefined) return [];
    const lines: TaskView['activities'] = [];
    if (usage.injected.length > 0) {
      lines.push({
        id: `act_${createId()}`,
        kind: 'note',
        text: `已使用：${usage.injected.map((item) => `${item.name}@${item.version}`).join('、')}`,
        at,
        status: 'note',
      });
    }
    for (const failure of usage.failures) {
      lines.push({
        id: `act_${createId()}`,
        kind: 'note',
        text: `技能未注入：${failure.packageId}（${failure.code}：${failure.reason}）`,
        at,
        status: 'note',
      });
    }
    return lines;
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
    extraActivities: readonly TaskView['activities'][number][] = [],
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
        ...extraActivities,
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
      workspace = await requireWorkspace(record.sessionId, traceId, 'aster.v1.agent.runStep');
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
    const instruction =
      [...record.view.messages].reverse().find((message) => message.role === 'user')?.text ?? '';
    let content = '';
    let shape: PatchShape | null = null;
    let thrown: unknown = null;
    let skillUsage: SkillUsageSummary | undefined;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const proposal = await options.proposePatch({
          taskId: record.view.taskId,
          stepId: step.stepId,
          target: step.target,
          baseline,
          baselineSha256,
          sessionId: record.sessionId,
          instruction,
        });
        skillUsage = proposal.skillUsage ?? skillUsage;
        content = proposal.content;
        shape = validatePatchContent(content, baseline);
      } catch (error) {
        thrown = error;
        // 即使模型调用失败，也要把已完成的 skill 使用/失败情况保留下来
        skillUsage = (error as { skillUsage?: SkillUsageSummary } | null)?.skillUsage ?? skillUsage;
        shape = null;
        break;
      }
      if (shape === null) break;
      // 仅“非代码前缀”允许重试一次；围栏/硬阈值问题重试也不会改变结果
      if (shape.ok || shape.reason !== 'prose_prefix' || attempt === 2) break;
    }
    const usageLines = skillActivityLines(skillUsage, at);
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
        false,
        usageLines,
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
        false,
        usageLines,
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
        false,
        usageLines,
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
        false,
        usageLines,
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
      activities: [...record.view.activities, ...usageLines],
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
        before: baseline,
        after: content,
        // 渲染层按文件渲染 unified 预览，缺失会退化为空代码块
        unified: unifiedOfFile(file),
      })),
      stats: statsOf(diff),
      unified: unifiedOf(diff),
    });
    return { kind: 'diff', diff };
  }

  /** 视图计划 → 运行时计划，仅用于复用 validatePlan 的 T02 守卫 */
  function runtimePlanOf(plan: NonNullable<TaskView['plan']>): TaskPlan {
    return {
      planId: plan.planId,
      taskId: plan.taskId,
      version: 1,
      goal: plan.goal,
      approved: true,
      steps: plan.steps.map((step) => ({
        stepId: step.stepId,
        intent: step.title,
        tools:
          step.gate === 'diff'
            ? ['fs.propose_patch']
            : isHttpTarget(step.target)
              ? ['browser.navigate']
              : ['fs.read_file'],
        targets: step.target === '' ? [] : [step.target],
        risk: step.risk,
        acceptance: step.acceptance,
      })),
    };
  }

  /** 产出计划并复用既有 validatePlan；缺省为确定性计划器，可被 planProposal 端口替换 */
  async function buildPlan(
    taskId: string,
    sessionId: string,
    instruction: string,
    traceId: string,
    channel: string,
    at: number,
  ): Promise<NonNullable<TaskView['plan']>> {
    const sessionResolution = await workspaceForSession(sessionId);
    // 计划阶段允许无根（只需给出步骤与风险）；真正的写入门禁在 requireWorkspace。
    // 有归属但不可还原时同样不回落活动根，仅把根留空，避免计划阶段就写错目录。
    const sessionWorkspace =
      sessionResolution.kind === 'resolved' ? sessionResolution.workspace : null;
    const proposalInput: PlanProposalInput = {
      taskId,
      sessionId,
      instruction,
      workspaceRoot:
        sessionWorkspace?.root.realRootPath ??
        (sessionResolution.kind === 'unattributed'
          ? (options.workspace?.()?.root.realRootPath ?? null)
          : null),
    };
    const proposal =
      options.planProposal === undefined
        ? createInstructionPlan(proposalInput)
        : await options.planProposal(proposalInput);
    const plan: NonNullable<TaskView['plan']> = {
      planId: `plan_${createId()}`,
      taskId,
      goal: proposal.goal,
      riskSummary: proposal.riskSummary,
      steps: proposal.steps.map((step, index) => ({
        stepId: `step_${String(index + 1).padStart(2, '0')}`,
        title: step.title,
        summary: step.summary,
        target: step.target,
        risk: step.risk,
        acceptance: step.acceptance,
        status: 'pending',
        gate: step.gate,
      })),
      createdAt: at,
    };
    const problems = validatePlan(runtimePlanOf(plan));
    if (problems.length > 0) {
      throw createAppError('ASTER-PLAN-INVALID', traceId, {
        channel,
        problems: problems.join(','),
      });
    }
    return plan;
  }

  function planPayload(plan: NonNullable<TaskView['plan']>): Record<string, unknown> {
    return {
      planId: plan.planId,
      taskId: plan.taskId,
      goal: plan.goal,
      riskSummary: plan.riskSummary,
      steps: plan.steps.map((step) => ({
        stepId: step.stepId,
        title: step.title,
        gate: step.gate,
        target: step.target,
        risk: step.risk,
        acceptance: step.acceptance,
      })),
    };
  }

  /** 单文件 unified：与整单文本同一拼装规则，供渲染层按文件展示 */
  function unifiedOfFile(file: DiffProposal['files'][number]): string {
    const header = `--- a/${file.path}\n+++ b/${file.path}\n`;
    const body = file.hunks
      .map(
        (hunk) =>
          `${hunk.header}\n${hunk.lines
            .map((line) => {
              const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
              return `${prefix}${line.text}`;
            })
            .join('\n')}`,
      )
      .join('\n');
    return header + body;
  }

  /** unified diff 文本：渲染层可直接做只读预览，不再依赖本地补丁桩 */
  function unifiedOf(diff: DiffProposal): string {
    return diff.files.map((file) => unifiedOfFile(file)).join('\n');
  }

  function statsOf(diff: DiffProposal): Record<string, number> {
    let additions = 0;
    let deletions = 0;
    for (const file of diff.files) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { files: diff.files.length, additions, deletions };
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
      // 计划来源必须是真的：send 落库用户消息后立即产出计划，runStep 才有步骤可消费
      const plan = await buildPlan(
        record.view.taskId,
        record.sessionId,
        input.content,
        input.traceId,
        'aster.v1.agent.send',
        at,
      );
      const view: TaskView = {
        ...record.view,
        updatedAt: at,
        // 本阶段无计划审批 UI：计划视为已批准，直接进入 executing（spec/54 §6.1）
        runtimeStatus: 'executing',
        plan,
        messages: [
          ...record.view.messages,
          { id: `msg_${createId()}`, role: 'user', text: input.content, at },
        ],
      };
      const next: TaskRecord = { sessionId: record.sessionId, turnId, view };
      await persist(next);
      emit(PLAN_READY, next, input.traceId, planPayload(plan));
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

      // 1) 真正终止在飞流并取回已收文本；失败也只影响取证，不应阻塞用户取消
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

      // 步骤级审批已移除，本端口不再持有审批 waiter；这里只处理断流落库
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
      let record = await readRecord(input.taskId, input.traceId, 'aster.v1.agent.runStep');
      let view = record.view;
      if (view.plan === null) {
        // 兼容历史数据：有用户消息但缺计划时就地补计划，只有从未发送过消息才算真缺
        const lastUser = [...view.messages].reverse().find((message) => message.role === 'user');
        if (
          lastUser === undefined ||
          (view.runtimeStatus !== 'created' && view.runtimeStatus !== 'planning')
        ) {
          throw createAppError('ASTER-TASK-STATE-INVALID', input.traceId, {
            channel: 'aster.v1.agent.runStep',
            reason: 'plan_missing',
          });
        }
        const at = now();
        const plan = await buildPlan(
          record.view.taskId,
          record.sessionId,
          lastUser.text,
          input.traceId,
          'aster.v1.agent.runStep',
          at,
        );
        view = { ...view, updatedAt: at, runtimeStatus: 'executing', plan };
        record = { ...record, view };
        await persist(record);
        emit(PLAN_READY, record, input.traceId, planPayload(plan));
      }
      if (view.runtimeStatus !== 'executing') {
        throw createAppError('ASTER-TASK-STATE-INVALID', input.traceId, {
          channel: 'aster.v1.agent.runStep',
          reason: 'runtime_status',
          status: view.runtimeStatus,
        });
      }
      const plan = view.plan;
      if (plan === null) {
        throw createAppError('ASTER-TASK-STATE-INVALID', input.traceId, {
          channel: 'aster.v1.agent.runStep',
          reason: 'plan_missing',
        });
      }
      const step = plan.steps.find((candidate) => candidate.stepId === input.stepId);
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
        // 步骤级审批已删除：审批只能在 ToolBus 执行工具时凭令牌完成。
        // 计划里残留 approval gate 说明计划来自旧协议，必须显式失败而不是假装已审批。
        return failStep(
          record,
          step,
          input.traceId,
          {
            code: 'ASTER-TASK-STATE-INVALID',
            message: '步骤级审批已移除；工具审批必须走 ToolBus 令牌',
            recoverAction: 'fix_plan',
          },
          at,
        );
      }
      if (step.gate === 'diff') {
        return proposeDiff(record, step, input.traceId, at);
      }
      // 页面地址步骤有真实执行点：直执预览导航，绝不落到“无产出即失败”
      if (isHttpTarget(step.target)) {
        return runPageStep(record, step, input.traceId, at);
      }
      // 判据只写在这一处：用户可见产出（助手文本 / 工具回执 / diff）任一即算有证据。
      // 纯文本回答没有 artifact，不能因此判失败；三者皆无才落 failed。
      const hasVisibleOutput =
        record.view.messages.some(
          (message) => message.role === 'assistant' && message.text.trim() !== '',
        ) ||
        record.view.activities.some(
          (activity) => activity.kind === 'tool' && activity.status === 'success',
        );
      if (hasVisibleOutput) {
        return completeStep(record, step, input.traceId, at);
      }
      return failStep(
        record,
        step,
        input.traceId,
        {
          code: 'ASTER-NOT-EXECUTED',
          message: '步骤没有任何用户可见产出（文本/artifact/回执）',
          recoverAction: 'retry_step',
        },
        at,
        true,
      );
    },

    async applyDiff(input, signal) {
      signal.throwIfAborted();
      // 模型循环内提出的补丁没有任务记录：按 diffId 回退到提案登记表
      const pending = options.modelDiffs?.find(input.taskId, input.diffId);
      if (pending !== undefined) return applyModelProposal(pending, input, signal);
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
      const workspace = await requireWorkspace(
        record.sessionId,
        input.traceId,
        'aster.v1.agent.applyDiff',
      );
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

      // 写盘必须经 ToolBus：fs.write_file 会再验 checkpoint 覆盖与基线，并做原子替换
      const writePatch = options.writePatch;
      if (writePatch === undefined) {
        throw createAppError('ASTER-AGENT-UNAVAILABLE', input.traceId, {
          channel: 'aster.v1.agent.applyDiff',
          reason: 'write_patch_unwired',
        });
      }
      const plan = record.view.plan;
      if (plan === null) {
        throw createAppError('ASTER-TASK-STATE-INVALID', input.traceId, {
          channel: 'aster.v1.agent.applyDiff',
          reason: 'plan_missing',
        });
      }
      const firstPath = diff.files[0]?.path ?? '';
      const diffStep =
        plan.steps.find((step) => step.gate === 'diff' && step.target === firstPath) ??
        plan.steps[0];
      const stepId = diffStep?.stepId;
      if (stepId === undefined) {
        throw createAppError('ASTER-PLAN-STEP-NOT-FOUND', input.traceId, {
          channel: 'aster.v1.agent.applyDiff',
          path: firstPath,
        });
      }

      try {
        for (const item of expectations) {
          if (item.file.status === 'deleted') {
            await removeIfExists(item.absolutePath);
            continue;
          }
          const content = applyHunks(item.baselineContent, item.file.hunks);
          await writePatch({
            workspace,
            checkpointRoot: options.checkpointRoot,
            taskId: input.taskId,
            sessionId: record.sessionId,
            traceId: input.traceId,
            plan,
            stepId,
            path: item.file.path,
            content,
            baselineSha256: item.baselineSha256,
            checkpointId: input.checkpointId,
            signal,
          });
        }
      } catch (error) {
        // 全有或全无：任一文件失败即回滚到提案基线
        await checkpointStore.restore(input.checkpointId).catch(() => undefined);
        throw mapRuntimeError(error, input.traceId, 'aster.v1.agent.applyDiff');
      }

      const at = now();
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
        toolName: 'fs.write_file',
        status: 'success',
        diffId: diff.diffId,
        checkpointId: diff.checkpointId,
        files: diff.files.map((file) => file.path),
        stats: statsOf(diff),
        unified: unifiedOf(diff),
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
      // 同 applyDiff：模型循环提案走登记表，不要求任务记录
      const pending = options.modelDiffs?.find(input.taskId, input.diffId);
      if (pending !== undefined) return revertModelProposal(pending, input, signal);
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
      const workspace = await requireWorkspace(
        record.sessionId,
        input.traceId,
        'aster.v1.agent.revertDiff',
      );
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
