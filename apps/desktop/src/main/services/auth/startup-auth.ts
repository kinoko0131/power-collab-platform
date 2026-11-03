/**
 * 启动期会话恢复编排：只负责状态机，不阻塞界面。
 *
 * 状态含义：
 * - idle          尚未尝试恢复（测试装配/未调用）
 * - restoring     恢复请求进行中；此时不得发起 agent 任务
 * - ready         恢复成功，会话可用
 * - unauthenticated 无本地凭证或网关明确判定无效（静默回登录页）
 * - offline       网关不可达：本地凭证保留，提示稍后重试，绝不要求重扫
 *
 * 作者：Sam（@sam）
 */
import type { AuthService } from './auth-service.js';

export type StartupAuthState = 'idle' | 'restoring' | 'ready' | 'unauthenticated' | 'offline';

export interface StartupAuth {
  state(): StartupAuthState;
  /** 幂等：并发调用共享同一个恢复过程；完成后可再次调用以重试 */
  restore(): Promise<StartupAuthState>;
}

export function createStartupAuth(options: {
  readonly auth: Pick<AuthService, 'restore'>;
}): StartupAuth {
  let state: StartupAuthState = 'idle';
  let pending: Promise<StartupAuthState> | null = null;

  return {
    state: (): StartupAuthState => state,
    restore(): Promise<StartupAuthState> {
      if (pending !== null) return pending;
      state = 'restoring';
      const operation = (async (): Promise<StartupAuthState> => {
        try {
          const outcome = await options.auth.restore();
          state =
            outcome.status === 'restored'
              ? 'ready'
              : outcome.status === 'offline'
                ? 'offline'
                : 'unauthenticated';
        } catch {
          // AuthService 已记录失败日志；启动流程不能被恢复异常打断
          state = 'unauthenticated';
        }
        return state;
      })().finally(() => {
        pending = null;
      });
      pending = operation;
      return operation;
    },
  };
}
