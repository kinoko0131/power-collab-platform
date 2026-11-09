/**
 * 身份依赖的公共类型：传输层、时钟、令牌、目录与会话。
 *
 * 传输层是「仿真/真实」唯一切换点：业务适配器与登录编排不感知 mode，
 * 因此切换只改配置，不改代码（spec/30 §2.2、§5.3）。
 *
 * 作者：Sam（@sam）
 */

export type DepMode = 'mock' | 'real' | 'deferred';

export interface Clock {
  now(): number;
  /** 仿真时序统一走注入时钟；真实环境用 setTimeout，禁止在业务代码里写 sleep */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

export const systemClock: Clock = {
  now: (): number => Date.now(),
  sleep: (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(abortError());
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

export type TransportErrorKind = 'timeout' | 'network' | 'aborted';

export class TransportError extends Error {
  readonly kind: TransportErrorKind;

  constructor(kind: TransportErrorKind, message: string) {
    super(message);
    this.name = 'TransportError';
    this.kind = kind;
  }
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly text: string;
}

export interface HttpRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface HttpTransport {
  request(request: HttpRequest): Promise<HttpResponse>;
}

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** 秒 */
  readonly expiresInSec: number;
  readonly corpId?: string;
}

export interface DirectoryUser {
  readonly userId: string;
  readonly unionId: string;
  readonly displayName: string;
  readonly title: string;
  readonly deptIds: readonly number[];
  readonly status: 'active' | 'left' | 'disabled';
}

export interface Department {
  readonly deptId: number;
  readonly name: string;
  readonly parentId: number;
  readonly path: string;
  readonly order: number;
  readonly status: 'active' | 'deleted';
}

export interface Member {
  readonly userId: string;
  readonly displayName: string;
  readonly title: string;
  readonly deptIds: readonly number[];
  readonly status: 'active' | 'left' | 'disabled';
  readonly modifiedAt: number;
}

export interface MemberPage {
  readonly members: readonly Member[];
  readonly hasMore: boolean;
  readonly nextCursor: number | null;
}

export interface Session {
  readonly sessionId: string;
  readonly userId: string;
  readonly orgId: string;
  readonly deptId: number;
  readonly deptPath: string;
  readonly roles: readonly string[];
  readonly clearance: 'L1' | 'L2' | 'L3' | 'L4';
  readonly deviceId: string;
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly issuedAt: number;
}

export type AuthErrorCode =
  | 'AUTH-2001'
  | 'AUTH-2002'
  | 'AUTH-2003'
  | 'AUTH-2004'
  | 'AUTH-2005'
  | 'AUTH-2006'
  | 'AUTH-2007'
  | 'AUTH-2008'
  | 'AUTH-2009'
  | 'AUTH-2010'
  | 'AUTH-2011'
  | 'AUTH-2012'
  | 'AUTH-2013';

export type OrgErrorCode = 'ORG-3001' | 'ORG-3002' | 'ORG-3003' | 'ORG-3004';
