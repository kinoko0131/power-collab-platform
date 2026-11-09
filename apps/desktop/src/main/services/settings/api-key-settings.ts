/**
 * 设置服务：授权端点清单（只读）+ 用户侧设置（选择 / keyRef / 偏好）。
 *
 * 职责拆分：
 * - `model-endpoints.json`：部署预置的授权端点清单，运行期只读，用户侧写入一律拒绝；
 * - `app-preferences.json`：用户侧设置，只落 endpointId + keyRef + 偏好；
 * - apiKey 只进 safeStorage，不落任何设置文件、不落审计。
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
import type { EnterprisePolicyGuard } from '@aster/settings';

import type { SecretResult, SecretStore } from './secret-types.js';
import { isBuiltinEndpointId } from './builtin-endpoints.js';
import { apiKeySecretId, legacyApiKeySecretId } from './api-key-ref.js';
import { isPolicyDenied, toPolicyAppError } from './policy-denial.js';

/** 授权端点清单的记录结构（由部署预置，桌面端不改写） */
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

/** 用户侧记录的端点选择与密钥引用（不含任何运维参数） */
export interface UserEndpointLink {
  readonly endpointId: string;
  readonly keyRef?: string;
}

interface SettingsFile {
  readonly version: 1;
  readonly records: readonly SettingsRecord[];
}

interface PreferencesFile {
  readonly version: 1;
  readonly preferences: AppPreferences;
  readonly endpoints: readonly UserEndpointLink[];
}

/** 未写入偏好时的默认值：未选模型、标准档、跟随系统主题 */
const DEFAULT_PREFERENCES: AppPreferences = {
  modelId: null,
  permissionTier: 'standard',
  theme: 'auto',
};

/** 偏好写入在审计中的固定主体标识（偏好没有 endpointId） */
const PREFERENCES_AUDIT_SUBJECT = 'app.preferences';

/** 用户侧允许写入的字段：运维参数不在其中 */
const USER_WRITABLE_FIELDS: readonly string[] = ['preferences', 'endpointId', 'apiKey'];

export interface SettingsServiceOptions {
  readonly dir: string;
  readonly secrets: SecretStore;
  readonly clock: { now(): number };
  readonly secretStorageMode: 'system-keychain' | 'encrypted-file';
  /** 生产构建拒绝 apiKey 写入；由组合根按构建 profile 注入 */
  readonly allowApiKey: boolean;
  /**
   * 内置端点视同已授权（仅 dev/test 打开）。
   * 内置项不写进部署预置清单，故首次保存默认端点必须走到这条单点规则；
   * 由组合根按同一个运行形态判定注入，避免设置层再猜端口径。
   */
  readonly allowBuiltinEndpoints?: boolean;
  /**
   * 自定义模型端点 ID 来源（`user-endpoints.json` 的内存快照）。
   * 与授权清单在同一次校验里合并，保证“设为当前”不出现假按钮；
   * 不产生第二套授权判断——仍是这一处 `isAuthorized`。
   */
  readonly userEndpointIds?: () => Promise<readonly string[]>;
  /**
   * 企业策略守卫（spec/34 F-SET-06）：由组合根注入同一个实例，
   * 与自定义模型写入面（`model.save/remove`）共用一份裁决，避免两条路径口径漂移。
   * 未注入 = 无后台的单机部署（spec/53 §9：V1 不做组织级锁定），不是"有策略但可绕过"。
   */
  readonly policy?: EnterprisePolicyGuard | undefined;
}

/** K3 设置服务（密钥只进 safeStorage）：授权端点清单 + 用户侧设置 */
export interface ApiKeySettings {
  snapshot(): Promise<SettingsSnapshot>;
  set(input: SettingsSetInput): Promise<SettingsSaveResult>;
  /** 仅供主进程模型网关取用；禁止把返回值放入任何 IPC 响应 */
  readApiKey(endpointId: string): Promise<SecretResult<string | null>>;
  /**
   * 删除该端点的全部密钥（含历史共享 Key 的旧键）。
   * 仅服务层能力；当前 45 通道契约没有删除模型的 IPC，后续设置页接入时直接复用本方法。
   */
  deleteApiKey(endpointId: string): Promise<SecretResult<{ deleted: boolean }>>;
  /** 授权端点清单（只读）；模型列表与 chat 解析的唯一来源 */
  authorizedEndpoints(): Promise<readonly SettingsRecord[]>;
}

export class SettingsStoreError extends Error {
  constructor() {
    super('设置存储不可读');
    this.name = 'SettingsStoreError';
  }
}

/** 契约校验之外的兜底：绕过 schema 直接调用时也必须拒绝运维字段 */
export class SettingsInvalidError extends Error {
  constructor(reason = '设置只允许 preferences/endpointId/apiKey') {
    super(reason);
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

function parseSettingsFile(text: string): SettingsFile {
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null) throw new Error('settings');
  const record = parsed as Record<string, unknown>;
  const records = record['records'];
  if (record['version'] !== 1 || !Array.isArray(records)) throw new Error('settings');
  return { version: 1, records: records as SettingsRecord[] };
}

function parseEndpointLinks(value: unknown): readonly UserEndpointLink[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is UserEndpointLink =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as UserEndpointLink).endpointId === 'string',
  );
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

function settingsFilePath(dir: string): string {
  return path.join(dir, 'model-endpoints.json');
}

function preferencesFilePath(dir: string): string {
  return path.join(dir, 'app-preferences.json');
}

/**
 * 一次性迁移：旧 `model-endpoints.json` 把端点与 keyRef 混在一起。
 * 迁移只把“选择 + keyRef”搬进 app-preferences.json；端点字段留在授权清单，不复制进用户设置。
 * 迁移完成后 `endpoints` 键存在，后续启动不再走这条分支（不保留跨版本兼容层）。
 * 作者：Sam（@sam）
 */
export async function migrateLegacySettings(options: {
  readonly dir: string;
  readonly log?: (line: string) => void;
}): Promise<{ readonly migrated: boolean; readonly movedKeyRefs: number }> {
  let legacy: SettingsFile;
  try {
    legacy = parseSettingsFile(await readFile(settingsFilePath(options.dir), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { migrated: false, movedKeyRefs: 0 };
    }
    throw new SettingsStoreError();
  }

  let rawPreferences: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(await readFile(preferencesFilePath(options.dir), 'utf8')) as unknown;
    if (typeof parsed === 'object' && parsed !== null) {
      rawPreferences = parsed as Record<string, unknown>;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new SettingsStoreError();
  }
  // 已有 endpoints 键 => 迁移已完成，直接跳过
  if (rawPreferences !== null && Array.isArray(rawPreferences['endpoints'])) {
    return { migrated: false, movedKeyRefs: 0 };
  }

  const parsedPreferences = AppPreferencesSchema.safeParse(rawPreferences?.['preferences']);
  let preferences: AppPreferences = parsedPreferences.success
    ? parsedPreferences.data
    : DEFAULT_PREFERENCES;

  const links: UserEndpointLink[] = legacy.records
    .filter((record) => record.keyRef !== undefined)
    .map((record) => ({ endpointId: record.endpointId, keyRef: record.keyRef as string }));
  if (preferences.modelId === null && links.length > 0) {
    preferences = { ...preferences, modelId: links[0]?.endpointId ?? null };
  }

  await mkdir(options.dir, { recursive: true, mode: 0o700 });
  const payload: PreferencesFile = { version: 1, preferences, endpoints: links };
  await writeAtomic(preferencesFilePath(options.dir), JSON.stringify(payload));
  options.log?.(
    `[settings] 旧混合结构已迁移：端点 ${legacy.records.length} 条保留为授权清单；` +
      `迁移 keyRef ${links.length} 条；当前选择 ${preferences.modelId ?? 'none'}`,
  );
  return { migrated: true, movedKeyRefs: links.length };
}

export function createApiKeySettings(options: SettingsServiceOptions): ApiKeySettings {
  const file = settingsFilePath(options.dir);
  const preferencesFile = preferencesFilePath(options.dir);
  const auditFile = path.join(options.dir, 'settings-audit.jsonl');

  async function loadAuthorized(): Promise<readonly SettingsRecord[]> {
    try {
      return parseSettingsFile(await readFile(file, 'utf8')).records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new SettingsStoreError();
    }
  }

  async function loadPreferencesFile(): Promise<PreferencesFile> {
    try {
      const parsed = JSON.parse(await readFile(preferencesFile, 'utf8')) as unknown;
      const record = parsed as Record<string, unknown>;
      const preferences = AppPreferencesSchema.safeParse(record['preferences']);
      if (record['version'] !== 1 || !preferences.success) throw new Error('preferences');
      return {
        version: 1,
        preferences: preferences.data,
        endpoints: parseEndpointLinks(record['endpoints']),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, preferences: DEFAULT_PREFERENCES, endpoints: [] };
      }
      throw new SettingsStoreError();
    }
  }

  async function persistPreferences(
    preferences: AppPreferences,
    endpoints: readonly UserEndpointLink[],
  ): Promise<void> {
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    const payload: PreferencesFile = { version: 1, preferences, endpoints };
    await writeAtomic(preferencesFile, JSON.stringify(payload));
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
      // 授权清单损坏要能被 settings.get 暴露为 ASTER-SETTINGS-STORE
      await loadAuthorized();
      const current = await loadPreferencesFile();
      const keyRef = current.endpoints.find(
        (link) => link.endpointId === current.preferences.modelId,
      )?.keyRef;
      return {
        preferences: current.preferences,
        endpointId: current.preferences.modelId,
        ...(keyRef === undefined ? {} : { keyRef }),
      };
    },

    async set(input: SettingsSetInput): Promise<SettingsSaveResult> {
      // 存储层是最后一道：即使绕过契约，也只接受用户侧字段
      for (const key of Object.keys(input as Record<string, unknown>)) {
        if (!USER_WRITABLE_FIELDS.includes(key)) {
          throw new SettingsInvalidError(`拒绝写入运维字段：${key}`);
        }
      }
      if (input.preferences === undefined && input.endpointId === undefined) {
        throw new SettingsInvalidError();
      }
      if (input.apiKey !== undefined) {
        if (!options.allowApiKey) throw new SettingsInvalidError('生产构建不允许写入密钥');
        if (input.endpointId === undefined)
          throw new SettingsInvalidError('写入密钥必须指定 endpointId');
        // 企业策略锁：锁定端点的凭证属于"被锁定的设置项"，本地改写必须被拒（判据一）。
        // 放在任何 await 之前——写盘后再拒会留下"密钥已换、设置被拒"的半成品。
        options.policy?.guardCredential(input.endpointId);
      }
      // 删除密钥同样是改写锁定项：锁定端点的 Key 不得被本地清掉（与 store.remove 同一判据）。
      // 选择端点（preferences.modelId / endpointId 不带 apiKey）不在此列：
      // "锁定"约束的是该项配置可否被本地改写，不约束"用不用它"，否则锁定等于禁用，
      // 会把产品改成"全都不能写"（spec/45 §4.2「锁定项只读并标注来源」，非「锁定项不可用」）。

      // 授权判定单点：预置清单命中 ∪ 内置端点（仅 dev/test）∪ 用户自定义端点。
      // 三个来源都在 here 的同一次判定内合并，别处不再产生"是否授权"的结论；
      // 内置端点 ID 只在 builtin-endpoints.ts 定义一次，这里不复制列表。
      const authorized = await loadAuthorized();
      const userEndpointIds =
        options.userEndpointIds === undefined ? [] : await options.userEndpointIds();
      const isAuthorized = (endpointId: string): boolean =>
        authorized.some((record) => record.endpointId === endpointId && record.enabled) ||
        (options.allowBuiltinEndpoints === true && isBuiltinEndpointId(endpointId)) ||
        userEndpointIds.includes(endpointId);
      if (input.endpointId !== undefined && !isAuthorized(input.endpointId)) {
        throw new SettingsInvalidError(`端点未授权：${input.endpointId}`);
      }
      if (input.preferences?.modelId != null && !isAuthorized(input.preferences.modelId)) {
        throw new SettingsInvalidError(`端点未授权：${input.preferences.modelId}`);
      }

      const current = await loadPreferencesFile();
      let preferences = current.preferences;
      const changedFields: string[] = [];
      if (input.preferences !== undefined) {
        const patch = input.preferences;
        const next: AppPreferences = {
          modelId: patch.modelId === undefined ? preferences.modelId : patch.modelId,
          permissionTier: patch.permissionTier ?? preferences.permissionTier,
          theme: patch.theme ?? preferences.theme,
        };
        changedFields.push(
          ...Object.keys(patch).filter(
            (key) => preferences[key as keyof AppPreferences] !== next[key as keyof AppPreferences],
          ),
        );
        preferences = next;
      }

      let links = [...current.endpoints];
      let secretAction: 'write' | 'keep' | 'none' = 'none';
      if (input.endpointId !== undefined) {
        const existing = links.find((link) => link.endpointId === input.endpointId);
        let keyRef = existing?.keyRef;
        if (input.apiKey !== undefined) {
          const secretId = apiKeySecretId(input.endpointId);
          const written = await options.secrets.put(secretId, input.apiKey);
          if (!written.ok) throw new SecretOperationError(written.code, secretId);
          keyRef = written.value.keyRef;
          secretAction = 'write';
          changedFields.push('keyRef');
        } else if (existing !== undefined) {
          secretAction = 'keep';
        }
        if (preferences.modelId !== input.endpointId) {
          preferences = { ...preferences, modelId: input.endpointId };
          changedFields.push('modelId');
        }
        links = [
          ...links.filter((link) => link.endpointId !== input.endpointId),
          { endpointId: input.endpointId, ...(keyRef === undefined ? {} : { keyRef }) },
        ];
      }

      await persistPreferences(preferences, links);
      const selectedKeyRef = links.find((link) => link.endpointId === preferences.modelId)?.keyRef;

      // 偏好写入没有端点主体，审计固定记为 app.preferences；审计仍只记录字段名与动作
      const auditId = await audit({
        endpointId: input.endpointId ?? PREFERENCES_AUDIT_SUBJECT,
        changedFields: [...new Set(changedFields)],
        secretAction,
      });
      return {
        preferences,
        endpointId: preferences.modelId,
        ...(selectedKeyRef === undefined ? {} : { keyRef: selectedKeyRef }),
        changedFields: [...new Set(changedFields)],
        auditId,
      };
    },

    async readApiKey(endpointId: string): Promise<SecretResult<string | null>> {
      // 只读回落：优先新键；缺失时尝试旧共享键（reasoner → deepseek），不回写。
      // 保留理由见 api-key-ref.ts：修正标识不能让已录入的 Key 失效。
      const candidates = [apiKeySecretId(endpointId), legacyApiKeySecretId(endpointId)].filter(
        (id): id is string => id !== null,
      );
      for (const id of candidates) {
        const result = await options.secrets.get(id);
        if (!result.ok) return result;
        if (typeof result.value === 'string' && result.value.length > 0) return result;
      }
      return { ok: true, value: null };
    },

    async deleteApiKey(endpointId: string): Promise<SecretResult<{ deleted: boolean }>> {
      // 锁定端点的密钥不得被本地删除：先判策略，再动存储（fail-closed，且不留半成品）
      options.policy?.guardCredential(endpointId);
      // 删除必须覆盖旧键，否则回落规则会让“已删除”的 Key 继续生效
      const candidates = [
        ...new Set(
          [apiKeySecretId(endpointId), legacyApiKeySecretId(endpointId)].filter(
            (id): id is string => id !== null,
          ),
        ),
      ];
      let deleted = false;
      for (const id of candidates) {
        const result = await options.secrets.delete(id);
        if (!result.ok) return result;
        deleted = deleted || result.value.deleted;
      }
      return { ok: true, value: { deleted } };
    },

    async authorizedEndpoints(): Promise<readonly SettingsRecord[]> {
      return loadAuthorized();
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
        // 企业策略拒绝：细码留在 details.reason（不进契约闭集），文案由设置页按 reason 取
        if (isPolicyDenied(error)) throw toPolicyAppError(error, request.traceId);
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
