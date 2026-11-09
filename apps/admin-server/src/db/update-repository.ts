/**
 * 更新通道 / 发布记录仓储（Postgres）。
 *
 * 关键约束：
 * - `sequence` 由发布人提供并参与客户端签名，服务端只做唯一性校验，绝不改写；
 * - 发布时在事务内同步 channel.current_version，下架时回退到上一条未下架版本；
 * - 客户端清单只取「通道启用 + 版本未下架」的最新记录，否则返回空。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type {
  AdminUpdateChannel,
  AdminAdminUpdateChannelName,
  AdminUpdateRelease,
} from '@aster/contracts';
import {
  execute,
  queryAll,
  queryOne,
  withTransaction,
  type Queryable,
  type SqlParam,
} from './sql.js';

export interface AdminUpdateChannelRow {
  readonly channelId: string;
  readonly platform: string;
  readonly arch: string;
  readonly name: AdminAdminUpdateChannelName;
  readonly currentVersion: string | null;
  readonly rolloutPercent: number;
  readonly required: number;
  readonly enabled: number;
  readonly updatedAt: string;
}

export interface AdminUpdateReleaseRow {
  readonly releaseId: string;
  readonly channelId: string;
  readonly platform: string;
  readonly arch: string;
  readonly channel: AdminAdminUpdateChannelName;
  readonly version: string;
  readonly build: number;
  readonly sequence: number;
  readonly artifactUrl: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly keyId: string;
  readonly signature: string;
  readonly notes: string;
  readonly minimumVersion: string;
  readonly publishedBy: string;
  readonly publishedByName: string;
  readonly publishedAt: string;
  readonly yankedAt: string | null;
}

/** 发布/建通道的唯一键冲突：路由据此映射为 409 语义的 INVALID_REQUEST */
export class UpdateConflictError extends Error {
  readonly code: 'CHANNEL_EXISTS' | 'SEQUENCE_TAKEN';

  constructor(code: 'CHANNEL_EXISTS' | 'SEQUENCE_TAKEN') {
    super(code);
    this.name = 'UpdateConflictError';
    this.code = code;
  }
}

const CHANNEL_COLUMNS = `channel_id AS "channelId", platform, arch, name,
  current_version AS "currentVersion", rollout_percent AS "rolloutPercent",
  required, enabled, updated_at AS "updatedAt"`;

const RELEASE_COLUMNS = `r.release_id AS "releaseId", r.channel_id AS "channelId",
  c.platform, c.arch, c.name AS channel, r.version, r.build, r.sequence,
  r.artifact_url AS "artifactUrl", r.sha256, r.size_bytes AS "sizeBytes",
  r.key_id AS "keyId", r.signature, r.notes, r.minimum_version AS "minimumVersion",
  r.published_by AS "publishedBy", r.published_by_name AS "publishedByName",
  r.published_at AS "publishedAt", r.yanked_at AS "yankedAt"`;

function toChannel(row: AdminUpdateChannelRow): AdminUpdateChannel {
  return {
    channelId: row.channelId,
    platform: row.platform as AdminUpdateChannel['platform'],
    arch: row.arch as AdminUpdateChannel['arch'],
    name: row.name,
    currentVersion: row.currentVersion,
    rolloutPercent: row.rolloutPercent,
    required: Number(row.required) === 1,
    enabled: Number(row.enabled) === 1,
    updatedAt: row.updatedAt,
  };
}

function toRelease(row: AdminUpdateReleaseRow): AdminUpdateRelease {
  return {
    releaseId: row.releaseId,
    channelId: row.channelId,
    platform: row.platform as AdminUpdateRelease['platform'],
    arch: row.arch as AdminUpdateRelease['arch'],
    channel: row.channel,
    version: row.version,
    build: row.build,
    sequence: row.sequence,
    artifactUrl: row.artifactUrl,
    sha256: row.sha256,
    sizeBytes: row.sizeBytes,
    keyId: row.keyId,
    signature: row.signature,
    notes: row.notes,
    minimumVersion: row.minimumVersion,
    publishedBy: row.publishedBy,
    publishedByName: row.publishedByName,
    publishedAt: row.publishedAt,
    yankedAt: row.yankedAt,
  };
}

export async function listChannels(
  db: Queryable,
  filter: { platform?: string | undefined; arch?: string | undefined; name?: string | undefined },
): Promise<AdminUpdateChannel[]> {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (filter.platform) {
    params.push(filter.platform);
    where.push(`platform = $${params.length}`);
  }
  if (filter.arch) {
    params.push(filter.arch);
    where.push(`arch = $${params.length}`);
  }
  if (filter.name) {
    params.push(filter.name);
    where.push(`name = $${params.length}`);
  }
  const rows = await queryAll<AdminUpdateChannelRow>(
    db,
    `SELECT ${CHANNEL_COLUMNS} FROM update_channel
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY platform, arch, name`,
    params,
  );
  return rows.map(toChannel);
}

export async function findChannelById(
  db: Queryable,
  channelId: string,
): Promise<AdminUpdateChannel | null> {
  const row = await queryOne<AdminUpdateChannelRow>(
    db,
    `SELECT ${CHANNEL_COLUMNS} FROM update_channel WHERE channel_id = $1`,
    [channelId],
  );
  return row ? toChannel(row) : null;
}

export async function createChannel(
  db: Queryable,
  input: {
    platform: string;
    arch: string;
    name: AdminAdminUpdateChannelName;
    rolloutPercent: number;
    required: boolean;
    enabled: boolean;
  },
  now: string,
): Promise<AdminUpdateChannel> {
  const channelId = `chan-${randomUUID()}`;
  try {
    await execute(
      db,
      `INSERT INTO update_channel
         (channel_id, platform, arch, name, current_version, rollout_percent,
          required, enabled, updated_at)
       VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8)`,
      [
        channelId,
        input.platform,
        input.arch,
        input.name,
        input.rolloutPercent,
        input.required ? 1 : 0,
        input.enabled ? 1 : 0,
        now,
      ],
    );
  } catch (error) {
    if (isUniqueViolation(error)) throw new UpdateConflictError('CHANNEL_EXISTS');
    throw error;
  }
  const created = await findChannelById(db, channelId);
  if (!created) throw new Error(`通道写入后不可见：${channelId}`);
  return created;
}

export async function updateChannel(
  db: Queryable,
  channelId: string,
  patch: {
    rolloutPercent?: number | undefined;
    required?: boolean | undefined;
    enabled?: boolean | undefined;
  },
  now: string,
): Promise<AdminUpdateChannel | null> {
  const sets: string[] = ['updated_at = $1'];
  const params: SqlParam[] = [now];
  if (patch.rolloutPercent !== undefined) {
    params.push(patch.rolloutPercent);
    sets.push(`rollout_percent = $${params.length}`);
  }
  if (patch.required !== undefined) {
    params.push(patch.required ? 1 : 0);
    sets.push(`required = $${params.length}`);
  }
  if (patch.enabled !== undefined) {
    params.push(patch.enabled ? 1 : 0);
    sets.push(`enabled = $${params.length}`);
  }
  params.push(channelId);
  const changed = await execute(
    db,
    `UPDATE update_channel SET ${sets.join(', ')} WHERE channel_id = $${params.length}`,
    params,
  );
  if (changed === 0) return null;
  return findChannelById(db, channelId);
}

export async function listReleases(
  db: Queryable,
  filter: { channelId?: string | undefined; limit: number },
): Promise<AdminUpdateRelease[]> {
  const rows = await queryAll<AdminUpdateReleaseRow>(
    db,
    `SELECT ${RELEASE_COLUMNS}
       FROM update_release r
       JOIN update_channel c ON c.channel_id = r.channel_id
      ${filter.channelId ? 'WHERE r.channel_id = $1' : ''}
      ORDER BY r.sequence DESC, r.published_at DESC
      LIMIT ${filter.limit}`,
    filter.channelId ? [filter.channelId] : [],
  );
  return rows.map(toRelease);
}

export async function publishRelease(
  pool: Pool,
  input: {
    channelId: string;
    version: string;
    build: number;
    sequence: number;
    artifactUrl: string;
    sha256: string;
    sizeBytes: number;
    keyId: string;
    signature: string;
    notes: string;
    minimumVersion: string;
    publishedBy: string;
    publishedByName: string;
  },
  now: string,
): Promise<AdminUpdateRelease | null> {
  return withTransaction(pool, async (client) => {
    const channel = await queryOne<{ channelId: string }>(
      client,
      'SELECT channel_id AS "channelId" FROM update_channel WHERE channel_id = $1',
      [input.channelId],
    );
    if (!channel) return null;
    const releaseId = `rel-${randomUUID()}`;
    try {
      await execute(
        client,
        `INSERT INTO update_release
           (release_id, channel_id, version, build, sequence, artifact_url, sha256,
            size_bytes, key_id, signature, notes, minimum_version,
            published_by, published_by_name, published_at, yanked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NULL)`,
        [
          releaseId,
          input.channelId,
          input.version,
          input.build,
          input.sequence,
          input.artifactUrl,
          input.sha256,
          input.sizeBytes,
          input.keyId,
          input.signature,
          input.notes,
          input.minimumVersion,
          input.publishedBy,
          input.publishedByName,
          now,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new UpdateConflictError('SEQUENCE_TAKEN');
      throw error;
    }
    await execute(
      client,
      'UPDATE update_channel SET current_version = $1, updated_at = $2 WHERE channel_id = $3',
      [input.version, now, input.channelId],
    );
    const row = await queryOne<AdminUpdateReleaseRow>(
      client,
      `SELECT ${RELEASE_COLUMNS} FROM update_release r
         JOIN update_channel c ON c.channel_id = r.channel_id
        WHERE r.release_id = $1`,
      [releaseId],
    );
    return row ? toRelease(row) : null;
  });
}

export async function yankRelease(
  pool: Pool,
  releaseId: string,
  now: string,
): Promise<AdminUpdateRelease | null> {
  return withTransaction(pool, async (client) => {
    const target = await queryOne<{
      releaseId: string;
      channelId: string;
      yankedAt: string | null;
    }>(
      client,
      `SELECT release_id AS "releaseId", channel_id AS "channelId", yanked_at AS "yankedAt"
         FROM update_release WHERE release_id = $1 FOR UPDATE`,
      [releaseId],
    );
    if (!target) return null;
    if (!target.yankedAt) {
      await execute(client, 'UPDATE update_release SET yanked_at = $1 WHERE release_id = $2', [
        now,
        releaseId,
      ]);
      const latest = await queryOne<{ version: string }>(
        client,
        `SELECT version FROM update_release
          WHERE channel_id = $1 AND yanked_at IS NULL
          ORDER BY sequence DESC LIMIT 1`,
        [target.channelId],
      );
      await execute(
        client,
        'UPDATE update_channel SET current_version = $1, updated_at = $2 WHERE channel_id = $3',
        [latest?.version ?? null, now, target.channelId],
      );
    }
    const row = await queryOne<AdminUpdateReleaseRow>(
      client,
      `SELECT ${RELEASE_COLUMNS} FROM update_release r
         JOIN update_channel c ON c.channel_id = r.channel_id
        WHERE r.release_id = $1`,
      [releaseId],
    );
    return row ? toRelease(row) : null;
  });
}

export async function findReleaseById(
  db: Queryable,
  releaseId: string,
): Promise<AdminUpdateRelease | null> {
  const row = await queryOne<AdminUpdateReleaseRow>(
    db,
    `SELECT ${RELEASE_COLUMNS} FROM update_release r
       JOIN update_channel c ON c.channel_id = r.channel_id
      WHERE r.release_id = $1`,
    [releaseId],
  );
  return row ? toRelease(row) : null;
}

/** 客户端清单来源：启用通道 + 最新未下架版本；任一不满足返回 null（端点回 204） */
export async function findManifestSource(
  db: Queryable,
  platform: string,
  arch: string,
  name: string,
): Promise<{ channel: AdminUpdateChannel; release: AdminUpdateRelease } | null> {
  const channel = await queryOne<AdminUpdateChannelRow>(
    db,
    `SELECT ${CHANNEL_COLUMNS} FROM update_channel
      WHERE platform = $1 AND arch = $2 AND name = $3 AND enabled = 1`,
    [platform, arch, name],
  );
  if (!channel) return null;
  const release = await queryOne<AdminUpdateReleaseRow>(
    db,
    `SELECT ${RELEASE_COLUMNS} FROM update_release r
       JOIN update_channel c ON c.channel_id = r.channel_id
      WHERE r.channel_id = $1 AND r.yanked_at IS NULL
      ORDER BY r.sequence DESC LIMIT 1`,
    [channel.channelId],
  );
  if (!release) return null;
  return { channel: toChannel(channel), release: toRelease(release) };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}
