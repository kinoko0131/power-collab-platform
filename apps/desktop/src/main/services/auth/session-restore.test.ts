/**
 * 重启后会话恢复：内存零旧令牌、refreshToken 仅以密文落盘、轮换后旧密文立即失效。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { AuthService } from './auth-service.js';
import type { ResolvedIdentityDependency } from './dependency-registry.js';
import type { DingTalkAdapter } from './oidc-adapter.js';
import { createOrgSyncService } from './org-sync.js';
import { createJsonOrgStore } from './org-store.js';
import { createRedactingLogger } from './redaction.js';
import { SessionManager } from './session-manager.js';
import type { AuthLogEvent } from './redaction.js';
import type { Clock, DirectoryUser, TokenSet } from './types.js';
import type { EncryptionBackend } from '../settings/secret-types.js';
import { createSecretStore } from '../settings/secret-store.js';

const clock: Clock = {
  now: (): number => 1_700_000_000_000,
  sleep: async (): Promise<void> => Promise.resolve(),
};

const deviceId = 'device-restart-test';
const OLD_ACCESS = 'mock-user-access-token-old-a1b2c3d4';
const OLD_REFRESH = 'mock-user-refresh-token-old-b2c3d4';
const NEW_ACCESS = 'mock-user-access-token-new-e5f6a7';
const NEW_REFRESH = 'mock-user-refresh-token-new-f6a7b8';

const user: DirectoryUser = {
  userId: 'mock-user-1001',
  unionId: 'mock-union-1001',
  displayName: '林晓',
  title: '平台工程师',
  deptIds: [2],
  status: 'active',
};

function createTestBackend(): EncryptionBackend {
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
      const tag = payload.subarray(12, 28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString(
        'utf8',
      );
    },
  };
}

function fakeDependency(): ResolvedIdentityDependency {
  const adapter = {
    endpoints: {
      authorizeUrl: 'http://127.0.0.1/auth',
      userTokenUrl: 'http://127.0.0.1/token',
      refreshTokenUrl: 'http://127.0.0.1/token',
      userInfoUrl: 'http://127.0.0.1/me',
      corpTokenUrl: 'http://127.0.0.1/corp',
      unionIdLookupUrl: 'http://127.0.0.1/union',
      userDetailUrl: 'http://127.0.0.1/user',
      departmentListUrl: 'http://127.0.0.1/dept',
      memberListUrl: 'http://127.0.0.1/member',
      clientId: 'app-key',
      scope: 'openid',
      redirectPath: '/auth/callback',
    },
    buildAuthorizeUrl: (): string => 'http://127.0.0.1/auth',
    exchangeCode: async (): Promise<TokenSet> => {
      throw new Error('not used');
    },
    refreshToken: async (input: { refreshToken: string }): Promise<TokenSet> => {
      if (input.refreshToken !== OLD_REFRESH) throw new Error('unexpected refresh token');
      return {
        accessToken: NEW_ACCESS,
        refreshToken: NEW_REFRESH,
        expiresInSec: 7200,
        corpId: 'synthetic-org-100',
      };
    },
    fetchCurrentUser: async (): Promise<{ unionId: string }> => ({ unionId: user.unionId }),
    fetchCorpToken: async (): Promise<string> => 'corp-token-new',
    resolveDirectoryUser: async (): Promise<DirectoryUser> => user,
    listDepartments: async (): Promise<never> => {
      throw new Error('snapshot should be reused');
    },
    listMembers: async (): Promise<never> => {
      throw new Error('snapshot should be reused');
    },
  } as unknown as DingTalkAdapter;

  return {
    depId: 'idp.dingtalk',
    mode: 'mock',
    profileId: 'dingtalk-v1',
    adapter,
    credentials: { appKey: 'app-key', appSecret: 'app-secret' },
    credentialFingerprint: 'fingerprint',
    org: {
      orgId: 'synthetic-org-100',
      orgName: '合成测试组织',
      rootDeptId: 1,
      maxDepth: 8,
    },
  };
}

async function makeDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'aster-restart-'));
}

function refreshSecretId(): string {
  return `auth.refresh.${createHash('sha256').update(deviceId).digest('hex').slice(0, 16)}`;
}

interface Envelope {
  version: 1;
  backend: string;
  entries: Record<string, { ciphertext: string; fingerprint: string }>;
}

async function readEnvelope(dir: string): Promise<Envelope> {
  return JSON.parse(await readFile(path.join(dir, 'encrypted-secrets.json'), 'utf8')) as Envelope;
}

async function writeEnvelope(dir: string, envelope: Envelope): Promise<void> {
  await writeFile(path.join(dir, 'encrypted-secrets.json'), JSON.stringify(envelope), 'utf8');
}

describe('进程重启后的会话恢复', () => {
  it('仅凭加密库 refreshToken 恢复会话，内存与磁盘均无旧/新 accessToken 明文', async () => {
    const dir = await makeDir();
    const backend = createTestBackend();
    const secrets = createSecretStore({ dir, backend, clock });

    // 崩溃前：建立会话，refreshToken 加密落盘
    const before = new SessionManager({ secrets, clock, deviceId });
    await before.establish({
      user,
      orgId: 'synthetic-org-100',
      deptPath: '合成测试组织/研发中心',
      tokens: { accessToken: OLD_ACCESS, refreshToken: OLD_REFRESH, expiresInSec: 7200 },
    });
    const rawBefore = await readFile(path.join(dir, 'encrypted-secrets.json'), 'utf8');
    expect(rawBefore).not.toContain(OLD_ACCESS);
    expect(rawBefore).not.toContain(OLD_REFRESH);

    // 模拟重启：新的管理器与新的 Service，内存中无任何旧会话
    const after = new SessionManager({ secrets, clock, deviceId });
    expect(after.currentSession()).toBeNull();

    const orgStore = createJsonOrgStore({ dir: path.join(dir, 'identity') });
    await orgStore.save({
      orgId: 'synthetic-org-100',
      orgName: '合成测试组织',
      orgVersion: 'v1',
      syncedAt: clock.now(),
      stale: false,
      cursor: null,
      licenses: [],
      departments: [
        {
          deptId: 2,
          name: '研发中心',
          parentId: 1,
          path: '合成测试组织/研发中心',
          order: 0,
          status: 'active',
        },
      ],
      members: [],
    });
    const events: AuthLogEvent[] = [];
    const service = new AuthService({
      dependency: fakeDependency(),
      sessions: after,
      orgSync: createOrgSyncService({ store: orgStore, clock }),
      loopback: () => {
        throw new Error('restore 不应打开浏览器');
      },
      clock,
      logger: createRedactingLogger({ log: (event) => events.push(event) }),
      deviceId,
    });

    const result = await service.restore();
    expect(result.status).toBe('restored');
    if (result.status !== 'restored') throw new Error('unreachable');
    expect(result.result.session.accessToken).toBe(NEW_ACCESS);
    expect(result.result.tokens.refreshToken).toBe(NEW_REFRESH);
    expect(result.result.session.deptPath).toBe('合成测试组织/研发中心');

    // 内存中只有新 accessToken，旧值不残留
    const inMemory = JSON.stringify(after.currentSession());
    expect(inMemory).toContain(NEW_ACCESS);
    expect(inMemory).not.toContain(OLD_ACCESS);
    expect(inMemory).not.toContain(OLD_REFRESH);

    // 磁盘只存密文：新旧 accessToken / refreshToken 均 0 明文
    const rawAfter = await readFile(path.join(dir, 'encrypted-secrets.json'), 'utf8');
    for (const secret of [OLD_ACCESS, OLD_REFRESH, NEW_ACCESS, NEW_REFRESH]) {
      expect(rawAfter).not.toContain(secret);
    }
    expect(await secrets.get(refreshSecretId())).toEqual({ ok: true, value: NEW_REFRESH });
    expect(events.map((event) => event.event)).toContain('auth.session.restored');
  });

  it('轮换覆盖旧密文：把旧密文塞回文件后读取失败（密钥轮换使旧密文失效）', async () => {
    const dir = await makeDir();
    const backend = createTestBackend();
    const secrets = createSecretStore({ dir, backend, clock });
    const id = refreshSecretId();

    await secrets.put(id, OLD_REFRESH);
    const oldCiphertext = (await readEnvelope(dir)).entries[id]?.ciphertext ?? '';
    const rotated = await secrets.rotate(id, NEW_REFRESH);
    expect(rotated.ok).toBe(true);
    const newCiphertext = (await readEnvelope(dir)).entries[id]?.ciphertext ?? '';
    expect(newCiphertext).not.toBe(oldCiphertext);
    expect(await secrets.get(id)).toEqual({ ok: true, value: NEW_REFRESH });

    // 模拟攻击者/旧进程把过期密文写回：指纹校验失败，旧密文不再可用
    const envelope = await readEnvelope(dir);
    const entry = envelope.entries[id];
    if (entry === undefined) throw new Error('missing entry');
    envelope.entries[id] = { ...entry, ciphertext: oldCiphertext };
    await writeEnvelope(dir, envelope);
    const stale = await secrets.get(id);
    expect(stale).toMatchObject({ ok: false, code: 'ASTER-SECRET-DECRYPT' });
  });
});
