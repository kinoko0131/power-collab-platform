/**
 * AUTH-2001…2013 / ORG-3001…3004 的唯一映射表（spec/27 §9）。
 *
 * 契约尚未登记这组码（K1 负责 packages/contracts），因此本模块先以领域错误
 * `AuthError` 表达完整语义（码、HTTP、可重试、恢复动作、用户文案），
 * 由 PR 描述中的「契约请求」推动登记；禁止在调用点自行拼接错误文案。
 *
 * AUTH-2013 为 K3 新增：启动期回调端点不可用（固定端口被占用 / redirect_uri 配置非法），
 * spec/27 §9 码表需同步补一行（本分支未改 spec，交集成方）。
 *
 * 作者：Sam（@sam）
 */
import type { RecoverAction } from '@aster/contracts';

import type { AuthErrorCode, OrgErrorCode } from './types.js';

export type DomainErrorCode = AuthErrorCode | OrgErrorCode;

export interface DomainErrorDefinition {
  readonly httpStatus: number;
  readonly message: string;
  readonly retryable: boolean;
  readonly recoverActions: readonly RecoverAction[];
}

export const AUTH_ERRORS: Readonly<Record<AuthErrorCode, DomainErrorDefinition>> = {
  'AUTH-2001': {
    httpStatus: 400,
    message: '登录请求异常，请重试',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2002': {
    httpStatus: 502,
    message: '暂时无法连接钉钉，请稍后重试',
    retryable: true,
    recoverActions: ['retry', 'contact_admin'],
  },
  'AUTH-2003': {
    httpStatus: 401,
    message: '登录校验未通过，请重新扫码',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2004': {
    httpStatus: 401,
    message: '登录凭证已失效，请重新进入',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2005': {
    httpStatus: 401,
    message: '已取消登录',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2006': {
    httpStatus: 403,
    message: '当前账号不可用，请联系管理员',
    retryable: false,
    recoverActions: ['contact_admin'],
  },
  'AUTH-2007': {
    httpStatus: 409,
    message: '正在恢复会话，请稍候',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2008': {
    httpStatus: 401,
    message: '账号已在别处失效，请重新登录',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2009': {
    httpStatus: 429,
    message: '尝试过于频繁，请稍后重试',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2010': {
    httpStatus: 423,
    message: '设备已临时锁定，请稍后重试',
    retryable: false,
    recoverActions: ['contact_admin'],
  },
  'AUTH-2011': {
    httpStatus: 401,
    message: '设备时间不准确，请校准后重试',
    retryable: true,
    recoverActions: ['retry', 'open_settings'],
  },
  'AUTH-2012': {
    httpStatus: 503,
    message: '身份服务维护中，请稍后重试',
    retryable: true,
    recoverActions: ['retry'],
  },
  'AUTH-2013': {
    httpStatus: 503,
    message: '登录回调地址不可用，请检查端口占用或回调配置',
    retryable: true,
    recoverActions: ['retry', 'contact_admin'],
  },
};

export const ORG_ERRORS: Readonly<Record<OrgErrorCode, DomainErrorDefinition>> = {
  'ORG-3001': {
    httpStatus: 502,
    message: '组织信息同步失败',
    retryable: true,
    recoverActions: ['retry'],
  },
  'ORG-3002': {
    httpStatus: 409,
    message: '组织游标已失效，需要全量同步',
    retryable: true,
    recoverActions: ['retry'],
  },
  'ORG-3003': {
    httpStatus: 422,
    message: '组织数据异常，请联系管理员',
    retryable: false,
    recoverActions: ['contact_admin'],
  },
  'ORG-3004': {
    httpStatus: 403,
    message: '同步权限不足，请联系管理员',
    retryable: false,
    recoverActions: ['contact_admin'],
  },
};

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly recoverActions: readonly RecoverAction[];

  constructor(code: DomainErrorCode, detail?: string) {
    const definition = code.startsWith('AUTH')
      ? AUTH_ERRORS[code as AuthErrorCode]
      : ORG_ERRORS[code as OrgErrorCode];
    super(definition.message);
    this.name = 'DomainError';
    this.code = code;
    this.httpStatus = definition.httpStatus;
    this.retryable = definition.retryable;
    this.recoverActions = definition.recoverActions;
    // 原始细节只作为排障线索保留在栈内，不进入用户文案与诊断包
    if (detail !== undefined) this.cause = detail;
  }
}

export function isDomainError(value: unknown): value is DomainError {
  return value instanceof DomainError;
}

/** 从响应体里安全取错误码字符串；解析失败返回 undefined，不猜测 */
export function readErrorCode(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const code = record['code'];
  if (typeof code === 'string') return code;
  const errcode = record['errcode'];
  if (typeof errcode === 'number') return String(errcode);
  return undefined;
}

export interface HttpFailureInput {
  readonly phase: string;
  readonly status: number;
  readonly body: unknown;
  readonly errcode?: number;
}

/** 401 是否属于令牌家族撤销：只认完整错误码或 details.reason，禁止子串猜测 */
function isRevokedFailure(body: unknown): boolean {
  const code = readErrorCode(body);
  if (typeof code === 'string') {
    const normalized = code.toLowerCase();
    // AUTH-2008 为网关标准码；session_revoked 是旧适配器/detail 的既有字面量（精确匹配）
    if (normalized === 'auth-2008' || normalized === 'session_revoked') return true;
  }
  if (typeof body !== 'object' || body === null) return false;
  const details = (body as Record<string, unknown>)['details'];
  if (typeof details !== 'object' || details === null) return false;
  return (details as Record<string, unknown>)['reason'] === 'refresh-replay';
}

/** HTTP 状态 → 领域码；仅做确定性映射，未知一律按上游不可达处理（AUTH-2002） */
export function classifyHttpFailure(input: HttpFailureInput): DomainError {
  const upstreamCode = (readErrorCode(input.body) ?? '').toLowerCase();
  if (input.status === 429) return new DomainError('AUTH-2009');
  if (input.status === 423) return new DomainError('AUTH-2010');
  if (input.status === 503) return new DomainError('AUTH-2012');
  if (input.status === 409) return new DomainError('AUTH-2007');
  if (input.status === 403) {
    return new DomainError(input.phase === 'org' ? 'ORG-3004' : 'AUTH-2006');
  }
  if (input.status === 401) {
    if (isRevokedFailure(input.body)) return new DomainError('AUTH-2008');
    return new DomainError('AUTH-2003');
  }
  if (input.status === 400) {
    // invalid_grant 是 RFC 6749 的固定错误字面量，按完整值匹配而非子串
    if (upstreamCode === 'invalid_grant') return new DomainError('AUTH-2004');
    return new DomainError('AUTH-2001');
  }
  if (input.errcode !== undefined && input.errcode !== 0) {
    if (input.errcode === 60011 || input.errcode === 60012) return new DomainError('ORG-3004');
    return new DomainError('ORG-3001');
  }
  if (input.status >= 500) return new DomainError('AUTH-2002');
  return new DomainError('AUTH-2002');
}
