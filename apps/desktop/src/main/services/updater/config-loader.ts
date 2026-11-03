/**
 * 外部依赖配置读取（config/external-deps.manifest.json 的 updater 条目）。
 *
 * 更新源 URL 只能来自配置文件或构建期环境变量，禁止硬编码。
 * 生产公钥由发布流水线写入 keyring 文件；仓库不内置生产公钥。
 *
 * 作者：Sam（@sam）
 */
import { existsSync, readFileSync } from 'node:fs';
import type { TrustedKey } from './manifest.js';

/** 读取发布流水线注入的公钥环；文件缺失返回空环（检查更新会因 KEY-UNKNOWN 拒绝而非崩溃） */
export function loadTrustedKeys(path: string | null): TrustedKey[] {
  if (path === null || !existsSync(path)) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) {
      return [];
    }
    const keys = (parsed as { keys?: unknown }).keys;
    if (!Array.isArray(keys)) {
      return [];
    }
    return keys.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null) return [];
      const keyId = (entry as { keyId?: unknown }).keyId;
      const publicKeyPem = (entry as { publicKeyPem?: unknown }).publicKeyPem;
      if (typeof keyId !== 'string' || typeof publicKeyPem !== 'string') return [];
      return [{ keyId, publicKeyPem }];
    });
  } catch {
    return [];
  }
}

export interface UpdaterRuntimeConfig {
  readonly baseUrl: string;
  readonly channel: string;
  readonly installSizeBytes: number;
  readonly keyringPath: string | null;
}

interface ExternalDepsFile {
  readonly deps?: readonly {
    readonly depId?: unknown;
    readonly kind?: unknown;
    readonly baseUrl?: unknown;
    readonly channel?: unknown;
    readonly installSizeBytes?: unknown;
    readonly keyring?: unknown;
  }[];
}

/** 读取并校验 updater 条目；缺失时返回 null，调用方保持 IPC 未实现 */
export function loadUpdaterConfig(path: string): UpdaterRuntimeConfig | null {
  if (!existsSync(path)) {
    return null;
  }
  let parsed: ExternalDepsFile;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as ExternalDepsFile;
  } catch {
    return null;
  }
  const entry = parsed.deps?.find((dep) => dep.depId === 'updater' && dep.kind === 'update-feed');
  if (
    entry === undefined ||
    typeof entry.baseUrl !== 'string' ||
    !/^https?:\/\//.test(entry.baseUrl) ||
    typeof entry.channel !== 'string' ||
    typeof entry.installSizeBytes !== 'number'
  ) {
    return null;
  }
  return {
    baseUrl: entry.baseUrl,
    channel: entry.channel,
    installSizeBytes: entry.installSizeBytes,
    keyringPath: typeof entry.keyring === 'string' ? entry.keyring : null,
  };
}
