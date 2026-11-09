/**
 * 固定窗口限流：状态落 Postgres，保证多实例共享同一计数。
 *
 * 作者：Sam（@sam）
 */
import type { DbPool } from './db.js';
import { AUTH_RATE_LIMITED, GatewayError } from './errors.js';

export interface RateLimitOptions {
  readonly bucket: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly now: Date;
  readonly message?: string;
}

/**
 * 消耗一次配额；超限抛 AUTH-2009。
 * 单条 upsert 在行锁下完成窗口切换，避免多实例把同一窗口算成两份。
 */
export async function consumeRateLimit(pool: DbPool, options: RateLimitOptions): Promise<void> {
  const cutoff = new Date(options.now.getTime() - options.windowMs);
  const result = await pool.query<{ count: number }>(
    `INSERT INTO idp.rate_limits (bucket, window_start, count)
     VALUES ($1, $2, 1)
     ON CONFLICT (bucket) DO UPDATE SET
       window_start = CASE WHEN idp.rate_limits.window_start <= $3 THEN $2 ELSE idp.rate_limits.window_start END,
       count = CASE WHEN idp.rate_limits.window_start <= $3 THEN 1 ELSE idp.rate_limits.count + 1 END
     RETURNING count`,
    [options.bucket, options.now, cutoff],
  );
  const count = result.rows[0]?.count ?? 0;
  if (count > options.limit) {
    throw new GatewayError(
      AUTH_RATE_LIMITED,
      options.message ?? '请求过于频繁，请稍后重试',
      429,
      true,
      { limit: options.limit },
    );
  }
}
