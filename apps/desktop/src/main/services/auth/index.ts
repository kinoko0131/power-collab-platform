/**
 * 身份模块公共出口。组合根只从这里导入，避免穿透内部文件。
 *
 * 作者：Sam（@sam）
 */
export { AuthService } from './auth-service.js';
export type {
  AuthServiceOptions,
  DeviceLoginPollResult,
  LoginOptions,
  LoginResult,
  RestoreResult,
} from './auth-service.js';
export { createTaskGate } from './task-gate.js';
export type { TaskGate } from './task-gate.js';
export { createStartupAuth } from './startup-auth.js';
export type { StartupAuth, StartupAuthState } from './startup-auth.js';
export { createRevokeRetryHook } from './revoke-retry.js';
export type { RevokeRetryHook, RevokeRetryResult } from './revoke-retry.js';
export { DeviceFlow } from './device-flow.js';
export type { DeviceFlowBegin, DeviceFlowOptions } from './device-flow.js';
export { createGatewayClient, GATEWAY_BASE_URL_ENV } from './gateway-client.js';
export type {
  DeviceBeginInput,
  DeviceBeginResult,
  DevicePollResult,
  GatewayClient,
  GatewayIdentity,
  SessionCheckResult,
} from './gateway-client.js';
export {
  CALLBACK_HOST_ENV,
  CALLBACK_PORT_ENV,
  CALLBACK_REDIRECT_URI_ENV,
  DEFAULT_CALLBACK_HOST,
  DEFAULT_CALLBACK_PORT,
  resolveCallbackEndpoint,
} from './callback-endpoint.js';
export type { CallbackEndpointConfig } from './callback-endpoint.js';
export { AUTH_ERRORS, ORG_ERRORS, DomainError, isDomainError } from './auth-errors.js';
export type { DomainErrorCode } from './auth-errors.js';
export {
  DependencyRegistry,
  DINGTALK_DEP_ID,
  resolveIdentityDependency,
} from './dependency-registry.js';
export type {
  IdentityCredentials,
  ResolvedIdentityDependency,
  ResolveIdentityOptions,
} from './dependency-registry.js';
export { DependencyError, isDependencyError } from './dependency-errors.js';
export type { DependencyErrorCode } from './dependency-errors.js';
export { buildAuthDiagnostics, collectRedactedEvent, serializeAuthError } from './diagnostics.js';
export { loadIdentityProfile } from './fixture-profile.js';
export type { IdentityProfile } from './fixture-profile.js';
export { createLoopbackReceiver, createScriptedLoopback } from './loopback.js';
export type { CallbackParams, LoopbackReceiver } from './loopback.js';
export { createMockTransport } from './mock-transport.js';
export { createDingTalkAdapter } from './oidc-adapter.js';
export type { DingTalkAdapter, OidcEndpoints } from './oidc-adapter.js';
export { createOrgSyncService } from './org-sync.js';
export type { FullSyncInput, IncrementalSyncInput, OrgSyncService } from './org-sync.js';
export { createJsonOrgStore, hasEntitlement } from './org-store.js';
export type { OrgSnapshot, OrgStore } from './org-store.js';
export { createAuthState, createPkcePair, stateMatches } from './pkce.js';
export {
  createRedactingLogger,
  containsAnySecret,
  redactDeep,
  redactSecrets,
  redactText,
} from './redaction.js';
export type { AuthLogger, AuthLogEvent } from './redaction.js';
export { SessionManager, SessionPersistenceError } from './session-manager.js';
export type {
  SessionManagerOptions,
  EstablishInput,
  LogoutOutcome,
  RestoreSessionOutcome,
} from './session-manager.js';
export { createFetchTransport } from './transport.js';
export { systemClock } from './types.js';
export type {
  Clock,
  DepMode,
  DirectoryUser,
  Member,
  Department,
  Session,
  TokenSet,
} from './types.js';
