/**
 * 登录编排：state/PKCE → 回环回调 → 换 token → 用户/部门 → 组织快照 → 会话。
 *
 * 本文件只调用 Adapter，不感知 mock/real；失败统一映射为 DomainError，
 * 且日志只记录错误码与阶段，不记录 token、code、appSecret。
 *
 * 作者：Sam（@sam）
 */
import { DomainError, isDomainError } from './auth-errors.js';
import type { ResolvedIdentityDependency } from './dependency-registry.js';
import type { CallbackParams, LoopbackReceiver } from './loopback.js';
import { createAuthState, createPkcePair, stateMatches } from './pkce.js';
import type { OrgSyncService } from './org-sync.js';
import type { OrgSnapshot } from './org-store.js';
import type { SessionManager } from './session-manager.js';
import type { AuthLogger } from './redaction.js';
import type { Clock, DirectoryUser, Session, TokenSet } from './types.js';

export interface LoginOptions {
  readonly openExternal: (url: string) => Promise<void>;
  readonly signal?: AbortSignal;
}

export interface LoginResult {
  readonly session: Session;
  readonly user: DirectoryUser;
  readonly tokens: TokenSet;
  readonly orgSnapshot: OrgSnapshot;
}

export interface AuthServiceOptions {
  readonly dependency: ResolvedIdentityDependency;
  readonly sessions: SessionManager;
  readonly orgSync: OrgSyncService;
  readonly loopback: (redirectPath: string) => LoopbackReceiver;
  readonly clock: Clock;
  readonly logger: AuthLogger;
  readonly deviceId: string;
}

function mapCallbackFailure(error: unknown, signal: AbortSignal | undefined): DomainError {
  if (isDomainError(error)) return error;
  if (signal?.aborted === true) return new DomainError('AUTH-2005');
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : '';
  if (name === 'AbortError') return new DomainError('AUTH-2005');
  if (message === 'callback timeout') return new DomainError('AUTH-2004');
  return new DomainError('AUTH-2001');
}

function callbackToFailure(params: CallbackParams, expectedState: string): never {
  if (!stateMatches(expectedState, params.state)) throw new DomainError('AUTH-2003');
  if (params.error !== undefined) {
    throw new DomainError(params.error === 'access_denied' ? 'AUTH-2005' : 'AUTH-2001');
  }
  // 正常回调不应进入本函数；作为兜底仍抛领域错误，避免返回半成品
  throw new DomainError('AUTH-2001');
}

export class AuthService {
  constructor(private readonly options: AuthServiceOptions) {}

  private get dependency(): ResolvedIdentityDependency {
    return this.options.dependency;
  }

  async login(options: LoginOptions): Promise<LoginResult> {
    this.options.sessions.assertNotLocked();
    const state = createAuthState();
    const pkce = createPkcePair();
    const receiver = this.options.loopback(this.dependency.adapter.endpoints.redirectPath);
    try {
      const { redirectUri } = await receiver.start();
      const authorizeUrl = this.dependency.adapter.buildAuthorizeUrl({
        state,
        codeChallenge: pkce.challenge,
        redirectUri,
      });
      this.options.logger.log({
        level: 'info',
        event: 'auth.login.started',
        message: '开始钉钉登录',
        fields: { mode: this.dependency.mode },
      });
      await options.openExternal(authorizeUrl).catch(() => {
        throw new DomainError('AUTH-2001', '无法打开授权页');
      });
      let callback: CallbackParams;
      try {
        callback = await receiver.waitForCallback(options.signal ?? new AbortController().signal);
      } catch (error) {
        throw mapCallbackFailure(error, options.signal);
      }
      if (!stateMatches(state, callback.state) || callback.error !== undefined) {
        throw callbackToFailure(callback, state);
      }
      const code = callback.code;
      if (code === undefined || code === '') throw new DomainError('AUTH-2001');

      const tokens = await this.dependency.adapter.exchangeCode({
        appKey: this.dependency.credentials.appKey,
        appSecret: this.dependency.credentials.appSecret,
        code,
        codeVerifier: pkce.verifier,
      });
      const me = await this.dependency.adapter.fetchCurrentUser(tokens.accessToken);
      const corpAccessToken = await this.dependency.adapter.fetchCorpToken(
        this.dependency.credentials.appKey,
        this.dependency.credentials.appSecret,
      );
      const user = await this.dependency.adapter.resolveDirectoryUser(corpAccessToken, me.unionId);
      if (user.status !== 'active') throw new DomainError('AUTH-2006');

      const orgId =
        this.dependency.org.orgId ?? tokens.corpId ?? this.dependency.credentials.appKey;
      const orgName = this.dependency.org.orgName ?? tokens.corpId ?? '钉钉组织';
      const orgSnapshot = await this.options.orgSync.fullSync({
        adapter: this.dependency.adapter,
        corpAccessToken,
        orgId,
        orgName,
        rootDeptId: this.dependency.org.rootDeptId,
        maxDepth: this.dependency.org.maxDepth,
        now: this.options.clock.now(),
      });
      const deptPath = this.resolveDeptPath(orgSnapshot, user, orgName);

      const session = await this.options.sessions.establish({
        user,
        orgId,
        deptPath,
        tokens,
      });
      this.options.sessions.recordSuccess();
      this.options.logger.log({
        level: 'info',
        event: 'auth.login.success',
        message: '钉钉登录成功',
        fields: { userId: user.userId, orgId, mode: this.dependency.mode },
      });
      return { session, user, tokens, orgSnapshot };
    } catch (error) {
      if (isDomainError(error) && error.code !== 'AUTH-2005' && error.code !== 'AUTH-2010') {
        this.options.sessions.recordFailure();
      }
      this.options.logger.log({
        level: 'error',
        event: 'auth.login.failed',
        message: '钉钉登录失败',
        fields: {
          code: isDomainError(error) ? error.code : 'UNKNOWN',
          mode: this.dependency.mode,
        },
      });
      throw error;
    } finally {
      await receiver.close();
    }
  }

  /**
   * 进程重启后的会话恢复：内存不持有任何旧 accessToken，
   * 只用加密库中的 refreshToken 换取新令牌；组织快照优先复用已落库版本。
   */
  async restore(): Promise<LoginResult> {
    this.options.sessions.assertNotLocked();
    try {
      const tokens = await this.options.sessions.restoreRefresh({
        adapter: this.dependency.adapter,
        appKey: this.dependency.credentials.appKey,
        appSecret: this.dependency.credentials.appSecret,
      });
      const me = await this.dependency.adapter.fetchCurrentUser(tokens.accessToken);
      const corpAccessToken = await this.dependency.adapter.fetchCorpToken(
        this.dependency.credentials.appKey,
        this.dependency.credentials.appSecret,
      );
      const user = await this.dependency.adapter.resolveDirectoryUser(corpAccessToken, me.unionId);
      if (user.status !== 'active') throw new DomainError('AUTH-2006');

      const orgId =
        this.dependency.org.orgId ?? tokens.corpId ?? this.dependency.credentials.appKey;
      const orgName = this.dependency.org.orgName ?? tokens.corpId ?? '钉钉组织';
      const orgSnapshot =
        (await this.options.orgSync.snapshot()) ??
        (await this.options.orgSync.fullSync({
          adapter: this.dependency.adapter,
          corpAccessToken,
          orgId,
          orgName,
          rootDeptId: this.dependency.org.rootDeptId,
          maxDepth: this.dependency.org.maxDepth,
          now: this.options.clock.now(),
        }));
      const deptPath = this.resolveDeptPath(orgSnapshot, user, orgName);

      const session = await this.options.sessions.establish({ user, orgId, deptPath, tokens });
      this.options.sessions.recordSuccess();
      this.options.logger.log({
        level: 'info',
        event: 'auth.session.restored',
        message: '会话已恢复',
        fields: { userId: user.userId, orgId, mode: this.dependency.mode },
      });
      return { session, user, tokens, orgSnapshot };
    } catch (error) {
      this.options.logger.log({
        level: 'error',
        event: 'auth.session.restore.failed',
        message: '会话恢复失败',
        fields: {
          code: isDomainError(error) ? error.code : 'UNKNOWN',
          mode: this.dependency.mode,
        },
      });
      throw error;
    }
  }

  private resolveDeptPath(snapshot: OrgSnapshot, user: DirectoryUser, fallback: string): string {
    for (const deptId of user.deptIds) {
      const department = snapshot.departments.find((item) => item.deptId === deptId);
      if (department !== undefined) return department.path;
    }
    return fallback;
  }

  async refresh(): Promise<TokenSet> {
    return this.options.sessions.refresh({
      adapter: this.dependency.adapter,
      appKey: this.dependency.credentials.appKey,
      appSecret: this.dependency.credentials.appSecret,
    });
  }

  async logout(): Promise<void> {
    await this.options.sessions.logout();
    this.options.logger.log({
      level: 'info',
      event: 'auth.logout',
      message: '已退出登录',
      fields: { deviceCountHint: 1 },
    });
  }
}
