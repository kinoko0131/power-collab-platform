/**
 * 密钥存储后端（spec/31 §2.2）。
 *
 * 两种实现，接口完全一致：
 * 1. `createKeychainBackend`：调用 macOS `security` 命令访问系统钥匙串（首选）。
 * 2. `createEncryptedFileBackend`：无钥匙串时降级为加密文件，并携带 `degraded` 标记。
 *
 * 无论哪种实现，密钥都只以明文存在内存中的短生命周期变量里；
 * 本模块不写日志、不进入审计事件。
 *
 * 作者：Sam（@sam）
 */
import { decryptSecret, encryptSecret, type EncryptedEnvelope } from './crypto.js';
import { SettingsError } from './errors.js';
import type { SecretBackend } from './types.js';

export interface CommandRunner {
  run(args: string[]): Promise<{ code: number; stdout: string }>;
}

const DEFAULT_SERVICE = 'com.aster.localagent.model-keys';

/** 系统钥匙串后端；命令失败一律以稳定错误码抛出，由上层决定降级 */
export function createKeychainBackend(
  runner: CommandRunner,
  service = DEFAULT_SERVICE,
): SecretBackend {
  async function read(ref: string): Promise<string | null> {
    const result = await runner.run(['find-generic-password', '-s', service, '-a', ref, '-w']);
    if (result.code !== 0) return null;
    const value = result.stdout.replace(/\r?\n$/, '');
    return value === '' ? null : value;
  }

  return {
    mode: 'system-keychain',
    degraded: false,
    read,
    async write(ref: string, secret: string): Promise<void> {
      const result = await runner.run([
        'add-generic-password',
        '-U',
        '-s',
        service,
        '-a',
        ref,
        '-w',
        secret,
      ]);
      if (result.code !== 0)
        throw new SettingsError('SETTINGS-KEYCHAIN-FAILED', '写入系统钥匙串失败');
    },
    async delete(ref: string): Promise<void> {
      const result = await runner.run(['delete-generic-password', '-s', service, '-a', ref]);
      // 条目不存在（code=44）视为幂等成功
      if (result.code !== 0 && result.code !== 44) {
        throw new SettingsError('SETTINGS-KEYCHAIN-FAILED', '删除钥匙串条目失败');
      }
    },
  };
}

export interface FileIo {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface EncryptedFileOptions {
  dir: string;
  key: Buffer;
}

function safeName(ref: string): string {
  return `${ref.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`;
}

/** 加密文件后端：文件权限由调用方的 FileIo 保证（生产实现写入 0600） */
export function createEncryptedFileBackend(
  io: FileIo,
  options: EncryptedFileOptions,
): SecretBackend {
  function pathOf(ref: string): string {
    return `${options.dir.replace(/\/+$/, '')}/${safeName(ref)}`;
  }

  return {
    mode: 'encrypted-file',
    degraded: true,
    async read(ref: string): Promise<string | null> {
      const raw = await io.read(pathOf(ref));
      if (raw === null) return null;
      let envelope: EncryptedEnvelope;
      try {
        envelope = JSON.parse(raw) as EncryptedEnvelope;
      } catch {
        throw new SettingsError('SETTINGS-SECRET-CORRUPTED', '密钥文件不是合法 JSON');
      }
      if (envelope.mode !== 'encrypted-file') {
        throw new SettingsError('SETTINGS-SECRET-CORRUPTED', '密钥文件缺少降级标记');
      }
      try {
        return decryptSecret(envelope, options.key);
      } catch {
        throw new SettingsError('SETTINGS-SECRET-CORRUPTED', '密钥文件解密失败（可能被篡改）');
      }
    },
    async write(ref: string, secret: string): Promise<void> {
      await io.write(pathOf(ref), JSON.stringify(encryptSecret(secret, options.key)));
    },
    async delete(ref: string): Promise<void> {
      await io.remove(pathOf(ref));
    },
  };
}
