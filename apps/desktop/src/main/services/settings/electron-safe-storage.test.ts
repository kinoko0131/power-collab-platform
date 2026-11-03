/**
 * Electron safeStorage 后端：只做转发，密钥加解密由 Electron/Keychain 完成。
 *
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn<() => boolean>(),
  encryptString: vi.fn<(plaintext: string) => Buffer>(),
  decryptString: vi.fn<(payload: Buffer) => string>(),
}));

vi.mock('electron', () => ({ safeStorage: mocks }));

import { createElectronSafeStorageBackend } from './electron-safe-storage.js';

describe('createElectronSafeStorageBackend', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('加密/解密直接委托 safeStorage，返回 Buffer 只含密文', () => {
    const ciphertext = Buffer.from('cipher');
    mocks.encryptString.mockReturnValue(ciphertext);
    mocks.decryptString.mockReturnValue('plain');
    mocks.isEncryptionAvailable.mockReturnValue(true);

    const backend = createElectronSafeStorageBackend();
    expect(backend.name).toBe('safeStorage.keychain');
    expect(backend.isAvailable()).toBe(true);
    expect(backend.encrypt('plain')).toBe(ciphertext);
    expect(mocks.encryptString).toHaveBeenCalledWith('plain');
    expect(backend.decrypt(ciphertext)).toBe('plain');
    expect(mocks.decryptString).toHaveBeenCalledWith(ciphertext);
  });

  it('Keychain 不可用与解密失败都如实向上抛出', () => {
    mocks.isEncryptionAvailable.mockReturnValue(false);
    mocks.decryptString.mockImplementation(() => {
      throw new Error('keychain locked');
    });
    const backend = createElectronSafeStorageBackend();
    expect(backend.isAvailable()).toBe(false);
    expect(() => backend.decrypt(Buffer.from('cipher'))).toThrow('keychain locked');
  });
});
