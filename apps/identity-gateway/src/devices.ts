/**
 * 设备码登录事务。
 *
 * 安全红线：
 * - device_code 明文只在创建响应返回一次，库内仅存 SHA-256；
 * - 授权成功后第一次轮询即消费事务，后续轮询返回 used；
 * - 过期、拒绝、未知三类状态不得泄露内部细节；
 * - 轮询过快返回 slow_down，计数与时间戳都落库，多实例一致。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import type { DbPool } from './db.js';
import type { FrozenIdentity } from './identity-types.js';
import {
  AUTH_DEVICE_LOCKED,
  AUTH_RATE_LIMITED,
  AUTH_VERIFY_FAILED,
  GatewayError,
} from './errors.js';
import { LIMITS } from './config.js';
import { generateUserCode, normalizeUserCode, randomToken, sha256Hex } from './tokens.js';

export type DeviceStatus = 'pending' | 'authorized' | 'denied' | 'expired' | 'used' | 'unknown';

interface DeviceRow {
  id: string;
  device_code_hash: string;
  user_code: string;
  device_id: string;
  device_name: string;
  status: 'pending' | 'authorized' | 'denied' | 'used';
  interval_sec: number;
  attempts: number;
  oauth_state: string;
  oauth_state_used_at: Date | null;
  identity: FrozenIdentity | null;
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  last_polled_at: Date | null;
}

export interface CreateDeviceInput {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly appVersion?: string;
  readonly now: Date;
}

export interface CreatedDevice {
  readonly transactionId: string;
  readonly deviceCode: string;
  readonly userCode: string;
  readonly oauthState: string;
  readonly expiresAt: Date;
  readonly intervalSec: number;
}

export interface DevicePollResult {
  readonly status: DeviceStatus;
  readonly identity?: FrozenIdentity;
  readonly deviceId?: string;
  readonly intervalSec: number;
}

const COLUMNS = `id, device_code_hash, user_code, device_id, device_name, status, interval_sec,
  attempts, oauth_state, oauth_state_used_at, identity, created_at, expires_at, consumed_at, last_polled_at`;

/**
 * 创建设备事务。user_code 冲突时重试（唯一约束兜底），最多 5 次。
 */
export async function createDeviceTransaction(
  pool: DbPool,
  input: CreateDeviceInput,
): Promise<CreatedDevice> {
  const deviceCode = randomToken('dc_');
  const hash = sha256Hex(deviceCode);
  const expiresAt = new Date(input.now.getTime() + LIMITS.deviceTtlSec * 1000);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const userCode = generateUserCode();
    try {
      const result = await pool.query<{ id: string; oauth_state: string }>(
        `INSERT INTO idp.device_transactions
          (id, device_code_hash, user_code, device_id, device_name, app_version, status,
           interval_sec, oauth_state, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10)
         RETURNING id, oauth_state`,
        [
          randomUUID(),
          hash,
          userCode,
          input.deviceId,
          input.deviceName,
          input.appVersion ?? null,
          LIMITS.pollIntervalSec,
          randomToken('st_', 24),
          input.now,
          expiresAt,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error('插入设备事务未返回行');
      return {
        transactionId: row.id,
        deviceCode,
        userCode,
        oauthState: row.oauth_state,
        expiresAt,
        intervalSec: LIMITS.pollIntervalSec,
      };
    } catch (error) {
      if ((error as { code?: string }).code === '23505' && attempt < 4) continue;
      throw error;
    }
  }
  throw new Error('无法生成唯一核对码');
}

export interface VerifyTarget {
  readonly transactionId: string;
  readonly userCode: string;
  readonly status: 'pending' | 'authorized' | 'denied' | 'used';
  readonly expired: boolean;
  readonly attempts: number;
  readonly oauthState: string;
}

/**
 * 按核对码查找事务（大小写不敏感）。
 * 未知码统一返回 AUTH-2003，不区分“格式错误”与“不存在”，减少枚举信号。
 */
export async function findByUserCode(
  pool: DbPool,
  rawCode: string,
  now: Date,
): Promise<VerifyTarget> {
  const normalized = normalizeUserCode(rawCode);
  if (normalized === undefined) {
    throw new GatewayError(AUTH_VERIFY_FAILED, '核对码无效或已过期', 400);
  }
  const result = await pool.query<DeviceRow>(
    `SELECT ${COLUMNS} FROM idp.device_transactions WHERE user_code = $1`,
    [normalized],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new GatewayError(AUTH_VERIFY_FAILED, '核对码无效或已过期', 400);
  }
  return {
    transactionId: row.id,
    userCode: row.user_code,
    status: row.status,
    expired: row.expires_at.getTime() <= now.getTime(),
    attempts: row.attempts,
    oauthState: row.oauth_state,
  };
}

/** 记录一次核对页访问；超过阈值锁定该核对码，防手工枚举 */
export async function registerVerifyAttempt(pool: DbPool, transactionId: string): Promise<void> {
  const result = await pool.query<{ attempts: number }>(
    'UPDATE idp.device_transactions SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts',
    [transactionId],
  );
  const attempts = result.rows[0]?.attempts ?? 0;
  if (attempts > LIMITS.verifyMaxAttempts) {
    await pool.query(
      `UPDATE idp.device_transactions SET status = 'denied'
       WHERE id = $1 AND status IN ('pending', 'authorized')`,
      [transactionId],
    );
    throw new GatewayError(AUTH_DEVICE_LOCKED, '该核对码尝试次数过多，已失效', 423);
  }
}

/** 授权回调确认：仅 pending 且未过期的事务可写入身份快照 */
export async function markAuthorized(
  pool: DbPool,
  transactionId: string,
  identity: FrozenIdentity,
  now: Date,
): Promise<boolean> {
  const result = await pool.query(
    `UPDATE idp.device_transactions
     SET status = 'authorized', identity = $2, authorized_at = $3
     WHERE id = $1 AND status = 'pending' AND expires_at > $3`,
    [transactionId, identity, now],
  );
  return (result.rowCount ?? 0) === 1;
}

export async function markDenied(pool: DbPool, transactionId: string, now: Date): Promise<void> {
  await pool.query(
    `UPDATE idp.device_transactions SET status = 'denied', authorized_at = $2
     WHERE id = $1 AND status = 'pending'`,
    [transactionId, now],
  );
}

/**
 * 消费 OAuth state：一次性使用，绑定到设备事务；过期或已用直接拒绝。
 */
export async function consumeOAuthState(
  pool: DbPool,
  state: string,
  now: Date,
): Promise<DeviceRow> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<DeviceRow>(
      `SELECT ${COLUMNS} FROM idp.device_transactions WHERE oauth_state = $1 FOR UPDATE`,
      [state],
    );
    const row = result.rows[0];
    if (
      row === undefined ||
      row.status !== 'pending' ||
      row.expires_at.getTime() <= now.getTime() ||
      row.oauth_state_used_at !== null
    ) {
      await client.query('ROLLBACK');
      throw new GatewayError(AUTH_VERIFY_FAILED, '登录事务不存在或已失效', 400);
    }
    const used = await client.query(
      'UPDATE idp.device_transactions SET oauth_state_used_at = $2 WHERE id = $1 AND oauth_state_used_at IS NULL',
      [row.id, now],
    );
    if ((used.rowCount ?? 0) !== 1) {
      await client.query('ROLLBACK');
      throw new GatewayError(AUTH_VERIFY_FAILED, '登录事务已使用，请重新发起登录', 400);
    }
    await client.query('COMMIT');
    return row;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // 事务已由上面的分支回滚
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 轮询：行锁内完成状态判断与一次性消费。
 * 多实例交替轮询时，只有一个实例能把 authorized 消费成 used。
 */
export async function pollDevice(
  pool: DbPool,
  deviceCode: string,
  now: Date,
): Promise<DevicePollResult> {
  const hash = sha256Hex(deviceCode);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<DeviceRow>(
      `SELECT ${COLUMNS} FROM idp.device_transactions WHERE device_code_hash = $1 FOR UPDATE`,
      [hash],
    );
    const row = result.rows[0];
    if (row === undefined) {
      await client.query('COMMIT');
      return { status: 'unknown', intervalSec: LIMITS.pollIntervalSec };
    }
    if (row.consumed_at !== null || row.status === 'used') {
      await client.query('COMMIT');
      return { status: 'used', intervalSec: row.interval_sec };
    }
    if (row.status === 'denied') {
      await client.query('COMMIT');
      return { status: 'denied', intervalSec: row.interval_sec };
    }
    if (row.expires_at.getTime() <= now.getTime()) {
      await client.query('COMMIT');
      return { status: 'expired', intervalSec: row.interval_sec };
    }
    if (row.status === 'authorized' && row.identity !== null) {
      await client.query(
        `UPDATE idp.device_transactions SET status = 'used', consumed_at = $2 WHERE id = $1`,
        [row.id, now],
      );
      await client.query('COMMIT');
      return {
        status: 'authorized',
        identity: row.identity,
        deviceId: row.device_id,
        intervalSec: row.interval_sec,
      };
    }
    const elapsed =
      row.last_polled_at === null
        ? Number.POSITIVE_INFINITY
        : now.getTime() - row.last_polled_at.getTime();
    if (elapsed < row.interval_sec * 1000) {
      await client.query('UPDATE idp.device_transactions SET last_polled_at = $2 WHERE id = $1', [
        row.id,
        now,
      ]);
      await client.query('COMMIT');
      throw new GatewayError(AUTH_RATE_LIMITED, '轮询过快', 429, true, {
        status: 'slow_down',
        interval: row.interval_sec,
      });
    }
    await client.query('UPDATE idp.device_transactions SET last_polled_at = $2 WHERE id = $1', [
      row.id,
      now,
    ]);
    await client.query('COMMIT');
    return { status: 'pending', intervalSec: row.interval_sec };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // 已提交或已回滚
    }
    throw error;
  } finally {
    client.release();
  }
}
