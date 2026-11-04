/**
 * 任务视图与单步结果契约（K2 消费、宿主实现）。
 *
 * 这些 schema 描述 renderer 恢复会话与推进步骤所需的**运行时投影**：
 * - `TaskViewSchema` 是 `session.load` 的响应，字段语义以 spec/12 §3.1 为准；
 * - `StepOutcomeSchema` 是 `agent.runStep` 的响应，四种取值一一对应 spec/12 §3.2
 *   的停点迁移（done → 继续；approval → T06；diff → T10；failed → T19/T23）。
 *
 * 类型此前只存在于 K2 渲染层；提升到契约层后，两侧共用同一份 schema，
 * 禁止再各自维护结构相似的本地接口。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { ApprovalScopeSchema } from '../events.js';

/** spec/12 §3.1 的 11 个运行时状态 */
export const RuntimeStatusSchema = z.enum([
  'created',
  'planning',
  'awaiting_plan_approval',
  'executing',
  'awaiting_tool_approval',
  'reviewing_diff',
  'paused',
  'recovering',
  'completed',
  'failed',
  'cancelled',
]);

export const RiskLevelSchema = z.enum(['R0', 'R1', 'R2', 'R3']);
export const StepStatusSchema = z.enum(['pending', 'running', 'done', 'failed', 'skipped']);
export const ToolStatusSchema = z.enum(['running', 'success', 'failed', 'denied', 'not_executed']);
/** 与 IPC 审批入参的 approved|denied 不同：视图记录面向用户的 allowed|denied */
export const TaskApprovalDecisionSchema = z.enum(['allowed', 'denied']);
export const ApprovalReasonSchema = z.enum(['user', 'timeout', 'policy']);
export const DiffLineKindSchema = z.enum(['context', 'add', 'del']);
export const HunkDecisionSchema = z.enum(['pending', 'accepted', 'rejected']);

export const UiErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string(),
  recoverAction: z.string().min(1),
});

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant', 'system']),
  text: z.string(),
  at: z.number().int().min(0),
  streaming: z.boolean().optional(),
  /** 中断/断流时保留的半截输出：必须显式标真，禁止被当成完整回答（spec/14 §7.6） */
  truncated: z.boolean().optional(),
});

export const ActivityLineSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['step', 'tool', 'note', 'approval']),
  text: z.string(),
  at: z.number().int().min(0),
  status: z.union([ToolStatusSchema, z.literal('note')]),
});

export const PlanStepSchema = z.object({
  stepId: z.string().min(1),
  title: z.string(),
  summary: z.string(),
  target: z.string(),
  risk: RiskLevelSchema,
  acceptance: z.string(),
  status: StepStatusSchema,
  gate: z.enum(['none', 'approval', 'diff']),
});

export const PlanSchema = z.object({
  planId: z.string().min(1),
  taskId: z.string().min(1),
  goal: z.string(),
  riskSummary: z.string(),
  steps: z.array(PlanStepSchema),
  createdAt: z.number().int().min(0),
});

export const ApprovalPreviewSchema = z.object({
  command: z.string().optional(),
  paths: z.array(z.string()).optional(),
  domains: z.array(z.string()).optional(),
});

export const TaskApprovalRequestSchema = z.object({
  approvalRequestId: z.string().min(1),
  taskId: z.string().min(1),
  stepId: z.string().min(1),
  callId: z.string().min(1),
  tool: z.string().min(1),
  risk: RiskLevelSchema,
  summary: z.string(),
  preview: ApprovalPreviewSchema,
  policySource: z.enum(['user', 'enterprise']),
  allowTaskScope: z.boolean(),
  askedAt: z.number().int().min(0),
  /** 300s 等待窗口（spec/12 §5.6），由 approval.asked 一次性给出 */
  expiresAt: z.number().int().min(0),
});

export const ApprovalRecordSchema = z.object({
  approvalRequestId: z.string().min(1),
  decision: TaskApprovalDecisionSchema,
  scope: ApprovalScopeSchema,
  reason: ApprovalReasonSchema,
  at: z.number().int().min(0),
});

export const PreauthGrantSchema = z.object({
  tool: z.string().min(1),
  risk: RiskLevelSchema,
  grantedAt: z.number().int().min(0),
  expiresAt: z.number().int().min(0),
});

export const DiffLineSchema = z.object({
  kind: DiffLineKindSchema,
  oldLine: z.number().int().min(0).nullable(),
  newLine: z.number().int().min(0).nullable(),
  text: z.string(),
});

export const DiffHunkSchema = z.object({
  hunkId: z.string().min(1),
  header: z.string(),
  lines: z.array(DiffLineSchema),
  decision: HunkDecisionSchema,
});

export const DiffFileSchema = z.object({
  path: z.string().min(1),
  status: z.enum(['added', 'modified', 'deleted']),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  binary: z.boolean(),
  hunks: z.array(DiffHunkSchema),
});

export const DiffProposalSchema = z.object({
  diffId: z.string().min(1),
  taskId: z.string().min(1),
  checkpointId: z.string().min(1),
  createdAt: z.number().int().min(0),
  files: z.array(DiffFileSchema),
});

export const TerminalLineSchema = z.object({
  seq: z.number().int().min(0),
  stream: z.enum(['stdout', 'stderr', 'system']),
  text: z.string(),
  at: z.number().int().min(0),
});

export const TerminalStateSchema = z.object({
  taskId: z.string().min(1),
  command: z.string(),
  cwd: z.string(),
  running: z.boolean(),
  cancelledAt: z.number().int().min(0).nullable(),
  lines: z.array(TerminalLineSchema),
});

export const PendingApprovalSchema = z.object({
  request: TaskApprovalRequestSchema,
  softReminder: z.boolean(),
});

/**
 * 会话级技能选择（字段级契约，不新增通道）：
 * - 缺省：沿用用户级默认选择；
 * - 空数组：显式关闭本会话的技能注入；
 * - 非空：按顺序注入，去重后生效。
 */
export const SkillPackageIdSchema = z.string().min(1).max(128);
export const SkillPackageIdsSchema = z.array(SkillPackageIdSchema).max(32);
export type SkillPackageIds = z.infer<typeof SkillPackageIdsSchema>;

/**
 * 会话产物（P7 二期）：预览截图等真实落盘文件的投影。
 * 只暴露可点开的标识与校验信息，不把绝对路径放进任务视图——
 * 打开动作由 `preview.openArtifact` 在主进程内解析归属。
 */
export const PreviewArtifactSchema = z.object({
  artifactId: z.string().min(1).max(128),
  name: z.string().min(1).max(256),
  /** 文件内容 sha256（小写十六进制），用于复算校验 */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().min(0),
  width: z.number().int().min(0),
  height: z.number().int().min(0),
  at: z.number().int().min(0),
});

export const TaskViewSchema = z.object({
  taskId: z.string().min(1),
  title: z.string(),
  goal: z.string(),
  createdAt: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  runtimeStatus: RuntimeStatusSchema,
  plan: PlanSchema.nullable(),
  messages: z.array(ChatMessageSchema),
  activities: z.array(ActivityLineSchema),
  approvals: z.array(ApprovalRecordSchema),
  preauth: PreauthGrantSchema.nullable(),
  diff: DiffProposalSchema.nullable(),
  diffAppliedAt: z.number().int().min(0).nullable(),
  diffRevertedAt: z.number().int().min(0).nullable(),
  terminal: TerminalStateSchema.nullable(),
  summary: z.string().nullable(),
  pendingApproval: PendingApprovalSchema.nullable(),
  /** 用户中断落地时间；非取消态不得出现（用于重启后区分“真的被取消过”） */
  cancelledAt: z.number().int().min(0).nullable().optional(),
  /** 断流失败时保留的契约错误码；取消/成功态不得出现（便于重启后诊因） */
  lastErrorCode: z.string().min(1).optional(),
  /**
   * 会话级技能选择（只读投影）：不随任务视图落盘，由 `session.load`
   * 从会话记录回填；`session.update` 负责写入，下一回合生效。
   */
  skillPackageIds: SkillPackageIdsSchema.optional(),
  /**
   * 会话产物列表；旧数据没有该字段时按空数组读取（`.default([])`），
   * 避免历史任务视图因新增字段整体读取失败。
   */
  artifacts: z.array(PreviewArtifactSchema).default([]),
});

/**
 * 单步停点结果（spec/12 §3.2）：
 * - done：步骤验收通过，回合继续下一步（step.completed）；
 * - approval：命中 T06，冻结步骤等待审批（tool.approval_required / approval.asked）；
 * - diff：命中 T10，进入 reviewing_diff（diff.proposed）；
 * - failed：命中 T19/T23，本步失败并可重试（step.failed）。
 */
export const StepOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('done'), summary: z.string() }),
  z.object({ kind: z.literal('approval'), request: TaskApprovalRequestSchema }),
  z.object({ kind: z.literal('diff'), diff: DiffProposalSchema }),
  z.object({ kind: z.literal('failed'), error: UiErrorSchema }),
]);

export type RuntimeStatus = z.infer<typeof RuntimeStatusSchema>;
export type TaskView = z.infer<typeof TaskViewSchema>;
export type StepOutcome = z.infer<typeof StepOutcomeSchema>;
export type TaskApprovalRequest = z.infer<typeof TaskApprovalRequestSchema>;
export type DiffProposal = z.infer<typeof DiffProposalSchema>;
export type PreviewArtifact = z.infer<typeof PreviewArtifactSchema>;
