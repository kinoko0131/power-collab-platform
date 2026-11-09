/**
 * 自动化 IPC 通道（v1 四通道：list / apply / run / runs）。
 *
 * v1 的执行引擎是 `model.chat`，不是 Agent 回合：`agent.send` 不触发模型、
 * `agent.runStep` 需要已存在的计划，因此自动化只做"一条提示词换一段文本"，
 * 不执行工具、不写工作区、不建会话。设计与裁定见 `docs/spec/52-自动化模块.md`。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

const IPC_ERRORS = ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'] as const;

const AUTOMATION_ERRORS = [
  ...IPC_ERRORS,
  'ASTER-AUTOMATION-NOT-FOUND',
  'ASTER-AUTOMATION-BUSY',
  'ASTER-AUTOMATION-DENIED',
] as const;

/** 触发闭集：v1 只支持可确定性解释的两类时间触发 + 手动 */
export const AutomationTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }),
  z.object({
    kind: z.literal('daily'),
    /** 本地时区 HH:mm，00:00–23:59 */
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'at 必须是本地时区的 HH:mm'),
  }),
  z.object({
    kind: z.literal('interval'),
    /** 分钟粒度，下限 5 分钟避免持续消耗模型配额 */
    everyMinutes: z.number().int().min(5).max(1440),
  }),
]);

export type AutomationTrigger = z.infer<typeof AutomationTriggerSchema>;

/** 许可引用：写入定义只作审计线索，运行时以服务端下发的 licenses 为准 */
export const AutomationLicenseRefSchema = z.object({
  resourceType: z.literal('feature'),
  resourceId: z.literal('automation'),
});

/** 运行状态闭集：只有 succeeded 代表成功；其余状态不得在 UI 上显示为成功 */
export const AutomationRunStatusSchema = z.enum([
  'running',
  'succeeded',
  'failed',
  'skipped',
  'interrupted',
]);

export const AutomationSkipReasonSchema = z.enum(['missed', 'unauthenticated', 'license']);

/**
 * 时间口径：内存用 epoch 毫秒做算术，落盘与契约一律 ISO 字符串（UTC 带 Z）。
 * 理由：人可读 + 算术不出错 + 显示不混排（渲染层统一按本地时区格式化）。
 */
export const IsoTimeSchema = z.string().datetime();

export const AutomationRunSchema = z.object({
  id: z.string().min(1).max(64),
  automationId: z.string().min(1).max(64),
  /** 幂等键：定时为 `${automationId}:${scheduledAt}`，手动为带 runId 的唯一键 */
  runKey: z.string().min(1).max(160),
  trigger: z.enum(['manual', 'daily', 'interval']),
  scheduledAt: IsoTimeSchema,
  startedAt: IsoTimeSchema,
  finishedAt: IsoTimeSchema.nullable(),
  status: AutomationRunStatusSchema,
  skipReason: AutomationSkipReasonSchema.nullable(),
  missedCount: z.number().int().min(0).nullable(),
  errorCode: z.string().min(1).nullable(),
  text: z.string().nullable(),
  truncated: z.boolean(),
  modelId: z.string().min(1).nullable(),
});

export const AutomationLastRunSchema = z.object({
  runId: z.string().min(1).max(64),
  at: IsoTimeSchema,
  status: AutomationRunStatusSchema,
  errorCode: z.string().min(1).nullable(),
});

export const AutomationDraftSchema = z.object({
  name: z.string().trim().min(1).max(64),
  prompt: z.string().trim().min(1).max(4000),
  trigger: AutomationTriggerSchema,
  enabled: z.boolean(),
});

export const AutomationViewSchema = AutomationDraftSchema.extend({
  id: z.string().min(1).max(64),
  license: AutomationLicenseRefSchema,
  /** 下次自动触发时刻（ISO）；仅手动时为 null */
  nextDueAt: IsoTimeSchema.nullable(),
  lastRun: AutomationLastRunSchema.nullable(),
  createdAt: IsoTimeSchema,
  updatedAt: IsoTimeSchema,
});

export const AutomationGateSchema = z.object({
  allowed: z.boolean(),
  reason: z.enum(['unauthenticated', 'license']).nullable(),
});

/** 列表：一次调用返回定义、许可闸与存储降级标记，避免 UI 串行拉三份数据 */
export const automationList = defineIpcChannel({
  name: 'aster.v1.automation.list',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    automations: z.array(AutomationViewSchema).max(200),
    gate: AutomationGateSchema,
    storeDegraded: z.boolean(),
  }),
  errorCodes: IPC_ERRORS,
  timeoutMs: 3000,
  permission: 'automation.read',
  idempotent: true,
});

/** 写入：create/update/remove 走同一通道，删除返回 automation:null */
export const automationApply = defineIpcChannel({
  name: 'aster.v1.automation.apply',
  version: 1,
  request: z.discriminatedUnion('op', [
    z.object({ op: z.literal('create'), traceId: TraceIdSchema, draft: AutomationDraftSchema }),
    z.object({
      op: z.literal('update'),
      traceId: TraceIdSchema,
      id: z.string().min(1).max(64),
      draft: AutomationDraftSchema,
    }),
    z.object({ op: z.literal('remove'), traceId: TraceIdSchema, id: z.string().min(1).max(64) }),
  ]),
  response: z.object({ automation: AutomationViewSchema.nullable() }),
  errorCodes: AUTOMATION_ERRORS,
  timeoutMs: 3000,
  permission: 'automation.write',
  idempotent: false,
});

/** 手动运行：模型失败不是 IPC 失败，失败原因在 run.status / run.errorCode 里 */
export const automationRun = defineIpcChannel({
  name: 'aster.v1.automation.run',
  version: 1,
  request: z.object({ traceId: TraceIdSchema, automationId: z.string().min(1).max(64) }),
  response: z.object({ run: AutomationRunSchema }),
  errorCodes: AUTOMATION_ERRORS,
  // 单次运行内部预算 180s，通道超时留出 30s 余量
  timeoutMs: 210000,
  permission: 'automation.write',
  idempotent: false,
});

/** 运行历史：默认最近 20 条，倒序 */
export const automationRuns = defineIpcChannel({
  name: 'aster.v1.automation.runs',
  version: 1,
  request: z.object({
    traceId: TraceIdSchema,
    automationId: z.string().min(1).max(64),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  response: z.object({ runs: z.array(AutomationRunSchema).max(20) }),
  errorCodes: [...IPC_ERRORS, 'ASTER-AUTOMATION-NOT-FOUND'] as const,
  timeoutMs: 3000,
  permission: 'automation.read',
  idempotent: true,
});

export type AutomationDraft = z.infer<typeof AutomationDraftSchema>;
export type AutomationView = z.infer<typeof AutomationViewSchema>;
export type AutomationRun = z.infer<typeof AutomationRunSchema>;
export type AutomationLastRun = z.infer<typeof AutomationLastRunSchema>;
export type AutomationGate = z.infer<typeof AutomationGateSchema>;
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;
