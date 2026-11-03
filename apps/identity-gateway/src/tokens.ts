/**
 * 令牌与随机码原语。
 *
 * - access token：HMAC-SHA256 签名的紧凑令牌，携带 session id，TTL 固定 15 分钟；
 * - refresh token / device_code：高熵不透明串，服务端只存 SHA-256；
 * - user_code：8 位易读字符（去掉 0/O/1/I），大小写不敏感。
 *
 * 作者：Sam（@sam）
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const ACCESS_TOKEN_VERSION = 'idp1';
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface AccessTokenPayload {
  readonly sid: string;
  readonly uid: string;
  readonly oid: string;
  readonly dev: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
}

export interface AccessTokenInput {
  readonly sessionId: string;
  readonly userId: string;
  readonly orgId: string;
  readonly deviceId: string;
  readonly now: Date;
  readonly ttlSec: number;
  readonly signingKey: Buffer;
}

export type VerifyFailure = 'invalid' | 'expired';

export class AccessTokenError extends Error {
  public readonly reason: VerifyFailure;

  public constructor(reason: VerifyFailure) {
    super(reason === 'expired' ? 'access token 已过期' : 'access token 无效');
    this.name = 'AccessTokenError';
    this.reason = reason;
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function randomToken(prefix: string, bytes = 32): string {
  return `${prefix}${randomBytes(bytes).toString('base64url')}`;
}

/** 生成 ABCD-1234 形式的核对码（4+4，字符集排除易混字符） */
export function generateUserCode(random: (size: number) => Buffer = randomBytes): string {
  const bytes = random(8);
  let code = '';
  for (let i = 0; i < 8; i += 1) {
    const index = (bytes[i] ?? 0) % USER_CODE_ALPHABET.length;
    if (i === 4) code += '-';
    code += USER_CODE_ALPHABET[index];
  }
  return code;
}

/** 大小写不敏感，仅接受 ABCD-1234 形制 */
export function normalizeUserCode(input: string): string | undefined {
  const normalized = input.trim().toUpperCase();
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/.test(
    normalized,
  )
    ? normalized
    : undefined;
}

function encodePayload(payload: AccessTokenPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function sign(versionAndPayload: string, key: Buffer): string {
  return createHmac('sha256', key).update(versionAndPayload).digest('base64url');
}

export function issueAccessToken(input: AccessTokenInput): {
  token: string;
  payload: AccessTokenPayload;
} {
  const iat = Math.floor(input.now.getTime() / 1000);
  const payload: AccessTokenPayload = {
    sid: input.sessionId,
    uid: input.userId,
    oid: input.orgId,
    dev: input.deviceId,
    iat,
    exp: iat + input.ttlSec,
    jti: randomToken('', 12),
  };
  const encoded = encodePayload(payload);
  const unsigned = `${ACCESS_TOKEN_VERSION}.${encoded}`;
  return { token: `${unsigned}.${sign(unsigned, input.signingKey)}`, payload };
}

export function verifyAccessToken(token: string, key: Buffer, now: Date): AccessTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== ACCESS_TOKEN_VERSION) {
    throw new AccessTokenError('invalid');
  }
  const unsigned = `${parts[0]}.${parts[1]}`;
  const expected = Buffer.from(sign(unsigned, key), 'utf8');
  const provided = Buffer.from(parts[2] ?? '', 'utf8');
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    throw new AccessTokenError('invalid');
  }
  let payload: AccessTokenPayload;
  try {
    payload = JSON.parse(
      Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'),
    ) as AccessTokenPayload;
  } catch {
    throw new AccessTokenError('invalid');
  }
  if (
    typeof payload.sid !== 'string' ||
    typeof payload.uid !== 'string' ||
    typeof payload.oid !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    throw new AccessTokenError('invalid');
  }
  if (payload.exp <= Math.floor(now.getTime() / 1000)) {
    throw new AccessTokenError('expired');
  }
  return payload;
}
