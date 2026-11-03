/**
 * 会话与 refresh 家族。
 *
 * - 一次登录 = 一个 session + 一个 refresh family；
 * - 每次刷新轮换 refresh token，旧 token 标记 retired；
 * - 任一旧 token 被重放 → 撤销整个 family 与 session（access token 立即失效）。
 * 所有判断在 `FOR UPDATE` 事务内完成，保证多实例并发下只有一个实例能轮换成功。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import type { DbClient, DbPool } from './db.js';
import type { FrozenIdentity } from './identity-types.js';
import { AUTH_REVOKED, GatewayError } from './errors.js';
import { LIMITS } from './config.js';
import { randomToken, sha256Hex } from './tokens.js';

export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly orgId: string;
  readonly deviceId: string;
  readonly identity: FrozenIdentity;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
  readonly expiresAt: Date;
}

interface SessionRow {
  id: string;
  user_id: string;
  org_id: string;
  device_id: string;
  identity: FrozenIdentity;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}

interface RefreshRow {
  family_id: string;
  generation: number;
  token_hash: string;
  expires_at: Date;
  retired_at: Date | null;
  revoked_at: Date | null;
  family_revoked_at: Date | null;
  session_id: string;
}

export interface IssuedSession {
  readonly sessionId: string;
  readonly familyId: string;
  readonly refreshToken: string;
}

export async function createSession(
  pool: DbPool,
  identity: FrozenIdentity,
  deviceId: string,
  now: Date,
): Promise<IssuedSession> {
  const sessionId = randomUUID();
  const familyId = randomUUID();
  const refreshToken = randomToken('rt_');
  const expiresAt = new Date(now.getTime() + LIMITS.refreshTokenTtlSec * 1000);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO idp.sessions (id, user_id, org_id, device_id, identity, created_at, last_seen_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
      [sessionId, identity.user.userId, identity.orgId, deviceId, identity, now, expiresAt],
    );
    await client.query(
      `INSERT INTO idp.refresh_families (id, session_id, user_id, org_id, device_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [familyId, sessionId, identity.user.userId, identity.orgId, deviceId, now],
    );
    await client.query(
      `INSERT INTO idp.refresh_tokens (id, family_id, token_hash, generation, issued_at, expires_at)
       VALUES ($1, $2, $3, 1, $4, $5)`,
      [randomUUID(), familyId, sha256Hex(refreshToken), now, expiresAt],
    );
    await client.query('COMMIT');
    return { sessionId, familyId, refreshToken };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function revokeFamily(
  client: DbClient,
  familyId: string,
  sessionId: string,
  reason: string,
  now: Date,
): Promise<void> {
  await client.query(
    `UPDATE idp.refresh_families SET revoked_at = $2, revoked_reason = $3
     WHERE id = $1 AND revoked_at IS NULL`,
    [familyId, now, reason],
  );
  await client.query(
    `UPDATE idp.sessions SET revoked_at = $2, revoked_reason = $3 WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId, now, reason],
  );
  await client.query(
    `UPDATE idp.refresh_tokens SET revoked_at = $2 WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId, now],
  );
}

export interface RotatedSession {
  readonly sessionId: string;
  readonly familyId: string;
  readonly deviceId: string;
  readonly identity: FrozenIdentity;
  readonly refreshToken: string;
}

/**
 * 刷新轮换：成功返回新 refresh；检测到重放则撤销家族并抛 AUTH-2008。
 */
export async function rotateRefresh(
  pool: DbPool,
  refreshToken: string,
  deviceId: string | undefined,
  now: Date,
): Promise<RotatedSession> {
  const hash = sha256Hex(refreshToken);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<RefreshRow>(
      `SELECT rt.family_id, rt.generation, rt.token_hash, rt.expires_at, rt.retired_at, rt.revoked_at,
              f.revoked_at AS family_revoked_at, f.session_id
       FROM idp.refresh_tokens rt
       JOIN idp.refresh_families f ON f.id = rt.family_id
       WHERE rt.token_hash = $1
       FOR UPDATE OF rt, f`,
      [hash],
    );
    const token = found.rows[0];
    if (token === undefined) {
      await client.query('COMMIT');
      throw new GatewayError(AUTH_REVOKED, 'refresh token 无效', 401, false, {
        reason: 'unknown-token',
      });
    }
    const session = await client.query<SessionRow>(
      'SELECT id, user_id, org_id, device_id, identity, created_at, last_seen_at, expires_at, revoked_at FROM idp.sessions WHERE id = $1 FOR UPDATE',
      [token.session_id],
    );
    const sessionRow = session.rows[0];
    const replay =
      token.family_revoked_at !== null ||
      token.revoked_at !== null ||
      token.retired_at !== null ||
      token.expires_at.getTime() <= now.getTime() ||
      sessionRow === undefined ||
      sessionRow.revoked_at !== null ||
      sessionRow.expires_at.getTime() <= now.getTime() ||
      (deviceId !== undefined && sessionRow.device_id !== deviceId);
    if (replay) {
      await revokeFamily(client, token.family_id, token.session_id, 'refresh-replay', now);
      await client.query('COMMIT');
      throw new GatewayError(
        AUTH_REVOKED,
        '检测到 refresh 重放，家族已撤销，请重新登录',
        401,
        false,
        {
          reason: 'refresh-replay',
        },
      );
    }
    const nextRefresh = randomToken('rt_');
    const nextExpires = new Date(now.getTime() + LIMITS.refreshTokenTtlSec * 1000);
    const newId = randomUUID();
    await client.query(
      `INSERT INTO idp.refresh_tokens (id, family_id, token_hash, generation, issued_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [newId, token.family_id, sha256Hex(nextRefresh), token.generation + 1, now, nextExpires],
    );
    await client.query(
      'UPDATE idp.refresh_tokens SET retired_at = $2, replaced_by = $3 WHERE token_hash = $1',
      [hash, now, newId],
    );
    await client.query('UPDATE idp.sessions SET last_seen_at = $2 WHERE id = $1', [
      token.session_id,
      now,
    ]);
    await client.query('COMMIT');
    return {
      sessionId: token.session_id,
      familyId: token.family_id,
      deviceId: sessionRow.device_id,
      identity: sessionRow.identity,
      refreshToken: nextRefresh,
    };
  } catch (error) {
    if (!(error instanceof GatewayError)) {
      await client.query('ROLLBACK');
    }
    throw error;
  } finally {
    client.release();
  }
}

/** 登出：按 refresh token 定位家族并彻底吊销；未知 token 视为幂等成功 */
export async function revokeByRefreshToken(
  pool: DbPool,
  refreshToken: string,
  now: Date,
): Promise<boolean> {
  const hash = sha256Hex(refreshToken);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ family_id: string; session_id: string }>(
      `SELECT rt.family_id, f.session_id FROM idp.refresh_tokens rt
       JOIN idp.refresh_families f ON f.id = rt.family_id WHERE rt.token_hash = $1`,
      [hash],
    );
    const row = found.rows[0];
    if (row === undefined) {
      await client.query('COMMIT');
      return false;
    }
    await revokeFamily(client, row.family_id, row.session_id, 'logout', now);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** 携带 access token 登出：按 session 吊销全部家族 */
export async function revokeBySessionId(
  pool: DbPool,
  sessionId: string,
  now: Date,
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const families = await client.query<{ id: string }>(
      'SELECT id FROM idp.refresh_families WHERE session_id = $1',
      [sessionId],
    );
    for (const family of families.rows) {
      await revokeFamily(client, family.id, sessionId, 'logout', now);
    }
    await client.query(
      `UPDATE idp.sessions SET revoked_at = $2, revoked_reason = 'logout' WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId, now],
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** 会话恢复：签名有效之外，还必须确认会话未被吊销 */
export async function loadActiveSession(
  pool: DbPool,
  sessionId: string,
  now: Date,
): Promise<SessionRecord> {
  const result = await pool.query<SessionRow>(
    `SELECT id, user_id, org_id, device_id, identity, created_at, last_seen_at, expires_at, revoked_at
     FROM idp.sessions WHERE id = $1`,
    [sessionId],
  );
  const row = result.rows[0];
  if (row === undefined || row.revoked_at !== null || row.expires_at.getTime() <= now.getTime()) {
    throw new GatewayError(AUTH_REVOKED, '会话已失效，请重新登录', 401);
  }
  await pool.query('UPDATE idp.sessions SET last_seen_at = $2 WHERE id = $1', [sessionId, now]);
  return {
    id: row.id,
    userId: row.user_id,
    orgId: row.org_id,
    deviceId: row.device_id,
    identity: row.identity,
    createdAt: row.created_at,
    lastSeenAt: now,
    expiresAt: row.expires_at,
  };
}

export interface RestoredSession {
  readonly session: SessionRecord;
  readonly refreshToken: string;
}

/**
 * 客户端恢复路径：`GET /auth/session` 携带 refreshToken。
 * 只读校验，不轮换也不因旧 token 触发家族撤销（重放判定仍由 /auth/refresh 承担），
 * 无效或已轮换的 token 统一 401，客户端据此静默回登录页。
 */
export async function loadSessionByRefreshToken(
  pool: DbPool,
  refreshToken: string,
  now: Date,
): Promise<RestoredSession> {
  const hash = sha256Hex(refreshToken);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<RefreshRow>(
      `SELECT rt.family_id, rt.generation, rt.token_hash, rt.expires_at, rt.retired_at, rt.revoked_at,
              f.revoked_at AS family_revoked_at, f.session_id
       FROM idp.refresh_tokens rt
       JOIN idp.refresh_families f ON f.id = rt.family_id
       WHERE rt.token_hash = $1
       FOR UPDATE OF rt, f`,
      [hash],
    );
    const token = found.rows[0];
    const session =
      token === undefined
        ? undefined
        : (
            await client.query<SessionRow>(
              'SELECT id, user_id, org_id, device_id, identity, created_at, last_seen_at, expires_at, revoked_at FROM idp.sessions WHERE id = $1 FOR UPDATE',
              [token.session_id],
            )
          ).rows[0];
    const sessionRow = session;
    const invalid =
      token === undefined ||
      sessionRow === undefined ||
      token.family_revoked_at !== null ||
      token.revoked_at !== null ||
      token.retired_at !== null ||
      token.expires_at.getTime() <= now.getTime() ||
      sessionRow.revoked_at !== null ||
      sessionRow.expires_at.getTime() <= now.getTime();
    if (invalid) {
      await client.query('COMMIT');
      throw new GatewayError(AUTH_REVOKED, '会话已失效，请重新登录', 401);
    }
    await client.query('UPDATE idp.sessions SET last_seen_at = $2 WHERE id = $1', [
      sessionRow.id,
      now,
    ]);
    await client.query('COMMIT');
    return {
      refreshToken,
      session: {
        id: sessionRow.id,
        userId: sessionRow.user_id,
        orgId: sessionRow.org_id,
        deviceId: sessionRow.device_id,
        identity: sessionRow.identity,
        createdAt: sessionRow.created_at,
        lastSeenAt: now,
        expiresAt: sessionRow.expires_at,
      },
    };
  } catch (error) {
    if (!(error instanceof GatewayError)) {
      await client.query('ROLLBACK');
    }
    throw error;
  } finally {
    client.release();
  }
}
