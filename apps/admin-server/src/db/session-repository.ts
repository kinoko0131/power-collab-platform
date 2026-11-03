/**
 * 会话落库（Postgres）：服务端自己签发 sid，Cookie 只带 sid，身份从库里读。
 * 这样「前端自报身份」不可能生效——Cookie 里的 sid 是唯一凭据。
 * 作者：Sam（@sam）
 */
import { execute, queryOne, type Queryable } from './sql.js';

export interface SessionRow {
  readonly sid: string;
  readonly userId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

const COLUMNS = `sid, user_id AS "userId", created_at AS "createdAt", expires_at AS "expiresAt",
  revoked_at AS "revokedAt"`;

export async function createSession(
  db: Queryable,
  input: {
    readonly sid: string;
    readonly userId: string;
    readonly createdAt: string;
    readonly expiresAt: string;
  },
): Promise<void> {
  await execute(
    db,
    'INSERT INTO session (sid, user_id, created_at, expires_at, revoked_at) VALUES ($1, $2, $3, $4, NULL)',
    [input.sid, input.userId, input.createdAt, input.expiresAt],
  );
}

/** 过期或已撤销的会话一律视为不存在（不返回 403，而是让调用方回 401） */
export async function findSession(
  db: Queryable,
  sid: string,
  now: string,
): Promise<SessionRow | null> {
  return queryOne<SessionRow>(
    db,
    `SELECT ${COLUMNS} FROM session WHERE sid = $1 AND revoked_at IS NULL AND expires_at > $2`,
    [sid, now],
  );
}

export async function revokeSession(db: Queryable, sid: string, at: string): Promise<void> {
  await execute(db, 'UPDATE session SET revoked_at = $1 WHERE sid = $2 AND revoked_at IS NULL', [
    at,
    sid,
  ]);
}
