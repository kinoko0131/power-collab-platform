/**
 * 模型端点设置服务：记录落盘不含明文；apiKey 只进 safeStorage。
 *
 * 契约对齐 packages/contracts/src/ipc/host.ts 的 settings.get/save：
 * - get 返回 `records`，其中只有 keyRef（safeStorage://...），永远没有 apiKey；
 * - save 的 `input.apiKey` 只用于写入密钥库，不落设置文件、不落审计。
 *
 * 作者：Sam（@sam）
 */
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createAppError } from '@aster/contracts';
import type { SettingsSaveResult, SettingsSnapshot } from '@aster/contracts';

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

export interface SettingsSaveInput {
  readonly endpointId: string;
  readonly label: string;
  readonly provider: 'deepseek' | 'openai-compatible';
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly contextWindowLimit: number;
  readonly maxOutputTokens?: number;
  readonly enabled: boolean;
}

interface SettingsFile {
  readonly version: 1;
  readonly records: readonly SettingsRecord[];
}

export interface SettingsServiceOptions {
  readonly dir: string;
  readonly secrets: SecretStore;
  readonly clock: { now(): number };
  readonly secretStorageMode: 'system-keychain' | 'encrypted-file';
}

/** K3 API Key 设置服务（密钥只进 safeStorage）；与 M3 的 AppSettings 明确区分 */
export interface ApiKeySettings {
  snapshot(): Promise<SettingsSnapshot>;
  save(input: SettingsSaveInput): Promise<SettingsSaveResult>;
  /** 仅供主进程模型网关取用；禁止把返回值放入任何 IPC 响应 */
  readApiKey(endpointId: string): Promise<SecretResult<string | null>>;
}

export class SettingsStoreError extends Error {
  constructor() {
    super('设置存储不可读');
    this.name = 'SettingsStoreError';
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
  const auditFile = path.join(options.dir, 'settings-audit.jsonl');

  async function load(): Promise<readonly SettingsRecord[]> {
    try {
      return parseSettingsFile(await readFile(file, 'utf8')).records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new SettingsStoreError();
    }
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
      return { records: [...(await load())] };
    },

    async save(input: SettingsSaveInput): Promise<SettingsSaveResult> {
      const existing = (await load()).find((record) => record.endpointId === input.endpointId);
      const secretId = secretIdFor(input.endpointId);
      let keyRef = existing?.keyRef;
      let secretAction: 'write' | 'keep' | 'none' = 'none';

      if (input.apiKey !== undefined) {
        const written = await options.secrets.put(secretId, input.apiKey);
        if (!written.ok) {
          throw new SecretOperationError(written.code, secretId);
        }
        keyRef = written.value.keyRef;
        secretAction = 'write';
      } else if (existing !== undefined) {
        secretAction = 'keep';
      }

      const record: SettingsRecord = {
        endpointId: input.endpointId,
        label: input.label,
        provider: input.provider,
        baseUrl: input.baseUrl,
        model: input.model,
        contextWindowLimit: input.contextWindowLimit,
        maxOutputTokens: input.maxOutputTokens ?? Math.min(4096, input.contextWindowLimit),
        enabled: input.enabled,
        secretStorageMode: options.secretStorageMode,
        updatedAt: options.clock.now(),
        ...(keyRef === undefined ? {} : { keyRef }),
      };
      const changedFields = Object.entries(record)
        .filter(
          ([key, value]) =>
            existing === undefined || existing[key as keyof SettingsRecord] !== value,
        )
        .map(([key]) => key);
      const records = [
        ...(await load()).filter((item) => item.endpointId !== input.endpointId),
        record,
      ];
      await persist(records);
      const auditId = await audit({ endpointId: input.endpointId, changedFields, secretAction });
      return { record, changedFields, auditId };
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
  readonly save: (
    request: { readonly traceId: string; readonly input: SettingsSaveInput },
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
    save: async (request, signal) => {
      signal.throwIfAborted();
      try {
        return await service.save(request.input);
      } catch (error) {
        if (error instanceof SecretOperationError) {
          throw createAppError(error.code, request.traceId, { secretId: error.secretId });
        }
        if (error instanceof SettingsStoreError) {
          throw createAppError('ASTER-SETTINGS-STORE', request.traceId);
        }
        throw error;
      }
    },
  };
}
