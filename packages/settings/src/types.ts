/**
 * 模型端点设置与密钥存储类型（spec/31 §2.2、spec/15 §3）。
 *
 * 硬约束：
 * - 设置结构里永远不出现明文密钥，只有 `keyRef`（钥匙串条目标识）。
 * - 审计只记录字段级变更，密钥变更一律记为 `[REDACTED]` 或末四位遮罩。
 *
 * 作者：Sam（@sam）
 */
export type SecretStorageMode = 'system-keychain' | 'encrypted-file';

export type ModelProviderKind = 'deepseek' | 'openai-compatible';

export interface ModelSettingsInput {
  endpointId: string;
  label: string;
  provider: ModelProviderKind;
  baseUrl: string;
  model: string;
  /** 仅写入时使用，不落库、不入审计 */
  apiKey?: string;
  contextWindowLimit: number;
  maxOutputTokens?: number;
  enabled: boolean;
}

export interface ModelSettingsRecord {
  endpointId: string;
  label: string;
  provider: ModelProviderKind;
  baseUrl: string;
  model: string;
  keyRef?: string;
  contextWindowLimit: number;
  maxOutputTokens: number;
  enabled: boolean;
  secretStorageMode: SecretStorageMode;
  updatedAt: number;
}

export interface FieldChange {
  field: string;
  from?: string;
  to?: string;
}

export type SettingsAction =
  | 'model.endpoint.create'
  | 'model.endpoint.update'
  | 'model.endpoint.delete'
  | 'model.api_key.set'
  | 'model.api_key.delete'
  /** 锁定项被尝试本地修改：判据一的可复核记录（spec/34 F-SET-06） */
  | 'policy.lock.denied'
  /** 冲突时企业值更严格并已生效：保证"取更严格值"不是静默改值 */
  | 'policy.merge.applied';

export interface SettingsAuditEvent {
  id: string;
  at: number;
  actor: string;
  action: SettingsAction;
  /**
   * 端点级事件的目标 ID。
   * 企业策略事件可以不带端点上下文（如 `telemetry.mode` 被锁），故为可选；
   * 缺省即表示这条记录针对的是策略键而非某个端点。
   */
  endpointId?: string;
  result: 'ok' | 'rejected';
  changes: FieldChange[];
  /** 加密/钥匙串存储方式，便于诊断环境差异 */
  secretStorageMode: SecretStorageMode;
  /** 触发本条记录的企业策略键 */
  policyKey?: string;
  /** 便于复核"当时生效的是哪一份策略" */
  policyVersion?: string;
}

export interface ValidationError {
  code: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; value: ModelSettingsInput }
  | { ok: false; error: ValidationError };

export interface SecretBackend {
  readonly mode: SecretStorageMode;
  /** 是否处于降级存储（加密文件），必须在 UI 与诊断中标明 */
  readonly degraded: boolean;
  read(ref: string): Promise<string | null>;
  write(ref: string, secret: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

export interface AuditSink {
  append(event: SettingsAuditEvent): void;
  list(): SettingsAuditEvent[];
}
