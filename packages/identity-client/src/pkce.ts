/**
 * PKCE（S256）+ 回环回调校验（spec/27 §3.1）。
 *
 * - verifier 43-128 位 base64url；challenge = base64url(SHA-256(verifier))。
 * - state 必须与发起时一致，否则按 CSRF 拒绝（AUTH-2014）。
 * - 回调只接受 `http://127.0.0.1:<port>/callback`（由主进程回环监听器提供）。
 *
 * 作者：Sam（@sam）
 */
import { createHash, randomBytes } from 'node:crypto';
import { AUTH_CODES, IdentityError } from './errors.js';

export function base64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

export function createCodeVerifier(bytes = 32): string {
  return base64url(randomBytes(bytes));
}

export function challengeFor(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest());
}

export function createPkcePair(verifier = createCodeVerifier()): {
  verifier: string;
  challenge: string;
} {
  if (verifier.length < 43 || verifier.length > 128) {
    throw new IdentityError(AUTH_CODES.VALIDATION_FAILED, 'code_verifier 长度必须在 43-128 之间');
  }
  return { verifier, challenge: challengeFor(verifier) };
}

export function generateState(): string {
  return base64url(randomBytes(16));
}

export function buildAuthorizeUrl(input: {
  authorizeBase: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(input.authorizeBase);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export interface CallbackParams {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

export function parseCallbackUrl(raw: string): CallbackParams {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new IdentityError(AUTH_CODES.PARAMS_INVALID, '回调地址非法');
  }
  const params: CallbackParams = {};
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');
  const errorDescription = url.searchParams.get('error_description');
  if (code !== null) params.code = code;
  if (state !== null) params.state = state;
  if (error !== null) params.error = error;
  if (errorDescription !== null) params.errorDescription = errorDescription;
  return params;
}

/** 校验顺序：先拒绝授权错误，再校验 state，最后要求 code 存在 */
export function assertCallback(params: CallbackParams, expectedState: string): { code: string } {
  if (params.error !== undefined) {
    throw new IdentityError(
      params.error === 'access_denied' ? AUTH_CODES.ACCESS_DENIED : AUTH_CODES.VALIDATION_FAILED,
      '授权未完成',
    );
  }
  if (params.state === undefined || params.state !== expectedState) {
    throw new IdentityError(AUTH_CODES.VALIDATION_FAILED, 'state 校验失败，疑似 CSRF');
  }
  if (params.code === undefined || params.code === '') {
    throw new IdentityError(AUTH_CODES.PARAMS_INVALID, '回调缺少授权码');
  }
  return { code: params.code };
}

export function isLoopbackRedirect(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/callback';
  } catch {
    return false;
  }
}
