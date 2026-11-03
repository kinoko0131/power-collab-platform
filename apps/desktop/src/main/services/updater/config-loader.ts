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
import { UpdaterError } from './updater-error.js';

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
  /** 清单按 envName 解析后的模式；mock 仅允许出现在 development/test */
  readonly mode: 'mock' | 'real' | 'deferred';
}

export type DepEnvName = 'development' | 'test' | 'production' | 'default';
export type DepMode = 'mock' | 'real' | 'deferred';

const DEP_MODES: readonly DepMode[] = ['mock', 'real', 'deferred'];
const DEP_ENV_NAMES: readonly DepEnvName[] = ['development', 'test', 'production', 'default'];

/** 运行形态决定 envName：打包态恒为 production，未打包取 ASTER_ENV（缺省 development） */
export function resolveEnvName(isPackaged: boolean, rawEnv?: string): DepEnvName {
  if (isPackaged) return 'production';
  return rawEnv !== undefined && (DEP_ENV_NAMES as readonly string[]).includes(rawEnv)
    ? (rawEnv as DepEnvName)
    : 'development';
}

interface DepEntry {
  readonly depId?: unknown;
  readonly kind?: unknown;
  readonly adapterRef?: unknown;
  readonly modes?: unknown;
  readonly baseUrl?: unknown;
  readonly channel?: unknown;
  readonly installSizeBytes?: unknown;
  readonly keyring?: unknown;
}

interface ExternalDepsFile {
  readonly deps?: readonly DepEntry[];
}

/** 校验 v0.2 modes 四键表；违规抛 ASTER-DEP-MODE-ILLEGAL（启动期 fail-closed） */
function resolveMode(modes: unknown, envName: DepEnvName): DepMode {
  if (typeof modes !== 'object' || modes === null) {
    throw new UpdaterError(
      'ASTER-DEP-MODE-ILLEGAL',
      'ASTER-DEP-MODE-ILLEGAL：外部依赖清单 modes 非法（production/default 不得为 mock）',
    );
  }
  const table = modes as Record<string, unknown>;
  for (const name of DEP_ENV_NAMES) {
    if (typeof table[name] !== 'string' || !DEP_MODES.includes(table[name] as DepMode)) {
      throw new UpdaterError(
        'ASTER-DEP-MODE-ILLEGAL',
        'ASTER-DEP-MODE-ILLEGAL：外部依赖清单 modes 非法（production/default 不得为 mock）',
      );
    }
  }
  if (table['production'] === 'mock' || table['default'] === 'mock') {
    throw new UpdaterError(
      'ASTER-DEP-MODE-ILLEGAL',
      'ASTER-DEP-MODE-ILLEGAL：外部依赖清单 modes 非法（production/default 不得为 mock）',
    );
  }
  const resolved = (table[envName] ?? table['default']) as DepMode;
  if (envName === 'production' && resolved === 'mock') {
    throw new UpdaterError(
      'ASTER-DEP-MODE-ILLEGAL',
      'ASTER-DEP-MODE-ILLEGAL：外部依赖清单 modes 非法（production/default 不得为 mock）',
    );
  }
  return resolved;
}

/** 读取并校验 updater 条目；缺失/非法返回 null，调用方保持 fail-closed（不得提示"已是最新"） */
export function loadUpdaterConfig(
  path: string,
  envName: DepEnvName = 'development',
): UpdaterRuntimeConfig | null {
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
    (entry as { adapterRef?: unknown }).adapterRef !== '@aster/desktop/updater' ||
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
    mode: resolveMode(entry.modes, envName),
  };
}
