/**
 * 设置服务：钥匙串优先、失败降级并标注（spec/31 §2.2）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { KEYCHAIN_UNAVAILABLE_NOTICE, createSettingsService } from './settings-service.js';
import type { SettingsSecretBackend, SettingsStorePort } from './settings-service.js';

function backendOf(mode: 'system-keychain' | 'encrypted-file'): SettingsSecretBackend {
  return {
    mode,
    degraded: mode === 'encrypted-file',
    async read(): Promise<string | null> {
      return null;
    },
    async write(): Promise<void> {
      // 测试桩
    },
    async delete(): Promise<void> {
      // 测试桩
    },
  };
}

function storeOf(secret: SettingsSecretBackend): SettingsStorePort {
  return {
    secretStorageMode: secret.mode,
    degraded: secret.degraded,
    list: () => [],
    async resolveSecret(): Promise<string | null> {
      return null;
    },
  };
}

describe('createSettingsService', () => {
  it('钥匙串可用时使用系统钥匙串且无降级提示', async () => {
    const service = await createSettingsService({
      probeKeychain: async () => true,
      createKeychainBackend: () => backendOf('system-keychain'),
      createEncryptedFileBackend: () => backendOf('encrypted-file'),
      createStore: storeOf,
    });
    expect(service.storageMode).toBe('system-keychain');
    expect(service.degraded).toBe(false);
    expect(service.storageNotice).toBe('');
  });

  it('钥匙串不可用时降级为加密文件并给出提示', async () => {
    const service = await createSettingsService({
      probeKeychain: async () => false,
      createKeychainBackend: () => backendOf('system-keychain'),
      createEncryptedFileBackend: () => backendOf('encrypted-file'),
      createStore: storeOf,
    });
    expect(service.storageMode).toBe('encrypted-file');
    expect(service.degraded).toBe(true);
    expect(service.storageNotice).toBe(KEYCHAIN_UNAVAILABLE_NOTICE);
  });

  it('探测抛错或钥匙串后端创建失败时均安全降级', async () => {
    const service = await createSettingsService({
      probeKeychain: async () => {
        throw new Error('security command missing');
      },
      createKeychainBackend: () => {
        throw new Error('keychain init failed');
      },
      createEncryptedFileBackend: () => backendOf('encrypted-file'),
      createStore: storeOf,
    });
    expect(service.storageMode).toBe('encrypted-file');
  });
});
