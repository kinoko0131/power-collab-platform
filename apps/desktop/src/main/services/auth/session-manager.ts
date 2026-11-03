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

import { DomainError } from './auth-errors.js';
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
  readonly refreshFn?: (refreshToken: string) => Promise<TokenSet>;
}

export interface EstablishInput {
  readonly user: DirectoryUser;
  readonly orgId: string;
  readonly deptPath: string;
  readonly tokens: TokenSet;
}

const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;

function refreshSecretId(deviceId: string): string {
  // 设备号只取哈希前缀，避免把主机标识写进密钥条目名
  return `auth.refresh.${createHash('sha256').update(deviceId).digest('hex').slice(0, 16)}`;
}

export class SessionManager {
  private current: Session | null = null;
  private refreshing: Promise<TokenSet> | null = null;
  private failures = 0;
  private windowStart = 0;

  constructor(private readonly options: SessionManagerOptions) {}

  currentSession(): Session | null {
    return this.current;
  }

  async establish(input: EstablishInput): Promise<Session> {
    const saved = await this.options.secrets.put(
      refreshSecretId(this.options.deviceId),
      input.tokens.refreshToken,
    );
    if (!saved.ok) throw new SessionPersistenceError(saved.code);
    const now = this.options.clock.now();
    const session: Session = {
      sessionId: `sess-${randomBytes(12).toString('hex')}`,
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
      const tokens =
        this.options.refreshFn !== undefined
          ? await this.options.refreshFn(refreshToken)
          : await input.adapter.refreshToken({
              appKey: input.appKey,
              appSecret: input.appSecret,
              refreshToken,
            });
      const rotated = await this.options.secrets.rotate(id, tokens.refreshToken);
      if (!rotated.ok) throw new SessionPersistenceError(rotated.code);
      const current = this.current;
      if (current !== null) {
        this.current = {
          ...current,
          accessToken: tokens.accessToken,
          expiresAt: this.options.clock.now() + Math.max(0, tokens.expiresInSec * 1000 - 30_000),
        };
      }
      return tokens;
    } catch (error) {
      if (error instanceof DomainError && error.code === 'AUTH-2008') {
        await this.options.secrets.delete(id);
        this.current = null;
      }
      throw error;
    }
  }

  async logout(): Promise<void> {
    this.current = null;
    await this.options.secrets.delete(refreshSecretId(this.options.deviceId));
  }
}
