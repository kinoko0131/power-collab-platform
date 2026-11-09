/**
 * 外部依赖配置读取（config/external-deps.manifest.json 的 updater 条目）。
 *
 * 更新源 URL 只能来自配置文件或构建期环境变量，禁止硬编码。
 * 生产公钥由发布流水线写入 keyring 文件；仓库不内置生产公钥。
 *
 * 作者：Sam（@sam）
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  readonly keyringPath: string | null;
  /** 清单按 envName 解析后的模式；mock 仅允许出现在 development/test */
  readonly mode: 'mock' | 'real' | 'deferred';
}

export interface UpdaterConfigOptions {
  /** 构建期注入的更新源（ASTER_UPDATE_BASE_URL）；real 模式下它是唯一允许的来源 */
  readonly baseUrlEnv?: string | undefined;
}

export type DepEnvName = 'development' | 'test' | 'production' | 'default';
export type DepMode = 'mock' | 'real' | 'deferred';

/**
 * 生成外部依赖清单候选路径（按优先级）。
 *
 * 关键事实：以 `electron dist/main/index.js` 运行时，`app.getAppPath()` 是 `dist/main`，
 * 不是 app root；只查 `appPath/config` 会漏掉 `apps/desktop/config`，导致 updater 未装配。
 * 因此沿 appPath 逐级向上查找，并兜底 cwd；打包态仍优先 process.resourcesPath。
 */
export function externalDepsCandidates(input: {
  readonly envPath?: string | undefined;
  readonly resourcesPath: string;
  readonly appPath: string;
  readonly cwd: string;
}): string[] {
  const manifestName = join('config', 'external-deps.manifest.json');
  const candidates: Array<string | undefined> = [
    input.envPath,
    join(input.resourcesPath, manifestName),
  ];
  let dir = input.appPath;
  for (let level = 0; level < 5; level += 1) {
    candidates.push(join(dir, manifestName));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  candidates.push(join(input.cwd, manifestName));
  return candidates.filter((candidate): candidate is string => candidate !== undefined);
}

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

/**
 * 解析最终更新源。real（生产）模式下环境变量是硬性唯一来源：
 * 缺失或非法即返回 null，由调用方禁用更新（fail-closed），**不得回落到清单值**。
 * mock 模式（仅 development/test）才允许使用清单里的本地 mock 源。
 */
function resolveBaseUrl(
  manifestBaseUrl: string,
  envBaseUrl: string | undefined,
  mode: DepMode,
): string | null {
  if (typeof envBaseUrl === 'string' && /^https?:\/\//.test(envBaseUrl)) {
    return envBaseUrl;
  }
  return mode === 'real' ? null : manifestBaseUrl;
}

/** 读取并校验 updater 条目；缺失/非法返回 null，调用方保持 fail-closed（不得提示"已是最新"） */
export function loadUpdaterConfig(
  path: string,
  envName: DepEnvName = 'development',
  options: UpdaterConfigOptions = {},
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
    typeof entry.channel !== 'string'
  ) {
    return null;
  }
  const mode = resolveMode(entry.modes, envName);
  const baseUrl = resolveBaseUrl(entry.baseUrl, options.baseUrlEnv, mode);
  if (baseUrl === null) {
    // 生产环境没有注入更新源：禁用更新，绝不静默使用清单里的地址
    return null;
  }
  return {
    baseUrl,
    channel: entry.channel,
    keyringPath: typeof entry.keyring === 'string' ? entry.keyring : null,
    mode,
  };
}
