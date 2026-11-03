/**
 * K3 身份端口的组合根装配（M1）。
 *
 * 只在这里 `new AuthService`：依赖注册表的解析结果由调用方传入，
 * 保证「启动时解析一次、登录通道复用同一实例」，不在每次 IPC 调用时重新解析。
 *
 * 作者：Sam（@sam）
 */
import { createAppError } from '@aster/contracts';
import http from 'node:http';
import path from 'node:path';

import {
  AuthService,
  CALLBACK_HOST_ENV,
  CALLBACK_PORT_ENV,
  CALLBACK_REDIRECT_URI_ENV,
  DINGTALK_DEP_ID,
  DependencyRegistry,
  DeviceFlow,
  DomainError,
  isDomainError,
  createFetchTransport,
  createGatewayClient,
  resolveCallbackEndpoint,
  SessionManager,
  SessionPersistenceError,
  createJsonOrgStore,
  createLoopbackReceiver,
  createOrgSyncService,
  createRedactingLogger,
  createStartupAuth,
  createTaskGate,
  systemClock,
} from '../services/auth/index.js';
import type {
  Clock,
  DepMode,
  ResolvedIdentityDependency,
  Session,
  StartupAuth,
  TaskGate,
} from '../services/auth/index.js';
import { createElectronSafeStorageBackend } from '../services/settings/electron-safe-storage.js';
import { createSecretStore } from '../services/settings/secret-store.js';
import type { EncryptionBackend } from '../services/settings/secret-types.js';
import type { Logger } from '../lifecycle/logger.js';
import type { HostServiceAdapters } from './handlers.js';

export interface AuthRuntimeOptions {
  /** 启动时由 DependencyRegistry 解析出的唯一结果 */
  readonly dependency: ResolvedIdentityDependency;
  /** 加密库与组织快照的落盘目录（生产为 userData/auth） */
  readonly dir: string;
  readonly deviceId: string;
  readonly logger: Logger;
  readonly openExternal: (url: string) => Promise<void>;
  readonly clock?: Clock;
  /** 测试注入；生产使用 Electron safeStorage（macOS Keychain） */
  readonly secretsBackend?: EncryptionBackend;
  /** 回调端点环境字典（默认 process.env）：固定端口/覆盖地址在装配期解析并校验 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 运行形态：true 恒按 production 处理（拒绝本机回环回调） */
  readonly isPackaged?: boolean;
  /** 设备码登录展示的设备名（默认 Aster Desktop） */
  readonly deviceName?: string;
}

export interface AuthRuntime {
  /** 同一个实例既用于 IPC 端口，也保留给后续会话恢复/诊断使用 */
  readonly authService: AuthService;
  readonly sessions: SessionManager;
  /** 发起 agent 任务前的统一鉴权门禁（未登录/过期/锁定直接拒绝） */
  readonly taskGate: TaskGate;
  /** 启动期会话恢复状态机；`auth.startupState` 直接映射其状态 */
  readonly startup: StartupAuth;
  readonly host: NonNullable<HostServiceAdapters['auth']>;
}

/** 会话视图：显式剔除 accessToken，令牌绝不出主进程 */
function toSessionView(session: Session): {
  sessionId: string;
  userId: string;
  orgId: string;
  deptId: number;
  deptPath: string;
  roles: string[];
  clearance: 'L1' | 'L2' | 'L3' | 'L4';
  deviceId: string;
  expiresAt: number;
  issuedAt: number;
} {
  return {
    sessionId: session.sessionId,
    userId: session.userId,
    orgId: session.orgId,
    deptId: session.deptId,
    deptPath: session.deptPath,
    roles: [...session.roles],
    clearance: session.clearance,
    deviceId: session.deviceId,
    expiresAt: session.expiresAt,
    issuedAt: session.issuedAt,
  };
}

/** 领域错误与持久化错误转成已登记的错误码信封，其余异常交给 router 收敛为 INTERNAL */
function rethrowMapped(error: unknown, traceId: string): never {
  if (isDomainError(error)) throw createAppError(error.code, traceId);
  if (error instanceof SessionPersistenceError) throw createAppError(error.code, traceId);
  throw error;
}

function modeOf(dependency: ResolvedIdentityDependency): Extract<DepMode, 'mock' | 'real'> {
  return dependency.mode === 'mock' ? 'mock' : 'real';
}

/**
 * 构造身份运行时。调用方必须先完成 `resolve('idp.dingtalk')`；
 * 本函数不读 manifest、不判环境，只做实例装配。
 */
export function createAuthRuntime(options: AuthRuntimeOptions): AuthRuntime {
  const clock = options.clock ?? systemClock;
  const env = options.env ?? process.env;
  const isProduction = options.isPackaged === true;

  // 硬约束：生产形态禁止本机回环回调。显式配置任一回调变量即视为"配了 loopback" → 启动即拒绝。
  if (
    isProduction &&
    (env[CALLBACK_PORT_ENV] !== undefined ||
      env[CALLBACK_REDIRECT_URI_ENV] !== undefined ||
      env[CALLBACK_HOST_ENV] !== undefined)
  ) {
    throw new DomainError(
      'AUTH-2013',
      '生产形态禁止使用本机回环回调，请配置 ASTER_IDP_GATEWAY_BASE_URL 走设备码登录',
    );
  }

  // 网关模式：登录/刷新全部走服务器，桌面端不读取钉钉凭证
  const gatewayBaseUrl = options.dependency.gatewayBaseUrl ?? null;
  const gateway =
    gatewayBaseUrl === null || gatewayBaseUrl === ''
      ? undefined
      : createGatewayClient({
          transport: createFetchTransport(),
          baseUrl: gatewayBaseUrl,
          clock,
        });

  const secrets = createSecretStore({
    dir: options.dir,
    backend: options.secretsBackend ?? createElectronSafeStorageBackend(),
    clock,
  });
  const sessions = new SessionManager({
    secrets,
    clock,
    deviceId: options.deviceId,
    ...(gateway === undefined ? {} : { refreshFn: (token: string) => gateway.refresh(token) }),
    // 登出吊销走网关；不可达时由 SessionManager 记待补吊销
    ...(gateway === undefined ? {} : { revokeFn: (token: string) => gateway.logout(token) }),
  });
  const orgSync = createOrgSyncService({
    store: createJsonOrgStore({ dir: path.join(options.dir, 'org') }),
    clock,
  });
  // 认证事件统一出口：只把已登记的日志字段映射到主进程 logger，其余字段丢弃
  const authLogger = createRedactingLogger({
    log: (event) => {
      const mode = event.fields?.['mode'];
      const code = event.fields?.['code'];
      const fields =
        mode !== undefined ? { result: mode } : code !== undefined ? { code } : undefined;
      options.logger[event.level](event.event, fields, event.traceId);
    },
  });

  let loopback: (redirectPath: string) => ReturnType<typeof createLoopbackReceiver>;
  if (gateway === undefined) {
    // 回调端点：装配期解析 + 校验（非法配置在启动时即抛 AUTH-2013，不等登录）
    const callback = resolveCallbackEndpoint(
      options.dependency.adapter.endpoints.redirectPath,
      env,
    );
    // 两种模式都明确记录实际 redirect_uri（override / fixed-port）
    options.logger.info('auth.callback.endpoint', {
      result: callback.source,
      redirectUri: callback.effectiveRedirectUri,
    });
    loopback = (redirectPath) =>
      createLoopbackReceiver({
        redirectPath,
        clock,
        host: callback.host,
        port: callback.port,
        ...(callback.redirectUri === undefined ? {} : { redirectUri: callback.redirectUri }),
      });
  } else {
    // 设备码模式：记录实际网关基址；本机回环不参与，也不再解析回环端口
    options.logger.info('auth.login.gateway', {
      result: 'device-code',
      gatewayBaseUrl: gatewayBaseUrl ?? '',
    });
    loopback = () => {
      throw new DomainError('AUTH-2001', '设备码模式不使用本机回环回调');
    };
  }

  const authService = new AuthService({
    dependency: options.dependency,
    sessions,
    orgSync,
    loopback,
    ...(gateway === undefined ? {} : { gateway }),
    ...(gateway === undefined
      ? {}
      : {
          deviceFlow: new DeviceFlow({
            gateway,
            clock,
            deviceId: options.deviceId,
            deviceName: options.deviceName ?? 'Aster Desktop',
          }),
        }),
    clock,
    logger: authLogger,
    deviceId: options.deviceId,
  });

  const taskGate = createTaskGate({ sessions, clock });
  // 启动恢复只驱动状态机，不阻塞窗口；状态经 auth.startupState 只读暴露
  const startup = createStartupAuth({ auth: authService });

  const mode = modeOf(options.dependency);
  // 进行中的登录控制器：cancel 通道据此中断设备码轮询；同一时刻只允许一条登录
  let activeLogin: AbortController | null = null;
  const host: NonNullable<HostServiceAdapters['auth']> = {
    async login(request, signal) {
      const controller = new AbortController();
      const relayAbort = () => controller.abort();
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', relayAbort, { once: true });
      activeLogin = controller;
      try {
        const result = await authService.login({
          openExternal: options.openExternal,
          signal: controller.signal,
        });
        return { mode, session: toSessionView(result.session) };
      } catch (error) {
        return rethrowMapped(error, request.traceId);
      } finally {
        signal.removeEventListener('abort', relayAbort);
        if (activeLogin === controller) activeLogin = null;
      }
    },
    async cancelLogin() {
      // 无进行中登录时也返回成功：幂等且不改任何状态
      activeLogin?.abort();
      return { ok: true as const };
    },
    async logout(request) {
      try {
        await authService.logout();
        return { ok: true as const };
      } catch (error) {
        return rethrowMapped(error, request.traceId);
      }
    },
    async me() {
      const session = sessions.currentSession();
      return {
        authenticated: session !== null,
        mode,
        session: session === null ? null : toSessionView(session),
      };
    },
    async startupState() {
      // 只读内存状态，不做任何网络探测
      return { state: startup.state() };
    },
  };

  return { authService, sessions, taskGate, startup, host };
}

/**
 * 开发态 mock 身份源的「自模拟浏览器」。
 *
 * 外部卡点（无钉钉凭证 / 无真实浏览器交互）时必须能本地跑通全链路：
 * 从授权地址取出 `redirect_uri` 与 `state`，向本地回环回调补上合成 code，
 * 等价于用户完成一次授权。真实模式绝不走此路径。
 */
export function createMockBrowserOpener(): (authorizeUrl: string) => Promise<void> {
  return async (authorizeUrl) => {
    const authorize = new URL(authorizeUrl);
    const redirectUri = authorize.searchParams.get('redirect_uri');
    const state = authorize.searchParams.get('state');
    if (redirectUri === null || state === null) {
      throw new Error('授权地址缺少 redirect_uri/state');
    }
    const callback = new URL(redirectUri);
    // cassette 仅按 grantType 匹配，code 只需非空；不得写入日志
    callback.searchParams.set('code', 'mock-auth-code');
    callback.searchParams.set('state', state);
    await requestCallback(callback.toString());
  };
}

/** 触发本地回环回调；非 200 视为模拟失败，交由 AuthService 映射 AUTH-2001 */
function requestCallback(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      response.resume();
      response.once('end', () => {
        if (response.statusCode === 200) resolve();
        else reject(new Error(`mock 回调失败: HTTP ${response.statusCode ?? 'unknown'}`));
      });
    });
    request.once('error', reject);
    request.setTimeout(5000, () => request.destroy(new Error('mock 回调超时')));
  });
}

export interface AssembleAuthOptions {
  /** 运行形态；dev=false 走 manifest 的 development/test=mock，打包=true 必须解析真实 manifest */
  readonly isPackaged: boolean;
  readonly configManifestPath: string;
  /** 仅开发态需要；mock profile 的 fixtures 根目录 */
  readonly fixturesRoot?: string;
  /** 仅测试用：显式注入环境字典，避免受宿主进程环境影响 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly dir: string;
  readonly deviceId: string;
  readonly logger: Logger;
  /** 真实模式的系统浏览器打开器；mock 模式忽略它（改用自模拟回调） */
  readonly openBrowser: (url: string) => Promise<void>;
  readonly secretsBackend?: EncryptionBackend;
  readonly clock?: Clock;
}

export interface AssembledAuth extends AuthRuntime {
  /** 启动时解析出的唯一结果，供日志与诊断复用 */
  readonly resolved: ResolvedIdentityDependency;
}

/**
 * 启动装配：解析一次依赖 → 构造运行时（dev/packaged 共用）。
 * 打包态清单缺失由注册表 fail-closed 抛 `ASTER-DEP-CONTRACT-MISMATCH`，本函数不放宽。
 */
export async function assembleAuth(options: AssembleAuthOptions): Promise<AssembledAuth> {
  const registry = new DependencyRegistry({
    isPackaged: options.isPackaged,
    configManifestPath: options.configManifestPath,
    ...(options.fixturesRoot === undefined ? {} : { fixturesRoot: options.fixturesRoot }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const resolved = await registry.resolve(DINGTALK_DEP_ID);
  const runtime = createAuthRuntime({
    dependency: resolved,
    dir: options.dir,
    deviceId: options.deviceId,
    logger: options.logger,
    // mock 身份源用自模拟回调跑通登录；real 仍交给系统浏览器
    openExternal: resolved.mode === 'mock' ? createMockBrowserOpener() : options.openBrowser,
    isPackaged: options.isPackaged,
    ...(options.secretsBackend === undefined ? {} : { secretsBackend: options.secretsBackend }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });

  // 启动补吊销：上次登出时网关不可达会留下待吊销条目，这里补一次；
  // 失败不阻断启动，保留下次再试。
  try {
    const retried = await runtime.sessions.retryPendingRevocations();
    if (retried === 'revoked') {
      options.logger.info('auth.logout.revoke_retry', { result: 'revoked' });
    } else if (retried === 'pending') {
      options.logger.warn('auth.logout.revoke_retry', { code: 'AUTH-2002' });
    }
  } catch (error) {
    options.logger.warn('auth.logout.revoke_retry', {
      code: isDomainError(error) ? error.code : 'ASTER-SECRET-UNAVAILABLE',
    });
  }

  return { ...runtime, resolved };
}
