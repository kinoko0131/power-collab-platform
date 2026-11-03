/**
 * 诊断包与异常出口：先按已知密钥精确替换，再做启发式脱敏。
 * 三种出口（日志、异常序列化、诊断包）都必须 0 明文。
 *
 * 作者：Sam（@sam）
 */
import { isDomainError } from './auth-errors.js';
import { redactDeep, redactSecrets, redactText } from './redaction.js';
import type { AuthLogEvent } from './redaction.js';
import type { OrgSnapshot } from './org-store.js';
import type { Session } from './types.js';

export interface AuthDiagnosticInput {
  readonly generatedAt: number;
  readonly session: Session | null;
  readonly org: OrgSnapshot | null;
  readonly events: readonly AuthLogEvent[];
  readonly lastError?: unknown;
}

export interface SerializedAuthError {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly recoverActions: readonly string[];
  readonly traceId: string;
}

export function serializeAuthError(
  error: unknown,
  traceId: string,
  secrets: readonly string[],
): SerializedAuthError {
  if (isDomainError(error)) {
    return redactSecrets(
      {
        code: error.code,
        message: redactText(error.message),
        retryable: error.retryable,
        recoverActions: error.recoverActions.map((action) => String(action)),
        traceId,
      },
      secrets,
    );
  }
  const message = error instanceof Error ? error.message : '未知错误';
  return redactSecrets(
    {
      code: 'ASTER-INTERNAL',
      message: redactText(message),
      retryable: false,
      recoverActions: ['contact_support'],
      traceId,
    },
    secrets,
  );
}

export function buildAuthDiagnostics(
  input: AuthDiagnosticInput,
  secrets: readonly string[],
): Record<string, unknown> {
  const bundle = {
    schemaVersion: 'auth-diagnostics/v1',
    generatedAt: input.generatedAt,
    session:
      input.session === null
        ? null
        : {
            sessionId: input.session.sessionId,
            userId: input.session.userId,
            orgId: input.session.orgId,
            deptId: input.session.deptId,
            deptPath: input.session.deptPath,
            roles: input.session.roles,
            clearance: input.session.clearance,
            deviceId: input.session.deviceId,
            expiresAt: input.session.expiresAt,
            accessToken: input.session.accessToken,
          },
    org:
      input.org === null
        ? null
        : {
            orgId: input.org.orgId,
            orgVersion: input.org.orgVersion,
            syncedAt: input.org.syncedAt,
            stale: input.org.stale,
            cursor: input.org.cursor,
            departmentCount: input.org.departments.length,
            memberCount: input.org.members.length,
          },
    events: input.events,
    lastError: input.lastError,
  };
  return redactSecrets(redactDeep(bundle), secrets);
}

/** 日志出口：采集器本身不再做脱敏，所有事件先过这里 */
export function collectRedactedEvent(
  event: AuthLogEvent,
  secrets: readonly string[],
): AuthLogEvent {
  return redactSecrets(
    {
      level: event.level,
      event: event.event,
      message: redactText(event.message),
      ...(event.traceId === undefined ? {} : { traceId: event.traceId }),
      ...(event.fields === undefined ? {} : { fields: event.fields }),
    },
    secrets,
  );
}
