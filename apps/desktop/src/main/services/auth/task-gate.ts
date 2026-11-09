/**
 * 发起 agent 任务前的统一鉴权门禁（跨模块单一开关）。
 *
 * 只读本地会话状态，不做任何网络探测，因此：
 * - 断网（AUTH-2002 传输失败）≠ 未登录：只要本地会话仍有效就放行，
 *   联网失败由下游按可重试错误处理，不能在这里把用户踢回登录页。
 * - 未登录 / 已登出 → AUTH-2003（既有 401）
 * - 会话过期 → AUTH-2004（既有 401）；若上一次刷新已因网关不可达失败，
 *   则按 AUTH-2002（可重试）拒绝，语义是"拒绝态"而不是"凭证失效"
 * - 设备锁定 → AUTH-2010
 *
 * 门禁只抛错，绝不删除 refreshToken 或清空会话：清凭证只由
 * 明确的吊销信号（AUTH-2008 / 登出）触发。
 *
 * 作者：Sam（@sam）
 */
import { DomainError } from './auth-errors.js';
import type { SessionManager } from './session-manager.js';
import type { StartupAuthState } from './startup-auth.js';
import type { Clock } from './types.js';

export interface TaskGate {
  /** 通过则静默返回；不通过抛 DomainError（由调用方映射成 IPC 失败信封） */
  assertCanStartTask(): void;
}

export function createTaskGate(options: {
  readonly sessions: Pick<
    SessionManager,
    'currentSession' | 'assertNotLocked' | 'lastRefreshFailure'
  >;
  readonly clock: Clock;
  /** 启动恢复状态：restoring/offline 期间拒绝任务并提示稍后重试 */
  readonly startup?: { state(): StartupAuthState };
}): TaskGate {
  return {
    assertCanStartTask(): void {
      options.sessions.assertNotLocked();
      const session = options.sessions.currentSession();
      if (session === null) {
        // 启动恢复未完成或离线：用可重试的 AUTH-2002，避免把用户当成"未登录"而要求重扫
        const startupState = options.startup?.state() ?? 'idle';
        if (startupState === 'restoring' || startupState === 'offline') {
          throw new DomainError('AUTH-2002');
        }
        // 未登录/已登出：本地没有任何会话，属于"没有身份"而不是"网络问题"
        throw new DomainError('AUTH-2003');
      }
      if (session.expiresAt <= options.clock.now()) {
        // 刷新已被网关拒绝（不可达）时保留 AUTH-2002 的可重试语义，避免误导为凭证失效
        const rejected =
          options.sessions.lastRefreshFailure() === 'AUTH-2002'
            ? new DomainError('AUTH-2002')
            : new DomainError('AUTH-2004');
        throw rejected;
      }
      // 会话有效：无论在线/离线都放行
    },
  };
}
