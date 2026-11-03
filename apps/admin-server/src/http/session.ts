/**
 * 会话：Cookie 只携带 sid（HttpOnly / SameSite=Lax），身份一律从 session 表读。
 * 这是「前端自报身份不可信」的落地点：请求体里的 actorId 只用于比对，不作为授权依据。
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CurrentUser, OrgSummary } from '@aster/contracts';
import type { ServerConfig } from '../config.js';
import {
  getMemberRow,
  getOrg,
  licensesOf,
  memberDeptIds,
  rolesOf,
  toLicenseItem,
} from '../db/repository.js';
import { createSession, findSession } from '../db/session-repository.js';
import type { RequestSession } from './types.js';

export const SESSION_COOKIE = 'pc_admin_session';

export function parseCookies(header: string | undefined): Record<string, string> {
  const jar: Record<string, string> = {};
  if (!header) return jar;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) jar[name] = decodeURIComponent(value);
  }
  return jar;
}

export function sessionSidFrom(header: string | undefined): string | null {
  const jar = parseCookies(header);
  const sid = jar[SESSION_COOKIE];
  return sid && sid.length > 0 ? sid : null;
}

export function buildSessionCookie(sid: string, ttlSeconds: number): string {
  // Secure 暂不开启：本机为 http 联调；上 TLS 后必须加 Secure（见交付报告的「仍缺」）
  return `${SESSION_COOKIE}=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttlSeconds}`;
}

export function buildClearedCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function toOrgSummary(db: DatabaseSync): OrgSummary | null {
  const org = getOrg(db);
  if (!org) return null;
  return {
    orgId: org.orgId,
    name: org.name,
    status: org.status,
    includeChildren: org.includeChildren !== 0,
    syncedAt: org.syncedAt,
    syncDelaySeconds: org.syncDelaySeconds,
  };
}

export function loadRequestSession(
  db: DatabaseSync,
  sid: string,
  now: string,
): RequestSession | null {
  const row = findSession(db, sid, now);
  if (!row) return null;
  const member = getMemberRow(db, row.userId);
  const org = toOrgSummary(db);
  if (!member || !org) return null;
  if (member.status !== 'active') return null;

  const roles = rolesOf(db, row.userId);
  const licenses = licensesOf(db, row.userId, roles).map(toLicenseItem);
  const user: CurrentUser = {
    userId: member.userId,
    personId: member.personId,
    name: member.name,
    title: member.title,
    primaryDeptId: member.primaryDeptId,
    primaryDeptName: member.primaryDeptName,
    deptIds: memberDeptIds(db, row.userId),
    roles,
  };
  return { sid: row.sid, user, org, licenses, loginAt: row.createdAt };
}

export interface IssuedSession {
  readonly sid: string;
  readonly session: RequestSession;
}

/** 开发登录签发会话；用户不存在或已停用则返回 null（不伪造身份） */
export function issueSession(
  db: DatabaseSync,
  config: ServerConfig,
  userId: string,
  now: Date,
): IssuedSession | null {
  const member = getMemberRow(db, userId);
  if (!member || member.status !== 'active') return null;
  const sid = randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + config.sessionTtlSeconds * 1000).toISOString();
  createSession(db, { sid, userId, createdAt, expiresAt });
  const session = loadRequestSession(db, sid, createdAt);
  return session ? { sid, session } : null;
}
