/**
 * 网络/空闲恢复期的吊销补偿钩子。
 *
 * 登出时网关不可达会留下 auth.revoke.pending.*；本钩子周期性检查并补发：
 * - 成功：清除待吊销标记并记录一次成功日志
 * - 失败：保留标记、不重复刷日志（避免离线期间日志被刷爆）
 *
 * 失败恢复前不产生任何副作用，因此可以放心按固定间隔调用。
 *
 * 作者：Sam（@sam）
 */
export type RevokeRetryResult = 'none' | 'revoked' | 'pending';

export interface RevokeRetryHook {
  checkNow(): Promise<RevokeRetryResult>;
  start(): void;
  stop(): void;
}

export function createRevokeRetryHook(options: {
  readonly sessions: { retryPendingRevocations(): Promise<'none' | 'revoked' | 'pending'> };
  readonly logger: { info(event: string, fields?: Record<string, unknown>): void };
  readonly intervalMs?: number;
}): RevokeRetryHook {
  const intervalMs = options.intervalMs ?? 30_000;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<RevokeRetryResult> | null = null;

  const checkNow = (): Promise<RevokeRetryResult> => {
    if (inFlight !== null) return inFlight;
    const operation = (async (): Promise<RevokeRetryResult> => {
      const result = await options.sessions.retryPendingRevocations();
      // 只在真正补发成功时记录；失败保留待办，不写日志
      if (result === 'revoked') {
        options.logger.info('auth.logout.revoke_retry', { result: 'revoked' });
      }
      return result;
    })().finally(() => {
      inFlight = null;
    });
    inFlight = operation;
    return operation;
  };

  return {
    checkNow,
    start(): void {
      if (timer !== null) return;
      timer = setInterval(() => {
        // 定时器内失败必须吞掉，否则会产生未处理 Promise 拒绝
        void checkNow().catch(() => undefined);
      }, intervalMs);
      // 不让定时器单独撑住应用生命周期
      const handle = timer as unknown as { unref?: () => void };
      handle.unref?.();
      // 启动时立即补一次（覆盖上次退出前留下的待吊销）
      void checkNow().catch(() => undefined);
    },
    stop(): void {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
