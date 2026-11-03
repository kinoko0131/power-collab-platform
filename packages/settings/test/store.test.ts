/**
 * 设置仓库：密钥只进后端、审计不含明文、变更差异可追溯。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createMemoryAuditSink } from '../src/audit.js';
import { maskSecret } from '../src/mask.js';
import { ModelSettingsStore } from '../src/store.js';
import { SettingsError } from '../src/errors.js';
import type { ModelSettingsInput, SecretBackend, SecretStorageMode } from '../src/types.js';

const SECRET = 'sk-live-0123456789abcdef';

interface TestBackend extends SecretBackend {
  values: Map<string, string>;
}

function memorySecret(mode: SecretStorageMode = 'system-keychain'): TestBackend {
  const values = new Map<string, string>();
  return {
    values,
    mode,
    degraded: mode === 'encrypted-file',
    async read(ref: string): Promise<string | null> {
      return values.get(ref) ?? null;
    },
    async write(ref: string, secret: string): Promise<void> {
      values.set(ref, secret);
    },
    async delete(ref: string): Promise<void> {
      values.delete(ref);
    },
  };
}

function inputOf(overrides: Partial<ModelSettingsInput> = {}): ModelSettingsInput {
  return {
    endpointId: 'dep.deepseek',
    label: 'DeepSeek 官方',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    contextWindowLimit: 65536,
    enabled: true,
    ...overrides,
  };
}

function makeStore(mode: SecretStorageMode = 'system-keychain') {
  const secret = memorySecret(mode);
  const audit = createMemoryAuditSink();
  let tick = 1;
  const store = new ModelSettingsStore({
    secret,
    audit,
    now: () => {
      tick += 1;
      return tick;
    },
    newId: () => `audit-${tick}`,
    storageMode: mode,
  });
  return { store, secret, audit };
}

describe('ModelSettingsStore', () => {
  it('创建端点：密钥入库、记录只有 keyRef、审计不含明文', async () => {
    const { store, secret, audit } = makeStore();
    const record = await store.upsert(inputOf({ apiKey: SECRET }));
    expect(record.keyRef).toBe('model.dep.deepseek.api_key');
    expect(secret.values.get(record.keyRef ?? '')).toBe(SECRET);
    expect(JSON.stringify(record).includes(SECRET)).toBe(false);

    const events = audit.list();
    expect(events.map((event) => event.action)).toEqual([
      'model.api_key.set',
      'model.endpoint.create',
    ]);
    const serialized = JSON.stringify(events);
    expect(serialized.includes(SECRET)).toBe(false);
    expect(serialized).toContain(maskSecret(SECRET));
    expect(events[0]?.changes[0]).toMatchObject({ field: 'apiKey', to: '••••cdef' });
  });

  it('更新端点：字段级差异可追溯，未传密钥时不动后端', async () => {
    const { store, secret, audit } = makeStore();
    await store.upsert(inputOf({ apiKey: SECRET }));
    await store.upsert(inputOf({ model: 'deepseek-reasoner', contextWindowLimit: 131072 }));
    const update = audit.list().find((event) => event.action === 'model.endpoint.update');
    expect(update?.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'model', from: 'deepseek-chat', to: 'deepseek-reasoner' }),
      ]),
    );
    expect(secret.values.get('model.dep.deepseek.api_key')).toBe(SECRET);
  });

  it('删除端点：清除密钥并记录审计', async () => {
    const { store, secret, audit } = makeStore();
    await store.upsert(inputOf({ apiKey: SECRET }));
    await store.remove('dep.deepseek');
    expect(store.get('dep.deepseek')).toBeUndefined();
    expect(secret.values.size).toBe(0);
    expect(audit.list().at(-1)?.action).toBe('model.endpoint.delete');
  });

  it('非法配置被拒绝并留下 rejected 审计', async () => {
    const { store, audit } = makeStore();
    await expect(
      store.upsert(inputOf({ baseUrl: 'http://api.deepseek.com/v1' })),
    ).rejects.toBeInstanceOf(SettingsError);
    const rejected = audit.list().at(-1);
    expect(rejected).toMatchObject({ result: 'rejected', endpointId: 'dep.deepseek' });
  });

  it('解析密钥：无密钥返回 null，未知端点抛错', async () => {
    const { store } = makeStore();
    await store.upsert(inputOf());
    expect(await store.resolveSecret('dep.deepseek')).toBeNull();
    await expect(store.resolveSecret('dep.unknown')).rejects.toMatchObject({
      code: 'SETTINGS-ENDPOINT-NOT-FOUND',
    });
  });

  it('降级存储模式在记录与审计中标明', async () => {
    const { store, audit } = makeStore('encrypted-file');
    const record = await store.upsert(inputOf());
    expect(record.secretStorageMode).toBe('encrypted-file');
    expect(store.degraded).toBe(true);
    expect(audit.list()[0]?.secretStorageMode).toBe('encrypted-file');
  });

  it('遮罩只保留末四位', () => {
    expect(maskSecret(SECRET)).toBe('••••cdef');
    expect(maskSecret('abc')).toBe('••••');
  });
});
