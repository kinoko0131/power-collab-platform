/**
 * 身份错误码（严格对齐 spec/27 §9 的 12 个 AUTH 码，不另行造码）。
 *
 * 错误对象只携带稳定错误码与不含敏感数据的文案；授权码/令牌/免登码一律不得进入
 * message，以确保错误对象可直接进入日志与诊断包。
 *
 * 作者：Sam（@sam）
 */
export class IdentityError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'IdentityError';
  }
}

export const AUTH_CODES = {
  /** 参数缺失（qrId/code/ticket）→ 登录请求异常，可重试 */
  PARAMS_INVALID: 'AUTH-2001',
  /** 钉钉服务不可达/超时 → 退避重试，3 次后提示联系管理员 */
  UPSTREAM_UNAVAILABLE: 'AUTH-2002',
  /** 签名/state/nonce/PKCE 校验失败 → 重新扫码 */
  VALIDATION_FAILED: 'AUTH-2003',
  /** 免登码/授权票据/授权码过期或已使用 */
  CODE_CONSUMED: 'AUTH-2004',
  /** 用户在钉钉端取消登录 */
  ACCESS_DENIED: 'AUTH-2005',
  /** 离职/禁用/组织不在白名单 → 不可重试，展示管理员入口 */
  ORG_NOT_ALLOWED: 'AUTH-2006',
  /** 并发刷新冲突 → 客户端合并请求 */
  REFRESH_CONFLICT: 'AUTH-2007',
  /** 会话被撤销/强制下线；刷新令牌重放同样归入此码（家族吊销） */
  SESSION_REVOKED: 'AUTH-2008',
  /** 登录频率超限 */
  RATE_LIMITED: 'AUTH-2009',
  /** 设备临时锁定 */
  DEVICE_LOCKED: 'AUTH-2010',
  /** 客户端时钟偏差过大 */
  CLOCK_SKEW: 'AUTH-2011',
  /** 身份网关维护中 */
  GATEWAY_MAINTENANCE: 'AUTH-2012',
  /** 刷新令牌重放：语义与 SESSION_REVOKED 相同，保留独立键名便于测试表达 */
  REFRESH_REUSE: 'AUTH-2008',
} as const;

/** 组织同步错误码（spec/27 §9），仅用于登录/同步侧的错误映射表 */
export const ORG_CODES = {
  SYNC_FAILED: 'ORG-3001',
  CURSOR_INVALID: 'ORG-3002',
  ORG_DATA_INVALID: 'ORG-3003',
  DIRECTORY_FORBIDDEN: 'ORG-3004',
} as const;
