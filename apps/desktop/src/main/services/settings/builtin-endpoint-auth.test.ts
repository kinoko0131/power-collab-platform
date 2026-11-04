/**
 * 内置端点授权用例：首次进入设置页直接保存默认端点必须成功。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { EncryptionBackend } from './secret-types.js';
import { createSecretStore } from './secret-store.js';
import { SettingsInvalidError, createApiKeySettings } from './api-key-settings.js';
import { BUILTIN_ENDPOINTS } from './builtin-endpoints.js';

const clock = { now: (): number => 1_700_000_000_000 };

function backend(): EncryptionBackend {
  return {
    name: 'test.passthrough',
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, 'utf8'),
    decrypt: (payload: Buffer) => payload.toString('utf8').replace(/^enc:/, ''),
  };
}

describe('内置端点授权', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'aster-builtin-endpoint-'));
  });

  function service(options: {
    allowApiKey: boolean;
    allowBuiltinEndpoints: boolean;
  }): ReturnType<typeof createApiKeySettings> {
    return createApiKeySettings({
      dir,
      secrets: createSecretStore({ dir, backend: backend(), clock }),
      clock,
      secretStorageMode: 'system-keychain',
      allowApiKey: options.allowApiKey,
      allowBuiltinEndpoints: options.allowBuiltinEndpoints,
    });
  }

  it('无 model-endpoints.json 时首次保存内置默认端点成功', async () => {
    const defaultEndpoint = BUILTIN_ENDPOINTS[0];
    expect(defaultEndpoint).toBeDefined();
    if (defaultEndpoint === undefined) throw new Error('缺少内置默认端点');
    const target = service({ allowApiKey: true, allowBuiltinEndpoints: true });

    const saved = await target.set({ endpointId: defaultEndpoint.id, apiKey: 'sk-dev' });

    expect(saved.endpointId).toBe(defaultEndpoint.id);
    expect(await target.readApiKey(defaultEndpoint.id)).toEqual({ ok: true, value: 'sk-dev' });
    const preferences = JSON.parse(
      await readFile(path.join(dir, 'app-preferences.json'), 'utf8'),
    ) as { preferences: { modelId: string | null } };
    expect(preferences.preferences.modelId).toBe(defaultEndpoint.id);
  });

  it('生产态（内置项不可见）保存内置端点仍被拒绝', async () => {
    // apiKey 开关保持打开，确保拒绝来自“内置端点授权”这一条，而不是写入开关
    const target = service({ allowApiKey: true, allowBuiltinEndpoints: false });
    await expect(target.set({ endpointId: 'deepseek', apiKey: 'sk-prod' })).rejects.toBeInstanceOf(
      SettingsInvalidError,
    );
  });

  it('非内置且未授权的端点不受该规则放行', async () => {
    const target = service({ allowApiKey: true, allowBuiltinEndpoints: true });
    await expect(target.set({ endpointId: 'ep-unknown', apiKey: 'sk-dev' })).rejects.toBeInstanceOf(
      SettingsInvalidError,
    );
  });
});
