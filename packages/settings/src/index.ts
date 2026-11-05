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

/**
 * 企业策略锁（spec/34 F-SET-06）：策略文档 schema、键登记表、严格序比较与执行引擎。
 * 依赖方向：只在本包内实现；装配层通过包入口取用，不得 import 内部文件。
 */
export { EnterprisePolicyEngine } from './policy-engine.js';
export type {
  EnterprisePolicyEngineOptions,
  LockedSettingResolution,
  PolicyLock,
  PolicyInstallResult,
  SignatureVerifier,
} from './policy-engine.js';
export { isStale } from './policy-engine.js';
/**
 * 策略守卫（`guardEndpointIdentity` / `mergePolicyValues`）**不在包入口导出**：
 * 它们是 `ModelSettingsStore` 写入路径的内部环节。暴露出去等于给调用点
 * "自己判断然后绕过 store"的第二条路，与判据一的 100% 拒绝直接冲突。
 */
export { EnterprisePolicyDocumentSchema, parseEnterprisePolicy } from './policy-document.js';
/**
 * 装配层守卫：桌面两条真实写路径（`settings.set` 与 `model.save/remove`）经此接入引擎。
 * 上面两个守卫函数仍然不出口，这里给的是"裁决 + 审计 + 拒绝"打包后的唯一入口。
 */
export { createEnterprisePolicyGuard, PolicyDeniedError } from './policy-gate.js';
export type {
  EnterprisePolicyGuard,
  EnterprisePolicyGuardOptions,
  GuardedWrite,
} from './policy-gate.js';
export type {
  EnterprisePolicyDocument,
  EnterprisePolicyRule,
  PolicyParseResult,
} from './policy-document.js';
export {
  POLICY_KEY_PATTERNS,
  POLICY_KEY_SPEC,
  endpointLockKey,
  findPolicyKeySpec,
} from './policy-catalog.js';
export type {
  PolicyKey,
  PolicyKeySpec,
  PolicyValueKind,
  ResolvedKeySpec,
} from './policy-catalog.js';
export { compareStrictness, samePolicyValue } from './policy-order.js';
export type { PolicyComparator, PolicyValue, StrictnessVerdict } from './policy-order.js';
