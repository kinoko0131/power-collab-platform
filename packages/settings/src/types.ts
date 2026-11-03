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
  | 'model.api_key.delete';

export interface SettingsAuditEvent {
  id: string;
  at: number;
  actor: string;
  action: SettingsAction;
  endpointId: string;
  result: 'ok' | 'rejected';
  changes: FieldChange[];
  /** 加密/钥匙串存储方式，便于诊断环境差异 */
  secretStorageMode: SecretStorageMode;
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
