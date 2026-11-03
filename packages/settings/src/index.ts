/**
 * 设置包入口。
 *
 * 作者：Sam（@sam）
 */
export type {
  AuditSink,
  FieldChange,
  ModelProviderKind,
  ModelSettingsInput,
  ModelSettingsRecord,
  SecretBackend,
  SecretStorageMode,
  SettingsAction,
  SettingsAuditEvent,
  ValidationError,
  ValidationResult,
} from './types.js';
export { SettingsError } from './errors.js';
export { validateBaseUrl, validateModelSettings, isLoopbackHost } from './validation.js';
export type { BaseUrlResult } from './validation.js';
export { maskSecret } from './mask.js';
export { createMemoryAuditSink, redactFieldValue } from './audit.js';
export type { MemoryAuditSink, AuditDraft } from './audit.js';
export { createKeychainBackend, createEncryptedFileBackend } from './secret-store.js';
export type { CommandRunner, FileIo, EncryptedFileOptions } from './secret-store.js';
export { deriveSettingsKey, encryptSecret, decryptSecret } from './crypto.js';
export type { EncryptedEnvelope } from './crypto.js';
export { ModelSettingsStore } from './store.js';
export type { ModelSettingsStoreOptions } from './store.js';
export { buildSettingsViewModel, explainError } from './view-model.js';
export type { ErrorGuidance, SaveState, SettingsViewModel } from './view-model.js';
