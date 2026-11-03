/**
 * 网络恢复补吊销：成功清除待办且只记一次日志；失败保留且不刷日志。
 *
 * 用真实 SessionManager + 加密库落盘，模拟"断网登出 → 网络恢复 → 补发"。
 *
 * 作者：Sam（@sam）
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createRevokeRetryHook } from './revoke-retry.js';
import { SessionManager } from './session-manager.js';
import type { Clock } from './types.js';
import type { EncryptionBackend } from '../settings/secret-types.js';
import { createSecretStore } from '../settings/secret-store.js';

const clock: Clock = {
  now: (): number => 1_700_000_000_000,
  sleep: async (): Promise<void> => undefined,
};

const deviceId = 'device-revoke-retry';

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

interface Harness {
  readonly sessions: SessionManager;
  online: boolean;
}

async function makeHarness(): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-revoke-'));
  const secrets = createSecretStore({ dir, backend: testBackend(), clock });
  const harness: Harness = {
    online: false,
    sessions: new SessionManager({
      secrets,
      clock,
      deviceId,
      revokeFn: async () => {
        if (!harness.online) throw new Error('network unreachable');
      },
    }),
  };
  await harness.sessions.establish({
    user: {
      userId: 'u-1',
      unionId: 'un-1',
      displayName: '张三',
      title: '',
      deptIds: [7],
      status: 'active',
    },
    orgId: 'org-1',
    deptPath: '示例科技/研发部',
    tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSec: 3600 },
  });
  return harness;
}

describe('网络恢复补吊销钩子', () => {
  it('断网登出 → 网络恢复 → 补发成功并清除待吊销标记', async () => {
    const harness = await makeHarness();
    await expect(harness.sessions.logout()).resolves.toBe('pending');

    const logs: string[] = [];
    const hook = createRevokeRetryHook({
      sessions: harness.sessions,
      logger: { info: (event) => logs.push(event) },
    });

    // 仍离线：保留待办，且不产生任何日志（避免离线期间刷日志）
    await expect(hook.checkNow()).resolves.toBe('pending');
    expect(logs).toEqual([]);

    // 网络恢复：补发成功、清除标记、只记一次成功日志
    harness.online = true;
    await expect(hook.checkNow()).resolves.toBe('revoked');
    expect(logs).toEqual(['auth.logout.revoke_retry']);
    // 待办已清除，后续检查返回 none 且不再记日志
    await expect(hook.checkNow()).resolves.toBe('none');
    expect(logs).toHaveLength(1);
  });

  it('补发再次失败：标记保留且不刷日志', async () => {
    const harness = await makeHarness();
    await expect(harness.sessions.logout()).resolves.toBe('pending');

    const logs: string[] = [];
    const hook = createRevokeRetryHook({
      sessions: harness.sessions,
      logger: { info: (event) => logs.push(event) },
    });

    await expect(hook.checkNow()).resolves.toBe('pending');
    await expect(hook.checkNow()).resolves.toBe('pending');
    expect(logs).toEqual([]);
    // 标记仍可被下一次启动/网络恢复读取到
    await expect(harness.sessions.retryPendingRevocations()).resolves.toBe('pending');
  });
});
