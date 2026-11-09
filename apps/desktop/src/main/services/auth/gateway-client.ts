/**
 * 身份网关客户端（生产唯一登录路径：设备码 / 服务器中心化扫码）。
 *
 * 生产形态下桌面端不持有钉钉 appKey/appSecret：钉钉扫码与回调由网关完成，
 * 客户端只负责申请登录事务、按频率轮询、接收网关自签会话。
 *
 * 五态语义（错误码不扩张，复用 AUTH-2002…2012）：
 * - pending  → 非错误，继续按 interval 轮询
 * - denied   → AUTH-2005（用户取消）
 * - expired  → AUTH-2004（事务过期）
 * - used     → AUTH-2008（已使用/重放，按失效处理）
 * - unknown  → AUTH-2003（不存在或已作废，不区分以免枚举）
 *
 * 作者：Sam（@sam）
 */
import { DependencyError } from './dependency-errors.js';
import { classifyHttpFailure, DomainError, isDomainError } from './auth-errors.js';
import type { OrgSnapshot } from './org-store.js';
import type { Clock, Department, DirectoryUser, HttpTransport, Member, TokenSet } from './types.js';
import { TransportError } from './types.js';

export const GATEWAY_BASE_URL_ENV = 'ASTER_IDP_GATEWAY_BASE_URL';

/** 网关模式下 access token 硬上限：15 分钟（服务端给更长也按此收敛） */
const MAX_ACCESS_TTL_SEC = 900;

function clampAccessTtl(seconds: number): number {
  return Math.max(1, Math.min(seconds, MAX_ACCESS_TTL_SEC));
}

export interface DeviceBeginInput {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly appVersion?: string;
}

export interface DeviceBeginResult {
  /** 仅驻留主进程内存，绝不进日志/渲染层 */
  readonly deviceCode: string;
  /** 核对码：可展示、可记录 */
  readonly userCode: string;
  readonly verificationUri: string;
  readonly intervalMs: number;
  readonly expiresInMs: number;
}

/** 网关已授权的身份与令牌（一次性从轮询端点返回） */
export interface GatewayIdentity {
  readonly tokens: TokenSet;
  readonly user: DirectoryUser;
  readonly orgId: string;
  readonly orgName: string;
  readonly deptId: number;
  readonly deptPath: string;
  readonly roles: readonly string[];
  readonly clearance: 'L1' | 'L2' | 'L3' | 'L4';
  /**
   * 服务端会话主键（= idp.sessions 主键）：网关下发时必须原样使用，
   * 这样「同一会话」在客户端与服务端可对齐（E1 判据）。
   * 缺失/非法时不进入本字段，由调用方保留本地标识并留痕。
   */
  readonly sessionId?: string;
}

/** 刷新轮换结果：网关同时回传会话主键时，桌面端必须用它替换本地会话标识 */
export type GatewayRefreshResult = TokenSet & { readonly sessionId?: string };

export type DevicePollResult =
  | { readonly status: 'pending' }
  | { readonly status: 'authorized'; readonly identity: GatewayIdentity };

/** 会话校验：网关明确判定无效不是错误，调用方据此静默回登录页 */
export type SessionCheckResult =
  | { readonly status: 'valid'; readonly identity: GatewayIdentity }
  | { readonly status: 'invalid' };

export interface GatewayClient {
  beginDeviceLogin(input: DeviceBeginInput, signal?: AbortSignal): Promise<DeviceBeginResult>;
  pollDeviceLogin(deviceCode: string, signal?: AbortSignal): Promise<DevicePollResult>;
  /** 重启恢复：GET /auth/session（携带 refreshToken 校验会话是否仍有效） */
  getSession(refreshToken: string, signal?: AbortSignal): Promise<SessionCheckResult>;
  refresh(refreshToken: string, signal?: AbortSignal): Promise<GatewayRefreshResult>;
  logout(refreshToken: string | null, signal?: AbortSignal): Promise<void>;
  /**
   * 组织全量同步：GET /org/sync/full（响应必须完整，缺字段即整体失败）。
   * 网关尚未部署该端点时返回 null，调用方保留最小快照。
   */
  fullSync(accessToken: string, signal?: AbortSignal): Promise<OrgSnapshot | null>;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: 响应不是对象`);
  }
  return value as Record<string, unknown>;
}

function asString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value === '') {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: 缺少 ${key}`);
  }
  return value;
}

function asNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: 缺少 ${key}`);
  }
  return value;
}

/** 会话主键只接受非空字符串：响应属系统边界，不做猜测解析也不放行空串 */
function isUsableSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * 会话主键取值：/auth/device/token 与 /auth/refresh 把它放在顶层 sessionId，
 * /auth/session 放在 session.sessionId（服务端同源同值）。
 * 两处都读，是为了重启恢复路径也能拿到同一个主键；拿不到时返回 undefined，
 * 由调用方保留本地标识并留痕，不把「网关未下发」判成登录失败。
 */
function readSessionId(body: Record<string, unknown>): string | undefined {
  const top = body['sessionId'];
  if (isUsableSessionId(top)) return top;
  const nested = body['session'];
  if (typeof nested === 'object' && nested !== null) {
    const value = (nested as Record<string, unknown>)['sessionId'];
    if (isUsableSessionId(value)) return value;
  }
  return undefined;
}

/** 网络/超时统一映射：只有取消算 AUTH-2005，其余一律按网关不可达 AUTH-2002（fail-closed） */
function transportFailure(error: TransportError): DomainError {
  if (error.kind === 'aborted') return new DomainError('AUTH-2005', error.message);
  return new DomainError('AUTH-2002', error.message);
}

/** 五态与 RFC 8628 错误字段的统一映射（不新增码） */
function stateToError(state: string): DomainError {
  switch (state) {
    case 'denied':
    case 'access_denied':
      return new DomainError('AUTH-2005');
    case 'expired':
    case 'expired_token':
      return new DomainError('AUTH-2004');
    case 'used':
      return new DomainError('AUTH-2008');
    case 'slow_down':
      return new DomainError('AUTH-2009');
    default:
      return new DomainError('AUTH-2003');
  }
}

function parseIdentity(
  body: Record<string, unknown>,
  onMissingSessionId: () => void,
): GatewayIdentity {
  const label = 'device/token';
  const tokens = asRecord(body['tokens'], label);
  const user = asRecord(body['user'], label);
  const deptIds = user['deptIds'];
  const roles = body['roles'];
  const status = user['status'];
  const sessionId = readSessionId(body);
  // 缺会话主键不阻断登录（历史网关未下发），但必须留痕：否则「两侧同一会话」无法证明
  if (sessionId === undefined) onMissingSessionId();
  if (!Array.isArray(deptIds) || !Array.isArray(roles)) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: deptIds/roles 不是数组`);
  }
  return {
    tokens: {
      accessToken: asString(tokens, 'accessToken', label),
      refreshToken: asString(tokens, 'refreshToken', label),
      expiresInSec: clampAccessTtl(asNumber(tokens, 'expiresInSec', label)),
      ...(typeof tokens['corpId'] === 'string' ? { corpId: tokens['corpId'] } : {}),
    },
    user: {
      userId: asString(user, 'userId', label),
      unionId: asString(user, 'unionId', label),
      displayName: asString(user, 'displayName', label),
      title: typeof user['title'] === 'string' ? user['title'] : '',
      deptIds: deptIds.filter((id): id is number => typeof id === 'number'),
      status: status === 'left' || status === 'disabled' ? status : 'active',
    },
    orgId: asString(body, 'orgId', label),
    orgName: asString(body, 'orgName', label),
    deptId: asNumber(body, 'deptId', label),
    deptPath: asString(body, 'deptPath', label),
    roles: roles.filter((role): role is string => typeof role === 'string'),
    ...(sessionId === undefined ? {} : { sessionId }),
    clearance:
      body['clearance'] === 'L2' || body['clearance'] === 'L3' || body['clearance'] === 'L4'
        ? body['clearance']
        : 'L1',
  };
}

function asArray(record: Record<string, unknown>, key: string, label: string): readonly unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: ${key} 不是数组`);
  }
  return value;
}

function parseDepartment(value: unknown, label: string): Department {
  const record = asRecord(value, label);
  const status = record['status'];
  return {
    deptId: asNumber(record, 'deptId', label),
    name: asString(record, 'name', label),
    parentId: asNumber(record, 'parentId', label),
    path: asString(record, 'path', label),
    order: typeof record['order'] === 'number' ? record['order'] : 0,
    status: status === 'deleted' ? 'deleted' : 'active',
  };
}

function parseMember(
  value: unknown,
  label: string,
  onUnknownStatus: (userId: string) => void,
): Member {
  const record = asRecord(value, label);
  const deptIds = record['deptIds'];
  if (!Array.isArray(deptIds)) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: deptIds 不是数组`);
  }
  const userId = asString(record, 'userId', label);
  const rawStatus = record['status'];
  const knownStatus: Member['status'] | null =
    rawStatus === 'active' || rawStatus === 'left' || rawStatus === 'disabled' ? rawStatus : null;
  if (knownStatus === null) {
    // 未知/缺失状态按最保守的 disabled：绝不允许被禁用的成员以在职身份进入目录
    onUnknownStatus(userId);
  }
  return {
    userId,
    displayName: asString(record, 'displayName', label),
    title: typeof record['title'] === 'string' ? record['title'] : '',
    deptIds: deptIds.filter((id): id is number => typeof id === 'number'),
    status: knownStatus ?? 'disabled',
    modifiedAt: typeof record['modifiedAt'] === 'number' ? record['modifiedAt'] : 0,
  };
}

/**
 * 组织全量响应解析：任一元素缺字段即整体抛错（不落半成品）。
 * 许可列表是后续市场可见性判断的唯一输入，缺失按空集合处理。
 */
function parseOrgSnapshot(
  body: Record<string, unknown>,
  now: number,
  onUnknownMemberStatus: (userId: string) => void,
): OrgSnapshot {
  const label = 'org/sync/full';
  const licenses = body['licenses'] ?? [];
  if (!Array.isArray(licenses)) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: licenses 不是数组`);
  }
  const version = body['version'] ?? body['orgVersion'];
  return {
    orgId: asString(body, 'orgId', label),
    orgName: asString(body, 'orgName', label),
    orgVersion: typeof version === 'string' ? version : `${asString(body, 'orgId', label)}-${now}`,
    syncedAt: typeof body['syncedAt'] === 'number' ? body['syncedAt'] : now,
    stale: false,
    cursor: null,
    licenses: licenses.filter((item): item is string => typeof item === 'string'),
    departments: asArray(body, 'departments', label).map((item) =>
      parseDepartment(item, `${label}/department`),
    ),
    members: asArray(body, 'members', label).map((item) =>
      parseMember(item, `${label}/member`, onUnknownMemberStatus),
    ),
  };
}

export function createGatewayClient(options: {
  readonly transport: HttpTransport;
  readonly baseUrl: string;
  readonly clock: Clock;
  readonly requestTimeoutMs?: number;
  /** 组织同步的异常状态需要留痕：只接受主进程 logger 的 warn */
  readonly logger?: { warn(event: string, fields?: Record<string, unknown>): void };
}): GatewayClient {
  const timeoutMs = options.requestTimeoutMs ?? 10_000;
  const base = options.baseUrl.replace(/\/+$/u, '');
  const warnUnknownMemberStatus = (userId: string): void => {
    options.logger?.warn('org.sync.member_status_unknown', { userId, result: 'disabled' });
  };
  // 字段名取自 logger 白名单（result），事件名本身说明缺的是会话主键
  const warnMissingSessionId = (): void => {
    options.logger?.warn('gateway.identity.session_id_missing', { result: 'local_mint' });
  };

  /** 低层请求：只做传输与 JSON 解析，不判定状态码语义（由各端点各自决定） */
  async function raw(
    path: string,
    request: {
      readonly method: 'GET' | 'POST';
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
      readonly signal?: AbortSignal;
    },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    let response;
    try {
      response = await options.transport.request({
        method: request.method,
        url: `${base}${path}`,
        headers: { accept: 'application/json', ...(request.headers ?? {}) },
        ...(request.body === undefined ? {} : { body: request.body }),
        timeoutMs,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
    } catch (error) {
      if (error instanceof TransportError) throw transportFailure(error);
      throw error;
    }
    return {
      status: response.status,
      body:
        typeof response.body === 'object' && response.body !== null
          ? (response.body as Record<string, unknown>)
          : {},
    };
  }

  async function send(
    path: string,
    request: {
      readonly method: 'GET' | 'POST';
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
      readonly signal?: AbortSignal;
    },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await raw(path, request);
    const record = response.body;
    // 非 2xx 才按错误处理；pending 属于 2xx 的正常状态
    if (response.status >= 400) {
      const errorField = record['error'];
      const stateField = record['status'];
      const state =
        typeof errorField === 'string'
          ? errorField
          : typeof stateField === 'string'
            ? stateField
            : '';
      // authorization_pending 用 400 表达时仍属正常轮询
      if (state === 'authorization_pending') return response;
      if (
        state !== '' &&
        (state === 'slow_down' ||
          state === 'access_denied' ||
          state === 'expired_token' ||
          state === 'used' ||
          state === 'denied' ||
          state === 'expired')
      ) {
        throw stateToError(state);
      }
      throw classifyHttpFailure({ phase: 'auth', status: response.status, body: record });
    }
    return response;
  }

  return {
    async beginDeviceLogin(
      input: DeviceBeginInput,
      signal?: AbortSignal,
    ): Promise<DeviceBeginResult> {
      const response = await send('/auth/device/code', {
        method: 'POST',
        body: {
          deviceId: input.deviceId,
          deviceName: input.deviceName,
          ...(input.appVersion === undefined ? {} : { appVersion: input.appVersion }),
        },
        ...(signal === undefined ? {} : { signal }),
      });
      const body = response.body;
      const expiresInSec = asNumber(body, 'expiresIn', 'device/code');
      const intervalSec = body['interval'];
      return {
        deviceCode: asString(body, 'deviceCode', 'device/code'),
        userCode: asString(body, 'userCode', 'device/code'),
        verificationUri: asString(body, 'verificationUri', 'device/code'),
        intervalMs:
          typeof intervalSec === 'number' && Number.isFinite(intervalSec) && intervalSec > 0
            ? intervalSec * 1000
            : 5_000,
        expiresInMs: Math.max(1, expiresInSec) * 1000,
      };
    },

    async pollDeviceLogin(deviceCode: string, signal?: AbortSignal): Promise<DevicePollResult> {
      const response = await send('/auth/device/token', {
        method: 'POST',
        body: { deviceCode },
        ...(signal === undefined ? {} : { signal }),
      });
      const state = response.body['status'];
      if (state === 'pending' || response.body['error'] === 'authorization_pending') {
        return { status: 'pending' };
      }
      if (state === 'authorized') {
        return {
          status: 'authorized',
          identity: parseIdentity(response.body, warnMissingSessionId),
        };
      }
      throw stateToError(typeof state === 'string' ? state : 'unknown');
    },

    async getSession(refreshToken: string, signal?: AbortSignal): Promise<SessionCheckResult> {
      const response = await raw('/auth/session', {
        method: 'GET',
        headers: { authorization: `Bearer ${refreshToken}` },
        ...(signal === undefined ? {} : { signal }),
      });
      if (response.status >= 200 && response.status < 300) {
        const state = response.body['status'];
        // 网关以 200 表达"会话无效"时同样静默处理，不当作故障
        if (
          state === 'invalid' ||
          state === 'revoked' ||
          state === 'expired' ||
          state === 'not_found'
        ) {
          return { status: 'invalid' };
        }
        return { status: 'valid', identity: parseIdentity(response.body, warnMissingSessionId) };
      }
      // 401/403/404 = 会话无效（非错误，回登录页即可）
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        return { status: 'invalid' };
      }
      // 其余（429/5xx）保留可重试语义；传输失败已在 raw 内映射为 AUTH-2002
      throw classifyHttpFailure({ phase: 'auth', status: response.status, body: response.body });
    },

    async refresh(refreshToken: string, signal?: AbortSignal): Promise<GatewayRefreshResult> {
      const response = await send('/auth/refresh', {
        method: 'POST',
        body: { refreshToken },
        ...(signal === undefined ? {} : { signal }),
      });
      const tokens = asRecord(response.body['tokens'] ?? response.body, 'auth/refresh');
      const sessionId = readSessionId(response.body);
      // 轮换后服务端会话主键可能变化：拿不到就留痕，由调用方沿用既有标识
      if (sessionId === undefined) warnMissingSessionId();
      return {
        accessToken: asString(tokens, 'accessToken', 'auth/refresh'),
        refreshToken: asString(tokens, 'refreshToken', 'auth/refresh'),
        expiresInSec: clampAccessTtl(asNumber(tokens, 'expiresInSec', 'auth/refresh')),
        ...(typeof tokens['corpId'] === 'string' ? { corpId: tokens['corpId'] } : {}),
        ...(sessionId === undefined ? {} : { sessionId }),
      };
    },

    async logout(refreshToken: string | null, signal?: AbortSignal): Promise<void> {
      await send('/auth/logout', {
        method: 'POST',
        body: refreshToken === null ? {} : { refreshToken },
        ...(signal === undefined ? {} : { signal }),
      });
    },

    async fullSync(accessToken: string, signal?: AbortSignal): Promise<OrgSnapshot | null> {
      let response;
      try {
        response = await raw('/org/sync/full', {
          method: 'GET',
          headers: { authorization: `Bearer ${accessToken}` },
          ...(signal === undefined ? {} : { signal }),
        });
      } catch (error) {
        // 组织同步属于 ORG 码域：网关不可达统一按 ORG-3001（可重试）
        if (isDomainError(error) && error.code === 'AUTH-2002') throw new DomainError('ORG-3001');
        throw error;
      }
      // 404 = 端点尚未部署（预留），不当作同步失败
      if (response.status === 404) return null;
      if (response.status === 403) throw new DomainError('ORG-3004');
      if (response.status === 401) throw new DomainError('AUTH-2003');
      if (response.status >= 400) throw new DomainError('ORG-3001');
      return parseOrgSnapshot(response.body, options.clock.now(), warnUnknownMemberStatus);
    },
  };
}
