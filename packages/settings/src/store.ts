/**
 * 模型端点设置仓库：校验 → 写密钥 → 审计 → 返回可展示记录。
 *
 * 记录中只有 `keyRef`；明文密钥只在 `secret.write` 的调用栈内出现。
 * 变更审计不含明文，UI 通过 `maskSecret` 展示末四位。
 *
 * 作者：Sam（@sam）
 */
import { auditEvent } from './audit.js';
import { SettingsError } from './errors.js';
import { maskSecret } from './mask.js';
import { validateModelSettings } from './validation.js';
import type {
  AuditSink,
  FieldChange,
  ModelSettingsInput,
  ModelSettingsRecord,
  SecretBackend,
  SettingsAuditEvent,
  SettingsAction,
} from './types.js';

export interface ModelSettingsStoreOptions {
  secret: SecretBackend;
  audit: AuditSink;
  now(): number;
  newId(): string;
  storageMode?: SecretBackend['mode'];
}

interface ClockLike {
  now(): number;
}

const DIFF_FIELDS = [
  'label',
  'baseUrl',
  'model',
  'contextWindowLimit',
  'maxOutputTokens',
  'enabled',
] as const;

function diffFields(
  previous: ModelSettingsRecord | undefined,
  next: ModelSettingsInput,
): FieldChange[] {
  if (previous === undefined) {
    return [{ field: 'endpointId', to: next.endpointId }].concat(
      DIFF_FIELDS.map((field) => ({ field, to: String(next[field]) })),
    );
  }
  const changes: FieldChange[] = [];
  for (const field of DIFF_FIELDS) {
    const before = String(previous[field]);
    const after = String(next[field]);
    if (before !== after) changes.push({ field, from: before, to: after });
  }
  return changes;
}

export class ModelSettingsStore {
  private readonly records = new Map<string, ModelSettingsRecord>();
  private readonly secret: SecretBackend;
  private readonly audit: AuditSink;
  private readonly clock: ClockLike;
  private readonly newId: () => string;
  private readonly storageMode: SecretBackend['mode'];

  constructor(options: ModelSettingsStoreOptions) {
    this.secret = options.secret;
    this.audit = options.audit;
    this.clock = options;
    this.newId = options.newId;
    this.storageMode = options.storageMode ?? options.secret.mode;
  }

  get secretStorageMode(): SecretBackend['mode'] {
    return this.secret.mode;
  }

  get degraded(): boolean {
    return this.secret.degraded;
  }

  async upsert(input: ModelSettingsInput, actor = 'local-user'): Promise<ModelSettingsRecord> {
    const previous = this.records.get(input.endpointId);
    const checked = validateModelSettings(input);
    if (!checked.ok) {
      this.appendRejected(
        actor,
        previous === undefined ? 'model.endpoint.create' : 'model.endpoint.update',
        input.endpointId,
      );
      throw new SettingsError(checked.error.code, checked.error.message);
    }
    const value = checked.value;
    const keyRef = `model.${value.endpointId}.api_key`;
    if (value.apiKey !== undefined) {
      await this.secret.write(keyRef, value.apiKey);
      this.record({
        actor,
        action: 'model.api_key.set',
        endpointId: value.endpointId,
        result: 'ok',
        changes: [{ field: 'apiKey', to: maskSecret(value.apiKey) }],
      });
    }
    const record: ModelSettingsRecord = {
      endpointId: value.endpointId,
      label: value.label,
      provider: value.provider,
      baseUrl: value.baseUrl,
      model: value.model,
      keyRef,
      contextWindowLimit: value.contextWindowLimit,
      maxOutputTokens:
        value.maxOutputTokens ?? Math.min(8192, Math.floor(value.contextWindowLimit / 4)),
      enabled: value.enabled,
      secretStorageMode: this.secret.mode,
      updatedAt: this.clock.now(),
    };
    this.records.set(record.endpointId, record);
    this.record({
      actor,
      action: previous === undefined ? 'model.endpoint.create' : 'model.endpoint.update',
      endpointId: record.endpointId,
      result: 'ok',
      changes: diffFields(previous, value),
    });
    return { ...record };
  }

  async remove(endpointId: string, actor = 'local-user'): Promise<void> {
    const previous = this.records.get(endpointId);
    if (previous === undefined) {
      throw new SettingsError('SETTINGS-ENDPOINT-NOT-FOUND', '端点不存在');
    }
    await this.secret.delete(previous.keyRef ?? `model.${endpointId}.api_key`);
    this.records.delete(endpointId);
    this.record({
      actor,
      action: 'model.endpoint.delete',
      endpointId,
      result: 'ok',
      changes: [{ field: 'endpointId', from: endpointId }],
    });
  }

  get(endpointId: string): ModelSettingsRecord | undefined {
    const record = this.records.get(endpointId);
    return record === undefined ? undefined : { ...record };
  }

  list(): ModelSettingsRecord[] {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  /** 仅在网关内存中调用；调用方负责用后清零 */
  async resolveSecret(endpointId: string): Promise<string | null> {
    const record = this.records.get(endpointId);
    if (record === undefined) {
      throw new SettingsError('SETTINGS-ENDPOINT-NOT-FOUND', '端点不存在');
    }
    if (record.keyRef === undefined) return null;
    return this.secret.read(record.keyRef);
  }

  private appendRejected(actor: string, action: SettingsAction, endpointId: string): void {
    this.audit.append(
      auditEvent({
        id: this.newId(),
        at: this.clock.now(),
        actor,
        action,
        endpointId,
        result: 'rejected',
        changes: [],
        secretStorageMode: this.secret.mode,
      }),
    );
  }

  private record(input: {
    actor: string;
    action: SettingsAction;
    endpointId: string;
    result: 'ok';
    changes: Array<{ field: string; from?: string; to?: string }>;
  }): SettingsAuditEvent {
    const event = auditEvent({
      id: this.newId(),
      at: this.clock.now(),
      actor: input.actor,
      action: input.action,
      endpointId: input.endpointId,
      result: input.result,
      changes: input.changes,
      secretStorageMode: this.secret.mode,
    });
    this.audit.append(event);
    return event;
  }
}
