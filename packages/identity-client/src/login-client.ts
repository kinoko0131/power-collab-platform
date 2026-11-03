/**
 * 钉钉登录客户端：PKCE 全流程（spec/27 §3.1）。
 *
 * 流程：beginLogin 生成 verifier/state → 网关创建二维码 → 用户扫码确认 →
 * 回环回调 → 校验 state → 用 verifier 换票 → refresh token 写入密钥后端。
 *
 * pending 状态只存在内存且单次消费；刷新令牌不进入审计、不进入返回值以外的日志。
 *
 * 作者：Sam（@sam）
 */
import { AUTH_CODES, IdentityError } from './errors.js';
import {
  assertCallback,
  buildAuthorizeUrl,
  createPkcePair,
  generateState,
  isLoopbackRedirect,
  parseCallbackUrl,
} from './pkce.js';
import { REFRESH_SECRET_REF } from './types.js';
import type {
  AuditPort,
  ClockPort,
  IdentityGatewayPort,
  IdentityProfile,
  SecretStorePort,
} from './types.js';

export interface LoginClientOptions {
  gateway: IdentityGatewayPort;
  secrets: SecretStorePort;
  clock: ClockPort;
  audit: AuditPort;
  authorizeBase: string;
  redirectUri: string;
  deviceId: string;
  clientId?: string;
}

export interface BeginLoginResult {
  qrId: string;
  authorizeUrl: string;
  imageDataUri: string;
  expiresInSec: number;
  state: string;
}

export interface LoginResult {
  profile: IdentityProfile;
  state: 'ONLINE';
}

interface PendingLogin {
  state: string;
  verifier: string;
}

export class DingTalkLoginClient {
  private pending: PendingLogin | null = null;

  constructor(private readonly options: LoginClientOptions) {}

  get pendingState(): string | null {
    return this.pending?.state ?? null;
  }

  async beginLogin(): Promise<BeginLoginResult> {
    if (!isLoopbackRedirect(this.options.redirectUri)) {
      throw new IdentityError(
        AUTH_CODES.PARAMS_INVALID,
        '回调必须是 http://127.0.0.1:<port>/callback',
      );
    }
    const pair = createPkcePair();
    const state = generateState();
    this.pending = { state, verifier: pair.verifier };
    const ticket = await this.options.gateway.createQr({
      state,
      codeChallenge: pair.challenge,
      redirectUri: this.options.redirectUri,
      deviceId: this.options.deviceId,
    });
    this.options.audit.append({
      at: this.options.clock.now(),
      type: 'auth.login.begin',
      detail: `qrId=${ticket.qrId}`,
    });
    return {
      qrId: ticket.qrId,
      authorizeUrl: buildAuthorizeUrl({
        authorizeBase: this.options.authorizeBase,
        clientId: this.options.clientId ?? 'aster-desktop',
        redirectUri: this.options.redirectUri,
        state,
        codeChallenge: pair.challenge,
      }),
      imageDataUri: ticket.imageDataUri,
      expiresInSec: ticket.expiresInSec,
      state,
    };
  }

  /** 回调只会被消费一次；无论成功失败都清除 pending，防止重放 */
  async completeLogin(callbackUrl: string): Promise<LoginResult> {
    const pending = this.pending;
    if (pending === null) {
      throw new IdentityError(AUTH_CODES.VALIDATION_FAILED, '没有进行中的登录，回调被拒绝');
    }
    this.pending = null;
    const params = parseCallbackUrl(callbackUrl);
    const { code } = assertCallback(params, pending.state);
    const exchanged = await this.options.gateway.exchange({
      authCode: code,
      codeVerifier: pending.verifier,
      redirectUri: this.options.redirectUri,
      deviceId: this.options.deviceId,
      state: pending.state,
    });
    await this.options.secrets.write(REFRESH_SECRET_REF, exchanged.tokens.refreshToken);
    this.options.audit.append({
      at: this.options.clock.now(),
      type: 'auth.login.success',
      userId: exchanged.profile.userId,
    });
    return { profile: exchanged.profile, state: 'ONLINE' };
  }
}
