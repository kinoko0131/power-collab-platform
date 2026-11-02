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
  'ASTER-IPC-UNIMPLEMENTED',
  'ASTER-AGENT-UNAVAILABLE',
  'ASTER-AGENT-SEQ-INVALID',
  // M1 workspace-fs 错误码，与 packages/workspace-fs/src/errors.ts 一一对应
  'ASTER-FS-NOT-FOUND',
  'ASTER-FS-PERMISSION',
  'ASTER-FS-NOT-DIRECTORY',
  'ASTER-FS-OUTSIDE-WORKSPACE',
  'ASTER-FS-READ-ONLY',
  'ASTER-FS-TOO-LARGE',
  'ASTER-FS-BINARY',
  'ASTER-FS-ENCODING',
  'ASTER-FS-CHANGED',
  'ASTER-FS-DISK-FULL',
  'ASTER-FS-INVALID-ARGS',
  'ASTER-FS-INTERNAL',
  'ASTER-WORKSPACE-UNTRUSTED',
  'ASTER-WORKSPACE-EXISTS',
  'ASTER-WORKSPACE-STORE-CORRUPT',
  // M3 settings / secret / model gateway 错误码
  'ASTER-SETTINGS-INVALID',
  'ASTER-SETTINGS-STORE',
  'ASTER-SECRET-UNAVAILABLE',
  'ASTER-SECRET-DECRYPT',
  'ASTER-MODEL-UNAVAILABLE',
  'ASTER-MODEL-AUTH',
  'ASTER-MODEL-NETWORK',
  'ASTER-MODEL-RATE-LIMIT',
  'ASTER-MODEL-CONTEXT-SMALL',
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

const BASE_ERROR_REGISTRY = {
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
} as const;

/**
 * 扩展错误码元数据：`code / 中文原因 / 可重试 / 恢复动作 / 是否上报`。
 * 一码一行，便于逐条核对；禁止在通道或 handler 内临时拼装错误码。
 */
const EXTENDED_ERROR_META = [
  ['ASTER-IPC-UNIMPLEMENTED', '通道已登记但对应模块尚未装配', false, ['contact_admin'], true],
  ['ASTER-FS-NOT-FOUND', '文件或目录不存在', false, ['retry_step'], false],
  ['ASTER-FS-PERMISSION', '没有访问该路径的权限', false, ['open_settings'], true],
  ['ASTER-FS-NOT-DIRECTORY', '目标路径不是目录', false, ['retry_step'], false],
  ['ASTER-FS-OUTSIDE-WORKSPACE', '路径超出工作区范围', false, ['manual_takeover'], true],
  ['ASTER-FS-READ-ONLY', '工作区或文件为只读', false, ['open_settings'], false],
  ['ASTER-FS-TOO-LARGE', '文件过大，仅可预览', false, ['reduce_scope'], false],
  ['ASTER-FS-BINARY', '二进制文件不支持文本编辑', false, ['manual_takeover'], false],
  ['ASTER-FS-ENCODING', '文件编码不受支持', false, ['open_settings'], false],
  ['ASTER-FS-CHANGED', '文件已被外部修改', true, ['retry_step', 'manual_takeover'], false],
  ['ASTER-FS-DISK-FULL', '磁盘空间不足', true, ['reduce_scope'], true],
  ['ASTER-FS-INVALID-ARGS', '文件参数不合法', false, ['manual_takeover'], false],
  ['ASTER-FS-INTERNAL', '文件操作内部错误', false, ['copy_diagnostics'], true],
  ['ASTER-WORKSPACE-UNTRUSTED', '工作区尚未信任，写入被拒绝', false, ['manual_takeover'], false],
  ['ASTER-WORKSPACE-EXISTS', '目标工作区已存在', false, ['retry_step'], false],
  [
    'ASTER-WORKSPACE-STORE-CORRUPT',
    '最近项目记录损坏，已降级为空列表',
    false,
    ['copy_diagnostics'],
    true,
  ],
  ['ASTER-SETTINGS-INVALID', '设置参数不合法', false, ['open_settings'], false],
  ['ASTER-SETTINGS-STORE', '设置读写失败', true, ['retry', 'open_settings'], true],
  ['ASTER-SECRET-UNAVAILABLE', '系统密钥存储不可用', false, ['open_settings'], true],
  ['ASTER-SECRET-DECRYPT', '密钥解密失败', false, ['reconfigure_key'], true],
  ['ASTER-MODEL-UNAVAILABLE', '模型端点不可用', true, ['retry', 'switch_model'], true],
  ['ASTER-MODEL-AUTH', '模型认证失败', false, ['reconfigure_key'], true],
  ['ASTER-MODEL-NETWORK', '模型网络请求失败', true, ['retry'], true],
  ['ASTER-MODEL-RATE-LIMIT', '模型请求被限流', true, ['retry', 'switch_model'], true],
  [
    'ASTER-MODEL-CONTEXT-SMALL',
    '模型上下文窗口不足',
    false,
    ['reduce_scope', 'switch_model'],
    false,
  ],
] as const satisfies readonly (readonly [
  ErrorCode,
  string,
  boolean,
  readonly RecoverAction[],
  boolean,
])[];

/**
 * 扩展码按元数据表构造。
 * `Object.fromEntries` 的索引签名无法被 TS 收敛到具体键联合，故用双断言；
 * 运行时完整性由 `contracts.test.ts` 断言键数等于 `ERROR_CODES.length` 兜底。
 */
const EXTENDED_ERROR_REGISTRY = Object.fromEntries(
  EXTENDED_ERROR_META.map(([code, message, retryable, recoverActions, reportTelemetry]) => [
    code,
    { message, retryable, recoverActions, reportTelemetry },
  ]),
) as unknown as Record<ErrorCode, ErrorDefinition>;

export const ERROR_REGISTRY: Record<ErrorCode, ErrorDefinition> = {
  ...BASE_ERROR_REGISTRY,
  ...EXTENDED_ERROR_REGISTRY,
};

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
