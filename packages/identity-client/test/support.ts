/**
 * identity-client 单测支撑：内存密钥库/审计、假时钟与契约级 mock 身份网关。
 *
 * mock 网关校验 PKCE（用 verifier 重算 challenge）、state、单次授权码与刷新轮换，
 * 以证明客户端实现符合 spec/27 §3.1、§4.1 的契约，而不是只回固定字符串。
 *
 * 作者：Sam（@sam）
 */
import { AUTH_CODES, IdentityError } from '../src/errors.js';
import { challengeFor } from '../src/pkce.js';
import type {
  AuditPort,
  AuthTokens,
  ClockPort,
  ExchangeInput,
  IdentityAuditEvent,
  IdentityGatewayPort,
  IdentityProfile,
  QrPollResult,
  QrPollStatus,
  QrTicket,
  RefreshInput,
  SecretStorePort,
} from '../src/types.js';

export class FakeClock implements ClockPort {
  constructor(private current = 1_700_000_000_000) {}

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

export class MemorySecrets implements SecretStorePort {
  private readonly map = new Map<string, string>();

  async read(ref: string): Promise<string | null> {
    return this.map.get(ref) ?? null;
  }

  async write(ref: string, secret: string): Promise<void> {
    this.map.set(ref, secret);
  }

  async delete(ref: string): Promise<void> {
    this.map.delete(ref);
  }

  has(ref: string): boolean {
    return this.map.has(ref);
  }

  dump(): string {
    return JSON.stringify([...this.map.entries()]);
  }
}

export class MemoryAudit implements AuditPort {
  private readonly events: IdentityAuditEvent[] = [];

  append(event: IdentityAuditEvent): void {
    this.events.push(event);
  }

  list(): IdentityAuditEvent[] {
    return [...this.events];
  }

  toJson(): string {
    return JSON.stringify(this.events);
  }
}

export interface MockIdpOptions {
  clock: ClockPort;
  /** 二维码有效期；spec/27 §3.2 为 180s，PBC-ACC-01 写 60s，由调用方显式指定 */
  qrTtlSec?: number;
  orgAllowed?: boolean;
}

export interface MockIdp extends IdentityGatewayPort {
  confirm(qrId: string): void;
  deny(qrId: string): void;
  /** 下一次 refresh 抛网络错误，用于离线宽限用例 */
  failNextRefresh(): void;
  currentRefreshToken(): string | null;
  calls(): Record<'createQr' | 'pollQr' | 'exchange' | 'refresh' | 'logout', number>;
}

interface QrEntry {
  qrId: string;
  state: string;
  challenge: string;
  redirectUri: string;
  status: QrPollStatus;
  authCode: string | null;
  expiresAt: number;
}

export const MOCK_PROFILE: IdentityProfile = {
  userId: 'u-1001',
  displayName: '张三',
  orgId: 'org-1',
  deptIds: ['dept-1', 'dept-2'],
  roles: ['R-01'],
  clearance: 'L2',
};

export function createMockIdp(options: MockIdpOptions): MockIdp {
  const qrTtlSec = options.qrTtlSec ?? 180;
  const counters = { createQr: 0, pollQr: 0, exchange: 0, refresh: 0, logout: 0 };
  const qrs = new Map<string, QrEntry>();
  let seq = 0;
  let currentRefresh: string | null = null;
  const retiredRefresh = new Set<string>();
  let revoked = false;
  let refreshFailure = false;

  return {
    calls: () => ({ ...counters }),

    currentRefreshToken: () => currentRefresh,

    failNextRefresh: () => {
      refreshFailure = true;
    },

    confirm: (qrId: string) => {
      const entry = qrs.get(qrId);
      if (entry === undefined) return;
      seq += 1;
      entry.status = 'confirmed';
      entry.authCode = `code-${seq}`;
    },

    deny: (qrId: string) => {
      const entry = qrs.get(qrId);
      if (entry !== undefined) entry.status = 'denied';
    },

    async createQr(input): Promise<QrTicket> {
      counters.createQr += 1;
      seq += 1;
      const qrId = `qr-${seq}`;
      qrs.set(qrId, {
        qrId,
        state: input.state,
        challenge: input.codeChallenge,
        redirectUri: input.redirectUri,
        status: 'pending',
        authCode: null,
        expiresAt: options.clock.now() + qrTtlSec * 1000,
      });
      return {
        qrId,
        expiresInSec: qrTtlSec,
        imageDataUri: 'data:image/png;base64,iVBORw0KGgo=',
        authorizeUrl: `https://idp.example.test/authorize?state=${input.state}`,
      };
    },

    async pollQr(qrId: string): Promise<QrPollResult> {
      counters.pollQr += 1;
      const entry = qrs.get(qrId);
      if (entry === undefined) throw new IdentityError(AUTH_CODES.PARAMS_INVALID, 'qrId 不存在');
      if (entry.status === 'pending' && options.clock.now() >= entry.expiresAt) {
        entry.status = 'expired';
      }
      return entry.status === 'confirmed' && entry.authCode !== null
        ? { status: 'confirmed', authCode: entry.authCode }
        : { status: entry.status };
    },

    async exchange(
      input: ExchangeInput,
    ): Promise<{ tokens: AuthTokens; profile: IdentityProfile }> {
      counters.exchange += 1;
      const entry = [...qrs.values()].find((item) => item.authCode === input.authCode);
      if (
        entry === undefined ||
        entry.status !== 'confirmed' ||
        options.clock.now() >= entry.expiresAt
      ) {
        throw new IdentityError(AUTH_CODES.CODE_CONSUMED, '授权码已使用或已过期');
      }
      // PKCE 校验：用客户端提供的 verifier 重算 challenge，必须与创建二维码时一致
      if (challengeFor(input.codeVerifier) !== entry.challenge) {
        throw new IdentityError(AUTH_CODES.VALIDATION_FAILED, 'PKCE 校验失败');
      }
      if (entry.state !== input.state || entry.redirectUri !== input.redirectUri) {
        throw new IdentityError(AUTH_CODES.VALIDATION_FAILED, 'state/redirect_uri 不匹配');
      }
      if (options.orgAllowed === false) {
        throw new IdentityError(AUTH_CODES.ORG_NOT_ALLOWED, '组织未开通或账号已离职');
      }
      entry.authCode = null;
      entry.status = 'expired';
      currentRefresh = `refresh-${seq}`;
      return {
        tokens: {
          accessToken: `access-${seq}`,
          refreshToken: currentRefresh,
          expiresInSec: 7200,
          issuedAt: options.clock.now(),
        },
        profile: MOCK_PROFILE,
      };
    },

    async refresh(input: RefreshInput): Promise<{ tokens: AuthTokens }> {
      counters.refresh += 1;
      if (refreshFailure) {
        refreshFailure = false;
        throw new TypeError('network unreachable');
      }
      if (revoked || input.refreshToken !== currentRefresh) {
        if (retiredRefresh.has(input.refreshToken)) revoked = true;
        throw new IdentityError(AUTH_CODES.SESSION_REVOKED, '会话已被撤销');
      }
      seq += 1;
      retiredRefresh.add(currentRefresh);
      currentRefresh = `refresh-${seq}`;
      return {
        tokens: {
          accessToken: `access-${seq}`,
          refreshToken: currentRefresh,
          expiresInSec: 7200,
          issuedAt: options.clock.now(),
        },
      };
    },

    async logout(): Promise<void> {
      counters.logout += 1;
      if (currentRefresh !== null) retiredRefresh.add(currentRefresh);
      currentRefresh = null;
      revoked = true;
    },
  };
}
