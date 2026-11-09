/**
 * 会话：Cookie 只携带 sid（HttpOnly / SameSite=Lax），身份一律从 session 表读。
 * 这是「前端自报身份不可信」的落地点：请求体里的 actorId 只用于比对，不作为授权依据。
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import type { CurrentUser, OrgSummary } from '@aster/contracts';
import type { ServerConfig } from '../config.js';
import type { Queryable } from '../db/sql.js';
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

function decodeSafely(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    // 畸形百分号编码不是服务端错误：整对丢弃，交由「无有效 sid → 401」处理
    return null;
  }
}

/** 解析 Cookie 头。任何畸形对都只丢弃自身，绝不抛出（否则会变成 5xx） */
export function parseCookies(header: string | undefined): Record<string, string> {
  const jar: Record<string, string> = {};
  if (!header) return jar;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    const value = decodeSafely(raw);
    if (name && value !== null) jar[name] = value;
  }
  return jar;
}

export interface SessionCookieRead {
  readonly sid: string | null;
  /** 命中会话 Cookie 但无法解码：用于「只记码值与端点」的日志，不打印堆栈 */
  readonly malformed: boolean;
}

export function parseSessionCookie(header: string | undefined): SessionCookieRead {
  if (!header) return { sid: null, malformed: false };
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== SESSION_COOKIE) continue;
    const value = decodeSafely(part.slice(index + 1).trim());
    if (value === null) return { sid: null, malformed: true };
    return { sid: value.length > 0 ? value : null, malformed: false };
  }
  return { sid: null, malformed: false };
}

export function sessionSidFrom(header: string | undefined): string | null {
  return parseSessionCookie(header).sid;
}

/** auto：请求为 https（含反向代理声明）才加 Secure；本机 http 不加 */
export function secureCookieFor(ctx: {
  readonly req: { headers: { [key: string]: string | string[] | undefined }; socket: unknown };
  readonly config: ServerConfig;
}): boolean {
  if (ctx.config.cookieSecure === 'always') return true;
  if (ctx.config.cookieSecure === 'never') return false;
  const forwarded = String(ctx.req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (forwarded === 'https') return true;
  return (ctx.req.socket as { encrypted?: boolean } | null)?.encrypted === true;
}

export function buildSessionCookie(sid: string, ttlSeconds: number, secure: boolean): string {
  // 本机 http 联调不加 Secure；上 TLS（或 x-forwarded-proto: https）后必须加
  const secureFlag = secure ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(sid)}; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=${ttlSeconds}`;
}

export function buildClearedCookie(secure: boolean): string {
  const secureFlag = secure ? '; Secure' : '';
  return `${SESSION_COOKIE}=; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=0`;
}

async function toOrgSummary(db: Queryable): Promise<OrgSummary | null> {
  const org = await getOrg(db);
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

/**
 * 按用户构建后台会话视图：Cookie 会话与桌面端 Bearer 会话共用同一套身份/许可读取，
 * 避免两处拼装出不同的 user/org/licenses。
 */
export async function loadMemberSession(
  db: Queryable,
  userId: string,
  sid: string,
  loginAt: string,
): Promise<RequestSession | null> {
  const member = await getMemberRow(db, userId);
  const org = await toOrgSummary(db);
  if (!member || !org) return null;
  if (member.status !== 'active') return null;

  const roles = await rolesOf(db, userId);
  const licenses = (await licensesOf(db, userId, roles)).map(toLicenseItem);
  const user: CurrentUser = {
    userId: member.userId,
    personId: member.personId,
    name: member.name,
    title: member.title,
    primaryDeptId: member.primaryDeptId,
    primaryDeptName: member.primaryDeptName,
    deptIds: await memberDeptIds(db, userId),
    roles,
  };
  return { sid, user, org, licenses, loginAt };
}

export async function loadRequestSession(
  db: Queryable,
  sid: string,
  now: string,
): Promise<RequestSession | null> {
  const row = await findSession(db, sid, now);
  if (!row) return null;
  return loadMemberSession(db, row.userId, row.sid, row.createdAt);
}

export interface IssuedSession {
  readonly sid: string;
  readonly session: RequestSession;
}

/** 开发登录签发会话；用户不存在或已停用则返回 null（不伪造身份） */
export async function issueSession(
  db: Queryable,
  config: ServerConfig,
  userId: string,
  now: Date,
): Promise<IssuedSession | null> {
  const member = await getMemberRow(db, userId);
  if (!member || member.status !== 'active') return null;
  const sid = randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + config.sessionTtlSeconds * 1000).toISOString();
  await createSession(db, { sid, userId, createdAt, expiresAt });
  const session = await loadRequestSession(db, sid, createdAt);
  return session ? { sid, session } : null;
}
