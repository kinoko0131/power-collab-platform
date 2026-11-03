/**
 * 会话状态机：刷新轮换、重放拒绝、72h 离线宽限与强制下线（spec/27 §4、§5.1、§7）。
 *
 * 判定口径：
 * - 登录成功或刷新成功 → ONLINE，并记录最近在线时间；
 * - 刷新遇到网络/限流失败 → OFFLINE_GRACE，宽限从最近在线时间起算（默认 72h）；
 * - 宽限耗尽 → OFFLINE_LOCKED（能力降级为只读），刷新令牌仍保留，
 *   重新联网后再次刷新即恢复 ONLINE（spec/27 §7.3）；
 * - 刷新时代理令牌重放（AUTH-2008）/ 组织移除（AUTH-2006）/ 主动登出 → 清除本地刷新令牌并 SIGNED_OUT。
 *
 * 状态判定必须能在无网络时本地完成，因此不依赖服务端。
 *
 * 作者：Sam（@sam）
 */
import { AUTH_CODES, IdentityError } from './errors.js';
import { GRACE_PERIOD_MS, REFRESH_SECRET_REF } from './types.js';
import type {
  AuditPort,
  ClockPort,
  IdentityGatewayPort,
  IdentityProfile,
  SecretStorePort,
  SessionState,
} from './types.js';

export interface SessionOptions {
  gateway: IdentityGatewayPort;
  secrets: SecretStorePort;
  clock: ClockPort;
  audit: AuditPort;
  deviceId: string;
  gracePeriodMs?: number;
  /** 持久化层恢复出来的最近在线时间；缺失时按当前时间起算宽限 */
  initialLastOnlineAt?: number;
}

export type RefreshOutcome =
  | { ok: true; state: 'ONLINE' }
  | { ok: false; state: SessionState; reason: string; errorCode?: string };

/** 这些错误意味着会话已不可恢复，必须清凭证并要求重新登录 */
const FORCED_OUT_CODES = new Set<string>([AUTH_CODES.SESSION_REVOKED, AUTH_CODES.ORG_NOT_ALLOWED]);

export class IdentitySession {
  private readonly gracePeriodMs: number;
  private accessToken: string | null = null;
  private profile: IdentityProfile | null = null;
  private lastOnlineAt: number | null = null;
  private phase: SessionState = 'SIGNED_OUT';

  constructor(private readonly options: SessionOptions) {
    this.gracePeriodMs = options.gracePeriodMs ?? GRACE_PERIOD_MS;
    this.lastOnlineAt = options.initialLastOnlineAt ?? null;
  }

  get isSignedOut(): boolean {
    return this.phase === 'SIGNED_OUT';
  }

  getProfile(): IdentityProfile | null {
    return this.profile;
  }

  /** 重启后恢复：有刷新令牌即进入离线宽限，等待下一次刷新确认在线 */
  async restore(): Promise<SessionState> {
    const refresh = await this.options.secrets.read(REFRESH_SECRET_REF);
    if (refresh === null || refresh === '') {
      this.phase = 'SIGNED_OUT';
      return this.phase;
    }
    if (this.lastOnlineAt === null) this.lastOnlineAt = this.options.clock.now();
    this.phase = this.withinGrace() ? 'OFFLINE_GRACE' : 'OFFLINE_LOCKED';
    return this.phase;
  }

  adoptLogin(result: { profile: IdentityProfile }): void {
    this.profile = result.profile;
    this.lastOnlineAt = this.options.clock.now();
    this.phase = 'ONLINE';
  }

  state(): SessionState {
    return this.phase;
  }

  graceRemainingMs(): number {
    if (this.lastOnlineAt === null) return 0;
    return Math.max(0, this.gracePeriodMs - (this.options.clock.now() - this.lastOnlineAt));
  }

  async refresh(): Promise<RefreshOutcome> {
    const refreshToken = await this.options.secrets.read(REFRESH_SECRET_REF);
    if (refreshToken === null || refreshToken === '') {
      this.phase = 'SIGNED_OUT';
      return { ok: false, state: 'SIGNED_OUT', reason: 'no_refresh_token' };
    }

    try {
      const rotated = await this.options.gateway.refresh({
        refreshToken,
        deviceId: this.options.deviceId,
      });
      await this.options.secrets.write(REFRESH_SECRET_REF, rotated.tokens.refreshToken);
      this.accessToken = rotated.tokens.accessToken;
      this.lastOnlineAt = this.options.clock.now();
      this.phase = 'ONLINE';
      this.options.audit.append({
        at: this.lastOnlineAt,
        type: 'auth.refresh.rotated',
        ...(this.profile !== null ? { userId: this.profile.userId } : {}),
      });
      return { ok: true, state: 'ONLINE' };
    } catch (error) {
      const errorCode = error instanceof IdentityError ? error.code : 'NETWORK';
      if (error instanceof IdentityError && FORCED_OUT_CODES.has(error.code)) {
        await this.forceSignOut('forced_logout', error.code);
        return { ok: false, state: 'SIGNED_OUT', reason: 'forced_logout', errorCode: error.code };
      }
      if (errorCode === AUTH_CODES.REFRESH_CONFLICT) {
        // 并发刷新冲突：会话仍然有效，交由调用方合并请求，不降级为离线
        return { ok: false, state: this.phase, reason: 'refresh_conflict', errorCode };
      }
      this.phase = this.withinGrace() ? 'OFFLINE_GRACE' : 'OFFLINE_LOCKED';
      this.options.audit.append({
        at: this.options.clock.now(),
        type: 'auth.offline.grace',
        detail: errorCode,
        ...(this.profile !== null ? { userId: this.profile.userId } : {}),
      });
      return {
        ok: false,
        state: this.phase,
        reason: this.phase === 'OFFLINE_LOCKED' ? 'grace_expired' : 'offline',
        errorCode,
      };
    }
  }

  async signOut(): Promise<void> {
    const refreshToken = await this.options.secrets.read(REFRESH_SECRET_REF);
    if (refreshToken !== null && refreshToken !== '') {
      try {
        await this.options.gateway.logout(refreshToken);
      } catch {
        // 离线登出：本地仍必须清除凭证
      }
    }
    await this.forceSignOut('logout');
  }

  /** 宽限内判定：最近在线至今 < 宽限期即仍在宽限 */
  private withinGrace(): boolean {
    if (this.lastOnlineAt === null) return true;
    return this.options.clock.now() - this.lastOnlineAt < this.gracePeriodMs;
  }

  private async forceSignOut(reason: 'logout' | 'forced_logout', detail?: string): Promise<void> {
    await this.options.secrets.delete(REFRESH_SECRET_REF);
    this.phase = 'SIGNED_OUT';
    this.accessToken = null;
    this.options.audit.append({
      at: this.options.clock.now(),
      type: reason === 'logout' ? 'auth.logout' : 'auth.forced_logout',
      ...(this.profile !== null ? { userId: this.profile.userId } : {}),
      ...(detail !== undefined ? { detail } : {}),
    });
  }
}
