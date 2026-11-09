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
import type { DeviceFlow, DeviceFlowBegin } from './device-flow.js';
import type { GatewayClient, GatewayIdentity } from './gateway-client.js';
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

/**
 * 重启恢复的三种结果（不是异常）：
 * - restored：网关确认有效，已重建会话
 * - unauthenticated：本地无凭证或网关明确判定无效（静默回登录页，不弹错误）
 * - offline：网关不可达，本地会话与密钥原样保留，不能误判为登出
 */
export type RestoreResult =
  | { readonly status: 'restored'; readonly result: LoginResult }
  | { readonly status: 'unauthenticated' }
  | { readonly status: 'offline' };

export interface AuthServiceOptions {
  readonly dependency: ResolvedIdentityDependency;
  readonly sessions: SessionManager;
  readonly orgSync: OrgSyncService;
  readonly loopback: (redirectPath: string) => LoopbackReceiver;
  /**
   * 设备码流程（生产）：存在即走网关扫码，不再启动本机回环。
   * 缺失时才走 loopback（仅开发验证路径）。
   */
  readonly deviceFlow?: DeviceFlow;
  /** 身份网关客户端：存在时恢复/组织同步都走网关，不再直连钉钉 */
  readonly gateway?: GatewayClient;
  readonly clock: Clock;
  readonly logger: AuthLogger;
  readonly deviceId: string;
}

export type DeviceLoginPollResult =
  | { readonly status: 'pending' }
  | { readonly status: 'authorized'; readonly result: LoginResult };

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

/** 独立的 abort 读取，避免 TS 对 readonly 属性的控制流窄化把第二次判断判成死代码 */
function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

export class AuthService {
  constructor(private readonly options: AuthServiceOptions) {}

  private get dependency(): ResolvedIdentityDependency {
    return this.options.dependency;
  }

  async login(options: LoginOptions): Promise<LoginResult> {
    // 生产走设备码：本机回环只在无 deviceFlow 的开发装配下使用
    if (this.options.deviceFlow !== undefined) return this.loginViaGateway(options);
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
      const remote = await this.options.orgSync.fullSync({
        adapter: this.dependency.adapter,
        corpAccessToken,
        orgId,
        orgName,
        rootDeptId: this.dependency.org.rootDeptId,
        maxDepth: this.dependency.org.maxDepth,
        now: this.options.clock.now(),
      });
      const dept = this.resolveDept(remote, user, orgName);
      const deptPath = dept.path;
      // 登录结果只带本人与所属部门路径；全量部门树/成员名单不进入会话快照
      const orgSnapshot = this.scopeFrom(orgId, orgName, dept.deptId, deptPath, remote);

      // 取消可能发生在换取凭证/同步组织等前置 await 期间：建会话前先判定
      if (isAborted(options.signal)) throw new DomainError('AUTH-2005');
      const session = await this.options.sessions.establish({
        user,
        orgId,
        deptPath,
        tokens,
      });
      // 取消落在 establish 落盘 await 期间：丢弃刚建立的会话，避免半成品会话残留
      if (isAborted(options.signal)) {
        await this.options.sessions.discard();
        throw new DomainError('AUTH-2005');
      }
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
   * 设备码登录第一步：申请事务并返回核对码/验证地址（不阻塞）。
   * deviceCode 留在 DeviceFlow 内部，本方法只回传可展示信息。
   */
  async beginDeviceLogin(): Promise<DeviceFlowBegin> {
    const flow = this.options.deviceFlow;
    if (flow === undefined) throw new DomainError('AUTH-2001', '未配置身份网关');
    this.options.sessions.assertNotLocked();
    this.options.logger.log({
      level: 'info',
      event: 'auth.login.started',
      message: '开始设备码登录',
      fields: { mode: this.dependency.mode },
    });
    return flow.begin();
  }

  /**
   * 设备码登录第二步：单次轮询。
   * pending 不产生失败计数；authorized 即建会话；denied/expired/used/unknown 由网关客户端抛对应码。
   */
  async pollDeviceLogin(signal?: AbortSignal): Promise<DeviceLoginPollResult> {
    const flow = this.options.deviceFlow;
    if (flow === undefined) throw new DomainError('AUTH-2001', '未配置身份网关');
    try {
      const result = await flow.poll(signal);
      if (result.status === 'pending') return { status: 'pending' };
      const orgSnapshot = await this.resolveOrgSnapshot(result.identity, false);
      return {
        status: 'authorized',
        result: await this.establishFromGateway(result.identity, orgSnapshot, false, signal),
      };
    } catch (error) {
      // 用户取消时底层抛 AbortError：统一收尾为 AUTH-2005，且不计入失败计数
      throw this.normalizeCancel(error, signal);
    }
  }

  /**
   * 把取消信号/AbortError 归一为领域错误 AUTH-2005，其余错误原样透传（保留网关码）。
   * 取消不计入失败计数：recordLoginFailure 已对 AUTH-2005 跳过。
   */
  private normalizeCancel(error: unknown, signal?: AbortSignal): unknown {
    const normalized =
      isAborted(signal) || (error instanceof Error && error.name === 'AbortError')
        ? new DomainError('AUTH-2005')
        : error;
    this.recordLoginFailure(normalized);
    return normalized;
  }

  /**
   * 取消进行中的登录：作废本地设备码事务。
   * 幂等，不触碰任何已建立的会话；会话清理由 establish 阶段的 abort 检查兜底。
   */
  cancelLogin(): void {
    this.options.deviceFlow?.cancel();
  }

  /** 统一失败记账与日志：AUTH-2005/2010 不计入锁定窗口 */
  private recordLoginFailure(error: unknown): void {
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
  }

  /**
   * 网关已授权的会话落地。
   * 组织快照来自网关全量同步（GET /org/sync/full）；网关尚未提供该端点时
   * 才退回会话内最小快照，客户端不持有 corpAccessToken，也不直连钉钉组织接口。
   */
  private async establishFromGateway(
    identity: GatewayIdentity,
    orgSnapshot: OrgSnapshot,
    restored = false,
    signal?: AbortSignal,
  ): Promise<LoginResult> {
    if (identity.user.status !== 'active') throw new DomainError('AUTH-2006');
    // 取消可能发生在轮询返回与建会话之间：先拦截，避免建立任何会话
    if (isAborted(signal)) throw new DomainError('AUTH-2005');
    const session = await this.options.sessions.establish({
      user: identity.user,
      orgId: identity.orgId,
      deptPath: identity.deptPath,
      tokens: identity.tokens,
      // 网关下发的会话主键原样透传：登录、轮询授权与重启恢复都走这里，两侧标识才能同源
      ...(identity.sessionId === undefined ? {} : { sessionId: identity.sessionId }),
    });
    // 取消也可能恰好落在落盘 await 期间：丢弃刚建立的会话（含待吊销标记）
    if (isAborted(signal)) {
      await this.options.sessions.discard();
      throw new DomainError('AUTH-2005');
    }
    this.options.sessions.recordSuccess();
    this.options.logger.log({
      level: 'info',
      event: restored ? 'auth.session.restored' : 'auth.login.success',
      message: restored ? '会话已恢复' : '钉钉登录成功',
      fields: { userId: identity.user.userId, orgId: identity.orgId, mode: this.dependency.mode },
    });
    return {
      session,
      user: identity.user,
      tokens: identity.tokens,
      orgSnapshot,
    };
  }

  /** 会话内最小快照：网关没有全量同步端点时的兜底，许可为空 */
  private minimalSnapshot(identity: GatewayIdentity): OrgSnapshot {
    return this.minimalFrom(identity.orgId, identity.orgName, identity.deptId, identity.deptPath);
  }

  /**
   * 桌面端只保留「本人 + 所属部门路径 + 许可」：
   * 全量同步仅用于取回本组织的许可清单，部门树与成员名单不落盘也不进入登录结果。
   */
  private scopedSnapshot(identity: GatewayIdentity, source: OrgSnapshot | null): OrgSnapshot {
    return this.scopeFrom(
      identity.orgId,
      identity.orgName,
      identity.deptId,
      identity.deptPath,
      source,
    );
  }

  /** 统一裁剪：只留一个部门路径与许可，其余字段沿用来源 */
  private scopeFrom(
    orgId: string,
    orgName: string,
    deptId: number,
    deptPath: string,
    source: OrgSnapshot | null,
  ): OrgSnapshot {
    const base = this.minimalFrom(orgId, orgName, deptId, deptPath);
    if (source === null) return base;
    return {
      ...base,
      orgVersion: source.orgVersion,
      syncedAt: source.syncedAt,
      stale: source.stale,
      licenses: source.licenses,
    };
  }

  private minimalFrom(
    orgId: string,
    orgName: string,
    deptId: number,
    deptPath: string,
  ): OrgSnapshot {
    return {
      orgId,
      orgName,
      orgVersion: 'gateway',
      syncedAt: this.options.clock.now(),
      stale: false,
      cursor: null,
      licenses: [],
      departments: [
        { deptId, name: deptPath, parentId: 0, path: deptPath, order: 0, status: 'active' },
      ],
      members: [],
    };
  }

  /**
   * 组织消费路径：网关全量同步优先，失败时绝不覆盖已有缓存。
   * - 网关返回 404：视为端点尚未部署（预留），保留最小快照
   * - 响应缺字段/部分失败：整体丢弃，继续使用旧快照（没有旧快照才抛错）
   */
  private async resolveOrgSnapshot(
    identity: GatewayIdentity,
    preferCache: boolean,
  ): Promise<OrgSnapshot> {
    const gateway = this.options.gateway;
    if (gateway === undefined) return this.minimalSnapshot(identity);
    if (preferCache) {
      const cached = await this.options.orgSync.snapshot();
      if (cached !== null) return this.scopedSnapshot(identity, cached);
    }
    try {
      const remote = await gateway.fullSync(identity.tokens.accessToken);
      if (remote === null) return this.minimalSnapshot(identity);
      // 全量响应只用来取许可；部门树/成员在这里被裁掉，绝不落盘
      return await this.options.orgSync.applyRemote(this.scopedSnapshot(identity, remote));
    } catch (error) {
      const cached = await this.options.orgSync.snapshot();
      if (cached !== null) return this.scopedSnapshot(identity, cached);
      throw error;
    }
  }

  /** 阻塞式设备码登录（供旧通道内部转发；验证页由系统浏览器打开） */
  private async loginViaGateway(options: LoginOptions): Promise<LoginResult> {
    const flow = this.options.deviceFlow;
    if (flow === undefined) throw new DomainError('AUTH-2001', '未配置身份网关');
    try {
      const begun = await this.beginDeviceLogin();
      await options.openExternal(begun.verificationUri).catch(() => {
        throw new DomainError('AUTH-2001', '无法打开验证页');
      });
      const identity = await flow.waitForAuthorization(options.signal);
      const orgSnapshot = await this.resolveOrgSnapshot(identity, false);
      return await this.establishFromGateway(identity, orgSnapshot, false, options.signal);
    } catch (error) {
      // 设备码轮询/等待授权被取消时同为 AUTH-2005，避免把 AbortError 直接冒到 IPC
      throw this.normalizeCancel(error, options.signal);
    }
  }

  /**
   * 进程重启后的会话恢复。
   *
   * 生产（有网关）：本地 refreshToken → GET /auth/session 校验；
   * - 有效：重建会话，组织快照优先复用缓存
   * - 无效：静默返回 unauthenticated（清本地密文，不弹错误）
   * - 不可达：返回 offline，本地会话与密钥全部保留（断网 ≠ 登出）
   *
   * 无网关（仅开发 mock 装配）时才走适配器直连刷新。
   */
  async restore(): Promise<RestoreResult> {
    this.options.sessions.assertNotLocked();
    // 没有任何本地凭证时直接判定未登录，既不发无用请求，也不产生错误噪声
    if (!(await this.options.sessions.hasStoredSession())) {
      return { status: 'unauthenticated' };
    }
    const gateway = this.options.gateway;
    if (gateway === undefined) {
      return { status: 'restored', result: await this.restoreViaAdapter() };
    }

    try {
      const outcome = await this.options.sessions.restoreSession(async (refreshToken) => {
        const checked = await gateway.getSession(refreshToken);
        return checked.status === 'invalid'
          ? { status: 'invalid' as const }
          : { status: 'valid' as const, value: checked.identity };
      });

      if (outcome.status !== 'valid') {
        this.options.logger.log({
          level: 'info',
          event: 'auth.session.restore.invalid',
          message: '会话不可用，需要重新登录',
          fields: { code: 'AUTH-2003', mode: this.dependency.mode },
        });
        return { status: 'unauthenticated' };
      }

      const identity = outcome.value;
      const orgSnapshot = await this.resolveOrgSnapshot(identity, true);
      const result = await this.establishFromGateway(identity, orgSnapshot, true);
      return { status: 'restored', result };
    } catch (error) {
      if (isDomainError(error) && error.code === 'AUTH-2002') {
        // 网关不可达：保留本地会话与密钥，等网络恢复后重试，不能当作登出
        this.options.logger.log({
          level: 'warn',
          event: 'auth.session.restore.offline',
          message: '离线，稍后重试（本地凭证已保留，无需重新扫码）',
          fields: { code: 'AUTH-2002', mode: this.dependency.mode },
        });
        return { status: 'offline' };
      }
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

  /** 开发 mock 装配（无网关）的直连恢复；生产不进入此分支 */
  private async restoreViaAdapter(): Promise<LoginResult> {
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
      const source =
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
      // 适配器恢复路径同样裁剪：只留本人所属部门，全量名单不出内存也不落盘
      const dept = this.resolveDept(source, user, orgName);
      const orgSnapshot = this.scopeFrom(orgId, orgName, dept.deptId, dept.path, source);

      const session = await this.options.sessions.establish({
        user,
        orgId,
        deptPath: dept.path,
        tokens,
      });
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

  /** 本人所属部门：优先取快照中命中的第一个部门，未命中时退回首个部门号与兜底路径 */
  private resolveDept(
    snapshot: OrgSnapshot,
    user: DirectoryUser,
    fallback: string,
  ): { deptId: number; path: string } {
    for (const deptId of user.deptIds) {
      const department = snapshot.departments.find((item) => item.deptId === deptId);
      if (department !== undefined) return { deptId, path: department.path };
    }
    return { deptId: user.deptIds[0] ?? 0, path: fallback };
  }

  async refresh(): Promise<TokenSet> {
    return this.options.sessions.refresh({
      adapter: this.dependency.adapter,
      appKey: this.dependency.credentials.appKey,
      appSecret: this.dependency.credentials.appSecret,
    });
  }

  async logout(): Promise<void> {
    const outcome = await this.options.sessions.logout();
    if (outcome === 'pending') {
      // 关键边界：本地令牌已清，只是服务端吊销待补发（下次启动自动重试）
      this.options.logger.log({
        level: 'warn',
        event: 'auth.logout.revoke_pending',
        message: '网关不可达，已清本地令牌并登记待吊销',
        fields: { code: 'AUTH-2002' },
      });
      return;
    }
    this.options.logger.log({
      level: 'info',
      event: 'auth.logout',
      message: '已退出登录',
      fields: { deviceCountHint: 1 },
    });
  }
}
