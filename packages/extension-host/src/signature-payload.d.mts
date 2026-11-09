/**
 * signature-payload.mjs 的类型声明。
 * 作者：Sam（@sam）
 */

export interface SignaturePayload {
  readonly schemaVersion: number;
  readonly algorithm: 'ed25519';
  readonly keyId: string;
  readonly digest: string;
  readonly manifestHash?: string;
  readonly signedAt?: string;
}

export function canonicalJson(value: unknown): string;
export function buildSignaturePayload(payload: SignaturePayload): string;
