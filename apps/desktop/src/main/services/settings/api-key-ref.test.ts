/**
 * keyRef 派生与历史共享 Key 回落用例。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { EncryptionBackend, SecretStore } from './secret-types.js';
import { createSecretStore } from './secret-store.js';
import { createApiKeySettings } from './api-key-settings.js';
import { apiKeyKeyRef, apiKeySecretId } from './api-key-ref.js';

const clock = { now: (): number => 1_700_000_000_000 };

function backend(): EncryptionBackend {
  return {
    name: 'test.passthrough',
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, 'utf8'),
    decrypt: (payload: Buffer) => payload.toString('utf8').replace(/^enc:/, ''),
  };
}

describe('keyRef 单点派生', () => {
  let dir: string;
  let secrets: SecretStore;
  let service: ReturnType<typeof createApiKeySettings>;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'aster-key-ref-'));
    secrets = createSecretStore({ dir, backend: backend(), clock });
    service = createApiKeySettings({
      dir,
      secrets,
      clock,
      secretStorageMode: 'system-keychain',
      allowApiKey: true,
      allowBuiltinEndpoints: true,
    });
  });

  it('keyRef 由 endpointId 派生，与写入的 secretId 一致', async () => {
    expect(apiKeySecretId('deepseek-reasoner')).toBe('api-key.deepseek-reasoner');
    expect(apiKeyKeyRef('deepseek-reasoner')).toBe(
      'safeStorage://powercollab/api-key.deepseek-reasoner',
    );
    const saved = await service.set({ endpointId: 'deepseek-reasoner', apiKey: 'sk-new' });
    expect(saved.keyRef).toBe(apiKeyKeyRef('deepseek-reasoner'));
  });

  it('选 Reasoner 写入新键后可按新键解析', async () => {
    await service.set({ endpointId: 'deepseek-reasoner', apiKey: 'sk-new' });
    expect(await service.readApiKey('deepseek-reasoner')).toEqual({ ok: true, value: 'sk-new' });
  });

  it('只有旧共享键时 Reasoner 仍能回落读取', async () => {
    await secrets.put(apiKeySecretId('deepseek'), 'sk-old');
    expect(await service.readApiKey('deepseek-reasoner')).toEqual({ ok: true, value: 'sk-old' });
    // 新键存在时优先新键
    await service.set({ endpointId: 'deepseek-reasoner', apiKey: 'sk-new' });
    expect(await service.readApiKey('deepseek-reasoner')).toEqual({ ok: true, value: 'sk-new' });
  });

  it('删除 Reasoner 会同时清掉新键与旧共享键', async () => {
    await secrets.put(apiKeySecretId('deepseek'), 'sk-old');
    await service.set({ endpointId: 'deepseek-reasoner', apiKey: 'sk-new' });

    expect(await service.deleteApiKey('deepseek-reasoner')).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(await secrets.get(apiKeySecretId('deepseek-reasoner'))).toEqual({
      ok: true,
      value: null,
    });
    expect(await secrets.get(apiKeySecretId('deepseek'))).toEqual({ ok: true, value: null });
    expect(await service.readApiKey('deepseek-reasoner')).toEqual({ ok: true, value: null });
  });
});
