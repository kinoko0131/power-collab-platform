/**
 * 身份客户端类型（spec/27 §2、§4）。
 *
 * 约束：刷新令牌只进密钥后端；审计事件永不包含 access/refresh token。
 *
 * 作者：Sam（@sam）
 */
export interface IdentityProfile {
  userId: string;
  displayName: string;
  orgId: string;
  deptIds: string[];
  roles: string[];
  clearance: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresInSec: number;
  issuedAt: number;
}

export interface QrTicket {
  qrId: string;
  expiresInSec: number;
  imageDataUri: string;
  authorizeUrl: string;
}

export type QrPollStatus = 'pending' | 'scanned' | 'confirmed' | 'expired' | 'denied';

export interface QrPollResult {
  status: QrPollStatus;
  authCode?: string;
}

export interface ExchangeInput {
  authCode: string;
  codeVerifier: string;
  redirectUri: string;
  deviceId: string;
  state: string;
}

export interface RefreshInput {
  refreshToken: string;
  deviceId: string;
}

/** 身份网关端口：仿真与真实实现结构一致，切换只改注入（spec/30 §2.2） */
export interface IdentityGatewayPort {
  createQr(input: {
    state: string;
    codeChallenge: string;
    redirectUri: string;
    deviceId: string;
  }): Promise<QrTicket>;
  pollQr(qrId: string): Promise<QrPollResult>;
  exchange(input: ExchangeInput): Promise<{ tokens: AuthTokens; profile: IdentityProfile }>;
  refresh(input: RefreshInput): Promise<{ tokens: AuthTokens }>;
  logout(refreshToken: string): Promise<void>;
}

export interface SecretStorePort {
  read(ref: string): Promise<string | null>;
  write(ref: string, secret: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

export interface ClockPort {
  now(): number;
}

export interface IdentityAuditEvent {
  at: number;
  type:
    | 'auth.login.begin'
    | 'auth.login.success'
    | 'auth.logout'
    | 'auth.refresh.rotated'
    | 'auth.forced_logout'
    | 'auth.offline.grace';
  userId?: string;
  detail?: string;
}

export interface AuditPort {
  append(event: IdentityAuditEvent): void;
  list(): IdentityAuditEvent[];
}

export type SessionState = 'ONLINE' | 'OFFLINE_GRACE' | 'OFFLINE_LOCKED' | 'SIGNED_OUT';

export const GRACE_PERIOD_MS = 72 * 60 * 60 * 1000;
export const REFRESH_SECRET_REF = 'identity.dingtalk.refresh';
