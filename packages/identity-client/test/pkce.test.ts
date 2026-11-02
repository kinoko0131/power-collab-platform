/**
 * PKCE 与回调校验单测（spec/27 §3.1、§4.1）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AUTH_CODES, IdentityError } from '../src/errors.js';
import {
  assertCallback,
  buildAuthorizeUrl,
  challengeFor,
  createCodeVerifier,
  createPkcePair,
  isLoopbackRedirect,
  parseCallbackUrl,
} from '../src/pkce.js';

/** RFC 7636 附录 B 的标准测试向量，用于证明 S256 实现而非自证 */
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

function capture(fn: () => unknown): IdentityError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(IdentityError);
    return error as IdentityError;
  }
  throw new Error('预期抛出 IdentityError');
}

describe('PKCE', () => {
  it('challenge 与 RFC 7636 测试向量一致', () => {
    expect(challengeFor(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
  });

  it('生成的 verifier 为 43-128 位 base64url 且无填充', () => {
    const verifier = createCodeVerifier();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    expect(verifier).not.toContain('=');
    expect(createPkcePair(verifier).challenge).toBe(challengeFor(verifier));
  });

  it('verifier 长度越界按校验失败拒绝（AUTH-2003）', () => {
    const error = capture(() => createPkcePair('short'));
    expect(error.code).toBe(AUTH_CODES.VALIDATION_FAILED);
  });

  it('授权 URL 固定 S256 且携带 state/challenge', () => {
    const url = new URL(
      buildAuthorizeUrl({
        authorizeBase: 'https://idp.example.test/authorize',
        clientId: 'aster-desktop',
        redirectUri: 'http://127.0.0.1:4318/callback',
        state: 'state-1',
        codeChallenge: RFC_CHALLENGE,
      }),
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(RFC_CHALLENGE);
    expect(url.searchParams.get('state')).toBe('state-1');
  });
});

describe('回调校验', () => {
  it('先拒绝授权错误，再校验 state（顺序不可交换）', () => {
    const error = capture(() =>
      assertCallback(
        { error: 'access_denied', state: 'wrong' } as Parameters<typeof assertCallback>[0],
        'expected',
      ),
    );
    expect(error.code).toBe(AUTH_CODES.ACCESS_DENIED);
  });

  it('state 不匹配按 CSRF 拒绝（AUTH-2003）', () => {
    const error = capture(() => assertCallback({ code: 'c1', state: 'forged' }, 'expected'));
    expect(error.code).toBe(AUTH_CODES.VALIDATION_FAILED);
  });

  it('缺少授权码按参数缺失拒绝（AUTH-2001）', () => {
    const error = capture(() => assertCallback({ state: 'expected' }, 'expected'));
    expect(error.code).toBe(AUTH_CODES.PARAMS_INVALID);
  });

  it('非法回调地址按参数缺失拒绝', () => {
    expect(capture(() => parseCallbackUrl('not-a-url')).code).toBe(AUTH_CODES.PARAMS_INVALID);
  });

  it('只接受 127.0.0.1 回环回调', () => {
    expect(isLoopbackRedirect('http://127.0.0.1:4318/callback')).toBe(true);
    expect(isLoopbackRedirect('http://localhost:4318/callback')).toBe(false);
    expect(isLoopbackRedirect('https://127.0.0.1:4318/callback')).toBe(false);
    expect(isLoopbackRedirect('http://127.0.0.1:4318/other')).toBe(false);
  });
});
