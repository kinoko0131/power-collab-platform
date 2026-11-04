/**
 * 真实模式等价性：同一适配器 + 真实 fetch 传输 + 本地 HTTP 服务回放同一份数据。
 *
 * 目的：证明「切到真实只需换注入的 transport/端点，不改业务代码」。
 * 本地服务按 cassette 匹配 method/path/bodyMatch 返回，并写入固定 Date 头避免时钟偏移误判。
 *
 * 作者：Sam（@sam）
 */
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { AuthService } from './auth-service.js';
import { resolveIdentityDependency } from './dependency-registry.js';
import { loadIdentityProfile } from './fixture-profile.js';
import type { CassetteEntry } from './fixture-profile.js';
import type { CallbackParams, LoopbackReceiver } from './loopback.js';
import { createOrgSyncService } from './org-sync.js';
import { createJsonOrgStore } from './org-store.js';
import { createRedactingLogger } from './redaction.js';
import { SessionManager } from './session-manager.js';
import type { Clock } from './types.js';
import type { DingTalkAdapter } from './oidc-adapter.js';
import type { SecretStore } from '../settings/secret-types.js';

const PROFILE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../../fixtures/mock/dingtalk-oidc/dingtalk-v1',
);

const clock: Clock = {
  now: (): number => 1_700_000_000_000,
  sleep: async (): Promise<void> => Promise.resolve(),
};

function matchesBodyMatch(
  expected: CassetteEntry['request']['bodyMatch'],
  actual: unknown,
): boolean {
  if (expected === undefined) return true;
  if (typeof actual !== 'object' || actual === null) return false;
  const record = actual as Record<string, unknown>;
  return Object.entries(expected).every(([key, value]) => record[key] === value);
}

async function startCassetteServer(): Promise<{
  readonly origin: string;
  readonly close: () => Promise<void>;
}> {
  const profile = await loadIdentityProfile(PROFILE_DIR);
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    let raw = '';
    request.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    request.on('end', () => {
      const body = raw === '' ? undefined : (JSON.parse(raw) as unknown);
      const entry = profile.cassette.find(
        (item) =>
          item.request.method === request.method &&
          item.request.path === pathname &&
          matchesBodyMatch(item.request.bodyMatch, body),
      );
      if (entry === undefined) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ errcode: 404, errmsg: `no cassette: ${pathname}` }));
        return;
      }
      response.writeHead(entry.response.status, {
        ...entry.response.headers,
        date: new Date(clock.now()).toUTCString(),
      });
      response.end(JSON.stringify(entry.response.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('本地端口分配失败');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: async (): Promise<void> => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function realEndpointsFor(
  origin: string,
): Promise<Parameters<typeof resolveIdentityDependency>[0]> {
  const profile = await loadIdentityProfile(PROFILE_DIR);
  const toLocal = (url: string): string => `${origin}${new URL(url).pathname}`;
  return {
    isPackaged: false,
    mode: 'real',
    env: { ASTER_ENV: 'development' },
    appKey: 'real-app-key',
    appSecret: 'real-app-secret',
    clock,
    realEndpoints: {
      authorizeUrl: `${origin}/oauth2/auth`,
      userTokenUrl: toLocal(profile.manifest.oauth.userTokenUrl),
      refreshTokenUrl: toLocal(profile.manifest.oauth.refreshTokenUrl),
      userInfoUrl: toLocal(profile.manifest.oauth.userInfoUrl),
      corpTokenUrl: toLocal(profile.manifest.oauth.corpTokenUrl),
      unionIdLookupUrl: toLocal(profile.manifest.oauth.unionIdLookupUrl),
      userDetailUrl: toLocal(profile.manifest.oauth.userDetailUrl),
      departmentListUrl: toLocal(profile.manifest.oauth.departmentListUrl),
      memberListUrl: toLocal(profile.manifest.oauth.memberListUrl),
      clientId: 'real-app-key',
      scope: 'openid',
      redirectPath: '/auth/callback',
    },
  };
}

async function fetchAll(adapter: DingTalkAdapter): Promise<Record<string, unknown>> {
  const tokens = await adapter.exchangeCode({
    appKey: 'app-key',
    appSecret: 'app-secret',
    code: 'one-time-code',
    codeVerifier: 'verifier',
  });
  const me = await adapter.fetchCurrentUser(tokens.accessToken);
  const corp = await adapter.fetchCorpToken('app-key', 'app-secret');
  const user = await adapter.resolveDirectoryUser(corp, me.unionId);
  const departments = await adapter.listDepartments(corp, 1);
  const members = await adapter.listMembers(corp, 2, 0);
  return { tokens, me, corp, user, departments, members };
}

function memorySecrets(): SecretStore {
  const items = new Map<string, string>();
  const metadata = (id: string, plaintext: string) => ({
    id,
    keyRef: `safeStorage://powercollab/${id}`,
    algorithm: 'aes-256-gcm-safeStorage' as const,
    backend: 'test.aes-gcm',
    fingerprint: 'fp',
    updatedAt: clock.now(),
    bytes: plaintext.length,
  });
  return {
    put: async (id, plaintext) => {
      items.set(id, plaintext);
      return { ok: true, value: metadata(id, plaintext) };
    },
    get: async (id) => ({ ok: true, value: items.get(id) ?? null }),
    rotate: async (id, plaintext) => {
      items.set(id, plaintext);
      return { ok: true, value: { metadata: metadata(id, plaintext), rotated: true } };
    },
    delete: async (id) => ({ ok: true, value: { deleted: items.delete(id) } }),
    list: async () => ({ ok: true, value: [] }),
  };
}

/** 从 openExternal 收到的授权 URL 中取 state，构造匹配的回调 */
function createStateAwareLoopback(): {
  readonly receiver: LoopbackReceiver;
  readonly openExternal: (url: string) => Promise<void>;
  readonly lastUrl: () => string | undefined;
} {
  let resolveParams: ((params: CallbackParams) => void) | undefined;
  let lastUrl: string | undefined;
  const params = new Promise<CallbackParams>((resolve) => {
    resolveParams = resolve;
  });
  return {
    receiver: {
      start: async () => ({ redirectUri: 'http://127.0.0.1:45678/auth/callback' }),
      waitForCallback: async () => params,
      close: async () => Promise.resolve(),
    },
    lastUrl: () => lastUrl,
    openExternal: async (url: string): Promise<void> => {
      lastUrl = url;
      const state = new URL(url).searchParams.get('state') ?? '';
      resolveParams?.({ code: 'one-time-code', state });
      await Promise.resolve();
    },
  };
}

describe('真实模式等价性', () => {
  it('本地真实传输与 mock 回放返回完全相同的数据', async () => {
    const server = await startCassetteServer();
    try {
      const real = await resolveIdentityDependency(await realEndpointsFor(server.origin));
      const mock = await resolveIdentityDependency({
        isPackaged: false,
        mode: 'mock',
        env: { ASTER_ENV: 'development' },
        clock,
      });
      expect(real.mode).toBe('real');
      expect(real.profileId).toBeNull();
      expect(real.credentials).toEqual({ appKey: 'real-app-key', appSecret: 'real-app-secret' });

      const [realData, mockData] = await Promise.all([
        fetchAll(real.adapter),
        fetchAll(mock.adapter),
      ]);
      expect(realData).toEqual(mockData);
    } finally {
      await server.close();
    }
  });

  it('组织同步在真实传输下产出与 mock 相同快照', async () => {
    const server = await startCassetteServer();
    try {
      const real = await resolveIdentityDependency(await realEndpointsFor(server.origin));
      const mock = await resolveIdentityDependency({
        isPackaged: false,
        mode: 'mock',
        env: { ASTER_ENV: 'development' },
        clock,
      });
      const realDir = await mkdtemp(path.join(os.tmpdir(), 'aster-real-sync-'));
      const mockDir = await mkdtemp(path.join(os.tmpdir(), 'aster-mock-sync-'));
      const realSync = createOrgSyncService({ store: createJsonOrgStore({ dir: realDir }), clock });
      const mockSync = createOrgSyncService({ store: createJsonOrgStore({ dir: mockDir }), clock });
      const input = {
        corpAccessToken: 'corp-token',
        orgId: 'synthetic-org-100',
        orgName: '合成测试组织',
        rootDeptId: 1,
        maxDepth: 8,
        now: clock.now(),
      };
      const [realSnapshot, mockSnapshot] = await Promise.all([
        realSync.fullSync({ adapter: real.adapter, ...input }),
        mockSync.fullSync({ adapter: mock.adapter, ...input }),
      ]);
      expect(realSnapshot.departments).toEqual(mockSnapshot.departments);
      expect(realSnapshot.members).toEqual(mockSnapshot.members);
    } finally {
      await server.close();
    }
  });

  it('完整登录编排在真实传输下可用，且授权 URL 使用真实端点和 PKCE', async () => {
    const server = await startCassetteServer();
    try {
      const dependency = await resolveIdentityDependency(await realEndpointsFor(server.origin));
      const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-real-login-'));
      const sessions = new SessionManager({
        secrets: memorySecrets(),
        clock,
        deviceId: 'device-real',
      });
      const loopback = createStateAwareLoopback();
      const events: unknown[] = [];
      const auth = new AuthService({
        dependency,
        sessions,
        orgSync: createOrgSyncService({
          store: createJsonOrgStore({ dir: path.join(dir, 'identity') }),
          clock,
        }),
        loopback: () => loopback.receiver,
        clock,
        logger: createRedactingLogger({ log: (event) => events.push(event) }),
        deviceId: 'device-real',
      });

      const result = await auth.login({ openExternal: loopback.openExternal });
      expect(result.user.userId).toBe('mock-user-1001');
      expect(result.session.accessToken).toBe('mock-user-access-token-a1b2c3d4e5f6');
      expect(result.session.deviceId).toBe('device-real');
      expect(result.orgSnapshot.members).toHaveLength(0);

      const authorizeUrl = new URL(loopback.lastUrl() ?? '');
      expect(authorizeUrl.origin).toBe(server.origin);
      expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorizeUrl.searchParams.get('client_id')).toBe('real-app-key');
      expect(events.length).toBe(2);
    } finally {
      await server.close();
    }
  });
});
