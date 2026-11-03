/**
 * safeStorage 加密存储 + 设置服务验证：往返、轮换、篡改、Keychain 不可用/锁定。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { EncryptionBackend } from './secret-types.js';
import { createSecretStore } from './secret-store.js';
import {
  SecretOperationError,
  SettingsStoreError,
  createSettingsHostAdapter,
  createSettingsService,
} from './api-key-settings.js';

interface BackendState {
  available: boolean;
  locked: boolean;
}

function createTestBackend(
  state: BackendState = { available: true, locked: false },
): EncryptionBackend {
  const key = Buffer.alloc(32, 7);
  return {
    name: 'test.aes-gcm',
    isAvailable: (): boolean => state.available,
    encrypt: (plaintext: string): Buffer => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    decrypt: (payload: Buffer): string => {
      if (state.locked) throw new Error('keychain locked');
      const iv = payload.subarray(0, 12);
      const tag = payload.subarray(12, 28);
      const ciphertext = payload.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    },
  };
}

const clock = { now: (): number => 1_700_000_000_000 };

async function makeDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'aster-secrets-'));
}

describe('SecretStore', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeDir();
  });

  it('写入后可读回，落盘只有密文且权限 0600', async () => {
    const store = createSecretStore({ dir, backend: createTestBackend(), clock });
    const written = await store.put('api-key.deepseek', 'plain-secret-value-one');
    expect(written.ok).toBe(true);
    expect(await store.get('api-key.deepseek')).toEqual({
      ok: true,
      value: 'plain-secret-value-one',
    });
    const file = path.join(dir, 'encrypted-secrets.json');
    const text = await readFile(file, 'utf8');
    expect(text).not.toContain('plain-secret-value-one');
    expect(JSON.parse(text)).toMatchObject({ version: 1, backend: 'test.aes-gcm' });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('缺失条目返回 null，list 只暴露元数据', async () => {
    const store = createSecretStore({ dir, backend: createTestBackend(), clock });
    expect(await store.get('missing')).toEqual({ ok: true, value: null });
    await store.put('api-key.a', 'plain-a-123456');
    const listed = await store.list();
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value).toHaveLength(1);
      expect(listed.value[0]?.keyRef).toContain('safeStorage://');
      expect(JSON.stringify(listed.value)).not.toContain('plain-a-123456');
    }
  });

  it('轮换覆盖旧值，删除幂等', async () => {
    const store = createSecretStore({ dir, backend: createTestBackend(), clock });
    const first = await store.rotate('api-key.b', 'old-value-1');
    expect(first).toEqual(
      expect.objectContaining({ ok: true, value: expect.objectContaining({ rotated: false }) }),
    );
    const second = await store.rotate('api-key.b', 'new-value-2');
    expect(second.ok && second.value.rotated).toBe(true);
    expect(await store.get('api-key.b')).toEqual({ ok: true, value: 'new-value-2' });
    expect(await store.delete('api-key.b')).toEqual({ ok: true, value: { deleted: true } });
    expect(await store.delete('api-key.b')).toEqual({ ok: true, value: { deleted: false } });
  });

  it('密文被篡改 → ASTER-SECRET-DECRYPT，且不删除条目', async () => {
    const store = createSecretStore({ dir, backend: createTestBackend(), clock });
    await store.put('api-key.c', 'secret-c-value');
    const file = path.join(dir, 'encrypted-secrets.json');
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      entries: Record<string, { ciphertext: string }>;
    };
    const entry = envelope.entries['api-key.c'];
    if (entry === undefined) throw new Error('missing entry');
    const buffer = Buffer.from(entry.ciphertext, 'base64');
    buffer[buffer.length - 1] = (buffer[buffer.length - 1] ?? 0) ^ 0xff;
    entry.ciphertext = buffer.toString('base64');
    await writeFile(file, JSON.stringify(envelope));
    const read = await store.get('api-key.c');
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.code).toBe('ASTER-SECRET-DECRYPT');
    expect((await store.list()).ok).toBe(true);
  });

  it('后端不匹配与存储损坏都返回 DECRYPT', async () => {
    const store = createSecretStore({ dir, backend: createTestBackend(), clock });
    await store.put('api-key.d', 'secret-d-value');
    const file = path.join(dir, 'encrypted-secrets.json');
    const envelope = JSON.parse(await readFile(file, 'utf8')) as {
      entries: Record<string, { backend: string }>;
    };
    const entry = envelope.entries['api-key.d'];
    if (entry === undefined) throw new Error('missing entry');
    entry.backend = 'other.backend';
    await writeFile(file, JSON.stringify(envelope));
    const mismatch = await store.get('api-key.d');
    expect(mismatch.ok ? 'ok' : mismatch.code).toBe('ASTER-SECRET-DECRYPT');

    await writeFile(file, '{not json');
    const corrupted = await store.list();
    expect(corrupted.ok ? 'ok' : corrupted.code).toBe('ASTER-SECRET-DECRYPT');
  });

  it('Keychain 锁定：读取失败但保留密文；解锁后可恢复', async () => {
    const state: BackendState = { available: true, locked: false };
    const store = createSecretStore({ dir, backend: createTestBackend(state), clock });
    await store.put('api-key.e', 'secret-e-value');
    state.locked = true;
    const locked = await store.get('api-key.e');
    expect(locked.ok ? 'ok' : locked.code).toBe('ASTER-SECRET-DECRYPT');
    state.locked = false;
    expect(await store.get('api-key.e')).toEqual({ ok: true, value: 'secret-e-value' });
  });

  it('Keychain 不可用：读/写/轮换拒绝，删除与列举仍可用', async () => {
    const state: BackendState = { available: true, locked: false };
    const store = createSecretStore({ dir, backend: createTestBackend(state), clock });
    await store.put('api-key.f', 'existing-value');
    state.available = false;
    for (const result of [
      await store.put('api-key.f', 'x'),
      await store.get('api-key.f'),
      await store.rotate('api-key.f', 'y'),
    ]) {
      expect(result.ok ? 'ok' : result.code).toBe('ASTER-SECRET-UNAVAILABLE');
    }
    const listed = await store.list();
    expect(listed.ok && listed.value.length).toBe(1);
    expect(await store.delete('api-key.f')).toEqual({ ok: true, value: { deleted: true } });
  });
});

describe('SettingsService', () => {
  let dir: string;
  let state: BackendState;

  beforeEach(async () => {
    dir = await makeDir();
    state = { available: true, locked: false };
  });

  function service(): ReturnType<typeof createSettingsService> {
    const secrets = createSecretStore({ dir, backend: createTestBackend(state), clock });
    return createSettingsService({
      dir,
      secrets,
      clock,
      secretStorageMode: 'system-keychain',
    });
  }

  it('保存 apiKey 后快照/设置文件/审计均无明文，主进程可读回', async () => {
    const target = service();
    const saved = await target.save({
      endpointId: 'deepseek-main',
      label: '主力模型',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'plain-secret-value-two',
      contextWindowLimit: 64_000,
      enabled: true,
    });
    expect(saved.record.keyRef).toContain('safeStorage://');
    expect(saved.changedFields).toContain('endpointId');
    const snapshot = await target.snapshot();
    expect(JSON.stringify(snapshot)).not.toContain('plain-secret-value-two');
    const settingsText = await readFile(path.join(dir, 'model-endpoints.json'), 'utf8');
    const auditText = await readFile(path.join(dir, 'settings-audit.jsonl'), 'utf8');
    expect(settingsText).not.toContain('plain-secret-value-two');
    expect(auditText).not.toContain('plain-secret-value-two');
    expect(await target.readApiKey('deepseek-main')).toEqual({
      ok: true,
      value: 'plain-secret-value-two',
    });
  });

  it('不带 apiKey 的保存保留 keyRef，带 apiKey 时轮换', async () => {
    const target = service();
    const base = {
      endpointId: 'ep-1',
      label: 'A',
      provider: 'openai-compatible' as const,
      baseUrl: 'https://example.com/v1',
      model: 'm1',
      contextWindowLimit: 8192,
      enabled: true,
    };
    await target.save({ ...base, apiKey: 'key-one-value' });
    const kept = await target.save({ ...base, label: 'B' });
    expect(kept.record.keyRef).toBeDefined();
    expect(await target.readApiKey('ep-1')).toEqual({ ok: true, value: 'key-one-value' });
    const rotated = await target.save({ ...base, apiKey: 'key-two-value' });
    expect(rotated.record.keyRef).toBeDefined();
    expect(await target.readApiKey('ep-1')).toEqual({ ok: true, value: 'key-two-value' });
  });

  it('Keychain 不可用/锁定：save 抛 SecretOperationError，host 适配器转 AppError', async () => {
    state.available = false;
    const target = service();
    await expect(
      target.save({
        endpointId: 'ep-2',
        label: 'A',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'm',
        apiKey: 'key-value',
        contextWindowLimit: 8192,
        enabled: true,
      }),
    ).rejects.toBeInstanceOf(SecretOperationError);

    const adapter = createSettingsHostAdapter(target);
    await expect(
      adapter.save(
        {
          traceId: 'trace-secret',
          input: {
            endpointId: 'ep-2',
            label: 'A',
            provider: 'deepseek',
            baseUrl: 'https://api.deepseek.com/v1',
            model: 'm',
            apiKey: 'key-value',
            contextWindowLimit: 8192,
            enabled: true,
          },
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'ASTER-SECRET-UNAVAILABLE', traceId: 'trace-secret' });

    state.available = true;
    state.locked = false;
    const placeholder = await target.save({
      endpointId: 'ep-1',
      label: 'A',
      provider: 'openai-compatible',
      baseUrl: 'https://example.com/v1',
      model: 'm',
      apiKey: 'locked-probe-value',
      contextWindowLimit: 8192,
      enabled: true,
    });
    expect(placeholder.record.keyRef).toBeDefined();
    state.locked = true;
    const locked = await target.readApiKey('ep-1');
    expect(locked.ok ? 'ok' : locked.code).toBe('ASTER-SECRET-DECRYPT');
  });

  it('设置文件损坏时 host 适配器返回 ASTER-SETTINGS-STORE', async () => {
    await writeFile(path.join(dir, 'model-endpoints.json'), '{bad json');
    const target = service();
    await expect(target.snapshot()).rejects.toBeInstanceOf(SettingsStoreError);
    const adapter = createSettingsHostAdapter(target);
    await expect(
      adapter.get({ traceId: 'trace-store' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'ASTER-SETTINGS-STORE', traceId: 'trace-store' });
  });

  it('已取消信号直接拒绝，不触碰存储', async () => {
    const target = service();
    const adapter = createSettingsHostAdapter(target);
    const controller = new AbortController();
    controller.abort();
    await expect(adapter.get({ traceId: 't' }, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
