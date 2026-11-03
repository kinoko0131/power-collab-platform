/**
 * K3-v2 假网关验证：任务门禁、会话恢复、登出吊销、组织全量同步。
 *
 * 网关协议均为客户端自定契约（服务端尚未实现），本测试只证明：
 * 1. 未登录/过期/登出后无法发起 agent 任务，断网≠未登录；
 * 2. restore 走 GET /auth/session，三种结果语义分明；
 * 3. logout 调 POST /auth/logout，网关不可达时本地令牌照样清、并登记待补吊销；
 * 4. 组织同步消费 GET /org/sync/full，失败不覆盖缓存、许可变更进入可见性判断。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { agentPing, isAppError } from '@aster/contracts';
import type { AgentSupervisor } from '../lifecycle/agent-supervisor.js';
import type { Logger } from '../lifecycle/logger.js';
import { createAuthRuntime } from './auth-host.js';
import type { AuthRuntime } from './auth-host.js';
import { createIpcHandlers } from './handlers.js';
import {
  createJsonOrgStore,
  hasEntitlement,
  resolveIdentityDependency,
} from '../services/auth/index.js';
import type { Clock, ResolvedIdentityDependency } from '../services/auth/index.js';
import type { EncryptionBackend } from '../services/settings/secret-types.js';

const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const PING_REQUEST = { traceId: TRACE_ID, taskId: 'task-1' };

class FakeClock implements Clock {
  private value = 1_700_000_000_000;

  now(): number {
    return this.value;
  }

  sleep(ms: number): Promise<void> {
    this.value += ms;
    return Promise.resolve();
  }

  advance(ms: number): void {
    this.value += ms;
  }
}

function testBackend(): EncryptionBackend {
  const key = Buffer.alloc(32, 11);
  return {
    name: 'test.aes-gcm',
    isAvailable: (): boolean => true,
    encrypt: (plaintext: string): Buffer => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    decrypt: (payload: Buffer): string => {
      const iv = payload.subarray(0, 12);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(payload.subarray(12, 28));
      return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString(
        'utf8',
      );
    },
  };
}

const AUTHORIZED_BODY = {
  status: 'authorized',
  tokens: {
    accessToken: 'gw-access-1',
    refreshToken: 'gw-refresh-1',
    expiresInSec: 3600,
    corpId: 'corp-1',
  },
  user: {
    userId: 'u-1',
    unionId: 'un-1',
    displayName: '张三',
    title: '工程师',
    deptIds: [7],
    status: 'active',
  },
  orgId: 'org-1',
  orgName: '示例科技',
  deptId: 7,
  deptPath: '示例科技/研发部',
  roles: ['engineer'],
  clearance: 'L1',
} as const;

type SessionBehavior = 'valid' | 'invalid';
type LogoutBehavior = 'ok' | 'error';
type OrgBehavior = 'full' | 'partial' | 'absent' | 'forbidden';

interface FakeGatewayBehavior {
  session: SessionBehavior;
  logout: LogoutBehavior;
  org: OrgBehavior;
  /** 组织许可与版本由测试驱动，用于验证可见性随许可变化 */
  licenses: string[];
  version: string;
}

interface GatewayRequest {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly authorization: string | undefined;
}

interface FakeGateway {
  readonly url: string;
  readonly requests: GatewayRequest[];
  readonly behavior: FakeGatewayBehavior;
  close(): Promise<void>;
}

function orgBody(behavior: FakeGatewayBehavior): Record<string, unknown> {
  return {
    orgId: 'org-1',
    orgName: '示例科技',
    version: behavior.version,
    syncedAt: 1,
    licenses: behavior.licenses,
    departments: [
      { deptId: 1, name: '示例科技', parentId: 0, path: '示例科技', order: 0, status: 'active' },
      {
        deptId: 7,
        name: '研发部',
        parentId: 1,
        path: '示例科技/研发部',
        order: 1,
        status: 'active',
      },
    ],
    members: [
      {
        userId: 'u-1',
        displayName: '张三',
        title: '工程师',
        deptIds: [7],
        status: 'active',
        modifiedAt: 0,
      },
    ],
  };
}

async function startFakeGateway(): Promise<FakeGateway> {
  const requests: GatewayRequest[] = [];
  const behavior: FakeGatewayBehavior = {
    session: 'valid',
    logout: 'ok',
    org: 'full',
    licenses: ['pkg.basic'],
    version: 'org-v1',
  };
  let baseUrl = '';

  const reply = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = chunks.length === 0 ? '' : Buffer.concat(chunks).toString('utf8');
      const body = raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      requests.push({
        path: url.pathname,
        body,
        authorization: req.headers.authorization,
      });

      if (url.pathname === '/auth/device/code') {
        reply(res, 200, {
          deviceCode: 'dev-code-1',
          userCode: 'ABCD-1234',
          verificationUri: `${baseUrl}/auth/device/verify?user_code=ABCD-1234`,
          expiresIn: 180,
          interval: 1,
        });
        return;
      }
      if (url.pathname === '/auth/device/token') {
        reply(res, 200, AUTHORIZED_BODY);
        return;
      }
      if (url.pathname === '/auth/session') {
        if (behavior.session === 'invalid') {
          reply(res, 401, { status: 'invalid' });
          return;
        }
        // 会话有效时下发新令牌，证明恢复会轮换 access/refresh
        reply(res, 200, {
          ...AUTHORIZED_BODY,
          tokens: {
            ...AUTHORIZED_BODY.tokens,
            accessToken: 'gw-access-2',
            refreshToken: 'gw-refresh-2',
          },
        });
        return;
      }
      if (url.pathname === '/auth/logout') {
        if (behavior.logout === 'error') {
          reply(res, 500, { error: 'upstream_unavailable' });
          return;
        }
        reply(res, 200, { ok: true });
        return;
      }
      if (url.pathname === '/org/sync/full') {
        if (behavior.org === 'absent') {
          reply(res, 404, { error: 'not_found' });
          return;
        }
        if (behavior.org === 'forbidden') {
          reply(res, 403, { error: 'forbidden' });
          return;
        }
        if (behavior.org === 'partial') {
          // 缺 members 数组：整体视为不完整响应，绝不能落库
          const body = orgBody(behavior);
          delete body['members'];
          reply(res, 200, body);
          return;
        }
        reply(res, 200, orgBody(behavior));
        return;
      }
      reply(res, 404, { error: 'not_found' });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('假网关端口分配失败');
  baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    url: baseUrl,
    requests,
    behavior,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(() => resolve());
        server.once('error', reject);
      }),
  };
}

interface Harness {
  readonly runtime: AuthRuntime;
  readonly dir: string;
  readonly clock: FakeClock;
  readonly logs: readonly { event: string; fields?: Record<string, unknown> }[];
}

async function createHarness(options: {
  readonly gatewayUrl: string;
  readonly dir?: string;
  readonly clock?: FakeClock;
}): Promise<Harness> {
  const dir = options.dir ?? (await mkdtemp(path.join(os.tmpdir(), 'aster-gateway-session-')));
  const clock = options.clock ?? new FakeClock();
  const base = await resolveIdentityDependency({
    isPackaged: false,
    mode: 'mock',
    env: { ASTER_ENV: 'development' },
    clock,
  });
  const dependency: ResolvedIdentityDependency = {
    ...base,
    flow: 'device-code',
    gatewayBaseUrl: options.gatewayUrl,
    credentials: { appKey: '', appSecret: '' },
  };
  const logs: { event: string; fields?: Record<string, unknown> }[] = [];
  const logger: Logger = {
    debug: () => undefined,
    info: (event, fields) => logs.push({ event, ...(fields === undefined ? {} : { fields }) }),
    warn: (event, fields) => logs.push({ event, ...(fields === undefined ? {} : { fields }) }),
    error: (event, fields) => logs.push({ event, ...(fields === undefined ? {} : { fields }) }),
  };
  const runtime = createAuthRuntime({
    dependency,
    dir,
    deviceId: 'device-gateway',
    logger,
    openExternal: async () => undefined,
    secretsBackend: testBackend(),
    clock,
    isPackaged: true,
    env: {},
  });
  return { runtime, dir, clock, logs };
}

/** 走设备码流程完成一次登录（假网关固定授权） */
async function login(runtime: AuthRuntime): Promise<void> {
  await runtime.authService.beginDeviceLogin();
  const result = await runtime.authService.pollDeviceLogin();
  if (result.status !== 'authorized') throw new Error('假网关应直接授权');
}

function createPingHandler(runtime: AuthRuntime): {
  ping: () => Promise<unknown>;
  pingCalls: number;
} {
  const state = { pingCalls: 0 };
  const agent = {
    snapshot: () => ({ state: 'ready', restarts: 0, lastHeartbeatAt: 0, pid: 1 }),
    request: async () => {
      state.pingCalls += 1;
      return { pong: true, seq: 1, agentPid: 1, echo: TRACE_ID };
    },
  } as unknown as AgentSupervisor;
  const handlers = createIpcHandlers({
    version: '0.1.0',
    buildId: 'build-1',
    startedAt: 0,
    agent,
    taskGate: runtime.taskGate,
  });
  const handler = handlers.get(agentPing.name);
  if (handler === undefined) throw new Error('缺少 agent.ping 处理器');
  return {
    ping: () => handler(PING_REQUEST, { traceId: TRACE_ID, signal: new AbortController().signal }),
    get pingCalls() {
      return state.pingCalls;
    },
  };
}

async function readSecretFile(dir: string): Promise<string> {
  return readFile(path.join(dir, 'encrypted-secrets.json'), 'utf8');
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!isAppError(error)) throw new Error(`预期抛出 AppError ${code}`);
  expect(error.code).toBe(code);
}

describe('任务门禁：发起 agent 任务前的统一开关', () => {
  it('已登录正常发起', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    const ping = createPingHandler(h.runtime);

    await expect(ping.ping()).resolves.toMatchObject({ pong: true });
    expect(ping.pingCalls).toBe(1);
    await gateway.close();
  });

  it('未登录被拒：AUTH-2003，且不触达 Agent', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    const ping = createPingHandler(h.runtime);

    await expectCode(ping.ping(), 'AUTH-2003');
    expect(ping.pingCalls).toBe(0);
    expect(h.runtime.sessions.currentSession()).toBeNull();
    await gateway.close();
  });

  it('会话过期被拒：AUTH-2004，且不清会话', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    h.clock.advance(871_000);
    const ping = createPingHandler(h.runtime);

    await expectCode(ping.ping(), 'AUTH-2004');
    expect(ping.pingCalls).toBe(0);
    // 门禁只拒绝，不删除会话
    expect(h.runtime.sessions.currentSession()).not.toBeNull();
    await gateway.close();
  });

  it('离线但会话有效：放行，断网不等于未登录', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    await gateway.close();

    const ping = createPingHandler(h.runtime);
    await expect(ping.ping()).resolves.toMatchObject({ pong: true });
    expect(ping.pingCalls).toBe(1);
  });

  it('登出后被拒：AUTH-2003', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    await h.runtime.authService.logout();
    const ping = createPingHandler(h.runtime);

    await expectCode(ping.ping(), 'AUTH-2003');
    expect(ping.pingCalls).toBe(0);
    await gateway.close();
  });

  it('网关不可达导致的刷新拒绝态：AUTH-2002（可重试），会话仍保留', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    h.clock.advance(871_000);
    await gateway.close();

    // 刷新因断网失败：保留会话，并记录 AUTH-2002 拒绝态（这里是 DomainError，未过 IPC 信封）
    await expect(h.runtime.authService.refresh()).rejects.toMatchObject({ code: 'AUTH-2002' });
    expect(h.runtime.sessions.currentSession()).not.toBeNull();

    const ping = createPingHandler(h.runtime);
    await expectCode(ping.ping(), 'AUTH-2002');
  });
});

describe('会话恢复 restore：消费 GET /auth/session', () => {
  it('会话有效 → 恢复成功并轮换令牌', async () => {
    const gateway = await startFakeGateway();
    const first = await createHarness({ gatewayUrl: gateway.url });
    await login(first.runtime);

    // 模拟重启：同一目录新建运行时，内存无会话
    const restarted = await createHarness({
      gatewayUrl: gateway.url,
      dir: first.dir,
      clock: first.clock,
    });
    const outcome = await restarted.runtime.authService.restore();

    expect(outcome.status).toBe('restored');
    if (outcome.status !== 'restored') throw new Error('unreachable');
    expect(outcome.result.session.accessToken).toBe('gw-access-2');
    expect(outcome.result.tokens.refreshToken).toBe('gw-refresh-2');
    expect(restarted.runtime.sessions.currentSession()).not.toBeNull();
    // 恢复请求确实走网关，并携带旧 refreshToken
    const check = gateway.requests.find((item) => item.path === '/auth/session');
    expect(check?.authorization).toBe('Bearer gw-refresh-1');
    await gateway.close();
  });

  it('装配层门禁读取启动态：restoring 期间无会话 → AUTH-2002，恢复完成后放行', async () => {
    const gateway = await startFakeGateway();
    const first = await createHarness({ gatewayUrl: gateway.url });
    await login(first.runtime);

    const restarted = await createHarness({
      gatewayUrl: gateway.url,
      dir: first.dir,
      clock: first.clock,
    });
    // restore 同步进入 restoring；此时任务必须被启动态门禁拦截（可重试而非"未登录"）
    const pending = restarted.runtime.startupAuth.restore();
    expect(restarted.runtime.startupAuth.state()).toBe('restoring');
    expect(() => restarted.runtime.taskGate.assertCanStartTask()).toThrow(
      expect.objectContaining({ code: 'AUTH-2002' }),
    );

    await expect(pending).resolves.toBe('ready');
    expect(restarted.runtime.sessions.currentSession()).not.toBeNull();
    expect(() => restarted.runtime.taskGate.assertCanStartTask()).not.toThrow();
    await gateway.close();
  });

  it('只有 refreshToken 能完成恢复：accessToken 不落盘，恢复请求只带 refreshToken', async () => {
    const gateway = await startFakeGateway();
    const first = await createHarness({ gatewayUrl: gateway.url });
    await login(first.runtime);

    // 本地只有 refreshToken 密文，accessToken 从不落盘
    const raw = await readSecretFile(first.dir);
    expect(raw).toContain('auth.refresh.');
    expect(raw).not.toContain('gw-access-1');

    const restarted = await createHarness({
      gatewayUrl: gateway.url,
      dir: first.dir,
      clock: first.clock,
    });
    const outcome = await restarted.runtime.authService.restore();
    expect(outcome.status).toBe('restored');

    const check = gateway.requests.find((item) => item.path === '/auth/session');
    expect(check?.authorization).toBe('Bearer gw-refresh-1');
    await gateway.close();
  });

  it('网关判定无效 → authenticated:false，不弹错误，且清本地密文', async () => {
    const gateway = await startFakeGateway();
    const first = await createHarness({ gatewayUrl: gateway.url });
    await login(first.runtime);
    gateway.behavior.session = 'invalid';

    const restarted = await createHarness({
      gatewayUrl: gateway.url,
      dir: first.dir,
      clock: first.clock,
    });
    const outcome = await restarted.runtime.authService.restore();

    // 不是异常：明确返回 unauthenticated，UI 静默回登录页
    expect(outcome.status).toBe('unauthenticated');
    expect(restarted.runtime.sessions.currentSession()).toBeNull();
    expect(restarted.logs.map((item) => item.event)).toContain('auth.session.restore.invalid');
    // 服务端已确认无效：本地 refresh 密文必须删除
    expect(await readSecretFile(first.dir)).not.toContain('auth.refresh.');
    await gateway.close();
  });

  it('网关不可达 → offline，保留本地会话与密钥，不误判为登出', async () => {
    const gateway = await startFakeGateway();
    const first = await createHarness({ gatewayUrl: gateway.url });
    await login(first.runtime);
    await gateway.close();

    const restarted = await createHarness({
      gatewayUrl: gateway.url,
      dir: first.dir,
      clock: first.clock,
    });
    const outcome = await restarted.runtime.authService.restore();

    expect(outcome.status).toBe('offline');
    expect(restarted.runtime.sessions.currentSession()).toBeNull();
    // 密钥仍在（未被当成登出删掉），下次启动可继续尝试
    expect(await readSecretFile(first.dir)).toContain('auth.refresh.');
    expect(restarted.logs.map((item) => item.event)).toContain('auth.session.restore.offline');
  });
});

describe('登出：调用 POST /auth/logout', () => {
  it('正常登出：网关吊销成功后再完成本地清理', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    await h.runtime.authService.logout();

    const revoke = gateway.requests.find((item) => item.path === '/auth/logout');
    expect(revoke?.body['refreshToken']).toBe('gw-refresh-1');
    expect(h.runtime.sessions.currentSession()).toBeNull();
    expect(await readSecretFile(h.dir)).not.toContain('auth.refresh.');
    expect(h.logs.map((item) => item.event)).toContain('auth.logout');
    await gateway.close();
  });

  it('网关吊销失败（可达但 5xx）：本地令牌照样清，登记待吊销并补一次', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    gateway.behavior.logout = 'error';

    await h.runtime.authService.logout();
    expect(h.runtime.sessions.currentSession()).toBeNull();
    const fileAfterLogout = await readSecretFile(h.dir);
    expect(fileAfterLogout).not.toContain('auth.refresh.');
    expect(fileAfterLogout).toContain('auth.revoke.pending.');
    expect(h.logs.map((item) => item.event)).toContain('auth.logout.revoke_pending');

    // 网络恢复/下次启动补吊销
    gateway.behavior.logout = 'ok';
    await expect(h.runtime.sessions.retryPendingRevocations()).resolves.toBe('revoked');
    const retry = gateway.requests.filter((item) => item.path === '/auth/logout');
    expect(retry[retry.length - 1]?.body['refreshToken']).toBe('gw-refresh-1');
    expect(await readSecretFile(h.dir)).not.toContain('auth.revoke.pending.');
    await gateway.close();
  });

  it('网关真不可达：本地令牌照样清，待吊销保留', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    await gateway.close();

    await h.runtime.authService.logout();
    expect(h.runtime.sessions.currentSession()).toBeNull();
    const file = await readSecretFile(h.dir);
    expect(file).not.toContain('auth.refresh.');
    expect(file).toContain('auth.revoke.pending.');
    await expect(h.runtime.sessions.retryPendingRevocations()).resolves.toBe('pending');
  });
});

describe('组织同步：消费 GET /org/sync/full', () => {
  it('正常拉取：部门/成员/许可整体落库', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);

    const call = gateway.requests.find((item) => item.path === '/org/sync/full');
    expect(call?.authorization).toBe('Bearer gw-access-1');
    const snapshot = await createJsonOrgStore({ dir: path.join(h.dir, 'org') }).load();
    expect(snapshot?.orgVersion).toBe('org-v1');
    expect(snapshot?.departments.map((item) => item.deptId)).toEqual([1, 7]);
    expect(snapshot?.members.map((item) => item.userId)).toEqual(['u-1']);
    expect(snapshot?.licenses).toEqual(['pkg.basic']);
    await gateway.close();
  });

  it('部分失败不破坏已有缓存', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);
    await h.runtime.authService.logout();

    gateway.behavior.org = 'partial';
    await login(h.runtime);

    const snapshot = await createJsonOrgStore({ dir: path.join(h.dir, 'org') }).load();
    expect(snapshot?.orgVersion).toBe('org-v1');
    expect(snapshot?.licenses).toEqual(['pkg.basic']);
    // 登录没有被组织同步拖垮
    expect(h.runtime.sessions.currentSession()).not.toBeNull();
    await gateway.close();
  });

  it('许可变更反映到后续市场可见性判断', async () => {
    const gateway = await startFakeGateway();
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);

    const store = createJsonOrgStore({ dir: path.join(h.dir, 'org') });
    expect(hasEntitlement(await store.load(), 'pkg.vip')).toBe(false);

    await h.runtime.authService.logout();
    gateway.behavior.licenses = ['pkg.basic', 'pkg.vip'];
    gateway.behavior.version = 'org-v2';
    await login(h.runtime);

    const updated = await store.load();
    expect(updated?.orgVersion).toBe('org-v2');
    expect(hasEntitlement(updated, 'pkg.vip')).toBe(true);
    await gateway.close();
  });

  it('网关尚未提供端点（404）→ 保留最小快照，登录不失败', async () => {
    const gateway = await startFakeGateway();
    gateway.behavior.org = 'absent';
    const h = await createHarness({ gatewayUrl: gateway.url });
    await login(h.runtime);

    expect(h.runtime.sessions.currentSession()).not.toBeNull();
    expect(await createJsonOrgStore({ dir: path.join(h.dir, 'org') }).load()).toBeNull();
    await gateway.close();
  });
});
