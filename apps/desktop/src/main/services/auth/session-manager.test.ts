/**
 * 会话标识归属：服务端（网关）主键优先，缺失才退到本地随机值；刷新轮换同步替换主键。
 *
 * 判据来源：E1「服务端可见同一会话」——只有客户端使用 idp.sessions 主键，
 * 两侧才可能对上同一个会话；R-3 的旧形态（本地 sess-*）必须仍可恢复。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { SessionManager } from './session-manager.js';
import type { EstablishInput } from './session-manager.js';
import type { GatewayRefreshResult } from './gateway-client.js';
import type { DingTalkAdapter } from './oidc-adapter.js';
import type { Clock, DirectoryUser } from './types.js';
import type { EncryptionBackend } from '../settings/secret-types.js';
import { createSecretStore } from '../settings/secret-store.js';

const clock: Clock = {
  now: (): number => 1_700_000_000_000,
  sleep: async (): Promise<void> => undefined,
};

const deviceId = 'device-session-id';
const SERVER_SESSION_ID = '0f7119d6-3f0b-4c9a-8f2e-1a2b3c4d5e6f';

const user: DirectoryUser = {
  userId: 'u-1001',
  unionId: 'un-1001',
  displayName: '张三',
  title: '工程师',
  deptIds: [7],
  status: 'active',
};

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
      const tag = payload.subarray(12, 28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString(
        'utf8',
      );
    },
  };
}

/** 开发装配兜底用的适配器：网关模式下不应被调用，被调用即失败 */
function unusedAdapter(): DingTalkAdapter {
  return {
    refreshToken: async () => {
      throw new Error('网关形态不应直连适配器刷新');
    },
  } as unknown as DingTalkAdapter;
}

async function makeManager(
  refreshFn?: (refreshToken: string) => Promise<GatewayRefreshResult>,
): Promise<SessionManager> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-session-id-'));
  return new SessionManager({
    secrets: createSecretStore({ dir, backend: testBackend(), clock }),
    clock,
    deviceId,
    ...(refreshFn === undefined ? {} : { refreshFn }),
  });
}

function establishInput(overrides: Partial<EstablishInput> = {}): EstablishInput {
  return {
    user,
    orgId: 'org-1',
    deptPath: '示例科技/研发部',
    tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSec: 3600 },
    ...overrides,
  };
}

describe('会话标识以服务端主键为准', () => {
  it('establish 拿到网关主键时直接使用，不再生成 sess-* 随机值', async () => {
    const sessions = await makeManager();
    const session = await sessions.establish(establishInput({ sessionId: SERVER_SESSION_ID }));
    expect(session.sessionId).toBe(SERVER_SESSION_ID);
    expect(sessions.currentSession()?.sessionId).toBe(SERVER_SESSION_ID);
  });

  it.each([
    ['字段缺失', undefined],
    ['空串', ''],
    ['纯空白', '   '],
  ])('establish 的 %s 一律退回本地 sess-*，不影响登录成功', async (_label, value) => {
    const sessions = await makeManager();
    const session = await sessions.establish(
      value === undefined ? establishInput() : establishInput({ sessionId: value }),
    );
    expect(session.sessionId).toMatch(/^sess-[0-9a-f]{24}$/);
  });

  it('刷新轮换带回新的服务端主键时同步替换本地标识', async () => {
    const sessions = await makeManager(async () => ({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresInSec: 3600,
      sessionId: SERVER_SESSION_ID,
    }));
    await sessions.establish(establishInput());
    const localId = sessions.currentSession()?.sessionId;
    expect(localId).toMatch(/^sess-/);

    await sessions.refresh({ adapter: unusedAdapter(), appKey: '', appSecret: '' });

    const current = sessions.currentSession();
    expect(current?.sessionId).toBe(SERVER_SESSION_ID);
    expect(current?.accessToken).toBe('access-2');
  });

  it('刷新未回传主键时保留既有标识：服务端值与本地旧值都不被清空', async () => {
    const keepServer = await makeManager(async () => ({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresInSec: 3600,
    }));
    await keepServer.establish(establishInput({ sessionId: SERVER_SESSION_ID }));
    await keepServer.refresh({ adapter: unusedAdapter(), appKey: '', appSecret: '' });
    expect(keepServer.currentSession()?.sessionId).toBe(SERVER_SESSION_ID);

    const keepLocal = await makeManager(async () => ({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresInSec: 3600,
      sessionId: '   ',
    }));
    await keepLocal.establish(establishInput());
    const legacyId = keepLocal.currentSession()?.sessionId;
    await keepLocal.refresh({ adapter: unusedAdapter(), appKey: '', appSecret: '' });
    expect(keepLocal.currentSession()?.sessionId).toBe(legacyId);
  });
});

describe('旧形态落盘会话的恢复兼容', () => {
  it('本地仅有 sess-* 形态会话时，重启恢复仍能凭 refreshToken 重建会话', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-session-legacy-'));
    const secrets = createSecretStore({ dir, backend: testBackend(), clock });
    // 升级前：会话标识为本地随机值，refreshToken 已加密落盘
    const before = new SessionManager({ secrets, clock, deviceId });
    const legacy = await before.establish(establishInput());
    expect(legacy.sessionId).toMatch(/^sess-[0-9a-f]{24}$/);

    // 模拟重启：新实例内存为空，但磁盘密文仍在
    const after = new SessionManager({ secrets, clock, deviceId });
    expect(after.currentSession()).toBeNull();
    await expect(after.hasStoredSession()).resolves.toBe(true);

    const outcome = await after.restoreSession(async (refreshToken) =>
      refreshToken === 'refresh-1'
        ? ({ status: 'valid', value: { sessionId: SERVER_SESSION_ID } } as const)
        : ({ status: 'invalid' } as const),
    );
    expect(outcome.status).toBe('valid');
    if (outcome.status !== 'valid') throw new Error('unreachable');

    // 恢复后重新建会话：主键换成服务端值，旧 sess-* 不再出现
    const restored = await after.establish(
      establishInput({
        tokens: { accessToken: 'access-3', refreshToken: 'refresh-3', expiresInSec: 3600 },
        sessionId: outcome.value.sessionId,
      }),
    );
    expect(restored.sessionId).toBe(SERVER_SESSION_ID);
    expect(JSON.stringify(after.currentSession())).not.toContain(legacy.sessionId);
  });
});
