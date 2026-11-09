/**
 * 脱敏三出口：日志事件、异常序列化、诊断包，均 0 明文。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';

import { DomainError } from './auth-errors.js';
import { buildAuthDiagnostics, collectRedactedEvent, serializeAuthError } from './diagnostics.js';
import { containsAnySecret } from './redaction.js';
import type { OrgSnapshot } from './org-store.js';
import type { Session } from './types.js';

const accessToken = 'mock-user-access-token-a1b2c3d4e5f6';
const refreshToken = 'mock-user-refresh-token-b2c3d4e5f6a7';
const appSecret = 'real-app-secret-9f8e7d';
const apiKey = 'plain-secret-value-model-001';
const secrets = [accessToken, refreshToken, appSecret, apiKey] as const;

const session: Session = {
  sessionId: 'sess-1',
  userId: 'mock-user-1001',
  orgId: 'synthetic-org-100',
  deptId: 2,
  deptPath: '合成测试组织/安全合规部',
  roles: [],
  clearance: 'L1',
  deviceId: 'device-1',
  accessToken,
  expiresAt: 1_700_007_200_000,
  issuedAt: 1_700_000_000_000,
};

const org: OrgSnapshot = {
  orgId: 'synthetic-org-100',
  orgName: '合成测试组织',
  orgVersion: 'v1',
  syncedAt: 1_700_000_000_000,
  stale: false,
  cursor: null,
  licenses: [],
  departments: [
    {
      deptId: 1,
      name: '合成测试组织',
      parentId: 0,
      path: '合成测试组织',
      order: 0,
      status: 'active',
    },
  ],
  members: [],
};

describe('脱敏三出口', () => {
  it('诊断包：session/org/events/lastError 均不含已知密钥', () => {
    const bundle = buildAuthDiagnostics(
      {
        generatedAt: 1_700_000_000_000,
        session,
        org,
        events: [
          {
            level: 'error',
            event: 'auth.login.failed',
            message: `回调失败 token=${accessToken} secret=${appSecret}`,
            fields: { refreshToken, apiKey, mode: 'real' },
          },
        ],
        lastError: new DomainError('AUTH-2001', `Bearer ${accessToken}`),
      },
      secrets,
    );
    const serialized = JSON.stringify(bundle);
    expect(containsAnySecret(bundle, secrets)).toBe(false);
    expect(serialized).toContain('[REDACTED]');
    for (const secret of secrets) expect(serialized).not.toContain(secret);
  });

  it('异常序列化：DomainError 与普通 Error 的 message 均脱敏', () => {
    const domain = serializeAuthError(
      new DomainError('AUTH-2002', `upstream failed ${appSecret} apiKey=${apiKey}`),
      'trace-1',
      secrets,
    );
    expect(domain.code).toBe('AUTH-2002');
    expect(domain.message).not.toContain(appSecret);
    expect(domain.message).not.toContain(apiKey);
    expect(containsAnySecret(domain, secrets)).toBe(false);

    const plain = serializeAuthError(
      new Error(`network error token=${accessToken}`),
      'trace-2',
      secrets,
    );
    expect(plain.code).toBe('ASTER-INTERNAL');
    expect(containsAnySecret(plain, secrets)).toBe(false);
  });

  it('日志出口：message 与 fields 的已知密钥都被替换', () => {
    const event = collectRedactedEvent(
      {
        level: 'error',
        event: 'auth.refresh.failed',
        message: `refreshToken=${refreshToken}`,
        traceId: 'trace-3',
        fields: { apiKey, appSecret, stage: 'refresh' },
      },
      secrets,
    );
    expect(containsAnySecret(event, secrets)).toBe(false);
    expect(event.fields?.['stage']).toBe('refresh');
  });
});
