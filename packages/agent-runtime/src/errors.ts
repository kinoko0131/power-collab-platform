/**
 * Agent 运行时错误码（M2）。
 *
 * 为什么在这里而不是 packages/contracts/errors.ts：
 * 本批任务书冻结 `packages/contracts/**`，而 spec/12–13 已定义的状态机/工具错误码
 * 尚未登记到契约包。这里按 spec 原文登记运行时内部码，并在
 * `reports/M2-AGT/<runId>/contract-requests.md` 中申请上移；对外 IPC 映射仍需契约包补齐。
 *
 * 作者：Sam（@sam）
 */
export const RUNTIME_ERROR_CODES = [
  'ASTER-TASK-STATE-INVALID',
  'ASTER-TASK-QUOTA-EXCEEDED',
  'ASTER-PLAN-INVALID',
  'ASTER-PLAN-STEP-NOT-FOUND',
  'ASTER-APPROVAL-REQUIRED',
  'ASTER-APPROVAL-INVALID',
  'ASTER-APPROVAL-EXPIRED',
  'ASTER-APPROVAL-REPLAY',
  'ASTER-POLICY-DENIED',
  'ASTER-NOT-EXECUTED',
  'ASTER-CKPT-NOT-FOUND',
  'ASTER-CKPT-CORRUPT',
  'ASTER-CKPT-CONFLICT',
  'ASTER-CKPT-ROLLBACK-FAILED',
  'ASTER-FS-NOT-FOUND',
  'ASTER-FS-OUTSIDE-WORKSPACE',
  'ASTER-FS-CHANGED',
  'ASTER-FS-BINARY',
  'ASTER-FS-TOO-LARGE',
  'ASTER-FS-IS-DIRECTORY',
  'ASTER-FS-NOT-A-DIRECTORY',
  'ASTER-FS-PERMISSION',
  'ASTER-FS-ENCODING',
  'ASTER-FS-PATCH-CONFLICT',
  'ASTER-SEARCH-REGEX-INVALID',
  'ASTER-TERM-BLOCKED',
  'ASTER-TERM-ENV-NOT-ALLOWED',
  'ASTER-TERM-SPAWN-FAILED',
  'ASTER-TERM-TIMEOUT',
  'ASTER-TERM-OUTPUT-LIMIT',
  'ASTER-TODO-VERSION-CONFLICT',
  'ASTER-TODO-LIMIT',
  'ASTER-UI-NO-ACTIVE-WINDOW',
  'ASTER-ASK-EXPIRED',
  'ASTER-USER-CANCELLED',
  'ASTER-CANCELLED',
  'ASTER-TIMEOUT',
  'ASTER-MODEL-CONTEXT',
  'ASTER-MODEL-TOKEN-DRIFT',
  'ASTER-INTERNAL',
] as const;

export type RuntimeErrorCode = (typeof RUNTIME_ERROR_CODES)[number];

/** details 只允许标量，避免把文件内容/提示词写进错误与日志 */
export type ErrorDetails = Record<string, string | number | boolean>;

interface RuntimeErrorSpec {
  readonly message: string;
  readonly retryable: boolean;
}

const ERROR_SPECS: Record<RuntimeErrorCode, RuntimeErrorSpec> = {
  'ASTER-TASK-STATE-INVALID': { message: '任务状态不允许该迁移', retryable: false },
  'ASTER-TASK-QUOTA-EXCEEDED': { message: '并发任务数已达上限', retryable: true },
  'ASTER-PLAN-INVALID': { message: '计划不满足执行条件', retryable: true },
  'ASTER-PLAN-STEP-NOT-FOUND': { message: '步骤不属于已批准计划', retryable: false },
  'ASTER-APPROVAL-REQUIRED': { message: '该工具需要有效审批', retryable: false },
  'ASTER-APPROVAL-INVALID': { message: '审批令牌不合法', retryable: false },
  'ASTER-APPROVAL-EXPIRED': { message: '审批令牌已过期', retryable: false },
  'ASTER-APPROVAL-REPLAY': { message: '审批令牌已使用', retryable: false },
  'ASTER-POLICY-DENIED': { message: '操作被安全策略拒绝', retryable: false },
  'ASTER-NOT-EXECUTED': { message: '该工具调用未执行', retryable: false },
  'ASTER-CKPT-NOT-FOUND': { message: '找不到可用回退点', retryable: false },
  'ASTER-CKPT-CORRUPT': { message: '回退点已损坏', retryable: false },
  'ASTER-CKPT-CONFLICT': { message: '回退点与当前文件冲突', retryable: false },
  'ASTER-CKPT-ROLLBACK-FAILED': { message: '回滚失败，已保留现场', retryable: false },
  'ASTER-FS-NOT-FOUND': { message: '路径不存在', retryable: false },
  'ASTER-FS-OUTSIDE-WORKSPACE': { message: '路径越出工作区', retryable: false },
  'ASTER-FS-CHANGED': { message: '文件基线已变化', retryable: false },
  'ASTER-FS-BINARY': { message: '不支持二进制文件', retryable: false },
  'ASTER-FS-TOO-LARGE': { message: '文件超过大小限制', retryable: false },
  'ASTER-FS-IS-DIRECTORY': { message: '目标是目录', retryable: false },
  'ASTER-FS-NOT-A-DIRECTORY': { message: '目标不是目录', retryable: false },
  'ASTER-FS-PERMISSION': { message: '文件系统权限不足', retryable: false },
  'ASTER-FS-ENCODING': { message: '文件编码不受支持', retryable: false },
  'ASTER-FS-PATCH-CONFLICT': { message: '补丁块冲突', retryable: false },
  'ASTER-SEARCH-REGEX-INVALID': { message: '检索正则表达式非法', retryable: false },
  'ASTER-TERM-BLOCKED': { message: '命令被安全策略拦截', retryable: false },
  'ASTER-TERM-ENV-NOT-ALLOWED': { message: '命令环境变量不在白名单', retryable: false },
  'ASTER-TERM-SPAWN-FAILED': { message: '命令启动失败', retryable: false },
  'ASTER-TERM-TIMEOUT': { message: '命令执行超时', retryable: false },
  'ASTER-TERM-OUTPUT-LIMIT': { message: '命令输出超过上限', retryable: false },
  'ASTER-TODO-VERSION-CONFLICT': { message: 'TODO 版本冲突', retryable: false },
  'ASTER-TODO-LIMIT': { message: 'TODO 条目超过上限', retryable: false },
  'ASTER-UI-NO-ACTIVE-WINDOW': { message: '没有可应答的窗口', retryable: false },
  'ASTER-ASK-EXPIRED': { message: '提问已过期', retryable: false },
  'ASTER-USER-CANCELLED': { message: '用户取消', retryable: false },
  'ASTER-CANCELLED': { message: '操作已取消', retryable: false },
  'ASTER-TIMEOUT': { message: '操作超时', retryable: true },
  'ASTER-MODEL-CONTEXT': { message: '上下文超出模型窗口', retryable: true },
  'ASTER-MODEL-TOKEN-DRIFT': { message: 'Token 估算与 provider 偏差过大', retryable: true },
  'ASTER-INTERNAL': { message: '运行时内部错误', retryable: false },
};

/** 运行时错误：携带规范错误码与只含标量的 details */
export class AgentRuntimeError extends Error {
  readonly code: RuntimeErrorCode;
  readonly retryable: boolean;
  readonly details: ErrorDetails;

  constructor(code: RuntimeErrorCode, details: ErrorDetails = {}) {
    const spec = ERROR_SPECS[code];
    super(spec.message);
    this.name = 'AgentRuntimeError';
    this.code = code;
    this.retryable = spec.retryable;
    this.details = details;
  }
}

export function isAgentRuntimeError(value: unknown): value is AgentRuntimeError {
  return value instanceof AgentRuntimeError;
}

/** 未知异常一律收敛为 ASTER-INTERNAL，禁止把原始 message 传给上层 */
export function toRuntimeError(
  error: unknown,
  fallbackDetails: ErrorDetails = {},
): AgentRuntimeError {
  if (isAgentRuntimeError(error)) {
    return error;
  }
  const name = error instanceof Error ? error.name : 'unknown';
  return new AgentRuntimeError('ASTER-INTERNAL', { ...fallbackDetails, error: name });
}

export function errorCodeOf(error: unknown): RuntimeErrorCode {
  return isAgentRuntimeError(error) ? error.code : 'ASTER-INTERNAL';
}
