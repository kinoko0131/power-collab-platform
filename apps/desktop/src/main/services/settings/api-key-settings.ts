/**
 * 设置服务：端点记录 + 应用偏好；记录落盘不含明文，apiKey 只进 safeStorage。
 *
 * 契约对齐 packages/contracts/src/ipc/host.ts 的 settings.get/set（K1 超集形状）：
 * - get 返回 `preferences` 与 `records`，其中只有 keyRef（safeStorage://...），永远没有 apiKey；
 * - set 的 `input.apiKey` 只用于写入密钥库，不落设置文件、不落审计；
 * - set 同时支持偏好分支（`input.preferences`）与端点分支（扁平端点字段），两者至少提供一类。
 *
 * 作者：Sam（@sam）
 */
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AppPreferencesSchema, createAppError } from '@aster/contracts';
import type {
  AppPreferences,
  SettingsSaveResult,
  SettingsSetInput,
  SettingsSnapshot,
} from '@aster/contracts';

import type { SecretResult, SecretStore } from './secret-types.js';

export interface SettingsRecord {
  readonly endpointId: string;
  readonly label: string;
  readonly provider: 'deepseek' | 'openai-compatible';
  readonly baseUrl: string;
  readonly model: string;
  readonly keyRef?: string;
  readonly contextWindowLimit: number;
  readonly maxOutputTokens: number;
  readonly enabled: boolean;
  readonly secretStorageMode: 'system-keychain' | 'encrypted-file';
  readonly updatedAt: number;
}

interface SettingsFile {
  readonly version: 1;
  readonly records: readonly SettingsRecord[];
}

/** 应用偏好单独落盘，避免混入 model-endpoints.json 破坏既有版本结构 */
interface PreferencesFile {
  readonly version: 1;
  readonly preferences: AppPreferences;
}

/** 未写入偏好时的默认值：未选模型、标准档、跟随系统主题 */
const DEFAULT_PREFERENCES: AppPreferences = {
  modelId: null,
  permissionTier: 'standard',
  theme: 'auto',
};

/** 偏好写入在审计中的固定主体标识（偏好没有 endpointId） */
const PREFERENCES_AUDIT_SUBJECT = 'app.preferences';

export interface SettingsServiceOptions {
  readonly dir: string;
  readonly secrets: SecretStore;
  readonly clock: { now(): number };
  readonly secretStorageMode: 'system-keychain' | 'encrypted-file';
}

/** K3 设置服务（密钥只进 safeStorage）：端点记录 + 应用偏好，与 M3 的 AppSettings 明确区分 */
export interface ApiKeySettings {
  snapshot(): Promise<SettingsSnapshot>;
  set(input: SettingsSetInput): Promise<SettingsSaveResult>;
  /** 仅供主进程模型网关取用；禁止把返回值放入任何 IPC 响应 */
  readApiKey(endpointId: string): Promise<SecretResult<string | null>>;
}

export class SettingsStoreError extends Error {
  constructor() {
    super('设置存储不可读');
    this.name = 'SettingsStoreError';
  }
}

/** 契约 refine 之外的兜底：绕过 schema 直接调用时也必须拒绝残缺端点字段 */
export class SettingsInvalidError extends Error {
  constructor() {
    super('设置写入缺少 preferences 或完整的端点字段');
    this.name = 'SettingsInvalidError';
  }
}

export class SecretOperationError extends Error {
  readonly code: 'ASTER-SECRET-UNAVAILABLE' | 'ASTER-SECRET-DECRYPT';
  readonly secretId: string;

  constructor(code: 'ASTER-SECRET-UNAVAILABLE' | 'ASTER-SECRET-DECRYPT', secretId: string) {
    super(code);
    this.name = 'SecretOperationError';
    this.code = code;
    this.secretId = secretId;
  }
}

function secretIdFor(endpointId: string): string {
  return `api-key.${endpointId}`;
}

function parseSettingsFile(text: string): SettingsFile {
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null) throw new Error('settings');
  const record = parsed as Record<string, unknown>;
  const records = record['records'];
  if (record['version'] !== 1 || !Array.isArray(records)) throw new Error('settings');
  return { version: 1, records: records as SettingsRecord[] };
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

export function createApiKeySettings(options: SettingsServiceOptions): ApiKeySettings {
  const file = path.join(options.dir, 'model-endpoints.json');
  const preferencesFile = path.join(options.dir, 'app-preferences.json');
  const auditFile = path.join(options.dir, 'settings-audit.jsonl');

  async function load(): Promise<readonly SettingsRecord[]> {
    try {
      return parseSettingsFile(await readFile(file, 'utf8')).records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new SettingsStoreError();
    }
  }

  async function loadPreferences(): Promise<AppPreferences> {
    try {
      const parsed = JSON.parse(await readFile(preferencesFile, 'utf8')) as unknown;
      const record = parsed as Record<string, unknown>;
      const preferences = AppPreferencesSchema.safeParse(record['preferences']);
      if (record['version'] !== 1 || !preferences.success) throw new Error('preferences');
      return preferences.data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return DEFAULT_PREFERENCES;
      throw new SettingsStoreError();
    }
  }

  async function persistPreferences(preferences: AppPreferences): Promise<void> {
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    const payload: PreferencesFile = { version: 1, preferences };
    await writeAtomic(preferencesFile, JSON.stringify(payload));
  }

  async function persist(records: readonly SettingsRecord[]): Promise<void> {
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    const payload: SettingsFile = { version: 1, records };
    await writeAtomic(file, JSON.stringify(payload));
  }

  async function audit(entry: {
    readonly endpointId: string;
    readonly changedFields: readonly string[];
    readonly secretAction: 'write' | 'keep' | 'delete' | 'none';
  }): Promise<string> {
    const auditId = `audit-${randomBytes(8).toString('hex')}`;
    // 审计只记录动作与字段名；凭证原值、密文、指纹都不进入审计
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    await appendFile(
      auditFile,
      `${JSON.stringify({
        auditId,
        at: options.clock.now(),
        endpointId: entry.endpointId,
        changedFields: entry.changedFields,
        secretAction: entry.secretAction,
      })}\n`,
      { mode: 0o600 },
    );
    return auditId;
  }

  return {
    async snapshot(): Promise<SettingsSnapshot> {
      return { preferences: await loadPreferences(), records: [...(await load())] };
    },

    async set(input: SettingsSetInput): Promise<SettingsSaveResult> {
      // 偏好分支：补丁式合并，只把真正变化的字段记进 changedFields
      let preferences: AppPreferences | undefined;
      const changedFields: string[] = [];
      if (input.preferences !== undefined) {
        const previous = await loadPreferences();
        const patch = input.preferences;
        // modelId 允许显式 null（表示未选择），不能用 ?? 合并
        const next: AppPreferences = {
          modelId: patch.modelId === undefined ? previous.modelId : patch.modelId,
          permissionTier: patch.permissionTier ?? previous.permissionTier,
          theme: patch.theme ?? previous.theme,
        };
        preferences = next;
        changedFields.push(
          ...Object.keys(input.preferences).filter(
            (key) => previous[key as keyof AppPreferences] !== next[key as keyof AppPreferences],
          ),
        );
        await persistPreferences(next);
      }

      // 端点分支：契约 refine 已保证同组字段齐全，这里再判一次，防止绕过 schema 的调用方写残缺记录
      let record: SettingsRecord | null = null;
      let secretAction: 'write' | 'keep' | 'none' = 'none';
      const {
        endpointId,
        label,
        provider,
        baseUrl,
        model,
        apiKey,
        contextWindowLimit,
        maxOutputTokens,
        enabled,
      } = input;
      if (endpointId !== undefined) {
        if (
          label === undefined ||
          provider === undefined ||
          baseUrl === undefined ||
          model === undefined ||
          contextWindowLimit === undefined ||
          enabled === undefined
        ) {
          throw new SettingsInvalidError();
        }
        const existing = (await load()).find((item) => item.endpointId === endpointId);
        const secretId = secretIdFor(endpointId);
        let keyRef = existing?.keyRef;

        if (apiKey !== undefined) {
          const written = await options.secrets.put(secretId, apiKey);
          if (!written.ok) {
            throw new SecretOperationError(written.code, secretId);
          }
          keyRef = written.value.keyRef;
          secretAction = 'write';
        } else if (existing !== undefined) {
          secretAction = 'keep';
        }

        record = {
          endpointId,
          label,
          provider,
          baseUrl,
          model,
          contextWindowLimit,
          maxOutputTokens: maxOutputTokens ?? Math.min(4096, contextWindowLimit),
          enabled,
          secretStorageMode: options.secretStorageMode,
          updatedAt: options.clock.now(),
          ...(keyRef === undefined ? {} : { keyRef }),
        };
        changedFields.push(
          ...Object.entries(record)
            .filter(
              ([key, value]) =>
                existing === undefined || existing[key as keyof SettingsRecord] !== value,
            )
            .map(([key]) => key),
        );
        await persist([...(await load()).filter((item) => item.endpointId !== endpointId), record]);
      }

      if (preferences === undefined && record === null) {
        throw new SettingsInvalidError();
      }

      // 偏好写入没有端点主体，审计固定记为 app.preferences；审计仍只记录字段名与动作
      const auditId = await audit({
        endpointId: endpointId ?? PREFERENCES_AUDIT_SUBJECT,
        changedFields,
        secretAction,
      });
      return {
        preferences: preferences ?? (await loadPreferences()),
        record,
        changedFields,
        auditId,
      };
    },

    async readApiKey(endpointId: string): Promise<SecretResult<string | null>> {
      return options.secrets.get(secretIdFor(endpointId));
    },
  };
}

/** 与 HostServiceAdapters.settings 的结构一致；由组合根注入，不在 ipc 内实现业务 */
export interface SettingsHostAdapter {
  readonly get: (
    request: { readonly traceId: string },
    signal: AbortSignal,
  ) => Promise<SettingsSnapshot>;
  readonly set: (
    request: { readonly traceId: string; readonly input: SettingsSetInput },
    signal: AbortSignal,
  ) => Promise<SettingsSaveResult>;
}

export function createSettingsHostAdapter(service: ApiKeySettings): SettingsHostAdapter {
  return {
    get: async (request, signal) => {
      signal.throwIfAborted();
      try {
        return await service.snapshot();
      } catch (error) {
        if (error instanceof SettingsStoreError) {
          throw createAppError('ASTER-SETTINGS-STORE', request.traceId);
        }
        throw error;
      }
    },
    set: async (request, signal) => {
      signal.throwIfAborted();
      try {
        return await service.set(request.input);
      } catch (error) {
        if (error instanceof SecretOperationError) {
          throw createAppError(error.code, request.traceId, { secretId: error.secretId });
        }
        if (error instanceof SettingsStoreError) {
          throw createAppError('ASTER-SETTINGS-STORE', request.traceId);
        }
        if (error instanceof SettingsInvalidError) {
          throw createAppError('ASTER-SETTINGS-INVALID', request.traceId);
        }
        throw error;
      }
    },
  };
}
