/**
 * 会话与刷新：accessToken 只驻留主进程内存；refreshToken 走 safeStorage。
 *
 * 失败语义（spec/27 §9）：
 * - 并发刷新 → AUTH-2007；刷新令牌被吊销/复用 → AUTH-2008，并清空本地会话；
 * - 连续 5 次登录失败（10 分钟窗口）→ AUTH-2010 设备临时锁定。
 *
 * 作者：Sam（@sam）
 */
import { createHash, randomBytes } from 'node:crypto';

import { DomainError, isDomainError } from './auth-errors.js';
import type { DomainErrorCode } from './auth-errors.js';
import type { GatewayRefreshResult } from './gateway-client.js';
import type { DingTalkAdapter } from './oidc-adapter.js';
import type { Clock, DirectoryUser, Session, TokenSet } from './types.js';
import type { SecretResult, SecretStore } from '../settings/secret-types.js';

export class SessionPersistenceError extends Error {
  readonly code: 'ASTER-SECRET-UNAVAILABLE' | 'ASTER-SECRET-DECRYPT';

  constructor(code: 'ASTER-SECRET-UNAVAILABLE' | 'ASTER-SECRET-DECRYPT') {
    super(code);
    this.name = 'SessionPersistenceError';
    this.code = code;
  }
}

export interface SessionManagerOptions {
  readonly secrets: SecretStore;
  readonly clock: Clock;
  readonly deviceId: string;
  /**
   * 网关模式：刷新走身份网关，桌面端不持有钉钉 appKey/appSecret，也不直连钉钉。
   * 未注入时沿用适配器直连（仅开发验证路径）。
   */
  readonly refreshFn?: (refreshToken: string) => Promise<GatewayRefreshResult>;
  /** 网关模式：登出时吊销 refreshToken（POST /auth/logout） */
  readonly revokeFn?: (refreshToken: string) => Promise<void>;
}

/** 登出结果：revoked=网关已吊销；pending=网关不可达、本地已清且待补吊销；local-only=无令牌/无网关 */
export type LogoutOutcome = 'revoked' | 'pending' | 'local-only';

/** 重启恢复的本地令牌检查结果；missing/invalid 都不属于错误 */
export type RestoreSessionOutcome<T> =
  | { readonly status: 'missing' }
  | { readonly status: 'invalid' }
  | { readonly status: 'valid'; readonly value: T };

export interface EstablishInput {
  readonly user: DirectoryUser;
  readonly orgId: string;
  readonly deptPath: string;
  readonly tokens: TokenSet;
  /**
   * 服务端会话主键（网关下发）：有值时必须作为本地会话标识，
   * 使「同一会话」在客户端与服务端可对齐（E1 判据）。
   */
  readonly sessionId?: string;
}

const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;

function refreshSecretId(deviceId: string): string {
  // 设备号只取哈希前缀，避免把主机标识写进密钥条目名
  return `auth.refresh.${createHash('sha256').update(deviceId).digest('hex').slice(0, 16)}`;
}

/** 本地兜底标识：只在服务端未下发会话主键时使用，前缀沿用 sess- 兼容既有会话 */
function localSessionId(): string {
  return `sess-${randomBytes(12).toString('hex')}`;
}

/** establish 的调用方不止网关客户端，这里再校验一次：空串或纯空白一律按「未提供」处理 */
function usableSessionId(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** 待补吊销的 refreshToken：网关不可达时单独落盘，下次启动补一次 */
function pendingRevokeSecretId(deviceId: string): string {
  return `auth.revoke.pending.${createHash('sha256').update(deviceId).digest('hex').slice(0, 16)}`;
}

/** 服务端已判定令牌失效：补吊销视为完成，不再重试 */
function isTerminalRevokeCode(code: DomainErrorCode): boolean {
  return code === 'AUTH-2003' || code === 'AUTH-2004' || code === 'AUTH-2008';
}

export class SessionManager {
  private current: Session | null = null;
  private refreshing: Promise<TokenSet> | null = null;
  private failures = 0;
  private windowStart = 0;
  /** 上一次刷新失败码：仅用于任务门禁区分"网关不可达"与"凭证失效" */
  private lastFailure: DomainErrorCode | null = null;

  constructor(private readonly options: SessionManagerOptions) {}

  currentSession(): Session | null {
    return this.current;
  }

  lastRefreshFailure(): DomainErrorCode | null {
    return this.lastFailure;
  }

  /** 本地是否存有 refresh 密文：启动恢复前先判断，避免无凭证时的无效网络请求 */
  async hasStoredSession(): Promise<boolean> {
    const stored: SecretResult<string | null> = await this.options.secrets.get(
      refreshSecretId(this.options.deviceId),
    );
    if (!stored.ok) throw new SessionPersistenceError(stored.code);
    return stored.value !== null;
  }

  /**
   * 取消登录时丢弃刚建立的会话：清内存与 refresh 密文，并清掉待吊销标记。
   * 不发起网关吊销（登录事务本就未成立），确保取消后不残留任何登录状态。
   */
  async discard(): Promise<void> {
    this.current = null;
    this.lastFailure = null;
    await this.options.secrets.delete(refreshSecretId(this.options.deviceId));
    await this.options.secrets.delete(pendingRevokeSecretId(this.options.deviceId));
  }

  async establish(input: EstablishInput): Promise<Session> {
    const saved = await this.options.secrets.put(
      refreshSecretId(this.options.deviceId),
      input.tokens.refreshToken,
    );
    if (!saved.ok) throw new SessionPersistenceError(saved.code);
    const now = this.options.clock.now();
    const session: Session = {
      // 会话标识以服务端主键为准；只有网关没下发时才退到本地随机值（gateway-client 已留痕）
      sessionId: usableSessionId(input.sessionId) ?? localSessionId(),
      userId: input.user.userId,
      orgId: input.orgId,
      deptId: input.user.deptIds[0] ?? 0,
      deptPath: input.deptPath,
      roles: [],
      clearance: 'L1',
      deviceId: this.options.deviceId,
      accessToken: input.tokens.accessToken,
      expiresAt: now + Math.max(0, input.tokens.expiresInSec * 1000 - 30_000),
      issuedAt: now,
    };
    this.current = session;
    this.recordSuccess();
    return session;
  }

  assertNotLocked(): void {
    const now = this.options.clock.now();
    if (this.failures >= MAX_FAILURES && now - this.windowStart < FAILURE_WINDOW_MS) {
      throw new DomainError('AUTH-2010');
    }
  }

  recordFailure(): void {
    const now = this.options.clock.now();
    if (now - this.windowStart >= FAILURE_WINDOW_MS) {
      this.windowStart = now;
      this.failures = 0;
    }
    this.failures += 1;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.windowStart = 0;
    this.lastFailure = null;
  }

  async refresh(input: {
    readonly adapter: DingTalkAdapter;
    readonly appKey: string;
    readonly appSecret: string;
  }): Promise<TokenSet> {
    if (this.current === null) throw new DomainError('AUTH-2008');
    if (this.refreshing !== null) throw new DomainError('AUTH-2007');
    const operation = this.performRefresh(input);
    // 同步占位，保证并发调用第二次必然看到 AUTH-2007
    this.refreshing = operation;
    try {
      return await operation;
    } finally {
      this.refreshing = null;
    }
  }

  /**
   * 重启恢复：内存中无会话，仅凭加密库中的 refreshToken 换取新令牌。
   * 与 refresh 的区别是不要求 current 存在；并发保护与吊销语义保持一致。
   */
  async restoreRefresh(input: {
    readonly adapter: DingTalkAdapter;
    readonly appKey: string;
    readonly appSecret: string;
  }): Promise<TokenSet> {
    if (this.refreshing !== null) throw new DomainError('AUTH-2007');
    const operation = this.performRefresh(input);
    this.refreshing = operation;
    try {
      return await operation;
    } finally {
      this.refreshing = null;
    }
  }

  private async performRefresh(input: {
    readonly adapter: DingTalkAdapter;
    readonly appKey: string;
    readonly appSecret: string;
  }): Promise<TokenSet> {
    const id = refreshSecretId(this.options.deviceId);
    const stored: SecretResult<string | null> = await this.options.secrets.get(id);
    if (!stored.ok) throw new SessionPersistenceError(stored.code);
    if (stored.value === null) throw new DomainError('AUTH-2008');
    const refreshToken = stored.value;
    try {
      // 网关模式优先：refreshFn 由装配层注入，直连适配器只在开发装配下兜底
      const tokens: GatewayRefreshResult =
        this.options.refreshFn !== undefined
          ? await this.options.refreshFn(refreshToken)
          : await input.adapter.refreshToken({
              appKey: input.appKey,
              appSecret: input.appSecret,
              refreshToken,
            });
      const rotated = await this.options.secrets.rotate(id, tokens.refreshToken);
      if (!rotated.ok) throw new SessionPersistenceError(rotated.code);
      this.lastFailure = null;
      const current = this.current;
      if (current !== null) {
        const sessionId = usableSessionId(tokens.sessionId);
        this.current = {
          ...current,
          accessToken: tokens.accessToken,
          expiresAt: this.options.clock.now() + Math.max(0, tokens.expiresInSec * 1000 - 30_000),
          // 轮换会产生新的服务端会话主键：必须同步替换，否则本地标识停在旧会话上
          ...(sessionId === undefined ? {} : { sessionId }),
        };
      }
      return tokens;
    } catch (error) {
      this.lastFailure = isDomainError(error) ? error.code : null;
      if (error instanceof DomainError && error.code === 'AUTH-2008') {
        await this.options.secrets.delete(id);
        this.current = null;
      }
      throw error;
    }
  }

  /**
   * 重启恢复：只把本地 refreshToken 交给调用方的 revalidate（网关 GET /auth/session）。
   * 网关明确判定无效才清本地；传输失败原样抛出且不删密钥，避免把断网误判为登出。
   */
  async restoreSession<T>(
    revalidate: (
      refreshToken: string,
    ) => Promise<{ readonly status: 'valid'; readonly value: T } | { readonly status: 'invalid' }>,
  ): Promise<RestoreSessionOutcome<T>> {
    const id = refreshSecretId(this.options.deviceId);
    const stored: SecretResult<string | null> = await this.options.secrets.get(id);
    if (!stored.ok) throw new SessionPersistenceError(stored.code);
    if (stored.value === null) return { status: 'missing' };

    const outcome = await revalidate(stored.value);
    if (outcome.status === 'invalid') {
      // 服务端明确无效属于吊销信号：清本地，但不向 UI 抛错误
      await this.options.secrets.delete(id);
      this.current = null;
      return { status: 'invalid' };
    }
    return { status: 'valid', value: outcome.value };
  }

  /**
   * 登出：先读本地 refreshToken → 立即清本地会话与密文 → 再尝试网关吊销。
   * 网关不可达时本地凭证必须已经清掉，只把待吊销令牌单独落盘，避免凭证滞留。
   */
  async logout(): Promise<LogoutOutcome> {
    const id = refreshSecretId(this.options.deviceId);
    const stored: SecretResult<string | null> = await this.options.secrets.get(id);
    const refreshToken = stored.ok ? stored.value : null;

    this.current = null;
    this.lastFailure = null;
    await this.options.secrets.delete(id);

    if (refreshToken === null) return 'local-only';
    const revoke = this.options.revokeFn;
    if (revoke === undefined) return 'local-only';

    try {
      await revoke(refreshToken);
      return 'revoked';
    } catch (error) {
      if (isDomainError(error) && isTerminalRevokeCode(error.code)) {
        // 服务端已判定该令牌失效，吊销目的已达成
        return 'revoked';
      }
      const pending = await this.options.secrets.put(
        pendingRevokeSecretId(this.options.deviceId),
        refreshToken,
      );
      if (!pending.ok) throw new SessionPersistenceError(pending.code);
      return 'pending';
    }
  }

  /** 下次启动（或网络恢复）补一次吊销；令牌本身已失效时直接清待办 */
  async retryPendingRevocations(): Promise<'none' | 'revoked' | 'pending'> {
    const id = pendingRevokeSecretId(this.options.deviceId);
    const stored: SecretResult<string | null> = await this.options.secrets.get(id);
    if (!stored.ok) throw new SessionPersistenceError(stored.code);
    if (stored.value === null) return 'none';
    const revoke = this.options.revokeFn;
    if (revoke === undefined) return 'none';

    try {
      await revoke(stored.value);
      await this.options.secrets.delete(id);
      return 'revoked';
    } catch (error) {
      if (isDomainError(error) && isTerminalRevokeCode(error.code)) {
        await this.options.secrets.delete(id);
        return 'revoked';
      }
      return 'pending';
    }
  }
}
