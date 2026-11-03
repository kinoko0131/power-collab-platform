/**
 * 身份登录 IPC 通道（aster.v1.auth.*，spec/11 §3.1、PRD 04 §13.3）。
 *
 * 只暴露「会话视图」：accessToken 仅驻留主进程内存，refreshToken 加密落盘，
 * 任何令牌都不得通过 IPC 返回渲染进程（spec/27 §9）。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

/** 所有宿主通道都至少可能返回这三种 IPC 级失败 */
const IPC_ERRORS = ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'] as const;

/** 身份域失败码：AUTH-2001…2012 / ORG-3001…3004 已在 contracts 登记 */
const IDENTITY_ERRORS = [
  ...IPC_ERRORS,
  'AUTH-2001',
  'AUTH-2002',
  'AUTH-2003',
  'AUTH-2004',
  'AUTH-2005',
  'AUTH-2006',
  'AUTH-2007',
  'AUTH-2008',
  'AUTH-2009',
  'AUTH-2010',
  'AUTH-2011',
  'AUTH-2012',
  'ORG-3001',
  'ORG-3002',
  'ORG-3003',
  'ORG-3004',
  'ASTER-DEP-CREDENTIAL-MISSING',
  'ASTER-DEP-CONTRACT-MISMATCH',
  'ASTER-DEP-MODE-ILLEGAL',
] as const;

/** 可下发渲染进程的会话字段：显式剔除 accessToken */
export const AuthSessionViewSchema = z.object({
  sessionId: z.string().min(1),
  userId: z.string().min(1),
  orgId: z.string().min(1),
  deptId: z.number().int().min(0),
  deptPath: z.string().min(1),
  roles: z.array(z.string()),
  clearance: z.enum(['L1', 'L2', 'L3', 'L4']),
  deviceId: z.string().min(1),
  expiresAt: z.number().int().min(0),
  issuedAt: z.number().int().min(0),
});

export const authLogin = defineIpcChannel({
  name: 'aster.v1.auth.login',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    mode: z.enum(['mock', 'real']),
    session: AuthSessionViewSchema,
  }),
  errorCodes: IDENTITY_ERRORS,
  // 生产为设备码登录：服务端事务有效期 300s（POST /auth/device/code 的 expiresIn），
  // 通道超时须覆盖“等待用户授权 + 会话落地（组织同步）”，故取 300s + 30s 余量。
  timeoutMs: 330_000,
  permission: 'auth.write',
  idempotent: false,
});

export const authLogout = defineIpcChannel({
  name: 'aster.v1.auth.logout',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({ ok: z.literal(true) }),
  errorCodes: IDENTITY_ERRORS,
  timeoutMs: 10_000,
  permission: 'auth.write',
  idempotent: true,
});

export const authMe = defineIpcChannel({
  name: 'aster.v1.auth.me',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    authenticated: z.boolean(),
    mode: z.enum(['mock', 'real']),
    session: AuthSessionViewSchema.nullable(),
  }),
  errorCodes: IDENTITY_ERRORS,
  timeoutMs: 5_000,
  permission: 'auth.read',
  idempotent: true,
});

export type AuthSessionView = z.infer<typeof AuthSessionViewSchema>;
export type AuthLoginResult = z.infer<typeof authLogin.response>;
export type AuthMeResult = z.infer<typeof authMe.response>;
