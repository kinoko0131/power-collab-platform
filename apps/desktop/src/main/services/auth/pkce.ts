/**
 * OIDC state 与 PKCE（S256）。state 用恒定时间比较，避免时序侧信道。
 *
 * 作者：Sam（@sam）
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

export function createAuthState(): string {
  return randomBytes(32).toString('base64url');
}

export function createPkcePair(): PkcePair {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function stateMatches(expected: string, actual: string | undefined): boolean {
  if (actual === undefined) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
