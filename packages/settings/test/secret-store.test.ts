/**
 * 密钥后端：系统钥匙串适配与加密文件降级（无明文落盘）。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createKeychainBackend } from '../src/secret-store.js';
import type { CommandRunner, FileIo } from '../src/secret-store.js';
import { createEncryptedFileBackend } from '../src/secret-store.js';
import { deriveSettingsKey } from '../src/crypto.js';
import { SettingsError } from '../src/errors.js';

const SECRET = 'sk-live-0123456789abcdef';

function memoryIo(): FileIo & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async read(path: string): Promise<string | null> {
      return files.get(path) ?? null;
    },
    async write(path: string, content: string): Promise<void> {
      files.set(path, content);
    },
    async remove(path: string): Promise<void> {
      files.delete(path);
    },
  };
}

describe('系统钥匙串后端', () => {
  it('读写删通过 security 命令完成，读取失败返回 null', async () => {
    const calls: string[][] = [];
    const runner: CommandRunner = {
      async run(args: string[]): Promise<{ code: number; stdout: string }> {
        calls.push(args);
        if (args[0] === 'find-generic-password') return { code: 44, stdout: '' };
        return { code: 0, stdout: '' };
      },
    };
    const backend = createKeychainBackend(runner);
    expect(backend.mode).toBe('system-keychain');
    expect(backend.degraded).toBe(false);
    expect(await backend.read('model.dep.deepseek.api_key')).toBeNull();
    await backend.write('model.dep.deepseek.api_key', SECRET);
    await backend.delete('model.dep.deepseek.api_key');
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain(SECRET);
  });

  it('写入失败抛出稳定错误码', async () => {
    const runner: CommandRunner = {
      async run(): Promise<{ code: number; stdout: string }> {
        return { code: 1, stdout: '' };
      },
    };
    const backend = createKeychainBackend(runner);
    await expect(backend.write('ref', SECRET)).rejects.toBeInstanceOf(SettingsError);
  });
});

describe('加密文件降级后端', () => {
  const key = deriveSettingsKey('device-secret-for-tests-at-least-16');

  it('往返可解密，落盘内容不含明文且带降级标记', async () => {
    const io = memoryIo();
    const backend = createEncryptedFileBackend(io, { dir: '/keys', key });
    expect(backend.mode).toBe('encrypted-file');
    expect(backend.degraded).toBe(true);
    await backend.write('model.dep.deepseek.api_key', SECRET);
    const stored = [...io.files.values()][0] ?? '';
    expect(stored.includes(SECRET)).toBe(false);
    expect(stored).toContain('"degraded":true');
    expect(stored).toContain('"mode":"encrypted-file"');
    expect(await backend.read('model.dep.deepseek.api_key')).toBe(SECRET);
  });

  it('删除后读取返回 null', async () => {
    const io = memoryIo();
    const backend = createEncryptedFileBackend(io, { dir: '/keys', key });
    await backend.write('ref', SECRET);
    await backend.delete('ref');
    expect(await backend.read('ref')).toBeNull();
  });

  it('密文被篡改时抛出 SETTINGS-SECRET-CORRUPTED', async () => {
    const io = memoryIo();
    const backend = createEncryptedFileBackend(io, { dir: '/keys', key });
    await backend.write('ref', SECRET);
    const [path, raw] = [...io.files.entries()][0] ?? ['', ''];
    io.files.set(path, raw.replace(/"data":"[^"]+"/, '"data":"AAAA"'));
    await expect(backend.read('ref')).rejects.toMatchObject({ code: 'SETTINGS-SECRET-CORRUPTED' });
  });
});
