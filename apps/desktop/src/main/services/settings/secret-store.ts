/**
 * API Key 加密存储：safeStorage 加密后落盘，明文只在主进程内短暂存在。
 *
 * 安全约束：
 * - 不存在明文降级：backend 不可用时写入/读取都失败（ASTER-SECRET-UNAVAILABLE）。
 * - 密文被篡改或 Keychain 锁定时读取失败（ASTER-SECRET-DECRYPT），但不删除密文，
 *   用户解锁后可恢复；仅 list() 仍可返回元数据（不含明文）。
 * - 文件权限 0600、目录 0700，原子替换写入。
 *
 * 作者：Sam（@sam）
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type {
  EncryptionBackend,
  SecretEnvelopeEntry,
  SecretFailure,
  SecretMetadata,
  SecretResult,
  SecretStore,
} from './secret-types.js';
import { secretFailure } from './secret-types.js';
import { secretKeyRef } from './api-key-ref.js';

interface SecretEnvelope {
  readonly version: 1;
  readonly backend: string;
  readonly entries: Readonly<Record<string, SecretEnvelopeEntry>>;
}

export interface SecretStoreOptions {
  readonly dir: string;
  readonly backend: EncryptionBackend;
  readonly clock: { now(): number };
  readonly fileName?: string;
}

function fingerprintOf(plaintext: string, backend: string): string {
  return createHash('sha256').update(`${backend}:${plaintext}`).digest('hex').slice(0, 12);
}

function keyRefOf(id: string): string {
  return secretKeyRef(id);
}

function metadataOf(id: string, entry: SecretEnvelopeEntry): SecretMetadata {
  return {
    id,
    keyRef: keyRefOf(id),
    algorithm: entry.algorithm,
    backend: entry.backend,
    fingerprint: entry.fingerprint,
    updatedAt: entry.updatedAt,
    bytes: entry.bytes,
  };
}

function emptyEnvelope(backend: string): SecretEnvelope {
  return { version: 1, backend, entries: {} };
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
  await chmod(file, 0o600);
}

class SecretCorruptError extends Error {
  readonly failure: ReturnType<typeof secretFailure>;

  constructor(message: string) {
    super(message);
    this.name = 'SecretCorruptError';
    this.failure = secretFailure('ASTER-SECRET-DECRYPT', message);
  }
}

export function createSecretStore(options: SecretStoreOptions): SecretStore {
  const file = path.join(options.dir, options.fileName ?? 'encrypted-secrets.json');
  let queue: Promise<unknown> = Promise.resolve();

  function serialise<T>(operation: () => Promise<T>): Promise<T> {
    const next = queue.then(operation, operation);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function run<T>(operation: () => Promise<SecretResult<T>>): Promise<SecretResult<T>> {
    return serialise(async () => {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof SecretCorruptError) return error.failure;
        throw error;
      }
    });
  }

  async function load(): Promise<SecretEnvelope> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return emptyEnvelope(options.backend.name);
      throw error;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed !== 'object' || parsed === null) throw new Error('envelope');
      const record = parsed as Record<string, unknown>;
      if (record['version'] !== 1) throw new Error('version');
      const entries = record['entries'];
      if (typeof entries !== 'object' || entries === null) throw new Error('entries');
      return {
        version: 1,
        backend: typeof record['backend'] === 'string' ? record['backend'] : options.backend.name,
        entries: entries as Record<string, SecretEnvelopeEntry>,
      };
    } catch {
      throw new SecretCorruptError('加密存储文件损坏，无法读取');
    }
  }

  async function persist(envelope: SecretEnvelope): Promise<void> {
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    await writeAtomic(file, JSON.stringify(envelope));
  }

  function unavailable(): SecretFailure {
    return secretFailure('ASTER-SECRET-UNAVAILABLE', '系统密钥保护不可用');
  }

  return {
    put(id, plaintext): Promise<SecretResult<SecretMetadata>> {
      return run(async () => {
        if (!options.backend.isAvailable()) return unavailable();
        const envelope = await load();
        const encrypted = options.backend.encrypt(plaintext);
        const entry: SecretEnvelopeEntry = {
          algorithm: 'aes-256-gcm-safeStorage',
          backend: options.backend.name,
          ciphertext: encrypted.toString('base64'),
          fingerprint: fingerprintOf(plaintext, options.backend.name),
          updatedAt: options.clock.now(),
          bytes: encrypted.byteLength,
        };
        await persist({
          version: 1,
          backend: options.backend.name,
          entries: { ...envelope.entries, [id]: entry },
        });
        return { ok: true, value: metadataOf(id, entry) };
      });
    },

    get(id): Promise<SecretResult<string | null>> {
      return run(async () => {
        const envelope = await load();
        const entry = envelope.entries[id];
        if (entry === undefined) return { ok: true, value: null };
        if (!options.backend.isAvailable()) return unavailable();
        if (entry.backend !== options.backend.name) {
          return secretFailure('ASTER-SECRET-DECRYPT', '密钥由其他后端加密，当前环境无法解密');
        }
        try {
          const payload = Buffer.from(entry.ciphertext, 'base64');
          const plaintext = options.backend.decrypt(payload);
          if (fingerprintOf(plaintext, entry.backend) !== entry.fingerprint) {
            return secretFailure('ASTER-SECRET-DECRYPT', '密文校验失败');
          }
          return { ok: true, value: plaintext };
        } catch {
          return secretFailure('ASTER-SECRET-DECRYPT', '系统密钥库不可用或密文已被篡改');
        }
      });
    },

    rotate(id, plaintext): Promise<SecretResult<{ metadata: SecretMetadata; rotated: boolean }>> {
      return run(async () => {
        if (!options.backend.isAvailable()) return unavailable();
        const envelope = await load();
        const encrypted = options.backend.encrypt(plaintext);
        const entry: SecretEnvelopeEntry = {
          algorithm: 'aes-256-gcm-safeStorage',
          backend: options.backend.name,
          ciphertext: encrypted.toString('base64'),
          fingerprint: fingerprintOf(plaintext, options.backend.name),
          updatedAt: options.clock.now(),
          bytes: encrypted.byteLength,
        };
        const rotated = envelope.entries[id] !== undefined;
        await persist({
          version: 1,
          backend: options.backend.name,
          entries: { ...envelope.entries, [id]: entry },
        });
        return { ok: true, value: { metadata: metadataOf(id, entry), rotated } };
      });
    },

    delete(id): Promise<SecretResult<{ deleted: boolean }>> {
      return run(async (): Promise<SecretResult<{ deleted: boolean }>> => {
        const envelope = await load();
        if (envelope.entries[id] === undefined) return { ok: true, value: { deleted: false } };
        const entries = { ...envelope.entries };
        delete entries[id];
        await persist({ version: 1, backend: options.backend.name, entries });
        return { ok: true, value: { deleted: true } };
      });
    },

    list(): Promise<SecretResult<readonly SecretMetadata[]>> {
      return run(async () => {
        const envelope = await load();
        return {
          ok: true,
          value: Object.entries(envelope.entries).map(([id, entry]) => metadataOf(id, entry)),
        };
      });
    },
  };
}
