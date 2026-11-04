/**
 * 设置写面收窄用例：用户侧只能写选择/密钥/偏好，运维参数与授权清单不可写。
 *
 * 作者：Sam（@sam）
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { modelChat, settingsGet, settingsSet } from '@aster/contracts';
import type { ProviderRequest, Transport } from '@aster/model-provider';
import { createSettingsBridge } from '../host/settings-bridge.js';
import { createModelHost } from '../host/model-host.js';

import type { EncryptionBackend } from './settings/secret-types.js';
import { createSecretStore } from './settings/secret-store.js';
import {
  SettingsInvalidError,
  SettingsStoreError,
  createSettingsHostAdapter,
  createApiKeySettings,
  migrateLegacySettings,
} from './settings/api-key-settings.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const clock = { now: (): number => 1_700_000_000_000 };
const MESSAGES = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }];

function backend(): EncryptionBackend {
  return {
    name: 'test.passthrough',
    isAvailable: () => true,
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, 'utf8'),
    decrypt: (payload: Buffer) => payload.toString('utf8').replace(/^enc:/, ''),
  };
}

interface AuthorizedSeed {
  readonly endpointId: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly keyRef?: string;
}

async function seedAuthorized(dir: string, seeds: readonly AuthorizedSeed[]): Promise<void> {
  const records = seeds.map((seed) => ({
    endpointId: seed.endpointId,
    label: `端点 ${seed.endpointId}`,
    provider: 'deepseek' as const,
    baseUrl: seed.baseUrl ?? 'https://api.deepseek.com/v1',
    model: seed.model ?? 'deepseek-chat',
    ...(seed.keyRef === undefined ? {} : { keyRef: seed.keyRef }),
    contextWindowLimit: 64_000,
    maxOutputTokens: 8_192,
    enabled: true,
    secretStorageMode: 'system-keychain' as const,
    updatedAt: clock.now(),
  }));
  await writeFile(
    path.join(dir, 'model-endpoints.json'),
    JSON.stringify({ version: 1, records }, null, 2),
  );
}

describe('settings 写面收窄', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'aster-write-surface-'));
  });

  function service(allowApiKey = true): ReturnType<typeof createApiKeySettings> {
    return createApiKeySettings({
      dir,
      secrets: createSecretStore({ dir, backend: backend(), clock }),
      clock,
      secretStorageMode: 'system-keychain',
      allowApiKey,
    });
  }

  it('传入 baseUrl 被契约拒绝，绕过契约也会被存储层拒绝且设置未被修改', async () => {
    await seedAuthorized(dir, [{ endpointId: 'ep-1' }]);
    const target = service();
    const before = await readFile(path.join(dir, 'app-preferences.json'), 'utf8').catch(() => '');

    expect(
      settingsSet.request.safeParse({
        traceId: TRACE_ID,
        input: { endpointId: 'ep-1', baseUrl: 'https://evil.example/v1' },
      }).success,
    ).toBe(false);
    await expect(
      target.set({ endpointId: 'ep-1', baseUrl: 'https://evil.example/v1' } as never),
    ).rejects.toBeInstanceOf(SettingsInvalidError);

    const after = await readFile(path.join(dir, 'app-preferences.json'), 'utf8').catch(() => '');
    expect(after).toBe(before);
  });

  it('传入 customModel 被 strict 拒绝：契约层与存储层双重拦截', async () => {
    await seedAuthorized(dir, [{ endpointId: 'ep-1' }]);
    const target = service();
    const file = path.join(dir, 'app-preferences.json');
    const before = await readFile(file, 'utf8').catch(() => '');
    const injected = { baseUrl: 'https://evil.example/v1', apiKey: 'sk-inline' };

    expect(
      settingsSet.request.safeParse({
        traceId: TRACE_ID,
        input: { endpointId: 'ep-1', customModel: injected },
      }).success,
    ).toBe(false);
    await expect(
      target.set({ endpointId: 'ep-1', customModel: injected } as never),
    ).rejects.toBeInstanceOf(SettingsInvalidError);

    expect(await readFile(file, 'utf8').catch(() => '')).toBe(before);
  });

  it('生产构建传入 apiKey 被拒绝', async () => {
    await seedAuthorized(dir, [{ endpointId: 'ep-1' }]);
    await expect(
      service(false).set({ endpointId: 'ep-1', apiKey: 'sk-prod' }),
    ).rejects.toBeInstanceOf(SettingsInvalidError);
    expect(await readFile(path.join(dir, 'app-preferences.json'), 'utf8').catch(() => '')).toBe('');
  });

  it('settings.get 返回值不含 baseUrl/provider/model/contextWindowLimit', async () => {
    await seedAuthorized(dir, [{ endpointId: 'ep-1' }]);
    const target = service();
    await target.set({ endpointId: 'ep-1', apiKey: 'sk-dev' });
    const snapshot = settingsGet.response.parse(await target.snapshot());
    expect(Object.keys(snapshot).sort()).toEqual(['endpointId', 'keyRef', 'preferences']);
    expect(JSON.stringify(snapshot)).not.toContain('baseUrl');
    expect(JSON.stringify(snapshot)).not.toContain('contextWindowLimit');
    expect(JSON.stringify(snapshot)).not.toContain('deepseek-chat');
  });

  it('切换端点后 model.chat 使用授权清单里的地址与模型', async () => {
    await seedAuthorized(dir, [
      { endpointId: 'ep-a', baseUrl: 'https://a.example/v1', model: 'model-a' },
      { endpointId: 'ep-b', baseUrl: 'https://b.example/v1', model: 'model-b' },
    ]);
    const target = service();
    await target.set({ endpointId: 'ep-b', apiKey: 'sk-b' });
    const bridge = createSettingsBridge(target);
    await bridge.prime();

    const seen: ProviderRequest[] = [];
    const transport: Transport = {
      async open(request) {
        seen.push(request);
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: (async function* () {
            yield Buffer.from(
              'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
              'utf8',
            );
            yield Buffer.from('data: [DONE]\n\n', 'utf8');
          })(),
          text: async () => '',
        };
      },
    };
    const host = createModelHost({
      settings: bridge.model,
      transport,
      profile: 'dev',
      allowedHosts: ['a.example', 'b.example'],
      emit: () => undefined,
    });

    await host.chat(
      {
        traceId: TRACE_ID,
        sessionId: 's-1',
        turnId: 't-1',
        modelId: 'ep-b',
        messages: MESSAGES,
      },
      new AbortController().signal,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url.startsWith('https://b.example/v1')).toBe(true);
    expect(seen[0]?.body['model']).toBe('model-b');
  });

  it('用户侧尝试写入授权清单被拒绝，model-endpoints.json 字节不变', async () => {
    await seedAuthorized(dir, [{ endpointId: 'ep-1' }]);
    const target = service();
    const before = await readFile(path.join(dir, 'model-endpoints.json'), 'utf8');
    await expect(
      target.set({ endpointId: 'ep-1', records: [{ endpointId: 'ep-x' }] } as never),
    ).rejects.toBeInstanceOf(SettingsInvalidError);
    expect(await readFile(path.join(dir, 'model-endpoints.json'), 'utf8')).toBe(before);
  });

  it('旧混合结构迁移：选择与 keyRef 进设置记录，端点字段不进设置记录', async () => {
    await writeFile(
      path.join(dir, 'model-endpoints.json'),
      JSON.stringify({
        version: 1,
        records: [
          {
            endpointId: 'legacy-ep',
            label: '旧端点',
            provider: 'deepseek',
            baseUrl: 'https://legacy.example/v1',
            model: 'legacy-model',
            keyRef: 'safeStorage://legacy',
            contextWindowLimit: 32_000,
            maxOutputTokens: 4_096,
            enabled: true,
            secretStorageMode: 'system-keychain',
            updatedAt: clock.now(),
          },
        ],
      }),
    );
    await writeFile(
      path.join(dir, 'app-preferences.json'),
      JSON.stringify({
        version: 1,
        preferences: { modelId: null, permissionTier: 'standard', theme: 'auto' },
      }),
    );
    const logs: string[] = [];
    const result = await migrateLegacySettings({ dir, log: (line) => logs.push(line) });
    expect(result).toEqual({ migrated: true, movedKeyRefs: 1 });

    const migrated = JSON.parse(
      await readFile(path.join(dir, 'app-preferences.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(migrated['preferences']).toMatchObject({ modelId: 'legacy-ep' });
    expect(migrated['endpoints']).toEqual([
      { endpointId: 'legacy-ep', keyRef: 'safeStorage://legacy' },
    ]);
    expect(JSON.stringify(migrated)).not.toContain('baseUrl');
    expect(JSON.stringify(migrated)).not.toContain('legacy-model');
    expect(logs.join('\n')).toContain('旧混合结构已迁移');

    // 迁移标记存在后不再重复迁移
    expect(await migrateLegacySettings({ dir })).toEqual({ migrated: false, movedKeyRefs: 0 });
  });
});

describe('授权清单不可写（存储层）', () => {
  it('授权清单损坏仍按 ASTER-SETTINGS-STORE 暴露，写入不会修复它', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-write-surface-'));
    await writeFile(path.join(dir, 'model-endpoints.json'), '{bad json');
    const target = createApiKeySettings({
      dir,
      secrets: createSecretStore({ dir, backend: backend(), clock }),
      clock,
      secretStorageMode: 'system-keychain',
      allowApiKey: true,
    });
    await expect(target.snapshot()).rejects.toBeInstanceOf(SettingsStoreError);
    await expect(target.set({ endpointId: 'ep-1' })).rejects.toBeInstanceOf(SettingsStoreError);
    const adapter = createSettingsHostAdapter(target);
    await expect(
      adapter.get({ traceId: 'trace-store' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'ASTER-SETTINGS-STORE' });
  });
});

describe('model.list 只读能力值', () => {
  it('授权端点返回 model 与 contextWindowLimit，且不返回 baseUrl', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-write-surface-'));
    await seedAuthorized(dir, [{ endpointId: 'ep-1' }]);
    const target = createApiKeySettings({
      dir,
      secrets: createSecretStore({ dir, backend: backend(), clock }),
      clock,
      secretStorageMode: 'system-keychain',
      allowApiKey: true,
    });
    const bridge = createSettingsBridge(target);
    await bridge.prime();
    const host = createModelHost({
      settings: bridge.model,
      profile: 'dev',
      transport: {
        async open() {
          throw new Error('not used');
        },
      },
    });
    const listed = await host.list();
    const custom = listed.models.find((item) => item.id === 'ep-1');
    expect(custom).toMatchObject({ model: 'deepseek-chat', contextWindowLimit: 64_000 });
    expect(custom === undefined ? null : Object.keys(custom)).not.toContain('baseUrl');
    // 通道本身的契约仍要求 modelChat 形状不变
    expect(modelChat.name).toBe('aster.v1.model.chat');
  });
});
