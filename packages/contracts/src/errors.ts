/**
 * 错误码唯一登记处（spec/11 §4）。
 * 新增错误码必须同时给出中文原因、可重试性、恢复动作与是否上报，
 * 防止出现“未知错误”这类无法执行的唯一文案。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';

export const RECOVER_ACTIONS = [
  'retry',
  'retry_step',
  'switch_model',
  'open_settings',
  'reconfigure_key',
  'reduce_scope',
  'manual_takeover',
  'rollback',
  'copy_diagnostics',
  'contact_admin',
] as const;

export const RecoverActionSchema = z.enum(RECOVER_ACTIONS);
export type RecoverAction = (typeof RECOVER_ACTIONS)[number];

export const ERROR_CODES = [
  'ASTER-INTERNAL',
  'ASTER-TIMEOUT',
  'ASTER-CANCELLED',
  'ASTER-IPC-INVALID-ARGS',
  'ASTER-IPC-UNKNOWN-CHANNEL',
  'ASTER-IPC-DENIED',
  'ASTER-AGENT-UNAVAILABLE',
  'ASTER-AGENT-SEQ-INVALID',
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorDefinition {
  /** 面向用户的中文原因，不含路径、堆栈、令牌 */
  readonly message: string;
  readonly retryable: boolean;
  /** 至少一个可执行恢复动作，禁止为空 */
  readonly recoverActions: readonly RecoverAction[];
  readonly reportTelemetry: boolean;
}

export const ERROR_REGISTRY = {
  'ASTER-INTERNAL': {
    message: '应用内部错误',
    retryable: false,
    recoverActions: ['copy_diagnostics', 'contact_admin'],
    reportTelemetry: true,
  },
  'ASTER-TIMEOUT': {
    message: '操作超时',
    retryable: true,
    recoverActions: ['retry'],
    reportTelemetry: true,
  },
  'ASTER-CANCELLED': {
    message: '操作已取消',
    retryable: false,
    recoverActions: ['retry'],
    reportTelemetry: false,
  },
  'ASTER-IPC-INVALID-ARGS': {
    message: '请求参数不合法',
    retryable: false,
    recoverActions: ['manual_takeover'],
    reportTelemetry: false,
  },
  'ASTER-IPC-UNKNOWN-CHANNEL': {
    message: 'IPC 通道未注册',
    retryable: false,
    recoverActions: ['manual_takeover'],
    reportTelemetry: true,
  },
  'ASTER-IPC-DENIED': {
    message: 'IPC 调用来源不被信任',
    retryable: false,
    recoverActions: ['manual_takeover'],
    reportTelemetry: true,
  },
  'ASTER-AGENT-UNAVAILABLE': {
    message: 'Agent 进程暂不可用',
    retryable: true,
    recoverActions: ['retry', 'copy_diagnostics'],
    reportTelemetry: true,
  },
  'ASTER-AGENT-SEQ-INVALID': {
    message: 'Agent 消息序号非法',
    retryable: false,
    recoverActions: ['manual_takeover', 'copy_diagnostics'],
    reportTelemetry: true,
  },
} as const satisfies Record<ErrorCode, ErrorDefinition>;

/** 允许出现在 details 的标量值；禁止对象、数组与文件正文 */
export const ErrorDetailsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);
export type ErrorDetails = z.infer<typeof ErrorDetailsSchema>;

export const AppErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
  details: ErrorDetailsSchema.optional(),
  traceId: z.string().min(1),
  recoverActions: z.array(RecoverActionSchema).min(1),
});
export type AppError = z.infer<typeof AppErrorSchema>;

/**
 * 按登记信息构造错误对象，避免调用点各自编造文案或遗漏恢复动作。
 */
export function createAppError(code: ErrorCode, traceId: string, details?: ErrorDetails): AppError {
  const definition = ERROR_REGISTRY[code];
  const base = {
    code,
    message: definition.message,
    retryable: definition.retryable,
    traceId,
    recoverActions: [...definition.recoverActions],
  };
  return details ? { ...base, details } : base;
}

export function isAppError(value: unknown): value is AppError {
  return AppErrorSchema.safeParse(value).success;
}
