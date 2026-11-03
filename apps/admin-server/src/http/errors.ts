/**
 * HTTP 错误：只允许使用契约里登记的错误码，状态码由契约映射表决定，
 * 避免出现「同一个码在路由里映射成 400、在另一处映射成 403」的分裂。
 * 作者：Sam（@sam）
 */
import { ADMIN_ERROR_STATUS, type AdminErrorCode } from '@aster/contracts';

export class HttpProblem extends Error {
  public readonly code: AdminErrorCode;

  public constructor(code: AdminErrorCode, message: string) {
    super(message);
    this.name = 'HttpProblem';
    this.code = code;
  }

  public get status(): number {
    return ADMIN_ERROR_STATUS[this.code];
  }

  public toBody(): { code: AdminErrorCode; message: string } {
    return { code: this.code, message: this.message };
  }
}
