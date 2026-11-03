/**
 * 网关统一错误模型。
 *
 * 错误码不复造：沿用 spec/27 已登记的 AUTH-2xxx / ORG-3xxx，
 * 配置类沿用 spec/30 的 ASTER-DEP-*（仅用于启动期 fail-closed，不进 HTTP 响应）。
 *
 * 作者：Sam（@sam）
 */

/** 启动期配置错误：进程必须 exit≠0，不得降级启动 */
export class ConfigError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(`${code} ${message}`);
    this.name = 'ConfigError';
    this.code = code;
  }
}

/** 运行期错误：映射为固定 HTTP 状态与 JSON 错误体 */
export class GatewayError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly retryable: boolean;
  public readonly details: Record<string, unknown> | undefined;

  public constructor(
    code: string,
    message: string,
    status: number,
    retryable = false,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.details = details;
  }

  public toBody(traceId: string): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details === undefined ? {} : { details: this.details }),
      traceId,
    };
  }
}

export const AUTH_INVALID_REQUEST = 'AUTH-2001';
export const AUTH_UPSTREAM = 'AUTH-2002';
export const AUTH_VERIFY_FAILED = 'AUTH-2003';
export const AUTH_EXPIRED = 'AUTH-2004';
export const AUTH_DENIED = 'AUTH-2005';
export const AUTH_ORG_DENIED = 'AUTH-2006';
export const AUTH_CONFLICT = 'AUTH-2007';
export const AUTH_REVOKED = 'AUTH-2008';
export const AUTH_RATE_LIMITED = 'AUTH-2009';
export const AUTH_DEVICE_LOCKED = 'AUTH-2010';
export const AUTH_CLOCK_SKEW = 'AUTH-2011';
export const AUTH_UNAVAILABLE = 'AUTH-2012';
export const AUTH_CALLBACK_ILLEGAL = 'AUTH-2013';
export const ORG_SYNC_FAILED = 'ORG-3001';
export const ORG_CURSOR_INVALID = 'ORG-3002';
export const ORG_DIRTY_DATA = 'ORG-3003';
