/**
 * Electron safeStorage 后端。macOS 上 safeStorage 的密钥由 Keychain 托管；
 * 本文件不落任何明文，也不做 base64 之外的编码。
 *
 * 作者：Sam（@sam）
 */
import { safeStorage } from 'electron';

import type { EncryptionBackend } from './secret-types.js';

export function createElectronSafeStorageBackend(): EncryptionBackend {
  return {
    name: 'safeStorage.keychain',
    isAvailable: (): boolean => safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext: string): Buffer => safeStorage.encryptString(plaintext),
    decrypt: (payload: Buffer): string => safeStorage.decryptString(payload),
  };
}
