/**
 * 加密存储的抽象层：主进程通过 Electron safeStorage（macOS Keychain）落盘。
 * 测试注入 AES-256-GCM 替身，以便验证篡改与锁定路径。
 *
 * 作者：Sam（@sam）
 */
export interface EncryptionBackend {
  readonly name: string;
  isAvailable(): boolean;
  encrypt(plaintext: string): Buffer;
  decrypt(payload: Buffer): string;
}

export type SecretErrorCode = 'ASTER-SECRET-UNAVAILABLE' | 'ASTER-SECRET-DECRYPT';

export interface SecretFailure {
  readonly ok: false;
  readonly code: SecretErrorCode;
  readonly message: string;
  readonly retryable: false;
}

export type SecretResult<T> = { readonly ok: true; readonly value: T } | SecretFailure;

export interface SecretMetadata {
  readonly id: string;
  readonly keyRef: string;
  readonly algorithm: 'aes-256-gcm-safeStorage';
  readonly backend: string;
  readonly fingerprint: string;
  readonly updatedAt: number;
  readonly bytes: number;
}

export function secretFailure(code: SecretErrorCode, message: string): SecretFailure {
  return { ok: false, code, message, retryable: false };
}

export interface SecretStore {
  put(id: string, plaintext: string): Promise<SecretResult<SecretMetadata>>;
  /** 缺少条目返回 ok:true + null；解密失败返回 ASTER-SECRET-DECRYPT */
  get(id: string): Promise<SecretResult<string | null>>;
  rotate(
    id: string,
    plaintext: string,
  ): Promise<SecretResult<{ metadata: SecretMetadata; rotated: boolean }>>;
  delete(id: string): Promise<SecretResult<{ deleted: boolean }>>;
  list(): Promise<SecretResult<readonly SecretMetadata[]>>;
}

export interface SecretEnvelopeEntry {
  readonly algorithm: 'aes-256-gcm-safeStorage';
  readonly backend: string;
  readonly ciphertext: string;
  readonly fingerprint: string;
  readonly updatedAt: number;
  readonly bytes: number;
}
