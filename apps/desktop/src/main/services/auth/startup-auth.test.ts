/**
 * 启动恢复编排：三态映射、非阻塞/幂等、恢复完成前的任务门禁。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';

import { DomainError } from './auth-errors.js';
import { createStartupAuth } from './startup-auth.js';
import { createTaskGate } from './task-gate.js';
import type { RestoreResult } from './auth-service.js';
import type { Session } from './types.js';

const clock = {
  now: (): number => 1_700_000_000_000,
  sleep: async (): Promise<void> => undefined,
};

const session: Session = {
  sessionId: 's-1',
  userId: 'u-1',
  orgId: 'org-1',
  deptId: 7,
  deptPath: '示例科技/研发部',
  roles: ['engineer'],
  clearance: 'L1',
  deviceId: 'device-1',
  expiresAt: clock.now() + 3_600_000,
  issuedAt: clock.now(),
  accessToken: 'access-1',
};

function restoredResult(): RestoreResult {
  return {
    status: 'restored',
    result: {
      session,
      user: {
        userId: 'u-1',
        unionId: 'un-1',
        displayName: '张三',
        title: '',
        deptIds: [7],
        status: 'active',
      },
      tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSec: 3600 },
      orgSnapshot: {
        orgId: 'org-1',
        orgName: '示例科技',
        orgVersion: 'v1',
        syncedAt: clock.now(),
        stale: false,
        cursor: null,
        licenses: [],
        departments: [],
        members: [],
      },
    },
  };
}

describe('启动期会话恢复编排', () => {
  it('restored / unauthenticated / offline 分别映射为 ready / unauthenticated / offline', async () => {
    const cases: readonly [RestoreResult, string][] = [
      [restoredResult(), 'ready'],
      [{ status: 'unauthenticated' }, 'unauthenticated'],
      [{ status: 'offline' }, 'offline'],
    ];
    for (const [outcome, expected] of cases) {
      const startup = createStartupAuth({ auth: { restore: async () => outcome } });
      expect(startup.state()).toBe('idle');
      await expect(startup.restore()).resolves.toBe(expected);
      expect(startup.state()).toBe(expected);
    }
  });

  it('恢复异常不打断启动流程，收敛为 unauthenticated', async () => {
    const startup = createStartupAuth({
      auth: {
        restore: async () => {
          throw new Error('unexpected');
        },
      },
    });
    await expect(startup.restore()).resolves.toBe('unauthenticated');
  });

  it('并发 restore 共享同一个请求，不重复访问网关', async () => {
    let calls = 0;
    const startup = createStartupAuth({
      auth: {
        restore: async () => {
          calls += 1;
          return { status: 'unauthenticated' };
        },
      },
    });
    await Promise.all([startup.restore(), startup.restore(), startup.restore()]);
    expect(calls).toBe(1);
  });

  it('恢复过程中（restoring）无会话时拒绝任务，完成后放行', async () => {
    let release: (() => void) | undefined;
    const startup = createStartupAuth({
      auth: {
        restore: async () => {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return restoredResult();
        },
      },
    });
    let current: Session | null = null;
    const gate = createTaskGate({
      sessions: {
        currentSession: () => current,
        assertNotLocked: () => undefined,
        lastRefreshFailure: () => null,
      },
      clock,
      startup,
    });

    const pending = startup.restore();
    expect(startup.state()).toBe('restoring');
    expect(() => gate.assertCanStartTask()).toThrowError(DomainError);
    release?.();
    await pending;
    expect(startup.state()).toBe('ready');
    // 恢复成功后会话已重建，任务放行
    current = session;
    expect(() => gate.assertCanStartTask()).not.toThrow();
  });

  it('无会话且恢复中/离线时用可重试 AUTH-2002，idle 或明确未登录才用 AUTH-2003', () => {
    const denied = (startupState: string): string => {
      const gate = createTaskGate({
        sessions: {
          currentSession: () => null,
          assertNotLocked: () => undefined,
          lastRefreshFailure: () => null,
        },
        clock,
        startup: { state: () => startupState as never },
      });
      try {
        gate.assertCanStartTask();
        return 'allowed';
      } catch (error) {
        return error instanceof DomainError ? error.code : 'unknown';
      }
    };

    expect(denied('restoring')).toBe('AUTH-2002');
    expect(denied('offline')).toBe('AUTH-2002');
    expect(denied('idle')).toBe('AUTH-2003');
    expect(denied('unauthenticated')).toBe('AUTH-2003');
  });
});
