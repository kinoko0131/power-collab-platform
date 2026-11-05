/**
 * 自定义模型（BYO）宿主：`user-endpoints.json` 读写、许可判定、白名单预检、密钥与回落。
 *
 * 与 `settings.set`（用户偏好）分离：
 * - `settings.set` 只接受 preferences/endpointId/apiKey，端点 CRUD 不走它；
 * - 本文件不直接写 `app-preferences.json`，回落写入走注入的 `selectModel`（同一把锁、同一份服务）。
 *
 * 处理顺序固定：契约校验 → 许可 → 白名单预检 → ID/冲突 →（可选 verify）→ 密钥 + 落盘 + 审计。
 * 任一前置失败都不产生文件或密钥变更；verify 失败同样不落盘、不写密钥、不写审计。
 *
 * 作者：Sam（@sam）
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createAppError } from '@aster/contracts';
import type {
  AccountLicense,
  ModelRemoveInput,
  ModelRemoveResult,
  ModelSaveInput,
  ModelSaveResult,
} from '@aster/contracts';
import type { EnterprisePolicyGuard, ModelSettingsInput } from '@aster/settings';

import type { SecretStore } from '../services/settings/secret-types.js';
import { appendChainedJsonl } from '../audit/local-audit.js';
import { isPolicyDenied, toPolicyAppError } from '../services/settings/policy-denial.js';
import { isHostAllowed, type ModelProfile } from './model-egress.js';

/** 自定义端点硬上限（spec/53 §4.4 CUSTOM-LIMIT） */
const MAX_USER_ENDPOINTS = 20;

/** 用户端点 ID：主进程生成，不接受外部传入（spec/53 §5.7） */
const USER_ID_PATTERN = /^user-[0-9a-f]{8}$/;

/** 自定义端点记录（spec/53 §5.2）；删掉的表单字段一律不落库 */
export interface UserEndpointRecord {
  readonly endpointId: string;
  readonly label: string;
  readonly provider: 'openai-compatible';
  readonly baseUrl: string;
  readonly fullUrl: boolean;
  readonly model: string;
  readonly keyRef?: string;
  readonly contextWindowLimit?: number;
  readonly maxOutputTokens?: number;
  readonly enabled: true;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 模型侧只读视图（结构兼容 ModelSettingsRecordView） */
export interface UserEndpointView {
  readonly endpointId: string;
  readonly label: string;
  readonly provider: 'openai-compatible';
  readonly baseUrl: string;
  readonly fullUrl: boolean;
  readonly model: string;
  readonly keyRef?: string;
  readonly contextWindowLimit?: number;
  readonly maxOutputTokens?: number;
  readonly enabled: boolean;
}

export function toUserEndpointView(record: UserEndpointRecord): UserEndpointView {
  return {
    endpointId: record.endpointId,
    label: record.label,
    provider: record.provider,
    baseUrl: record.baseUrl,
    fullUrl: record.fullUrl,
    model: record.model,
    ...(record.keyRef === undefined ? {} : { keyRef: record.keyRef }),
    ...(record.contextWindowLimit === undefined
      ? {}
      : { contextWindowLimit: record.contextWindowLimit }),
    ...(record.maxOutputTokens === undefined ? {} : { maxOutputTokens: record.maxOutputTokens }),
    enabled: record.enabled,
  };
}

interface UserEndpointsFile {
  readonly version: 1;
  readonly records: readonly UserEndpointRecord[];
}

export class UserEndpointStoreError extends Error {
  constructor() {
    super('自定义模型存储不可读');
    this.name = 'UserEndpointStoreError';
  }
}

export class ModelSettingsInvalidError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'ModelSettingsInvalidError';
  }
}

export interface UserEndpointStore {
  /** 内存快照：模型侧 `catalog` 需要同步读取，避免列表与派发不同源 */
  list(): readonly UserEndpointRecord[];
  get(endpointId: string): UserEndpointRecord | undefined;
  prime(): Promise<void>;
  upsert(record: UserEndpointRecord): Promise<void>;
  remove(endpointId: string): Promise<void>;
}

function filePathOf(dir: string): string {
  return path.join(dir, 'user-endpoints.json');
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, file);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 逐字段解析：非法记录直接判文件损坏，不做“静默丢一条”的降级 */
function parseRecord(value: unknown): UserEndpointRecord {
  if (!isRecord(value)) throw new UserEndpointStoreError();
  const endpointId = value['endpointId'];
  const baseUrl = value['baseUrl'];
  const model = value['model'];
  const label = value['label'];
  if (
    typeof endpointId !== 'string' ||
    !USER_ID_PATTERN.test(endpointId) ||
    typeof baseUrl !== 'string' ||
    typeof model !== 'string' ||
    typeof label !== 'string'
  ) {
    throw new UserEndpointStoreError();
  }
  const keyRef = value['keyRef'];
  const contextWindowLimit = value['contextWindowLimit'];
  const maxOutputTokens = value['maxOutputTokens'];
  const createdAt = value['createdAt'];
  const updatedAt = value['updatedAt'];
  return {
    endpointId,
    label,
    provider: 'openai-compatible',
    baseUrl,
    fullUrl: value['fullUrl'] === true,
    model,
    ...(typeof keyRef === 'string' ? { keyRef } : {}),
    ...(typeof contextWindowLimit === 'number' ? { contextWindowLimit } : {}),
    ...(typeof maxOutputTokens === 'number' ? { maxOutputTokens } : {}),
    enabled: true,
    createdAt: typeof createdAt === 'number' ? createdAt : 0,
    updatedAt: typeof updatedAt === 'number' ? updatedAt : 0,
  };
}

function parseFile(text: string): readonly UserEndpointRecord[] {
  const parsed = JSON.parse(text) as unknown;
  if (!isRecord(parsed) || parsed['version'] !== 1 || !Array.isArray(parsed['records'])) {
    throw new UserEndpointStoreError();
  }
  return parsed['records'].map(parseRecord);
}

export function createUserEndpointStore(options: {
  readonly dir: string;
  readonly clock: { now(): number };
}): UserEndpointStore {
  const file = filePathOf(options.dir);
  let cache: readonly UserEndpointRecord[] = [];

  async function persist(records: readonly UserEndpointRecord[]): Promise<void> {
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    const payload: UserEndpointsFile = { version: 1, records };
    await writeAtomic(file, JSON.stringify(payload));
    cache = records;
  }

  return {
    list: () => cache,
    get: (endpointId) => cache.find((record) => record.endpointId === endpointId),
    async prime() {
      try {
        cache = sortRecords(parseFile(await readFile(file, 'utf8')));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          cache = [];
          return;
        }
        if (error instanceof UserEndpointStoreError) throw error;
        throw new UserEndpointStoreError();
      }
    },
    async upsert(record) {
      const next = sortRecords([
        ...cache.filter((item) => item.endpointId !== record.endpointId),
        record,
      ]);
      await persist(next);
    },
    async remove(endpointId) {
      await persist(cache.filter((item) => item.endpointId !== endpointId));
    },
  };
}

/** 稳定顺序：创建时间升序，同刻按 ID；列表顺序即“首个启用自定义项”的回落依据 */
function sortRecords(records: readonly UserEndpointRecord[]): readonly UserEndpointRecord[] {
  return [...records].sort(
    (a, b) => a.createdAt - b.createdAt || a.endpointId.localeCompare(b.endpointId),
  );
}

export interface VerifyDraft {
  readonly baseUrl: string;
  readonly fullUrl: boolean;
  readonly model: string;
  readonly apiKey: string;
  readonly maxOutputTokens: number;
  readonly contextWindow: number;
}

export interface ModelSettingsHostOptions {
  readonly store: UserEndpointStore;
  readonly secrets: SecretStore;
  readonly clock: { now(): number };
  readonly auditFile: string;
  readonly profile: ModelProfile;
  readonly allowlist: ReadonlySet<string>;
  /** 已启用的预置端点 ID（只读清单）；用于 NOT-USER 判定与回落 */
  readonly presetIds: () => Promise<readonly string[]>;
  readonly currentSelection: () => Promise<string | null>;
  /** 回落写入偏好；由组合根绑定到与 settings.set 同一个服务实例 */
  readonly selectModel: (endpointId: string | null) => Promise<void>;
  /** 许可来源：`account.get` 的 licenses[]；读取失败按 deny 处理（fail-closed） */
  readonly licenses: () => Promise<readonly AccountLicense[]>;
  /** 真实连通性测试：注入 model-host 的单次请求；未注入时报 UNAVAILABLE */
  readonly verify?: (draft: VerifyDraft, traceId: string, signal: AbortSignal) => Promise<void>;
  /** 测试注入：自定义端点 ID 生成器；缺省随机 8 位十六进制 */
  readonly newId?: () => string;
  /**
   * 企业策略守卫（spec/34 F-SET-06）：与 `settings.set` 共用组合根注入的同一实例。
   * 未注入 = 无后台的单机部署（spec/53 §9），不是"有策略但可绕过"。
   */
  readonly policy?: EnterprisePolicyGuard | undefined;
}

export interface ModelSettingsHost {
  save(
    request: { readonly traceId: string; readonly input: ModelSaveInput },
    signal: AbortSignal,
  ): Promise<ModelSaveResult>;
  remove(
    request: { readonly traceId: string; readonly input: ModelRemoveInput },
    signal: AbortSignal,
  ): Promise<ModelRemoveResult>;
}

const DEFAULT_MAX_OUTPUT_TOKENS = 2_048;
const DEFAULT_CONTEXT_WINDOW_TOKENS = 32_768;

/** 回环地址允许 HTTP；其余必须 HTTPS，且不得携带凭证/查询串/片段 */
function normalizeBaseUrl(raw: string): { readonly baseUrl: string; readonly host: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ModelSettingsInvalidError('baseUrl-invalid');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new ModelSettingsInvalidError('baseUrl-has-credentials-or-query');
  }
  const host = url.hostname.toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '');
  const loopback = host === 'localhost' || host === '::1' || /^127\./u.test(host);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new ModelSettingsInvalidError('baseUrl-scheme');
  }
  return { baseUrl: url.toString().replace(/\/+$/u, ''), host };
}

function secretIdFor(endpointId: string): string {
  return `api-key.${endpointId}`;
}

function newEndpointId(): string {
  return `user-${randomBytes(4).toString('hex')}`;
}

/**
 * 守卫出口的归一化：`EnterprisePolicyGuard` 只抛 `SettingsError` 家族，
 * 而本宿主的对外契约是 AppError（AGENTS.md §4.6 禁止裸错误跨模块边界）。
 * 非策略错误原样上抛——不改码、不吞、不降级。
 */
function guardCall<T>(traceId: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (isPolicyDenied(error)) throw toPolicyAppError(error, traceId);
    throw error;
  }
}

/**
 * 写入前裁决：锁定/白名单不过即拒，企业值更严格时返回**收紧后的载荷**。
 * 未注入守卫即原样返回（无后台的单机部署），不留"注入了但没判"的空档。
 */
function guardSavePayload(
  policy: EnterprisePolicyGuard | undefined,
  traceId: string,
  candidate: ModelSettingsInput,
  isNew: boolean,
): ModelSettingsInput {
  if (policy === undefined) return candidate;
  return guardCall(traceId, () => policy.guardSave(candidate, isNew)).value;
}

export function createModelSettingsHost(options: ModelSettingsHostOptions): ModelSettingsHost {
  async function audit(entry: {
    readonly endpointId: string;
    readonly changedFields: readonly string[];
    readonly secretAction: 'write' | 'keep' | 'delete' | 'none';
  }): Promise<string> {
    const auditId = `audit-${randomBytes(8).toString('hex')}`;
    // 与市场审计一致：设置变更日志也带 hash 链，导出时可检测单行篡改
    appendChainedJsonl(options.auditFile, {
      auditId,
      at: options.clock.now(),
      endpointId: entry.endpointId,
      changedFields: entry.changedFields,
      secretAction: entry.secretAction,
    });
    return auditId;
  }

  /** 许可：同键 allow 且无同键 deny；缺失/读取失败一律 deny（fail-closed） */
  async function assertCustomAllowed(traceId: string): Promise<void> {
    let licenses: readonly AccountLicense[];
    try {
      licenses = await options.licenses();
    } catch {
      throw createAppError('ASTER-SETTINGS-CUSTOM-DISABLED', traceId, {
        reason: 'license-unavailable',
      });
    }
    const entries = licenses.filter(
      (item) => item.resourceType === 'model.custom' && item.resourceId === 'byo',
    );
    const denied = entries.find((item) => item.effect === 'deny');
    if (denied !== undefined) {
      throw createAppError('ASTER-SETTINGS-CUSTOM-DISABLED', traceId, {
        reason: denied.reason ?? 'denied',
      });
    }
    if (!entries.some((item) => item.effect === 'allow')) {
      throw createAppError('ASTER-SETTINGS-CUSTOM-DISABLED', traceId, { reason: 'not-granted' });
    }
  }

  /** 白名单预检：与派发前同一函数，顺序为云端硬拒 → 内网放行 → 白名单 */
  function assertHostAllowed(traceId: string, host: string): void {
    if (!isHostAllowed(options.profile, host, options.allowlist)) {
      throw createAppError('ASTER-SETTINGS-HOST-NOT-ALLOWED', traceId, {
        host,
        profile: options.profile,
      });
    }
  }

  async function readKeyFor(
    input: ModelSaveInput,
    existing?: UserEndpointRecord,
  ): Promise<string | null> {
    if (typeof input.apiKey === 'string' && input.apiKey.length > 0) return input.apiKey;
    if (existing === undefined) return null;
    const stored = await options.secrets.get(secretIdFor(existing.endpointId)).catch(() => null);
    return stored !== null &&
      stored.ok &&
      typeof stored.value === 'string' &&
      stored.value.length > 0
      ? stored.value
      : null;
  }

  return {
    async save(request, signal) {
      const { traceId, input } = request;
      signal.throwIfAborted();
      await assertCustomAllowed(traceId);

      const existing =
        input.mode === 'update' ? options.store.get(input.endpointId ?? '') : undefined;
      if (input.mode === 'update') {
        if (input.endpointId === undefined || !USER_ID_PATTERN.test(input.endpointId)) {
          throw createAppError('ASTER-SETTINGS-ENDPOINT-NOT-USER', traceId, {
            endpointId: input.endpointId ?? '',
          });
        }
        if (existing === undefined) {
          throw createAppError('ASTER-SETTINGS-INVALID', traceId, { reason: 'endpoint-not-found' });
        }
      }

      let normalized: { readonly baseUrl: string; readonly host: string };
      try {
        normalized = normalizeBaseUrl(input.baseUrl);
      } catch (error) {
        if (error instanceof ModelSettingsInvalidError) {
          throw createAppError('ASTER-SETTINGS-INVALID', traceId, { reason: error.reason });
        }
        throw error;
      }
      assertHostAllowed(traceId, normalized.host);

      if (input.mode === 'create' && options.store.list().length >= MAX_USER_ENDPOINTS) {
        throw createAppError('ASTER-SETTINGS-CUSTOM-LIMIT', traceId, {
          limit: MAX_USER_ENDPOINTS,
        });
      }
      const endpointId =
        input.mode === 'create'
          ? (options.newId?.() ?? newEndpointId())
          : (input.endpointId as string);
      // ID 冲突只对新生成的记录有意义；update 的 ID 已由 store 校验存在，不能再次判重
      if (input.mode === 'create') {
        const preset = await options.presetIds();
        const conflict =
          preset.includes(endpointId) ||
          options.store.list().some((record) => record.endpointId === endpointId);
        if (conflict) {
          throw createAppError('ASTER-SETTINGS-INVALID', traceId, {
            reason: 'endpoint-id-conflict',
          });
        }
      }

      const label = input.label.trim() === '' ? input.model : input.label.trim();
      // 企业策略裁决必须先于 verify 与任何写入（判据一/二）：
      // 锁定即拒；未锁定但企业值更严格时，探测与落盘都只能用收紧后的值，
      // 否则会出现"按本地宽松值连通成功、落盘却是被禁配置"的假通过。
      const guarded = guardSavePayload(
        options.policy,
        traceId,
        {
          endpointId,
          label,
          provider: 'openai-compatible',
          baseUrl: normalized.baseUrl,
          model: input.model,
          contextWindowLimit: input.contextWindowLimit ?? DEFAULT_CONTEXT_WINDOW_TOKENS,
          maxOutputTokens: input.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
          enabled: true,
        },
        input.mode === 'create',
      );
      const contextWindowLimit = guarded.contextWindowLimit;
      const maxOutputTokens = guarded.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;

      if (input.verify === true) {
        if (options.verify === undefined) {
          throw createAppError('ASTER-MODEL-UNAVAILABLE', traceId, {
            channel: 'aster.v1.model.save',
          });
        }
        const key = await readKeyFor(input, existing);
        if (key === null) {
          throw createAppError('ASTER-SECRET-UNAVAILABLE', traceId, { endpointId });
        }
        // 只发一次真实请求：失败直接抛出，后续不发生任何落盘
        await options.verify(
          {
            baseUrl: normalized.baseUrl,
            fullUrl: input.fullUrl === true,
            model: input.model,
            apiKey: key,
            maxOutputTokens,
            contextWindow: contextWindowLimit,
          },
          traceId,
          signal,
        );
      }

      let keyRef = existing?.keyRef;
      let secretAction: 'write' | 'keep' | 'none' = 'none';
      if (typeof input.apiKey === 'string' && input.apiKey.length > 0) {
        const secretId = secretIdFor(endpointId);
        const written = await options.secrets.put(secretId, input.apiKey);
        if (!written.ok) throw createAppError(written.code, traceId, { secretId });
        keyRef = written.value.keyRef;
        secretAction = 'write';
      } else if (existing !== undefined) {
        secretAction = 'keep';
      }

      const now = options.clock.now();
      const record: UserEndpointRecord = {
        endpointId,
        label,
        provider: 'openai-compatible',
        baseUrl: normalized.baseUrl,
        fullUrl: input.fullUrl === true,
        model: input.model,
        ...(keyRef === undefined ? {} : { keyRef }),
        contextWindowLimit,
        maxOutputTokens,
        enabled: true,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await options.store.upsert(record);

      const changedFields: string[] = [
        'label',
        'baseUrl',
        'model',
        'contextWindowLimit',
        'maxOutputTokens',
      ];
      if (secretAction === 'write') changedFields.push('keyRef');
      const auditId = await audit({ endpointId, changedFields, secretAction });

      return {
        model: {
          id: record.endpointId,
          displayName: record.label,
          provider: 'openai-compatible',
          model: record.model,
          isDefault: (await options.currentSelection()) === record.endpointId,
          contextWindowLimit,
          source: 'user',
          keyState: record.keyRef === undefined ? 'none' : 'set',
        },
        verified: input.verify === true,
        changedFields,
        auditId,
      };
    },

    async remove(request, signal) {
      const { traceId, input } = request;
      signal.throwIfAborted();
      await assertCustomAllowed(traceId);
      // 删除同样是"改写锁定项"：锁定端点不得被"删掉再重建"绕开组织治理。
      // 必须在动密钥与动记录之前（fail-closed，且不留半成品）。
      if (options.policy !== undefined) {
        guardCall(traceId, () => options.policy?.guardDelete(input.endpointId));
      }
      if (!USER_ID_PATTERN.test(input.endpointId)) {
        throw createAppError('ASTER-SETTINGS-ENDPOINT-NOT-USER', traceId, {
          endpointId: input.endpointId,
        });
      }
      const record = options.store.get(input.endpointId);
      if (record === undefined) {
        throw createAppError('ASTER-SETTINGS-INVALID', traceId, { reason: 'endpoint-not-found' });
      }

      // 先删密钥再删记录：失败即中止，不留下“记录没了、密钥还在”的孤儿
      const deleted = await options.secrets
        .delete(secretIdFor(record.endpointId))
        .catch(() => null);
      if (deleted === null || !deleted.ok) {
        throw createAppError(
          deleted !== null && !deleted.ok ? deleted.code : 'ASTER-SECRET-DECRYPT',
          traceId,
          { secretId: secretIdFor(record.endpointId) },
        );
      }
      await options.store.remove(record.endpointId);

      const current = await options.currentSelection();
      let selected: ModelRemoveResult['selected'];
      if (current !== record.endpointId) {
        selected = { endpointId: current, changed: false, reason: 'was-not-selected' };
      } else {
        const presets = await options.presetIds();
        const firstUser = options.store.list()[0];
        if (presets.length > 0) {
          const next = presets[0] as string;
          await options.selectModel(next);
          selected = { endpointId: next, changed: true, reason: 'fallback-preset' };
        } else if (firstUser !== undefined) {
          await options.selectModel(firstUser.endpointId);
          selected = {
            endpointId: firstUser.endpointId,
            changed: true,
            reason: 'fallback-user',
          };
        } else {
          await options.selectModel(null);
          selected = { endpointId: null, changed: true, reason: 'none-left' };
        }
      }

      const auditId = await audit({
        endpointId: record.endpointId,
        changedFields: ['removed'],
        secretAction: 'delete',
      });
      return {
        removedId: record.endpointId,
        secretDeleted: deleted.value.deleted,
        selected,
        auditId,
      };
    },
  };
}
