/**
 * 契约级钉钉身份网关仿真（spec/27 §3、§4、§9；spec/30 §3.3–§3.6）。
 *
 * 设计要点：
 * - 只做“服务端”职责：持有 appKey/appSecret（仿真为假值），客户端永远拿不到钉钉令牌；
 * - 校验 PKCE（用 verifier 重算 S256 challenge）、state、redirect_uri、单次授权码；
 * - refresh 轮换 + 重放检测：旧令牌重放即吊销整个令牌族；
 * - 时序与阈值全部来自 profile（timing.json），代码内不写死；
 * - 故障只经控制面注入，业务代码无 mock 分支。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { errorResponse } from './errors.js';
import { FaultQueue, STREAM_ONLY_FAULTS, faultResponse, isFaultType } from './faults.js';
import type {
  FaultSpec,
  IdentityUser,
  MockHttpRequest,
  MockHttpResponse,
  QrStatus,
} from './types.js';
import type { MockProfile } from './profile.js';

interface QrEntry {
  qrId: string;
  deviceId: string;
  state: string;
  challenge: string;
  redirectUri: string;
  status: QrStatus;
  authCode: string | null;
  expiresAt: number;
}

interface RefreshEntry {
  familyId: string;
  deviceId: string;
  retired: boolean;
}

interface FailureRecord {
  count: number;
  windowStart: number;
  lockedUntil: number;
}

export interface MockServiceOptions {
  clock: { now(): number };
  profile: MockProfile;
  orgAllowList?: string[];
  user?: IdentityUser;
  startedAt?: number;
}

const DEFAULT_USER: IdentityUser = {
  userId: 'u-1001',
  displayName: '张三',
  orgId: 'org-1',
  orgName: '示例集团',
  dept: [
    { deptId: 'dept-1', path: '/总部/信息中心' },
    { deptId: 'dept-2', path: '/总部/信息中心/运维组' },
  ],
  roles: ['R-01'],
  clearance: 'L2',
};

export class MockIdentityService {
  private readonly profile: MockProfile;
  private readonly clock: { now(): number };
  private readonly orgAllowList: string[];
  private readonly user: IdentityUser;
  private readonly startedAt: number;
  private qrs = new Map<string, QrEntry>();
  private refreshTokens = new Map<string, RefreshEntry>();
  private failures = new Map<string, FailureRecord>();
  private readonly faults = new FaultQueue();
  private ssoCodes = new Set<string>();
  private seq = 0;

  constructor(options: MockServiceOptions) {
    this.profile = options.profile;
    this.clock = options.clock;
    this.orgAllowList = options.orgAllowList ?? ['org-1'];
    this.user = options.user ?? DEFAULT_USER;
    this.startedAt = options.startedAt ?? options.clock.now();
  }

  /** 模拟用户在钉钉端确认登录（扫码属用户动作，不新增 HTTP 路由） */
  confirm(qrId: string): void {
    const entry = this.qrs.get(qrId);
    if (entry === undefined || entry.status === 'expired') return;
    this.seq += 1;
    entry.status = 'confirmed';
    entry.authCode = `code-${this.seq}`;
  }

  deny(qrId: string): void {
    const entry = this.qrs.get(qrId);
    if (entry !== undefined) entry.status = 'denied';
  }

  seedSsoCode(code: string): void {
    this.ssoCodes.add(code);
  }

  injectFault(spec: FaultSpec): void {
    this.faults.inject(spec);
  }

  reset(): void {
    this.qrs = new Map();
    this.refreshTokens = new Map();
    this.failures = new Map();
    this.faults.reset();
    this.ssoCodes = new Set();
    this.seq = 0;
  }

  state(): Record<string, unknown> {
    return {
      qrs: [...this.qrs.values()],
      refreshTokens: [...this.refreshTokens.entries()],
      faults: this.faults.snapshot(),
      failures: [...this.failures.entries()],
    };
  }

  handle(request: MockHttpRequest): MockHttpResponse {
    const method = request.method.toUpperCase();
    const path = request.path;
    if (method === 'GET' && path === '/__mock/health') {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: {
          status: 'ok',
          depId: this.profile.depId,
          profileId: this.profile.profileId,
          contractVersion: this.profile.contractVersion,
          startedAt: this.startedAt,
        },
      };
    }
    if (method === 'POST' && path === '/__mock/control/fault') {
      return this.injectFaultFromControl(request.body);
    }
    if (method === 'POST' && path === '/__mock/control/reset') {
      this.reset();
      return { status: 200, headers: { 'content-type': 'application/json' }, body: { ok: true } };
    }
    if (method === 'GET' && path === '/__mock/state') {
      return { status: 200, headers: { 'content-type': 'application/json' }, body: this.state() };
    }
    if (method === 'POST' && path === '/auth/dingtalk/qrcode') return this.createQr(request);
    if (method === 'POST' && path === '/auth/dingtalk/sso') return this.sso(request);
    if (method === 'POST' && path === '/auth/dingtalk/exchange') return this.exchange(request);
    if (method === 'POST' && path === '/auth/refresh') return this.refresh(request);
    if (method === 'POST' && path === '/auth/logout') return this.logout(request);
    if (method === 'GET' && path === '/org/sync/full') return this.syncFull();
    if (method === 'GET' && path.startsWith('/org/sync/incremental'))
      return this.syncIncremental(request);
    const polled = /^\/auth\/dingtalk\/qrcode\/([^/]+)$/u.exec(path);
    if (method === 'GET' && polled !== null) return this.pollQr(polled[1] ?? '');
    return errorResponse(404, 'AUTH-2001', '接口不存在', 'path');
  }

  /** 控制面校验：target 必须在依赖白名单内，故障类型必须被本服务支持 */
  private injectFaultFromControl(body: unknown): MockHttpResponse {
    const payload = readObject(body);
    const target = readString(payload, 'target');
    if (target === null || target !== this.profile.depId) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: {
          ok: false,
          code: 'MOCK-CONTROL-TARGET',
          message: `target 必须是 ${this.profile.depId}，拒绝注入到其他依赖`,
        },
      };
    }
    const type = payload['type'];
    if (!isFaultType(type)) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: {
          ok: false,
          code: 'MOCK-CONTROL-FAULT',
          message: 'type 不在故障闭集内',
        },
      };
    }
    if (STREAM_ONLY_FAULTS.has(type)) {
      // 身份 API 无 SSE 路由；显式拒绝优于静默留在队列（BI-2）
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: {
          ok: false,
          code: 'MOCK-CONTROL-FAULT-NOT-APPLICABLE',
          message: `身份服务无流式接口，故障 ${type} 不适用`,
        },
      };
    }
    const count = payload['count'];
    if (count !== undefined && (!Number.isInteger(count) || (count as number) < 1)) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, code: 'MOCK-CONTROL-PARAMS', message: 'count 必须是正整数' },
      };
    }
    const params = payload['params'];
    if (params !== undefined && (typeof params !== 'object' || params === null)) {
      return {
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, code: 'MOCK-CONTROL-PARAMS', message: 'params 必须是对象' },
      };
    }
    this.injectFault({
      type,
      count: (count as number | undefined) ?? 1,
      params: (params as Record<string, unknown> | undefined) ?? {},
    });
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true, target, type },
    };
  }

  private createQr(request: MockHttpRequest): MockHttpResponse {
    const deviceId = readString(request.body, 'deviceId');
    if (deviceId === null) return errorResponse(400, 'AUTH-2001', '缺少 deviceId', 'deviceId');
    const body = readObject(request.body);
    const state = readString(body, 'state') ?? '';
    const challenge = readString(body, 'codeChallenge') ?? '';
    const redirectUri = readString(body, 'redirectUri') ?? '';
    this.seq += 1;
    const qrId = `qr-${this.seq}`;
    this.qrs.set(qrId, {
      qrId,
      deviceId,
      state,
      challenge,
      redirectUri,
      status: 'pending',
      authCode: null,
      expiresAt: this.clock.now() + this.profile.qrTtlSec * 1000,
    });
    return {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: {
        qrId,
        qrImage: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        expiresAt: this.clock.now() + this.profile.qrTtlSec * 1000,
        expiresIn: this.profile.qrTtlSec,
      },
    };
  }

  private pollQr(qrId: string): MockHttpResponse {
    const disconnect = this.faults.consume('disconnect');
    if (disconnect !== null) return { status: 0, headers: {}, body: null };
    const entry = this.qrs.get(qrId);
    if (entry === undefined) return errorResponse(400, 'AUTH-2001', '缺少 qrId', 'qrId');
    if (entry.status === 'pending' && this.clock.now() >= entry.expiresAt) entry.status = 'expired';
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body:
        entry.status === 'confirmed' && entry.authCode !== null
          ? { status: 'confirmed', authCode: entry.authCode }
          : { status: entry.status },
    };
  }

  private exchange(request: MockHttpRequest): MockHttpResponse {
    const faulted =
      this.faults.consume('timeout') ??
      this.faults.consume('server_error') ??
      this.faults.consume('rate_limit') ??
      this.faults.consume('auth_fail');
    if (faulted !== null) return faultResponse(faulted);

    const clientTime = readHeader(request.headers, 'x-client-time');
    if (
      clientTime !== null &&
      Math.abs(Number(clientTime) - this.clock.now()) > this.profile.clockSkewMaxMs
    ) {
      return errorResponse(401, 'AUTH-2011', '设备时间不准确，请校准后重试', null);
    }

    const body = readObject(request.body);
    const authCode = readString(body, 'authCode');
    const verifier = readString(body, 'codeVerifier');
    const state = readString(body, 'state');
    const deviceId = readString(body, 'deviceId');
    const redirectUri = readString(body, 'redirectUri');
    if (
      authCode === null ||
      verifier === null ||
      state === null ||
      deviceId === null ||
      redirectUri === null
    ) {
      const missing =
        authCode === null
          ? 'authCode'
          : verifier === null
            ? 'codeVerifier'
            : state === null
              ? 'state'
              : deviceId === null
                ? 'deviceId'
                : 'redirectUri';
      return errorResponse(400, 'AUTH-2001', '登录参数缺失', missing);
    }

    const locked = this.lockRemainingMs(deviceId);
    if (locked > 0) {
      return errorResponse(423, 'AUTH-2010', '设备已临时锁定，请稍后重试', 'deviceId', {
        'retry-after': String(Math.ceil(locked / 1000)),
      });
    }

    const entry = [...this.qrs.values()].find((item) => item.authCode === authCode);
    if (
      entry === undefined ||
      entry.status !== 'confirmed' ||
      this.clock.now() >= entry.expiresAt
    ) {
      this.recordFailure(deviceId);
      return errorResponse(401, 'AUTH-2004', '授权码已使用或已过期', 'authCode');
    }
    const expectedChallenge = createHash('sha256').update(verifier).digest('base64url');
    if (
      expectedChallenge !== entry.challenge ||
      entry.state !== state ||
      entry.redirectUri !== redirectUri
    ) {
      // 校验失败即清空二维码流程，要求重新扫码（C-IDP-03）
      entry.status = 'expired';
      entry.authCode = null;
      this.recordFailure(deviceId);
      return errorResponse(401, 'AUTH-2003', '登录校验未通过，请重新扫码', 'state');
    }
    if (!this.orgAllowList.includes(this.user.orgId)) {
      return errorResponse(403, 'AUTH-2006', '当前组织未开通本产品', 'orgId');
    }

    entry.authCode = null;
    entry.status = 'expired';
    return this.issueTokens(entry.deviceId);
  }

  private sso(request: MockHttpRequest): MockHttpResponse {
    const body = readObject(request.body);
    const code = readString(body, 'code');
    const deviceId = readString(body, 'deviceId');
    if (code === null || deviceId === null)
      return errorResponse(400, 'AUTH-2001', '缺少免登码', 'code');
    if (!this.ssoCodes.delete(code))
      return errorResponse(401, 'AUTH-2004', '免登码已使用或已过期', 'code');
    if (!this.orgAllowList.includes(this.user.orgId))
      return errorResponse(403, 'AUTH-2006', '当前组织未开通本产品', 'orgId');
    return this.issueTokens(deviceId);
  }

  private logout(request: MockHttpRequest): MockHttpResponse {
    const token = readString(readObject(request.body), 'refreshToken');
    if (token === null) return errorResponse(400, 'AUTH-2001', '缺少 refreshToken', 'refreshToken');
    const entry = this.refreshTokens.get(token);
    if (entry !== undefined) this.revokeFamily(entry.familyId);
    return { status: 200, headers: { 'content-type': 'application/json' }, body: { ok: true } };
  }

  private syncFull(): MockHttpResponse {
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: {
        orgVersion: 'v1',
        counts: { org: 1, dept: 2, user: 20 },
        org: [{ orgId: 'org-1', name: '示例集团', status: 'active' }],
        dept: this.user.dept,
      },
    };
  }

  private syncIncremental(request: MockHttpRequest): MockHttpResponse {
    const usageMissing = this.faults.consume('usage_missing');
    const cursor = new URL(request.path, 'http://mock.local').searchParams.get('cursor');
    if (cursor === null || cursor === '')
      return errorResponse(400, 'AUTH-2001', '缺少 cursor', 'cursor');
    if (usageMissing !== null) {
      return errorResponse(502, 'ORG-3001', '增量游标缺失，快照标记为 stale', 'nextCursor', {
        'x-snapshot-stale': 'true',
      });
    }
    if (!/^c\d+$/u.test(cursor))
      return errorResponse(409, 'ORG-3002', '游标失效，需转全量同步', 'cursor');
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { changes: [], nextCursor: `c${Number(cursor.slice(1)) + 1}`, stale: false },
    };
  }

  private refresh(request: MockHttpRequest): MockHttpResponse {
    const body = readObject(request.body);
    const token = readString(body, 'refreshToken');
    const deviceId = readString(body, 'deviceId');
    if (token === null || deviceId === null)
      return errorResponse(400, 'AUTH-2001', '缺少 refreshToken/deviceId', 'refreshToken');
    const entry = this.refreshTokens.get(token);
    if (entry === undefined)
      return errorResponse(401, 'AUTH-2008', '会话已被撤销，请重新登录', 'refreshToken');
    if (entry.retired) {
      // 重放旧令牌：吊销整个家族（SEC-05）
      this.revokeFamily(entry.familyId);
      return errorResponse(401, 'AUTH-2008', '检测到令牌重放，会话已失效', 'refreshToken');
    }
    if (entry.deviceId !== deviceId)
      return errorResponse(401, 'AUTH-2008', '设备绑定不匹配', 'deviceId');
    entry.retired = true;
    return this.issueTokens(deviceId, entry.familyId);
  }

  private issueTokens(deviceId: string, familyId?: string): MockHttpResponse {
    this.seq += 1;
    const family = familyId ?? `fam-${this.seq}`;
    const refreshToken = `refresh-${this.seq}`;
    this.refreshTokens.set(refreshToken, { familyId: family, deviceId, retired: false });
    // refresh 走 /auth/dingtalk/exchange 的同一响应形态（spec/15 /auth/dingtalk/exchange 与 /auth/refresh）
    if (familyId !== undefined) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        body: {
          accessToken: `access-${this.seq}`,
          refreshToken,
          expiresIn: this.profile.accessTokenTtlSec,
        },
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: {
        accessToken: `access-${this.seq}`,
        refreshToken,
        expiresIn: this.profile.accessTokenTtlSec,
        user: { userId: this.user.userId, displayName: this.user.displayName, status: 'active' },
        org: { orgId: this.user.orgId, name: this.user.orgName, status: 'active' },
        dept: this.user.dept,
        roles: this.user.roles,
        clearance: this.user.clearance,
      },
    };
  }

  private revokeFamily(familyId: string): void {
    for (const entry of this.refreshTokens.values()) {
      if (entry.familyId === familyId) entry.retired = true;
    }
  }

  private lockRemainingMs(deviceId: string): number {
    const record = this.failures.get(deviceId);
    if (record === undefined || record.lockedUntil <= this.clock.now()) return 0;
    return record.lockedUntil - this.clock.now();
  }

  private recordFailure(deviceId: string): void {
    const now = this.clock.now();
    const record = this.failures.get(deviceId) ?? { count: 0, windowStart: now, lockedUntil: 0 };
    if (now - record.windowStart >= this.profile.rateLimit.windowMs) {
      record.count = 0;
      record.windowStart = now;
    }
    record.count += 1;
    if (record.count >= this.profile.rateLimit.maxFailures)
      record.lockedUntil = now + this.profile.rateLimit.lockMs;
    this.failures.set(deviceId, record);
  }
}

function readObject(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function readString(body: unknown, key: string): string | null {
  const value = readObject(body)[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function readHeader(headers: Record<string, string> | undefined, name: string): string | null {
  if (headers === undefined) return null;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return null;
}
